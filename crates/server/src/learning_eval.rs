//! The offline test as a task, and what the Learned page shows of the learner: his voice
//! profile, the house rules his data supports and how the last test went.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context;
use asterick_core::engine::eval::{self, EvalError, Judge, Setup};
use asterick_core::engine::profile;
use asterick_core::model::{
    ChatRequest, ChatStream, Labelled, Lane, ModelClient, ModelError, OpenAiClient, Purpose,
};
use asterick_core::providers::{Only, Router, Setup as RouterSetup};
use asterick_core::skills::{SkillLibrary, SkillRoot};
use asterick_core::store::{
    EvalRunRow, NewTask, OwnHandle, Pool, Rule, Store, StoreError, TaskFilter, Voice,
};
use asterick_core::tasks::{Done, Handler, Spec, TaskCtx, TaskError};
use async_trait::async_trait;
use serde::Serialize;

use crate::config::Config;

pub const KIND: &str = "learning.eval";
/// Each model is a free provider first, called directly, and Claude through Relay second: Claude
/// shares the user's plan, so it answers only when the free one fails (the user's rule,
/// 2026-12-12). Never GLM. The two judges come from different families; every pair goes to both
/// and a win needs them to agree.
const JUDGES: [[&str; 2]; 2] = [
    ["gemini:gemini-3.5-flash", "relay:claude:haiku"],
    [
        "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
        "relay:claude:haiku",
    ],
];
/// Writes the voice profile's lines.
const VOICE_WRITER: [&str; 3] = [
    "gemini:gemini-3.5-flash",
    "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
    "relay:claude:sonnet",
];
/// Scores drafts in the reviewer check.
const REVIEWER: [&str; 2] = ["gemini:gemini-3.5-flash-lite", "relay:claude:haiku"];

/// Route steps tried in order: the first that answers. Each is asked on its own, with no other
/// fallback, so the answer never comes from the writer's own model.
pub struct FirstOf(Vec<Only>);

impl FirstOf {
    /// Each step in turn, written as in `[routing]`. A step whose model is on no route is left out.
    #[must_use]
    pub fn of(router: &Arc<Router>, steps: &[&str]) -> Self {
        Self(
            steps
                .iter()
                .filter_map(|step| {
                    let only = router.pinned(step);
                    if only.is_none() {
                        tracing::warn!(step, "not a model on any route; left out");
                    }
                    only
                })
                .collect(),
        )
    }
}

#[async_trait]
impl ModelClient for FirstOf {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let mut last = ModelError::Unavailable("no model to ask".to_owned());
        for model in &self.0 {
            let again = ChatRequest {
                messages: request.messages,
                tools: request.tools,
                ..request
            };
            match model.chat(again).await {
                Ok(stream) => return Ok(stream),
                Err(error) => last = error,
            }
        }
        Err(last)
    }
}

/// The model that writes the voice profile's lines: a free cloud model, then Sonnet through
/// Relay. It reads public posts only, so it is `Study` work.
#[must_use]
pub fn voice_writer(router: &Arc<Router>, lane: Lane) -> Box<dyn ModelClient> {
    let model = FirstOf::of(router, &VOICE_WRITER);
    Box::new(OwnedLabelled::new(model, lane, "Writing his voice profile"))
}

/// A [`Labelled`] that owns its model.
struct OwnedLabelled {
    inner: FirstOf,
    lane: Lane,
    label: &'static str,
}

impl OwnedLabelled {
    fn new(inner: FirstOf, lane: Lane, label: &'static str) -> Self {
        Self { inner, lane, label }
    }
}

#[async_trait]
impl ModelClient for OwnedLabelled {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        Labelled::new(&self.inner, self.lane, self.label)
            .task(Purpose::Study)
            .chat(request)
            .await
    }
}

/// Queues the offline test. A second ask while one waits or runs is the same task.
#[must_use]
pub fn task(lane: Lane) -> NewTask {
    NewTask::new(KIND, "Testing the new voice profile", lane, Pool::of(lane)).deduped_on(KIND)
}

pub struct EvalTask {
    pub store: Store,
    pub router: Arc<Router>,
    pub skills: Arc<SkillLibrary>,
    pub handle: OwnHandle,
}

/// The judges: cloud models that read public posts only, so `Study` work, never the local model
/// that wrote.
fn judges(router: &Arc<Router>, lane: Lane) -> Vec<Judge<'static>> {
    JUDGES
        .iter()
        .map(|targets| Judge {
            name: targets[0].to_owned(),
            model: Box::new(OwnedLabelled {
                inner: FirstOf::of(router, targets),
                lane,
                label: "Offline test judge",
            }),
        })
        .collect()
}

impl EvalTask {
    /// Runs the offline test once. Both arms are written by the local model, so the profile and
    /// what he taught stay home.
    async fn test(
        &self,
        lane: Lane,
        progress: &(dyn Fn(String) + Sync),
    ) -> Result<eval::Outcome, EvalError> {
        let judges = judges(&self.router, lane);
        let reviewer = OwnedLabelled {
            inner: FirstOf::of(&self.router, &REVIEWER),
            lane,
            label: "Offline test reviewer",
        };
        println!(
            "judges: {}",
            judges
                .iter()
                .map(|judge| judge.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );
        let setup = Setup {
            store: &self.store,
            skills: &self.skills,
            handle: &self.handle,
            generator: &*self.router,
            lane,
            generator_name: "reply and quote routes".to_owned(),
            reviewer: &reviewer,
            judges: &judges,
        };
        eval::run(&setup, progress).await
    }
}

#[async_trait]
impl Handler for EvalTask {
    fn spec(&self) -> Spec {
        Spec {
            kind: KIND,
            requeue: true,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let (store, id) = (self.store.clone(), ctx.task().id);
        let progress = move |line: String| {
            let store = store.clone();
            tokio::spawn(async move {
                if let Err(error) = store.set_task_progress(id, line).await {
                    tracing::debug!(%error, "could not record the test's progress");
                }
            });
        };
        let outcome = self
            .test(ctx.task().lane, &progress)
            .await
            .map_err(|error| match error {
                EvalError::Store(error) => TaskError::from(error),
                other => TaskError::Fatal(other.to_string()),
            })?;
        Done::of(&serde_json::json!({
            "run": outcome.run,
            "verdict": outcome.verdict,
            "wins_a": outcome.wins_a,
            "wins_b": outcome.wins_b,
            "reasons": outcome.reasons,
        }))
    }
}

/// What the Learned page shows of the learner.
#[derive(Debug, Serialize)]
pub struct Learner {
    /// His hand-written posts measured, and how many have settled.
    pub posts: usize,
    pub settled: usize,
    pub live: Option<Voice>,
    pub candidate: Option<Voice>,
    pub house: Vec<Rule>,
    /// The newest run with a verdict, without its per-case results.
    pub last_run: Option<EvalRunRow>,
    pub running: bool,
    /// A candidate waits for its first test.
    pub waiting: bool,
}

pub async fn learner(store: &Store) -> Result<Learner, StoreError> {
    let (posts, settled) = store.own_counts().await?;
    let mut last_run = store.last_decided_run().await?;
    if let Some(run) = &mut last_run
        && let Some(serde_json::Value::Object(results)) = &mut run.results
    {
        results.remove("cases");
    }
    let running = !store
        .tasks(TaskFilter {
            kind: Some(KIND.to_owned()),
            state: Some("active".to_owned()),
            ..TaskFilter::default()
        })
        .await?
        .is_empty();
    Ok(Learner {
        posts,
        settled,
        live: store.live_voice().await?,
        candidate: store.candidate_voice().await?,
        house: store.house_rules().await?,
        last_run,
        running,
        waiting: store.eval_waiting().await?,
    })
}

/// Pause before each local generation: the GPU gate is not in this path, so the cooling it
/// would give is given here, a little shorter than its own.
const LOCAL_PAUSE: std::time::Duration = std::time::Duration::from_secs(4);

/// The local model, paced.
struct Paced(Arc<OpenAiClient>);

#[async_trait]
impl ModelClient for Paced {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        tokio::time::sleep(LOCAL_PAUSE).await;
        self.0.chat(request).await
    }
}

/// `--config` and `--db` of `asterick eval`.
struct Options {
    config: PathBuf,
    db: PathBuf,
    /// Write a new voice profile now, whatever the weekly limit says.
    new_voice: bool,
}

fn options(args: &[OsString]) -> anyhow::Result<Options> {
    let (mut config, mut db, mut new_voice) = (PathBuf::from("asterick.toml"), None, false);
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        if flag == "--new-voice" {
            new_voice = true;
            continue;
        }
        let value = args.next().context("each option needs a value")?;
        match flag.to_string_lossy().as_ref() {
            "--config" => config = value.into(),
            "--db" => db = Some(PathBuf::from(value)),
            other => anyhow::bail!("unknown option {other}"),
        }
    }
    let db =
        db.context("--db <copy of the database> is required: the test never uses the live one")?;
    Ok(Options {
        config,
        db,
        new_voice,
    })
}

/// The test's own stack: a copy of the database, the local model paced, and the router over
/// the routes in `asterick.toml`.
fn connect(config: &Config, db: &Path) -> anyhow::Result<EvalTask> {
    let store = Store::open(db).with_context(|| format!("opening {}", db.display()))?;
    let http = reqwest::Client::builder()
        .user_agent(concat!("asterick-eval/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()?;
    let keys = config.provider_keys();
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
    let router = Arc::new(Router::new(RouterSetup {
        http,
        store: store.clone(),
        local: Arc::new(Paced(Arc::new(local))),
        local_name: config.model.name.clone(),
        config: &config.providers,
        routes: config
            .routing
            .resolve_with(config.providers.privacy)
            .context("[routing]")?,
        keys,
    }));
    let skills = Arc::new(SkillLibrary::open(vec![SkillRoot {
        dir: config.skills.dir.clone(),
        ability: "core",
        flat_only: false,
    }]));
    Ok(EvalTask {
        store,
        router,
        skills,
        handle: OwnHandle::from(config.x.handle.as_str()),
    })
}

/// `asterick eval --db <copy of the database>`: measures his posts, builds the candidate voice
/// profile if none waits, and runs the offline test once. Like the benchmark, it never touches
/// the live database.
pub async fn cli(args: &[OsString]) -> anyhow::Result<()> {
    let options = options(args)?;
    let config = Config::load(&options.config)?;
    let task = connect(&config, &options.db)?;

    let writer = voice_writer(&task.router, Lane::User);
    let never = task.store.never_mention().await?;
    let prepared = profile::prepare(
        &*writer,
        &task.store,
        &task.handle,
        &never,
        options.new_voice,
    )
    .await?;
    println!("measured {} of his posts; {prepared:?}", prepared.posts);
    if let Some(voice) = task.store.candidate_voice().await? {
        println!("candidate voice profile {}:\n{}\n", voice.id, voice.text);
    }
    let outcome = task.test(Lane::User, &|line| println!("  {line}")).await?;
    println!("\nrun {}: {}", outcome.run, outcome.verdict.to_uppercase());
    println!(
        "wins A (live) {}  wins B (candidate) {}  ties {}  p = {:.3}",
        outcome.wins_a, outcome.wins_b, outcome.ties, outcome.p_value
    );
    for reason in &outcome.reasons {
        println!("  {reason}");
    }
    Ok(())
}
