//! Reply suggestions for someone else's post. The user picks one and sends it from X's own
//! compose window; nothing here posts.

use std::sync::LazyLock;

use chrono::TimeDelta;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::checks::{self, Style};
use super::dedupe::{Corpus, Lines};
use super::guidance::Guidance;
use super::his_voice;
use super::seen;
use super::verify::{self, Verdict};
use super::voice;
use super::write::{WriteError, complete_json};
use crate::bridge::{BridgeClient, BridgeError, XRead};
use crate::model::{Judging, Labelled, Lane, Message, ModelClient, Purpose};
use crate::privacy;
use crate::providers::guard;
use crate::skills::SkillLibrary;
use crate::store::{ReadPurpose, Store, StoreError};
use crate::trace::{self, Kind, Line, State};
use crate::xlab::{Post, Timeline};

const REPLY: &str = include_str!("../../prompts/reply.md");
/// What X's published ranking code weighs, shown only under a post about growth on X.
const RANKING: &str = include_str!("../../prompts/x_ranking_notes.md");
static GROWTH: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(algorithm|algo|for you|impressions|bookmarks?|shadow ?ban|reach on x|grow(ing|th)? on (x|twitter)|x growth|reply guy|engagement farming|creator (rewards|payouts?))\b",
    )
    .ok()
});

/// Whether a post is about growth on X, the one kind the ranking notes are shown under.
#[must_use]
pub fn about_growth(post: &str) -> bool {
    GROWTH.as_ref().is_some_and(|growth| growth.is_match(post))
}
/// The skill the reply writer follows.
const REPLY_SKILL: &str = "reply-on-big-accounts";
const REPLY_TOKENS: u32 = 700;
const EXISTING_REPLIES: usize = 8;
const SEARCH_RESULTS: usize = 4;
/// Recent replies whose openers the writer must not repeat.
const OPENERS: usize = 20;
/// Posts with fewer replies than this have no thread worth a tab read.
const THREAD_READ_FROM: u64 = 5;
const INTENT_URL: &str = "https://x.com/intent/post";
/// Stored posts a suggestion is compared with for copied wording.
const COPY_WINDOW: TimeDelta = TimeDelta::days(30);

#[derive(Debug, Clone, Deserialize)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
    /// The search engine that answered (Comma tries `DuckDuckGo`, then Bing, then Brave).
    #[serde(default)]
    pub engine: String,
}

#[derive(Debug, Serialize)]
pub struct Suggestions {
    pub post: PostPreview,
    pub replies: Vec<Suggestion>,
    pub rejected: Vec<RejectedReply>,
    /// What the writer could not see: "has an image I can't see", "quotes a post I couldn't read".
    /// The options are then reactions and questions only.
    pub notes: Vec<String>,
    /// Whether the judge called the post itself one to stay away from; `None` when it did not
    /// say or was not asked.
    pub post_sensitive: Option<bool>,
    /// The writer step that wrote the options, when the work was recorded.
    #[serde(skip)]
    pub step: Option<i64>,
    /// The judge's step, when the work was recorded.
    #[serde(skip)]
    pub judge_step: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct PostPreview {
    pub id: String,
    pub handle: String,
    pub text: String,
    pub views: Option<u64>,
    pub replies: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Suggestion {
    pub kind: String,
    pub text: String,
    /// X's reply composer, prefilled; filled in after the checks pass.
    #[serde(default)]
    pub intent_url: String,
    /// What the judge made of it.
    #[serde(default)]
    pub verdict: Verdict,
}

#[derive(Debug, Serialize)]
pub struct RejectedReply {
    pub text: String,
    pub reason: String,
    /// Which check dropped it, for the round's chip: `copied`, `house rules` or `fact check`.
    pub check: &'static str,
}

#[derive(Deserialize)]
struct Reply {
    replies: Vec<Suggestion>,
}

#[derive(Debug, thiserror::Error)]
pub enum ReplyError {
    #[error("not an X post link: {0}")]
    NotAPost(String),
    #[error(transparent)]
    Bridge(#[from] BridgeError),
    #[error("the post was not found on the page; it may be deleted or private")]
    PostMissing,
    #[error(transparent)]
    Write(#[from] WriteError),
    /// The options were written, and no model that may judge them answered.
    #[error("the judge could not run: {0}")]
    Judge(#[source] WriteError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("cannot build the reply link: {0}")]
    Url(#[from] url::ParseError),
}

/// Runs a web search in the user's browser through the extension.
pub async fn web_search(
    bridge: &BridgeClient,
    query: &str,
) -> Result<Vec<SearchResult>, BridgeError> {
    bridge.call("web_search", json!({ "query": query })).await
}

/// Reply options for a pasted link. Nothing is stored: the caller keeps the options it keeps.
pub async fn suggest(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    bridge: &BridgeClient,
    store: &Store,
    skills: &SkillLibrary,
    post_url: &str,
) -> Result<Suggestions, ReplyError> {
    let id = status_id(post_url).ok_or_else(|| ReplyError::NotAPost(post_url.to_owned()))?;
    let page = read_thread(bridge, post_url).await?;
    let post = page
        .posts
        .iter()
        .find(|post| post.id == id)
        .ok_or(ReplyError::PostMissing)?;
    let others = thread_replies(&page, id);
    let gathered = gather(model, http, bridge, store, post.clone(), others).await;
    write_and_judge(model, store, skills, &gathered, "").await
}

/// Replies for a post found by the reply loop. The thread is read only when the post has enough
/// replies for there to be something to avoid repeating. Nothing is stored here: the caller saves
/// the options it keeps together with the end of its task.
pub async fn suggest_for_candidate(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    bridge: &BridgeClient,
    store: &Store,
    skills: &SkillLibrary,
    post_id: &str,
) -> Result<Suggestions, ReplyError> {
    let gathered = gather_candidate(model, http, bridge, store, post_id).await?;
    write_and_judge(model, store, skills, &gathered, "").await
}

/// What the writer is shown about a post, read once and reused by every round: the post, the
/// replies under it, what a search found and what its pictures and quote add.
pub struct Gathered {
    pub post: Post,
    pub others: Vec<(String, String)>,
    pub context: Vec<SearchResult>,
    pub seen: seen::Seen,
}

impl Gathered {
    /// Everything the writer is shown, which the judge checks the options against.
    #[must_use]
    pub fn source(&self) -> String {
        user_prompt(
            &self.post.handle,
            &self.post.text,
            &self.seen.text,
            &self.others,
            &self.context,
        )
    }
}

/// Searches for what the post names and puts its pictures and quote into words.
pub async fn gather(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    bridge: &BridgeClient,
    store: &Store,
    post: Post,
    others: Vec<(String, String)>,
) -> Gathered {
    // Context is a bonus: a failed search still leaves the post itself to reply to.
    let context = search(bridge, &post).await;
    let seen = seen::look(model, http, store, &post).await;
    Gathered {
        post,
        others,
        context,
        seen,
    }
}

/// [`gather`] for a post the reply loop found. The thread is read only when the post has enough
/// replies for there to be something to avoid repeating.
///
/// # Errors
/// The post is gone, or the thread could not be read.
pub async fn gather_candidate(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    bridge: &BridgeClient,
    store: &Store,
    post_id: &str,
) -> Result<Gathered, ReplyError> {
    let post = store
        .candidate_post(post_id.to_owned())
        .await?
        .ok_or(ReplyError::PostMissing)?;
    let others = if post
        .replies
        .is_some_and(|replies| replies >= THREAD_READ_FROM)
    {
        let url = format!("https://x.com/{}/status/{post_id}", post.handle);
        let page = read_thread(bridge, &url).await?;
        thread_replies(&page, post_id)
    } else {
        Vec::new()
    };
    Ok(gather(model, http, bridge, store, post, others).await)
}

/// Reads a post's page, as one read step.
async fn read_thread(bridge: &BridgeClient, url: &str) -> Result<Timeline, BridgeError> {
    let step = trace::begin(Kind::Read).await;
    match bridge
        .read_timeline(XRead::by_user(ReadPurpose::ReplyThread), url, 1, false)
        .await
    {
        Ok(page) => {
            let replies = page.posts.len().saturating_sub(1);
            let summary = if replies == 1 {
                "The thread: 1 reply".to_owned()
            } else {
                format!("The thread: {replies} replies")
            };
            step.end(State::Ok, summary, None, vec![]).await;
            Ok(page)
        }
        Err(error) => {
            let why = if error.is_wall() {
                "X is showing its login page".to_owned()
            } else {
                error.to_string()
            };
            step.end(
                State::Failed,
                format!("Could not read the thread: {why}"),
                None,
                vec![],
            )
            .await;
            Err(error)
        }
    }
}

/// `(handle, text)` of the replies already under the post.
fn thread_replies(page: &Timeline, id: &str) -> Vec<(String, String)> {
    page.posts
        .iter()
        .filter(|other| other.id != id && !other.text.is_empty())
        .take(EXISTING_REPLIES)
        .map(|other| (other.handle.clone(), other.text.clone()))
        .collect()
}

/// What the writer was shown and the options it wrote, before any check.
pub struct Written {
    pub prompt: String,
    pub options: Vec<Suggestion>,
    /// The style defaults in force for a reply, for the check that follows.
    pub style: Style,
}

/// The post, the replies already under it and what a search found: what the writer is asked
/// about. `extra` is what the post shows beyond its text.
#[must_use]
pub fn user_prompt(
    handle: &str,
    text: &str,
    extra: &str,
    others: &[(String, String)],
    context: &[SearchResult],
) -> String {
    // Everything here is someone else's public text. A path, address or link someone pasted in it
    // (a dev's "/Users/..." under a code post) would make every cloud step refuse the whole reply
    // as a local path, so it is scrubbed like the search results are, not refused.
    let (text, extra) = (privacy::scrub(text), privacy::scrub(extra));
    let mut prompt = format!("POST by @{handle}\n{text}{extra}\n\nEXISTING REPLIES\n");
    for (other, text) in others {
        prompt.push_str(&["- @", other, ": ", &privacy::scrub(text), "\n"].concat());
    }
    prompt.push_str("\nCONTEXT FROM WEB SEARCH\n");
    for result in context.iter().take(SEARCH_RESULTS) {
        prompt.push_str(&["- ", &result.title, ": ", &result.snippet, "\n"].concat());
    }
    if about_growth(&text) {
        prompt.push('\n');
        prompt.push_str(RANKING);
    }
    prompt
}

/// What he has taught the reply writer: the lessons and the rules that hold for replies on this
/// topic. It comes from his own decisions, so it leaves the machine only while learning may.
pub async fn learned_block(store: &Store, topic: &str) -> Result<String, StoreError> {
    let learned = store.learned_prompt("reply", topic).await?;
    Ok(if learned.text.is_empty() {
        String::new()
    } else {
        format!(
            "\n\n## What he has taught you\n{}",
            guard::learned(&learned.text)
        )
    })
}

/// The reply writer's instructions under `guidance`.
#[must_use]
pub fn system_prompt(skills: &SkillLibrary, guidance: &Guidance, learned: &str) -> String {
    [
        &guidance.fill(REPLY),
        &skills.playbooks(&[REPLY_SKILL]),
        learned,
    ]
    .concat()
}

/// Asks the writer for options, under the instructions and about the post it is given.
pub async fn ask(
    model: &dyn ModelClient,
    system: String,
    prompt: &str,
) -> Result<Vec<Suggestion>, WriteError> {
    let messages = [
        Message::System { content: system },
        Message::User {
            content: prompt.to_owned(),
        },
    ];
    let reply: Reply = complete_json(model, &messages, REPLY_TOKENS).await?;
    Ok(reply.replies)
}

/// Asks the writer for reply options to `post`. Nothing is checked here: the caller decides what
/// to keep. `context` is web search results, `seen` what the post's pictures and quote add.
/// `feedback` says why the last round's options were turned down; `openers` are how recent
/// replies began, which these must not repeat.
#[allow(
    clippy::too_many_arguments,
    reason = "the post, what was read about it and the round's feedback"
)]
pub async fn write_options(
    model: &dyn ModelClient,
    store: &Store,
    skills: &SkillLibrary,
    post: &Post,
    others: &[(String, String)],
    context: &[SearchResult],
    seen: &seen::Seen,
    (feedback, openers): (&str, &[String]),
) -> Result<Written, ReplyError> {
    let mut prompt = user_prompt(&post.handle, &post.text, &seen.text, others, context);
    if !feedback.is_empty() {
        prompt.push_str("\nYOUR LAST OPTIONS WERE TURNED DOWN\n");
        prompt.push_str(feedback);
        prompt.push_str("\nWrite different shapes, not rewordings of these.\n");
    }
    let topic = voice::topic_of(&post.text);
    let guidance = Guidance::load(store, "reply", topic, &[])
        .await?
        .with_voice_lines(store, &post.text)
        .await?
        .with_his_replies(store)
        .await?
        .with_moves(store, crate::engine::moves::For::Reply, &post.text, &post.id)
        .await?;
    let learned = learned_block(store, topic).await?;
    let openers = if openers.is_empty() {
        "(none)".to_owned()
    } else {
        openers
            .iter()
            .map(|opener| format!("\"{opener}\""))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let system = system_prompt(skills, &guidance, &learned).replace("{{OPENERS}}", &openers);
    let options = ask(model, system, &prompt).await?;
    Ok(Written {
        prompt,
        options,
        style: guidance.style,
    })
}

/// One round: the writer's options for what was gathered, the checks code makes, then the
/// judge (claims, fit, noise and the post itself) on the `check` route and never on the model
/// that wrote them. `feedback` is why the last round's options were turned down.
///
/// # Errors
/// The writer or the judge could not run, or the database failed.
pub async fn write_and_judge(
    model: &dyn ModelClient,
    store: &Store,
    skills: &SkillLibrary,
    gathered: &Gathered,
    feedback: &str,
) -> Result<Suggestions, ReplyError> {
    let post = &gathered.post;
    let openers: Vec<String> = store
        .autopilot_recent_reply_texts(OPENERS)
        .await?
        .iter()
        .map(|text| crate::autopilot::opener(text))
        .filter(|opener| !opener.is_empty())
        .collect();
    let step = trace::begin(Kind::Writer).await;
    let writer_step = step.id();
    let written = write_options(
        model,
        store,
        skills,
        post,
        &gathered.others,
        &gathered.context,
        &gathered.seen,
        (feedback, &openers),
    )
    .await;
    let written = match written {
        Ok(written) => written,
        Err(error) => {
            step_failed(step, format!("The writer could not run: {error}")).await;
            return Err(error);
        }
    };
    let (options, style) = (written.options, written.style);
    let wrote = options.len();
    let (passing, mut rejected) = code_checks(store, post, options, &style).await?;
    end_writer(step, wrote, &passing, &rejected).await;

    let (replies, post_sensitive, judge_step) = if passing.is_empty() {
        (Vec::new(), None, None)
    } else {
        judge_options(model, store, gathered, writer_step, passing, &mut rejected).await?
    };
    Ok(Suggestions {
        post: PostPreview {
            id: post.id.clone(),
            handle: post.handle.clone(),
            text: post.text.clone(),
            views: post.views,
            replies: post.replies,
        },
        replies,
        rejected,
        notes: gathered.seen.notes.clone(),
        post_sensitive,
        step: writer_step,
        judge_step,
    })
}

/// The judge's step: the options that passed code, judged on the `check` route by a model other
/// than the writer's and at least as strong as it (Opus when Sonnet wrote). When no such model
/// answers this fails with [`ReplyError::Judge`]; a weaker model is never asked instead. Returns
/// the options it kept, what it said of the post, and its step.
async fn judge_options(
    model: &dyn ModelClient,
    store: &Store,
    gathered: &Gathered,
    writer_step: Option<i64>,
    passing: Vec<Suggestion>,
    rejected: &mut Vec<RejectedReply>,
) -> Result<(Vec<Suggestion>, Option<bool>, Option<i64>), ReplyError> {
    let mut replies = Vec::new();
    let source = gathered.source();
    let step = trace::begin(Kind::Reader).await;
    let judge_step = step.id();
    let avoid = match writer_step {
        Some(id) => store.model_on_step(id).await?,
        None => None,
    };
    let checker = Labelled::new(model, Lane::Background, "Judging replies").task(Purpose::Check);
    let judging = avoid.map(|writer| Judging::new(&checker, writer));
    let judge: &dyn ModelClient = match &judging {
        Some(judging) => judging,
        None => &checker,
    };
    let his = his_voice::pick_lines(store.his_replies().await?, his_voice::SHOWN);
    let texts: Vec<&str> = passing.iter().map(|reply| reply.text.as_str()).collect();
    let judged = match verify::judge_replies(judge, &source, &texts, &his).await {
        Ok(judged) => judged,
        Err(error) => {
            step_failed(step, format!("The judge could not run: {error}")).await;
            return Err(ReplyError::Judge(error));
        }
    };
    let post_sensitive = judged.post_sensitive;
    let before = rejected.len();
    for (mut suggestion, verdict) in passing.into_iter().zip(judged.replies) {
        if let Some(claim) = &verdict.unsupported {
            tracing::info!(
                claim,
                "dropped a reply that asserts what the post does not show"
            );
            rejected.push(RejectedReply {
                reason: format!(
                    "says \"{claim}\", which is not in the post, its quote or its picture"
                ),
                text: suggestion.text,
                check: "fact check",
            });
            continue;
        }
        if verdict.spelling == Some(false) {
            rejected.push(RejectedReply {
                reason: format!("the judge found a misspelling{}", why_suffix(&verdict.why)),
                text: suggestion.text,
                check: "spelling",
            });
            continue;
        }
        if let Some(number) = verify::number_not_in_source(&suggestion.text, &source) {
            rejected.push(RejectedReply {
                reason: format!("says {number}, a figure the source does not have"),
                text: suggestion.text,
                check: "numbers",
            });
            continue;
        }
        if let Some(failed) = failed_judgement(&verdict) {
            rejected.push(RejectedReply {
                reason: format!("the judge says it {failed}{}", why_suffix(&verdict.why)),
                text: suggestion.text,
                check: "judge",
            });
            continue;
        }
        suggestion.verdict = verdict;
        replies.push(suggestion);
    }
    end_judge(step, &replies, &rejected[before..], post_sensitive).await;
    Ok((replies, post_sensitive, judge_step))
}

/// What the judge found wrong with an option that must keep it from being shown: it does not
/// fit the post, is not sensible, was not understood, or adds nothing.
fn failed_judgement(verdict: &Verdict) -> Option<&'static str> {
    if verdict.fits == Some(false) {
        Some("does not fit the post")
    } else if verdict.sensible == Some(false) {
        Some("is not sensible for a reader of the post")
    } else if verdict.understood == Some(false) {
        Some("does not show the post was understood")
    } else if verdict.noise == Some(true) {
        Some("adds nothing")
    } else {
        None
    }
}

fn why_suffix(why: &str) -> String {
    let why = why.trim();
    if why.is_empty() {
        String::new()
    } else {
        format!(" ({why})")
    }
}

/// The checks code makes on the writer's options: his typography, no copied wording, his style
/// and the never-mention list. Returns the options that pass and the ones dropped, with why.
async fn code_checks(
    store: &Store,
    post: &Post,
    options: Vec<Suggestion>,
    style: &Style,
) -> Result<(Vec<Suggestion>, Vec<RejectedReply>), ReplyError> {
    let mut known = store.recent_post_texts(COPY_WINDOW).await?;
    known.push((post.id.clone(), post.text.clone()));
    let corpus = Corpus::new(known.iter().map(|(id, text)| (id.as_str(), text.as_str())));
    let never = store.never_mention().await?;
    let his_replies = store.his_replies().await?;
    let voice = store.voice_candidates().await?;
    let his = Lines::new(
        his_replies
            .iter()
            .map(|(text, _)| text.as_str())
            .chain(voice.iter().map(|line| line.text.as_str())),
    );
    let mut tic: Option<&str> = None;
    let mut passing = Vec::new();
    let mut rejected = Vec::new();
    for mut suggestion in options {
        match checks::plain_typography(&suggestion.text) {
            Ok(plain) => suggestion.text = plain,
            Err(reason) => {
                rejected.push(RejectedReply {
                    text: suggestion.text,
                    reason,
                    check: "house rules",
                });
                continue;
            }
        }
        if let Some(copied) = corpus.copied_from(&suggestion.text) {
            tracing::info!(post = copied, "dropped a reply that copies a stored post");
            rejected.push(RejectedReply {
                text: suggestion.text,
                reason: "copies wording from an existing post".to_owned(),
                check: "copied",
            });
            continue;
        }
        if his.repeated_by(&suggestion.text) {
            rejected.push(RejectedReply {
                text: suggestion.text,
                reason: "repeats one of his own lines; use them for style, not text".to_owned(),
                check: "copied",
            });
            continue;
        }
        if let Some(phrase) = his_voice::catchphrases_in(&suggestion.text).first().copied() {
            if let Some(first) = tic {
                rejected.push(RejectedReply {
                    text: suggestion.text,
                    reason: format!(
                        "\"{phrase}\" is a catchphrase and \"{first}\" is already in this set; one per set"
                    ),
                    check: "catchphrase",
                });
                continue;
            }
            tic = Some(phrase);
        }
        let verdict = checks::check_style(&suggestion.text, style)
            .and_then(|()| checks::check_names(&suggestion.text, &post.text))
            .map_err(|reason| reason.to_string())
            .and_then(|()| privacy::violation(&suggestion.text, &never).map_or(Ok(()), Err));
        match verdict {
            Ok(()) => {
                suggestion.intent_url = url::Url::parse_with_params(
                    INTENT_URL,
                    [
                        ("in_reply_to", post.id.as_str()),
                        ("text", suggestion.text.as_str()),
                    ],
                )?
                .into();
                passing.push(suggestion);
            }
            Err(reason) => rejected.push(RejectedReply {
                text: suggestion.text,
                reason,
                check: "house rules",
            }),
        }
    }
    Ok((passing, rejected))
}

/// Ends the judge's step: each option it kept with what it said, each it dropped with why.
async fn end_judge(
    step: trace::Step,
    kept: &[Suggestion],
    dropped: &[RejectedReply],
    post_sensitive: Option<bool>,
) {
    let mut lines: Vec<Line> = kept
        .iter()
        .map(|reply| {
            let fits = match reply.verdict.fits {
                Some(true) => "fits",
                Some(false) => "does not fit the post",
                None => "fit not judged",
            };
            let noise = if reply.verdict.noise == Some(true) {
                ", noise"
            } else {
                ""
            };
            Line::new(
                Some(reply.verdict.fits == Some(true) && reply.verdict.noise == Some(false)),
                reply.kind.clone(),
                format!("{} ({fits}{noise})", reply.text),
            )
        })
        .collect();
    lines.extend(dropped.iter().map(|reply| {
        Line::new(
            Some(false),
            "dropped",
            format!("{} ({})", reply.text, reply.reason),
        )
    }));
    let about = match post_sensitive {
        Some(true) => "; the post is one to stay away from",
        Some(false) => "",
        None => "; it did not say whether the post is sensitive",
    };
    if kept.is_empty() {
        step.end(
            State::Failed,
            format!("Every option was dropped{about}"),
            most_common(dropped),
            lines,
        )
        .await;
    } else {
        let all = kept.len() + dropped.len();
        step.end(
            State::Ok,
            format!("{} of {all} kept{about}", kept.len()),
            None,
            lines,
        )
        .await;
    }
}

/// The check that dropped the most options, for a round's chip.
fn most_common(rejected: &[RejectedReply]) -> Option<&'static str> {
    ["fact check", "numbers", "judge", "house rules", "copied", "catchphrase"]
        .into_iter()
        .filter(|check| rejected.iter().any(|reply| reply.check == *check))
        .max_by_key(|check| {
            rejected
                .iter()
                .filter(|reply| reply.check == *check)
                .count()
        })
}

/// Words that open a sentence with a capital without naming anything, and the news banners
/// ("BREAKING", "JUST IN") that are no subject.
const PLAIN_WORDS: [&str; 43] = [
    "i", "i'm", "i've", "i'd", "the", "a", "an", "this", "that", "these", "those", "it", "it's",
    "what", "why", "how", "when", "where", "who", "my", "we", "you", "so", "and", "but", "if",
    "just", "now", "all", "no", "yes", "not", "ok", "lol", "be", "is", "are", "do", "can", "one",
    "breaking", "in", "update",
];
/// Searched terms at most.
const QUERY_TERMS: usize = 8;

/// What the post names that a search can find: capitalised names, products and companies,
/// numbers, handles, tags and cashtags, from the post and the post it quotes, and the quoted
/// account. Leading words of a casual post are not searchable and make the search return junk.
fn entities(post: &Post) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut add = |term: &str| {
        let lower = term.to_lowercase();
        if !lower.is_empty() && !found.iter().any(|seen| seen.to_lowercase() == lower) {
            found.push(term.to_owned());
        }
    };
    let texts = [Some(post.text.as_str()), post.quoted_text.as_deref()];
    for text in texts.into_iter().flatten() {
        for raw in text.split_whitespace() {
            let word = raw.trim_matches(|c: char| !c.is_alphanumeric() && !"@#$".contains(c));
            let bare = word.trim_start_matches(['@', '#', '$']);
            if bare.is_empty() || PLAIN_WORDS.contains(&bare.to_lowercase().as_str()) {
                continue;
            }
            let tagged = word.len() != bare.len();
            let named = bare.chars().any(char::is_uppercase);
            let counted = bare.chars().any(|c| c.is_ascii_digit());
            if tagged || named || counted {
                add(bare);
            }
        }
    }
    if let Some(handle) = post.quoted_handle.as_deref() {
        add(handle);
    }
    found.truncate(QUERY_TERMS);
    found
}

/// A result with its e-mail addresses (and any other secret) taken out, so the privacy guard does
/// not refuse every cloud model for the reply because a page quoted a contact address.
fn redacted(result: SearchResult) -> SearchResult {
    SearchResult {
        title: privacy::scrub(&result.title),
        snippet: privacy::scrub(&result.snippet),
        ..result
    }
}

/// Whether a result is about what the post names: its title or snippet has one of the names.
fn relevant(result: &SearchResult, names: &[String]) -> bool {
    let text = format!("{} {}", result.title, result.snippet).to_lowercase();
    names.iter().any(|name| text.contains(&name.to_lowercase()))
}

/// A web search for context, as one read step, only when the post names something to look up;
/// the query is those names. Results that mention none of them are dropped. A failed search
/// leaves the post itself to reply to.
async fn search(bridge: &BridgeClient, post: &Post) -> Vec<SearchResult> {
    let step = trace::begin(Kind::Read).await;
    let names = entities(post);
    if names.is_empty() {
        step.end(
            State::Skipped,
            "No search: nothing to look up",
            None,
            vec![],
        )
        .await;
        return Vec::new();
    }
    let query = names.join(" ");
    match web_search(bridge, &query).await {
        Ok(results) => {
            let found = results.len();
            let kept: Vec<SearchResult> = results
                .into_iter()
                .map(redacted)
                .filter(|result| relevant(result, &names))
                .take(SEARCH_RESULTS)
                .collect();
            // The snippets are kept, so a figure in a reply can be traced to where it came from.
            let lines = kept
                .iter()
                .map(|result| {
                    Line::new(
                        None,
                        result.url.clone(),
                        format!("{}: {}", result.title, result.snippet),
                    )
                })
                .collect();
            let summary = if kept.is_empty() && found > 0 {
                format!(
                    "Web search for \"{query}\": none of {found} results was about the post; dropped"
                )
            } else {
                format!("Web search for \"{query}\": {} results", kept.len())
            };
            step.end(State::Ok, summary, None, lines).await;
            kept
        }
        Err(error) => {
            tracing::debug!(%error, "reply context search failed");
            step.end(
                State::Skipped,
                "Web search failed; wrote without it",
                None,
                vec![],
            )
            .await;
            Vec::new()
        }
    }
}

async fn step_failed(step: trace::Step, summary: String) {
    step.end(State::Failed, summary, None, vec![]).await;
}

/// Ends the writer step with each kept option and each dropped one with its reason.
async fn end_writer(
    step: trace::Step,
    wrote: usize,
    replies: &[Suggestion],
    rejected: &[RejectedReply],
) {
    let mut lines: Vec<Line> = replies
        .iter()
        .map(|reply| Line::new(Some(true), reply.kind.clone(), reply.text.clone()))
        .collect();
    lines.extend(rejected.iter().map(|reply| {
        Line::new(
            Some(false),
            "dropped",
            format!("{} ({})", reply.text, reply.reason),
        )
    }));
    if replies.is_empty() {
        // The round's chip names what dropped the options: the check that dropped the most.
        let check = most_common(rejected);
        let summary = match check {
            Some("copied") => "Every option copied an existing post",
            _ => "Every option broke your rules",
        };
        step.end(State::Failed, summary, check, lines).await;
    } else {
        let options = if wrote == 1 { "option" } else { "options" };
        step.end(
            State::Ok,
            format!(
                "Wrote {wrote} {options}, {} passed your rules",
                replies.len()
            ),
            None,
            lines,
        )
        .await;
    }
}

/// The numeric status ID of an x.com or twitter.com post URL.
#[must_use]
pub fn status_id(url: &str) -> Option<&str> {
    let rest = url.split("/status/").nth(1)?;
    let id = rest.split(|c: char| !c.is_ascii_digit()).next()?;
    let host_ok = url.contains("://x.com/")
        || url.contains("://twitter.com/")
        || url.contains("://www.x.com/");
    (host_ok && !id.is_empty()).then_some(id)
}

#[cfg(test)]
pub(crate) mod tests {
    use async_trait::async_trait;
    use chrono::Utc;
    use futures_util::stream;
    use serde_json::json;
    use wiremock::matchers::{body_partial_json, method};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};

    /// Answers every request with one reply option.
    pub(crate) struct Replier;

    #[async_trait]
    impl ModelClient for Replier {
        async fn chat(&self, _request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let reply = json!({"replies": [
                {"kind": "question", "text": "does it still fall over on arm64 builds?"}
            ]});
            let events = [
                Ok(ChatEvent::TextDelta(reply.to_string())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    /// A store holding one fresh post with `replies` replies, and an extension that answers
    /// searches and thread reads.
    pub(crate) async fn setup(replies: u64) -> (Store, MockServer) {
        let store = Store::open_in_memory().unwrap();
        store
            .seed_authors(vec![("xenovacom", true)], "me".into())
            .await
            .unwrap();
        candidate(&store, "77", replies).await;
        let server = MockServer::start().await;
        let thread = json!({"captured_at": Utc::now(), "profile_followers": null,
            "stopped_by_wall": false, "via": "page", "posts": []});
        Mock::given(method("POST"))
            .and(body_partial_json(json!({"tool": "x_read_timeline"})))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"text": thread.to_string(), "isError": false})),
            )
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(body_partial_json(json!({"tool": "web_search"})))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"text": "[]", "isError": false})),
            )
            .mount(&server)
            .await;
        (store, server)
    }

    /// A fresh post by `xenovacom`, found 15 minutes after it was written.
    pub(crate) async fn candidate(store: &Store, id: &str, replies: u64) {
        candidate_with(store, id, replies, json!({})).await;
    }

    /// The same, with `extra` fields on the post: pictures, a quote.
    async fn candidate_with(store: &Store, id: &str, replies: u64, extra: serde_json::Value) {
        let mut post = json!({
            "id": id, "handle": "xenovacom", "author": "Xenova",
            "created_at": Utc::now() - TimeDelta::minutes(15), "text": "we shipped webgpu support",
            "replies": replies, "reposts": 0, "likes": 4, "bookmarks": null, "views": 800,
            "media_type": "none", "has_link": false, "is_repost": false, "is_reply": false,
            "quoted_id": null, "is_ad": false
        });
        for (key, value) in extra.as_object().unwrap() {
            post[key] = value.clone();
        }
        let page = serde_json::from_value(json!({
            "page": "https://x.com/xenovacom", "captured_at": Utc::now(),
            "profile_followers": 4000, "stopped_by_wall": false, "posts": [post],
        }))
        .unwrap();
        store
            .record_author_page(
                "xenovacom".into(),
                page,
                "me".into(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();
    }

    /// Writes the given replies, then answers the claim check with the given claims. It keeps the
    /// writer's prompt so a test can read what the writer was shown.
    struct Scripted {
        claims: serde_json::Value,
        shown: std::sync::Mutex<String>,
        /// The task the judge was asked under.
        judged_as: std::sync::Mutex<Option<Purpose>>,
    }

    #[async_trait]
    impl ModelClient for Scripted {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let checking = request.messages[0].text().starts_with("You check replies");
            let answer = if checking {
                *self.judged_as.lock().unwrap() = Some(request.task);
                self.claims.to_string()
            } else {
                *self.shown.lock().unwrap() = request.messages[1].text().to_owned();
                json!({"replies": [
                    {"kind": "add", "text": "the eyes combo is technically called the stare of death"},
                    {"kind": "question", "text": "wait what happens next?"}
                ]})
                .to_string()
            };
            let events = [
                Ok(ChatEvent::TextDelta(answer)),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    async fn suggest_with(store: &Store, server: &MockServer, model: &Scripted) -> Suggestions {
        let bridge =
            BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone());
        suggest_for_candidate(
            model,
            &reqwest::Client::new(),
            &bridge,
            store,
            &SkillLibrary::empty(),
            "77",
        )
        .await
        .unwrap()
    }

    #[test]
    fn a_growth_post_gets_the_ranking_notes_and_a_stove_post_does_not() {
        let growth = user_prompt("a", "the algorithm hates my replies", "", &[], &[]);
        assert!(growth.contains("RANKING NOTES"));
        let stove = user_prompt("a", "my new stove boils water in 3 minutes", "", &[], &[]);
        assert!(!stove.contains("RANKING NOTES"));
        assert!(about_growth("How I'm growing on X this year"));
        assert!(!about_growth("growing tomatoes"));
    }

    /// A path someone pasted under a dev post is someone else's public text: it is scrubbed, so the
    /// prompt no longer reads as a local path and the cloud writers take it (live, 2026-12-22: a
    /// reply under @theo was refused by every step for "a local path").
    #[test]
    fn paths_in_the_post_and_its_replies_are_scrubbed_so_the_prompt_can_leave() {
        let others = [("dev".to_owned(), "mine lives in /Users/sam/code/t3 and C:\\work\\app".to_owned())];
        let prompt = user_prompt("theo", "see ~/x and /home/theo/notes.md", " [picture]", &others, &[]);
        assert_eq!(crate::privacy::leak(&prompt), None, "{prompt}");
        assert!(prompt.contains("@dev: mine lives in [removed]"), "{prompt}");
    }

    #[test]
    fn the_notes_are_nine_lines_or_fewer() {
        let notes = RANKING.lines().filter(|line| line.starts_with("- ")).count();
        assert!(notes <= 9, "{notes} notes");
        assert!(RANKING.lines().count() <= 10);
    }

    fn post_saying(text: &str) -> Post {
        serde_json::from_value(json!({
            "id": "1", "handle": "a", "author": "A", "created_at": null, "text": text,
            "replies": null, "reposts": null, "likes": null, "bookmarks": null, "views": null,
            "media_type": "none", "has_link": false, "is_repost": false, "is_reply": false,
            "quoted_id": null, "is_ad": false
        }))
        .unwrap()
    }

    #[test]
    fn only_what_a_post_names_is_searched_and_results_about_none_of_it_are_dropped() {
        let casual = post_saying(
            "all i want now is\ni pick the harness\ni pick the model\nnow i also pick whose \
             subscription pays for it\nno account ban ofc",
        );
        assert_eq!(entities(&casual), Vec::<String>::new());
        let named = post_saying("I moved to Claude Code, the $20 plan. @AnthropicAI please");
        assert_eq!(entities(&named), ["Claude", "Code", "20", "AnthropicAI"]);
        let banner = post_saying("BREAKING: Obama says it. JUST IN: more");
        assert_eq!(entities(&banner), ["Obama"]);
        let looked_for = entities(&named);
        let found = |title: &str| SearchResult {
            title: title.to_owned(),
            url: String::new(),
            snippet: String::new(),
            engine: String::new(),
        };
        let mailed = redacted(SearchResult {
            title: "Claude Code pricing".to_owned(),
            url: "https://example.com/a".to_owned(),
            snippet: "Questions? Write to sales@example.com for the 20 plan.".to_owned(),
            engine: String::new(),
        });
        assert_eq!(
            mailed.snippet,
            format!("Questions? Write to {} for the 20 plan.", privacy::REMOVED)
        );
        assert!(privacy::leak(&mailed.snippet).is_none());
        assert!(relevant(&found("Claude Code pricing"), &looked_for));
        assert!(!relevant(
            &found("Bengaluru RTO fancy numbers"),
            &looked_for
        ));
    }

    #[tokio::test]
    async fn a_post_with_a_picture_nobody_could_describe_says_so_and_invented_replies_are_dropped()
    {
        let (store, server) = setup(0).await;
        // Replace the plain post with an emoji-only one that has a picture and a quote.
        store
            .record_timeline(
                serde_json::from_value(json!({
                    "page": "https://x.com/xenovacom", "captured_at": Utc::now(),
                    "profile_followers": null, "stopped_by_wall": false, "posts": []
                }))
                .unwrap(),
            )
            .await
            .unwrap();
        candidate_with(
            &store,
            "88",
            0,
            json!({
                "text": "👀👀", "media_type": "image",
                "images": ["https://pbs.twimg.com/media/A?format=jpg&name=large"],
                "quoted_id": "5"
            }),
        )
        .await;
        let model = Scripted {
            claims: json!({"replies": [
                {"index": 0, "claims": [{"type": "picture", "claim": "the combo is called the stare of death", "evidence": ""}]},
                {"index": 1, "claims": []}
            ]}),
            shown: std::sync::Mutex::new(String::new()),
            judged_as: std::sync::Mutex::new(None),
        };
        let bridge =
            BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone());
        let suggestions = suggest_for_candidate(
            &model,
            &reqwest::Client::new(),
            &bridge,
            &store,
            &SkillLibrary::empty(),
            "88",
        )
        .await
        .unwrap();

        // The card owns up to both gaps, and the writer was told not to claim anything about them.
        assert_eq!(
            suggestions.notes,
            ["has an image I can't see", "quotes a post I couldn't read"]
        );
        let shown = model.shown.lock().unwrap().clone();
        assert!(shown.contains("NOTE: the post has a picture you cannot see"));
        assert!(shown.contains("NOTE: the post quotes another post you cannot see"));
        // The reply that asserted a made-up fact is gone; the question stays.
        assert_eq!(suggestions.replies.len(), 1);
        assert_eq!(suggestions.replies[0].text, "Wait what happens next?");
        assert_eq!(suggestions.rejected.len(), 1);
        assert!(suggestions.rejected[0].reason.contains("stare of death"));
    }

    #[tokio::test]
    async fn the_judge_runs_on_the_check_route_and_a_second_round_hears_why() {
        let (store, server) = setup(0).await;
        let model = Scripted {
            claims: json!({"post_sensitive": false, "replies": []}),
            shown: std::sync::Mutex::new(String::new()),
            judged_as: std::sync::Mutex::new(None),
        };
        let bridge =
            BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone());
        let gathered = gather_candidate(&model, &reqwest::Client::new(), &bridge, &store, "77")
            .await
            .unwrap();
        let writer = Labelled::new(&model, Lane::Background, "test").task(Purpose::Reply);
        write_and_judge(&writer, &store, &SkillLibrary::empty(), &gathered, "")
            .await
            .unwrap();
        assert_eq!(*model.judged_as.lock().unwrap(), Some(Purpose::Check));
        let feedback = "- \"Wait what happens next?\": it does not answer this post";
        write_and_judge(&writer, &store, &SkillLibrary::empty(), &gathered, feedback)
            .await
            .unwrap();
        let shown = model.shown.lock().unwrap().clone();
        assert!(shown.contains("YOUR LAST OPTIONS WERE TURNED DOWN"));
        assert!(shown.contains(feedback));
    }

    #[tokio::test]
    async fn a_plain_post_has_no_notes_and_its_checked_replies_pass() {
        let (store, server) = setup(0).await;
        let model = Scripted {
            claims: json!({"replies": [{"index": 0, "claims": []}, {"index": 1, "claims": []}]}),
            shown: std::sync::Mutex::new(String::new()),
            judged_as: std::sync::Mutex::new(None),
        };
        let suggestions = suggest_with(&store, &server, &model).await;
        assert_eq!(suggestions.notes.len(), 0);
        assert_eq!(suggestions.replies.len(), 2);
        assert!(!model.shown.lock().unwrap().contains("NOTE"));
    }

    #[tokio::test]
    async fn options_the_judge_failed_are_dropped_and_none_are_shown_when_all_fail() {
        let (store, server) = setup(0).await;
        let model = Scripted {
            claims: json!({"replies": [
                {"index": 0, "claims": [], "fits": false},
                {"index": 1, "claims": [], "fits": true, "sensible": true, "understood": true}
            ]}),
            shown: std::sync::Mutex::new(String::new()),
            judged_as: std::sync::Mutex::new(None),
        };
        let suggestions = suggest_with(&store, &server, &model).await;
        assert_eq!(suggestions.replies.len(), 1);
        assert_eq!(suggestions.replies[0].text.to_lowercase(), "wait what happens next?");
        let dropped = &suggestions.rejected[0];
        assert_eq!(dropped.check, "judge");
        assert!(dropped.reason.contains("does not fit"), "{}", dropped.reason);

        let all_fail = Scripted {
            claims: json!({"replies": [
                {"index": 0, "claims": [], "sensible": false},
                {"index": 1, "claims": [], "understood": false}
            ]}),
            shown: std::sync::Mutex::new(String::new()),
            judged_as: std::sync::Mutex::new(None),
        };
        let none = suggest_with(&store, &server, &all_fail).await;
        assert!(none.replies.is_empty());
        assert_eq!(none.rejected.len(), 2);
    }

    fn option(text: &str) -> Suggestion {
        Suggestion {
            kind: "take".to_owned(),
            text: text.to_owned(),
            intent_url: String::new(),
            verdict: Verdict::default(),
        }
    }

    #[tokio::test]
    async fn his_own_lines_are_never_repeated_and_a_set_has_one_catchphrase_at_most() {
        let (store, _server) = setup(0).await;
        store
            .add_voice_lines(
                "x_reply".to_owned(),
                vec![("Uncles who discovers AI can do anything".to_owned(), None)],
                crate::privacy::NeverMention::default(),
                String::new(),
            )
            .await
            .unwrap();
        let post = post_saying("a post about agents");
        let options = vec![
            option("Uncles who discovers AI can do anything"),
            option("192 cores is a crazy thing to witness"),
            option("which one handles the harbor map better brah"),
            option("how long did it take to find those heads"),
        ];
        let (passing, rejected) = code_checks(&store, &post, options, &Style::STRICT)
            .await
            .unwrap();
        let kept: Vec<&str> = passing.iter().map(|reply| reply.text.as_str()).collect();
        assert_eq!(
            kept,
            [
                "192 cores is a crazy thing to witness",
                "How long did it take to find those heads"
            ]
        );
        let checks: Vec<&str> = rejected.iter().map(|reply| reply.check).collect();
        assert_eq!(checks, ["copied", "catchphrase"]);
    }

    async fn thread_reads(server: &MockServer) -> usize {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|request| String::from_utf8_lossy(&request.body).contains("x_read_timeline"))
            .count()
    }

    #[tokio::test]
    async fn a_post_with_few_replies_is_suggested_for_without_reading_x() {
        let (store, server) = setup(4).await;
        let bridge =
            BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone());
        let suggestions = suggest_for_candidate(
            &Replier,
            &reqwest::Client::new(),
            &bridge,
            &store,
            &SkillLibrary::empty(),
            "77",
        )
        .await
        .unwrap();
        assert_eq!(suggestions.replies.len(), 1);
        assert!(suggestions.replies[0].intent_url.contains("in_reply_to=77"));
        assert_eq!(thread_reads(&server).await, 0);
        assert_eq!(store.x_read_meter().await.unwrap().total, 0);
    }

    #[tokio::test]
    async fn a_post_with_five_replies_has_its_thread_read_once_for_the_user() {
        let (store, server) = setup(5).await;
        let bridge =
            BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone());
        suggest_for_candidate(
            &Replier,
            &reqwest::Client::new(),
            &bridge,
            &store,
            &SkillLibrary::empty(),
            "77",
        )
        .await
        .unwrap();
        assert_eq!(thread_reads(&server).await, 1);
        let meter = store.x_read_meter().await.unwrap();
        assert_eq!((meter.total, meter.scheduled), (1, 0));
    }

    #[test]
    fn reads_status_ids_from_post_links() {
        assert_eq!(
            status_id("https://x.com/_igmoni/status/2130492126245118110"),
            Some("2130492126245118110")
        );
        assert_eq!(status_id("https://x.com/a/status/123?s=20"), Some("123"));
        assert_eq!(status_id("https://example.com/a/status/123"), None);
        assert_eq!(status_id("https://x.com/_igmoni"), None);
    }
}
