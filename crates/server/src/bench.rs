//! `asterick bench providers`: the same real tasks on every provider, scored blind by one judge.
//!
//! It answers two questions: can Gemini replace the local model, and how should they be combined.
//! Every provider gets the same stored posts and stories, the same prompts and the same token
//! limits. The existing reviewer prompt scores what comes back, run by one fixed judge that is
//! never told who wrote what. It runs on a copy of the database (`--db`), never the live one.
//!
//! The privacy rule holds here too. Public posts and stories are all a cloud provider is sent: the
//! post drafts are written without the profile, and the learning review reads only decisions on
//! drafts that were posted, with no reasons or edits.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use asterick_core::engine::guidance::Guidance;
use asterick_core::engine::learn;
use asterick_core::engine::material;
use asterick_core::engine::rank;
use asterick_core::engine::reply::{self, Suggestion};
use asterick_core::engine::review::{self, Scores};
use asterick_core::engine::seen;
use asterick_core::engine::write::{self, Media, Version, Written, complete_json};
use asterick_core::model::{
    ChatEvent, ChatRequest, ChatStream, Labelled, Lane, Message, ModelClient, ModelError,
    OpenAiClient, Purpose,
};
use asterick_core::providers::{Keys, Provider, Router, Setup};
use asterick_core::skills::{SkillLibrary, SkillRoot};
use asterick_core::store::{DraftEvent, OwnHandle, RuleChange, Store};
use chrono::Local;
use futures_util::StreamExt;
use serde::Deserialize;

use crate::config::Config;

/// Pause before each local generation, in place of the GPU gate's temperature-based pause.
const LOCAL_PAUSE: Duration = Duration::from_secs(8);
/// How long to wait for a provider that is at its own limit, and how often to look again.
const PATIENCE: Duration = Duration::from_secs(20);
const PATIENCE_TRIES: u32 = 12;
/// Room for the judge to score every draft from every provider in one call.
const JUDGE_TOKENS: u32 = 6_000;
/// A draft at or above this would be kept by the engine.
const KEEP_SCORE: f64 = 6.5;
const LEARN_EVENTS: usize = 10;
const SAMPLE_CHARS: usize = 280;

const LEARN_JUDGE: &str = "You judge proposed style rules for an X account. You get the DECISIONS \
(posts the user sent, each with an id) and numbered PROPOSALS, each a rule with the decision ids it \
cites. Score each proposal 0-10: 9-10 when it is one specific, checkable instruction that the cited \
decisions really show; 5 when it is plausible but vague or only partly shown; 0-2 when it is \
generic advice, contradicts the cited decisions, or cites decisions that do not show it. Reply with \
JSON only: {\"proposals\": [{\"index\": <number>, \"score\": <0-10>}]}";

struct Contestant {
    label: &'static str,
    provider: Provider,
    model: &'static str,
}

const CONTESTANTS: [Contestant; 4] = [
    Contestant {
        label: "GLM-4.7-Flash (local)",
        provider: Provider::Glm,
        model: "",
    },
    Contestant {
        label: "Gemini 3.5 Flash",
        provider: Provider::Gemini,
        model: "gemini-3.5-flash",
    },
    Contestant {
        label: "Gemini 3.5 Flash-Lite",
        provider: Provider::Gemini,
        model: "gemini-3.5-flash-lite",
    },
    Contestant {
        label: "Groq gpt-oss-120b",
        provider: Provider::Groq,
        model: "openai/gpt-oss-120b",
    },
];

const JUDGE: Contestant = Contestant {
    label: "Gemini 3.5 Flash",
    provider: Provider::Gemini,
    model: "gemini-3.5-flash",
};

struct Options {
    config: PathBuf,
    db: PathBuf,
    replies: usize,
    drafts: usize,
    out: PathBuf,
}

fn options(args: &[OsString]) -> anyhow::Result<Options> {
    let mut config = PathBuf::from("asterick.toml");
    let (mut db, mut replies, mut drafts) = (None, 5, 3);
    let mut out = PathBuf::from("docs/benchmarks");
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        let flag = flag.to_string_lossy();
        let mut value = || {
            args.next()
                .map(OsString::to_owned)
                .with_context(|| format!("{flag} needs a value"))
        };
        match &*flag {
            "--config" => config = value()?.into(),
            "--db" => db = Some(PathBuf::from(value()?)),
            "--out" => out = value()?.into(),
            "--replies" => replies = value()?.to_string_lossy().parse()?,
            "--drafts" => drafts = value()?.to_string_lossy().parse()?,
            other => bail!("unknown option {other}"),
        }
    }
    Ok(Options {
        config,
        db: db.context(
            "--db <copy of the database> is required: the bench must never touch the live one",
        )?,
        replies,
        drafts,
        out,
    })
}

pub async fn run(args: &[OsString]) -> anyhow::Result<()> {
    match args.first().and_then(|arg| arg.to_str()) {
        Some("providers") => providers(options(&args[1..])?).await,
        _ => bail!(
            "usage: asterick bench providers --db <copy of the database> [--config asterick.toml] \
             [--replies 5] [--drafts 3] [--out docs/benchmarks]"
        ),
    }
}

/// What one provider's calls for one piece of work cost.
#[derive(Debug, Default, Clone)]
struct Stats {
    calls: u32,
    millis: u64,
    tokens_in: u64,
    tokens_out: u64,
}

/// Wraps a model so every call is timed and its tokens counted. A provider that is at its own
/// limit is waited for, and the wait is not part of the time.
struct Measured<'a> {
    inner: &'a dyn ModelClient,
    stats: Arc<Mutex<Stats>>,
}

impl<'a> Measured<'a> {
    fn new(inner: &'a dyn ModelClient) -> Self {
        Self {
            inner,
            stats: Arc::new(Mutex::new(Stats::default())),
        }
    }

    fn stats(&self) -> Stats {
        self.stats
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

#[async_trait::async_trait]
impl ModelClient for Measured<'_> {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let mut tries = 0;
        let (started, stream) = loop {
            let started = Instant::now();
            let again = ChatRequest {
                messages: request.messages,
                tools: request.tools,
                max_tokens: request.max_tokens,
                json: request.json,
                lane: request.lane,
                label: request.label,
                task: request.task,
            };
            match self.inner.chat(again).await {
                Ok(stream) => break (started, stream),
                Err(ModelError::Unavailable(reason))
                    if reason.contains("limit") && tries < PATIENCE_TRIES =>
                {
                    tries += 1;
                    tokio::time::sleep(PATIENCE).await;
                }
                Err(error) => return Err(error),
            }
        };
        let stats = Arc::clone(&self.stats);
        Ok(Box::pin(stream.inspect(move |event| {
            if let Ok(ChatEvent::Done { usage, .. }) = event {
                let mut stats = stats.lock().unwrap_or_else(PoisonError::into_inner);
                stats.calls += 1;
                stats.millis += u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                if let Some(usage) = usage {
                    stats.tokens_in += u64::from(usage.prompt_tokens);
                    stats.tokens_out += u64::from(usage.completion_tokens);
                }
            }
        })))
    }
}

/// One provider's try at one piece of work.
struct Attempt<T> {
    stats: Stats,
    result: Result<T, String>,
}

/// What the work was, in the words the report uses.
struct Piece {
    /// "reply", "draft" or "learn".
    kind: &'static str,
    title: String,
    /// What the judge is shown as the source.
    material: String,
}

/// The judge's scores for one draft, set aside by who wrote it.
#[derive(Clone)]
struct Scored {
    contestant: usize,
    text: String,
    scores: Option<Scores>,
}

#[allow(
    clippy::too_many_lines,
    reason = "one linear script: set up, run each kind of work, judge, write the report"
)]
async fn providers(options: Options) -> anyhow::Result<()> {
    let config = Config::load(&options.config)?;
    let store =
        Store::open(&options.db).with_context(|| format!("opening {}", options.db.display()))?;
    let own = OwnHandle::from(config.x.handle.as_str());
    let http = reqwest::Client::builder()
        .user_agent(concat!("asterick-bench/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .build()?;
    let keys = config.provider_keys();
    if keys.gemini.is_none() || keys.groq.is_none() {
        bail!(
            "set {} and {} in the environment first",
            config.providers.gemini.key_env,
            config.providers.groq.key_env
        );
    }
    let local = OpenAiClient::new(
        http.clone(),
        &config.model.base_url,
        &config.model.name,
        config.model.api_key()?,
    );
    let local = if config.model.thinking {
        local
    } else {
        local.without_thinking()
    };
    let router = Arc::new(Router::new(Setup {
        http: http.clone(),
        store: store.clone(),
        local: Arc::new(local),
        local_name: config.model.name.clone(),
        config: &config.providers,
        routes: config
            .routing
            .resolve_with(config.providers.privacy.job_data_to_cloud)
            .context("[routing]")?,
        keys: Keys {
            gemini: keys.gemini,
            groq: keys.groq,
        },
    }));
    let models = CONTESTANTS
        .iter()
        .map(|contestant| {
            router
                .only(contestant.provider, contestant.model)
                .with_context(|| format!("{} is on no route in [routing]", contestant.label))
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    let judge = router
        .only(JUDGE.provider, JUDGE.model)
        .context("the judge model is on no route")?;
    let skills = SkillLibrary::open(vec![SkillRoot {
        dir: config.skills.dir.clone(),
        ability: "core",
        flat_only: false,
    }]);

    let mut runs: Vec<(Piece, Vec<Attempt<Vec<Version>>>)> = Vec::new();

    // Replies to stored posts.
    let posts = store.sample_posts(own.clone(), options.replies).await?;
    println!("replies: {} stored posts", posts.len());
    for post in &posts {
        let none = seen::unseen(post);
        let mut attempts = Vec::new();
        for (contestant, model) in CONTESTANTS.iter().zip(&models) {
            pause(contestant).await;
            let measured = Measured::new(model);
            let labelled = Labelled::new(&measured, Lane::User, "Bench").task(Purpose::Reply);
            let result =
                reply::write_options(&labelled, &store, &skills, &own, post, &[], &[], &none)
                    .await
                    .map(|written| as_versions(written.options))
                    .map_err(|error| error.to_string());
            report_line(contestant, &result);
            attempts.push(Attempt {
                stats: measured.stats(),
                result,
            });
        }
        runs.push((
            Piece {
                kind: "reply",
                title: format!("@{}: {}", post.handle, clip(&post.text, 120)),
                material: format!("POST by @{}\n{}", post.handle, post.text),
            },
            attempts,
        ));
    }

    // Post drafts from real stories, without the profile.
    let stories = pick_stories(&http, &store, options.drafts).await?;
    println!("drafts: {} stories", stories.len());
    for (title, material) in &stories {
        let playbook = skills.playbooks(&["post-craft-2026"]);
        let mut attempts = Vec::new();
        for (contestant, model) in CONTESTANTS.iter().zip(&models) {
            pause(contestant).await;
            let measured = Measured::new(model);
            // Public news and no profile: the cloud may see all of it.
            let labelled = Labelled::new(&measured, Lane::User, "Bench").task(Purpose::Quote);
            let result = write::write_public(&labelled, material, &playbook)
                .await
                .map(|written| match written {
                    Written::Versions { versions, .. } => versions,
                    Written::Skipped(_) => Vec::new(),
                })
                .map_err(|error| error.to_string());
            report_line(contestant, &result);
            attempts.push(Attempt {
                stats: measured.stats(),
                result,
            });
        }
        runs.push((
            Piece {
                kind: "draft",
                title: clip(title, 120),
                material: material.clone(),
            },
            attempts,
        ));
    }

    // One learning review.
    let events = posted_events(&store).await?;
    println!("learning: {} decisions on posted drafts", events.len());
    let mut learning = Vec::new();
    for (contestant, model) in CONTESTANTS.iter().zip(&models) {
        pause(contestant).await;
        let measured = Measured::new(model);
        let labelled = Labelled::new(&measured, Lane::User, "Bench").task(Purpose::Quote);
        let result = learn::review(&labelled, &events, &[])
            .await
            .map_err(|error| error.to_string());
        report_line(contestant, &result);
        learning.push(Attempt {
            stats: measured.stats(),
            result,
        });
    }

    // The judge reads every provider's drafts for one piece of work together, in a fixed shuffled
    // order with nothing but a number on each.
    let judge_stats = Measured::new(&judge);
    let judge_model = Labelled::new(&judge_stats, Lane::User, "Bench judge").task(Purpose::Reply);
    let mut scored: Vec<Vec<Scored>> = Vec::new();
    for (number, (piece, attempts)) in runs.iter().enumerate() {
        scored.push(judge_piece(&judge_model, piece, attempts, number).await);
        println!("judged {} {}", piece.kind, number + 1);
    }
    let learn_scores = judge_learning(&judge_model, &events, &learning).await;
    let judge_totals = judge_stats.stats();

    let report = Report {
        date: Local::now().format("%Y-%m-%d").to_string(),
        runs: &runs,
        scored: &scored,
        learning: &learning,
        learn_scores: &learn_scores,
        events: &events,
        judge_totals,
    };
    std::fs::create_dir_all(&options.out)?;
    let path = options.out.join(format!("providers-{}.md", report.date));
    std::fs::write(&path, report.markdown())?;
    println!("wrote {}", path.display());
    Ok(())
}

async fn pause(contestant: &Contestant) {
    if contestant.provider == Provider::Glm {
        tokio::time::sleep(LOCAL_PAUSE).await;
    }
}

fn report_line<T>(contestant: &Contestant, result: &Result<T, String>) {
    match result {
        Ok(_) => println!("  {}: ok", contestant.label),
        Err(error) => println!("  {}: {}", contestant.label, clip(error, 140)),
    }
}

fn clip(text: &str, chars: usize) -> String {
    let flat = text.replace('\n', " ");
    if flat.chars().count() <= chars {
        flat
    } else {
        format!("{}...", flat.chars().take(chars).collect::<String>())
    }
}

fn as_versions(options: Vec<Suggestion>) -> Vec<Version> {
    options
        .into_iter()
        .map(|option| Version {
            format: option.kind,
            text: option.text,
            specifics: Vec::new(),
            media: Media::NONE,
        })
        .collect()
}

/// The best-ranked stories whose article could be read, as `(title, material)`.
async fn pick_stories(
    http: &reqwest::Client,
    store: &Store,
    count: usize,
) -> anyhow::Result<Vec<(String, String)>> {
    let mut stories = store.recent_stories(100).await?;
    stories.retain(rank::worth_attempting);
    stories.sort_by(|left, right| rank::score(right).total_cmp(&rank::score(left)));
    let mut picked = Vec::new();
    for story in stories {
        if picked.len() == count {
            break;
        }
        let items = store.story_items(story.id).await?;
        let gathered = material::gather(http, &items).await;
        // Articles only: an X post is replied to, not written about.
        if gathered.has_article && !gathered.from_x {
            picked.push((story.title, gathered.text));
        }
    }
    Ok(picked)
}

/// The last decisions on drafts that were posted, as the text that went out on X. Nothing the
/// user rejected, edited or explained is included, so all of it is already public.
async fn posted_events(store: &Store) -> anyhow::Result<Vec<DraftEvent>> {
    let events = store.recent_events(200).await?;
    let mut posted: Vec<DraftEvent> = events
        .into_iter()
        .filter(|event| event.kind == "posted")
        .map(|event| DraftEvent {
            original_text: event.final_text.unwrap_or(event.original_text),
            final_text: None,
            reason: None,
            ..event
        })
        .collect();
    let skip = posted.len().saturating_sub(LEARN_EVENTS);
    posted.drain(..skip);
    Ok(posted)
}

/// A fixed shuffle: the same order for the same piece of work every run, with nothing about the
/// provider in it.
fn shuffled(mut order: Vec<usize>, seed: usize) -> Vec<usize> {
    let mut state = (seed as u64).wrapping_mul(6_364_136_223_846_793_005) | 1;
    for end in (1..order.len()).rev() {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        let pick = usize::try_from(state >> 33).unwrap_or(0) % (end + 1);
        order.swap(end, pick);
    }
    order
}

async fn judge_piece(
    judge: &dyn ModelClient,
    piece: &Piece,
    attempts: &[Attempt<Vec<Version>>],
    number: usize,
) -> Vec<Scored> {
    let mut drafts: Vec<Scored> = Vec::new();
    for (contestant, attempt) in attempts.iter().enumerate() {
        for version in attempt.result.iter().flatten() {
            drafts.push(Scored {
                contestant,
                text: version.text.clone(),
                scores: None,
            });
        }
    }
    let order = shuffled((0..drafts.len()).collect(), number + 1);
    let versions: Vec<Version> = order
        .iter()
        .map(|&at| Version {
            format: piece.kind.to_owned(),
            text: drafts[at].text.clone(),
            specifics: Vec::new(),
            media: Media::NONE,
        })
        .collect();
    if versions.is_empty() {
        return drafts;
    }
    match review::review_with(
        judge,
        &piece.material,
        &versions,
        JUDGE_TOKENS,
        &Guidance::baseline(),
    )
    .await
    {
        Ok(reviews) => {
            for review in reviews {
                drafts[order[review.index]].scores = Some(review.scores);
            }
        }
        Err(error) => println!("  the judge failed on {}: {error}", piece.title),
    }
    drafts
}

#[derive(Deserialize)]
struct LearnJudged {
    #[serde(default)]
    proposals: Vec<LearnScore>,
}

#[derive(Deserialize)]
struct LearnScore {
    index: usize,
    score: u8,
}

/// Judge scores per proposal, for each provider's accepted learning changes.
async fn judge_learning(
    judge: &dyn ModelClient,
    events: &[DraftEvent],
    attempts: &[Attempt<Vec<RuleChange>>],
) -> Vec<Vec<Option<u8>>> {
    let mut proposals = Vec::new();
    for (contestant, attempt) in attempts.iter().enumerate() {
        for change in attempt.result.iter().flatten() {
            if let RuleChange::Add { text, events } = change {
                proposals.push((contestant, text.clone(), events.clone()));
            }
        }
    }
    let mut scores: Vec<Vec<Option<u8>>> = vec![Vec::new(); attempts.len()];
    if proposals.is_empty() {
        return scores;
    }
    let order = shuffled((0..proposals.len()).collect(), 99);
    let mut prompt = String::from("DECISIONS\n");
    for event in events {
        let _ = writeln!(
            prompt,
            "- event {}: {}",
            event.id,
            clip(&event.original_text, 240)
        );
    }
    prompt.push_str("\nPROPOSALS\n");
    for (number, &at) in order.iter().enumerate() {
        let (_, text, cited) = &proposals[at];
        let _ = writeln!(prompt, "- {number}: {text} (cites events {cited:?})");
    }
    let messages = [
        Message::System {
            content: LEARN_JUDGE.to_owned(),
        },
        Message::User { content: prompt },
    ];
    let judged: LearnJudged = match complete_json(judge, &messages, 1_500).await {
        Ok(judged) => judged,
        Err(error) => {
            println!("  the judge failed on the learning review: {error}");
            return scores;
        }
    };
    let mut by_proposal: HashMap<usize, u8> = HashMap::new();
    for judged in judged.proposals {
        if judged.index < order.len() && judged.score <= 10 {
            by_proposal.insert(order[judged.index], judged.score);
        }
    }
    for (at, (contestant, _, _)) in proposals.iter().enumerate() {
        scores[*contestant].push(by_proposal.get(&at).copied());
    }
    scores
}

struct Report<'a> {
    date: String,
    runs: &'a [(Piece, Vec<Attempt<Vec<Version>>>)],
    scored: &'a [Vec<Scored>],
    learning: &'a [Attempt<Vec<RuleChange>>],
    learn_scores: &'a [Vec<Option<u8>>],
    events: &'a [DraftEvent],
    judge_totals: Stats,
}

fn mean(values: impl IntoIterator<Item = f64>) -> Option<f64> {
    let (sum, count) = values
        .into_iter()
        .fold((0.0, 0_u32), |(sum, count), value| (sum + value, count + 1));
    (count > 0).then(|| sum / f64::from(count))
}

fn median(mut values: Vec<u64>) -> Option<u64> {
    values.sort_unstable();
    values.get(values.len() / 2).copied()
}

fn secs(millis: u64) -> String {
    #[allow(clippy::cast_precision_loss, reason = "a report's seconds, not exact")]
    let seconds = millis as f64 / 1000.0;
    format!("{seconds:.1} s")
}

fn show(value: Option<f64>) -> String {
    value.map_or_else(|| "-".to_owned(), |value| format!("{value:.1}"))
}

impl Report<'_> {
    fn pieces(&self, kind: &str) -> impl Iterator<Item = usize> + '_ {
        let kind = kind.to_owned();
        self.runs
            .iter()
            .enumerate()
            .filter(move |(_, (piece, _))| piece.kind == kind)
            .map(|(number, _)| number)
    }

    /// Scored drafts of one contestant for one kind of work.
    fn drafts(&self, kind: &str, contestant: usize) -> Vec<&Scored> {
        self.pieces(kind)
            .flat_map(|number| &self.scored[number])
            .filter(|draft| draft.contestant == contestant)
            .collect()
    }

    fn markdown(&self) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "# Provider comparison, {}\n", self.date);
        out.push_str(
            "Can Gemini replace the local GLM, and how should they be combined? Every provider got \
             the same stored posts and stories, the same prompts and the same token limits. \
             Gemini 3.5 Flash judged everything with the existing reviewer prompt, blind: drafts \
             from all providers for one post or story were shuffled together under numbers, with \
             nothing saying who wrote them. Cost is nil on every row (local, or free tier).\n\n",
        );
        self.method(&mut out);
        self.speed_table(&mut out);
        self.quality_table(&mut out, "reply", "Reply suggestions");
        self.quality_table(&mut out, "draft", "Post drafts");
        self.learning_table(&mut out);
        self.samples(&mut out);
        out
    }

    fn method(&self, out: &mut String) {
        let replies = self.pieces("reply").count();
        let drafts = self.pieces("draft").count();
        let _ = writeln!(
            out,
            "## What was run\n\n\
             - {replies} reply tasks on stored posts by watched accounts. The reply prompt, with no \
             web search and no thread read, so no X read and no browser was involved. Each returns \
             the writer's raw options, before the engine's own checks.\n\
             - {drafts} post drafts from the best-ranked stories with a readable article. The writer \
             prompt without the profile or anything the user taught it, because that stays on the \
             local model (see the privacy rule). The local model got the same profile-free prompt.\n\
             - 1 learning review over the last {} decisions on drafts that were posted. Only those, \
             as the text that went out: rejections, edits and reasons never leave the machine, so \
             this is a smaller input than the real review.\n\
             - Scores are the reviewer's 0-10 dimensions. *Weighted* is the engine's own formula \
             without its gates; *keep* is the share the engine would keep (gates passed and at \
             least {KEEP_SCORE}).\n\
             - Latency is the time from sending a request to the end of the answer, summed over a \
             task's calls; waits for a provider's own limit are left out. The local model ran \
             ungated, with a pause between runs. Tokens are what each provider reported, \
             including reasoning.\n\
             - The judge's own usage: {} calls, {} tokens in, {} out.\n",
            self.events.len(),
            self.judge_totals.calls,
            self.judge_totals.tokens_in,
            self.judge_totals.tokens_out,
        );
    }

    fn speed_table(&self, out: &mut String) {
        out.push_str("## Speed, tokens and reliability\n\n");
        out.push_str("| Provider | Tasks that worked | Reply, median | Draft, median | Learning review | Tokens in / out per task | Cost |\n|---|---|---|---|---|---|---|\n");
        for (contestant, who) in CONTESTANTS.iter().enumerate() {
            let attempts = self.attempts_of(contestant);
            let worked = attempts.iter().filter(|attempt| attempt.0).count();
            let of_kind = |kind: &str| {
                self.pieces(kind)
                    .filter_map(|number| {
                        let attempt = &self.runs[number].1[contestant];
                        attempt.result.is_ok().then_some(attempt.stats.millis)
                    })
                    .collect::<Vec<_>>()
            };
            let learn = &self.learning[contestant];
            let tokens: Vec<(u64, u64)> = attempts
                .iter()
                .filter(|attempt| attempt.0)
                .map(|attempt| (attempt.1.tokens_in, attempt.1.tokens_out))
                .collect();
            let count = u64::try_from(tokens.len()).unwrap_or(1).max(1);
            let _ = writeln!(
                out,
                "| {} | {worked} of {} | {} | {} | {} | {} / {} | free |",
                who.label,
                attempts.len(),
                median(of_kind("reply")).map_or_else(|| "-".to_owned(), secs),
                median(of_kind("draft")).map_or_else(|| "-".to_owned(), secs),
                if learn.result.is_ok() {
                    secs(learn.stats.millis)
                } else {
                    "failed".to_owned()
                },
                tokens.iter().map(|t| t.0).sum::<u64>() / count,
                tokens.iter().map(|t| t.1).sum::<u64>() / count,
            );
        }
        out.push('\n');
        for (contestant, who) in CONTESTANTS.iter().enumerate() {
            for (number, (piece, attempts)) in self.runs.iter().enumerate() {
                if let Err(error) = &attempts[contestant].result {
                    let _ = writeln!(
                        out,
                        "- {} failed {} {}: {}",
                        who.label,
                        piece.kind,
                        number + 1,
                        clip(error, 200)
                    );
                }
            }
            if let Err(error) = &self.learning[contestant].result {
                let _ = writeln!(
                    out,
                    "- {} failed the learning review: {}",
                    who.label,
                    clip(error, 200)
                );
            }
        }
        out.push('\n');
    }

    /// `(worked, stats)` for each piece of work a contestant did, learning last.
    fn attempts_of(&self, contestant: usize) -> Vec<(bool, &Stats)> {
        let mut all: Vec<(bool, &Stats)> = self
            .runs
            .iter()
            .map(|(_, attempts)| {
                let attempt = &attempts[contestant];
                (attempt.result.is_ok(), &attempt.stats)
            })
            .collect();
        let learn = &self.learning[contestant];
        all.push((learn.result.is_ok(), &learn.stats));
        all
    }

    fn quality_table(&self, out: &mut String, kind: &str, title: &str) {
        let _ = writeln!(out, "## {title}\n");
        out.push_str("| Provider | Options | Weighted | Hook | Voice | Specificity | Grounding | Keep |\n|---|---|---|---|---|---|---|---|\n");
        for (contestant, who) in CONTESTANTS.iter().enumerate() {
            let drafts = self.drafts(kind, contestant);
            let scored: Vec<Scores> = drafts.iter().filter_map(|draft| draft.scores).collect();
            let standalone = kind == "draft";
            let kept = scored
                .iter()
                .filter(|scores| scores.total(standalone).is_some_and(|t| t >= KEEP_SCORE))
                .count();
            let dimension =
                |pick: fn(&Scores) -> u8| mean(scored.iter().map(|scores| f64::from(pick(scores))));
            let _ = writeln!(
                out,
                "| {} | {} | {} | {} | {} | {} | {} | {} |",
                who.label,
                drafts.len(),
                show(mean(scored.iter().map(|scores| scores.weighted()))),
                show(dimension(|s| s.hook)),
                show(dimension(|s| s.voice)),
                show(dimension(|s| s.specificity)),
                show(dimension(|s| s.grounding)),
                if scored.is_empty() {
                    "-".to_owned()
                } else {
                    format!("{kept} of {}", scored.len())
                },
            );
        }
        out.push('\n');
    }

    fn learning_table(&self, out: &mut String) {
        out.push_str("## Learning review\n\n");
        out.push_str(
            "| Provider | Rules the code accepted | Judge's score of them |\n|---|---|---|\n",
        );
        for (contestant, who) in CONTESTANTS.iter().enumerate() {
            let attempt = &self.learning[contestant];
            let (accepted, scores) = match &attempt.result {
                Ok(changes) => (
                    changes.len().to_string(),
                    show(mean(
                        self.learn_scores[contestant]
                            .iter()
                            .flatten()
                            .map(|score| f64::from(*score)),
                    )),
                ),
                Err(_) => ("failed".to_owned(), "-".to_owned()),
            };
            let _ = writeln!(out, "| {} | {accepted} | {scores} |", who.label);
        }
        out.push('\n');
        for (contestant, who) in CONTESTANTS.iter().enumerate() {
            if let Ok(changes) = &self.learning[contestant].result {
                for change in changes {
                    if let RuleChange::Add { text, events } = change {
                        let _ = writeln!(
                            out,
                            "- {}: \"{}\" (cites {} decisions)",
                            who.label,
                            text,
                            events.len()
                        );
                    }
                }
            }
        }
        out.push('\n');
    }

    /// Every provider's options for each piece, best first, so the numbers can be checked by eye.
    fn samples(&self, out: &mut String) {
        out.push_str("## What they wrote\n\nAll of it is public material: posts and stories that were already on X or the web.\n\n");
        for (number, (piece, _)) in self.runs.iter().enumerate() {
            let _ = writeln!(out, "### {} {}: {}\n", piece.kind, number + 1, piece.title);
            for (contestant, who) in CONTESTANTS.iter().enumerate() {
                let mut drafts: Vec<&Scored> = self.scored[number]
                    .iter()
                    .filter(|draft| draft.contestant == contestant)
                    .collect();
                drafts.sort_by(|a, b| {
                    let weight = |draft: &Scored| draft.scores.map_or(-1.0, Scores::weighted);
                    weight(b).total_cmp(&weight(a))
                });
                let _ = writeln!(out, "**{}**\n", who.label);
                if drafts.is_empty() {
                    out.push_str("- nothing usable\n");
                }
                for draft in drafts.iter().take(2) {
                    let note = draft.scores.map_or_else(
                        || "unscored".to_owned(),
                        |scores| {
                            format!("{:.1}, grounding {}", scores.weighted(), scores.grounding)
                        },
                    );
                    let _ = writeln!(out, "- ({note}) {}", clip(&draft.text, SAMPLE_CHARS));
                }
                out.push('\n');
            }
        }
    }
}
