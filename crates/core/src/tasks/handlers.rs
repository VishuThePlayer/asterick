//! The kinds of task X Manager runs, and the functions that queue them. Each handler is the body
//! of a route that used to hold its request open: it reads its input from the task's payload and
//! hands back what the response used to carry.

use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{Done, Handler, Spec, TaskCtx, TaskError};
use crate::autopilot::{self, Hands, Press, posts, replies};
use crate::bridge::{BridgeClient, BridgeError, XRead};
use crate::engine::pipeline::{self, PipelineError};
use crate::engine::reflect;
use crate::engine::reply::{self, ReplyError};
use crate::engine::seen;
use crate::engine::write::WriteError;
use crate::model::{CompleteError, Labelled, Lane, ModelClient, ModelError, Purpose};
use crate::shiplog;
use crate::skills::SkillLibrary;
use crate::store::{
    DraftId, NewTask, OwnHandle, Pool, PublishInfo, REFLECT_KIND, ReadPurpose, ReplyAttempt, Store,
    Write,
};
use crate::trace;
use crate::xlab::publish::{Composer, PublishMode, Published, Publisher, compose_reply};
use crate::xlab::{self, RefreshError};
use futures_util::StreamExt;

pub const SUGGEST: &str = "reply.suggest";
pub const SUGGEST_URL: &str = "reply.suggest_url";
pub const QUOTE: &str = "reply.quote";
pub const COMPOSE: &str = "reply.compose";
pub const STORY: &str = "engine.story";
pub const STORY_QUOTE: &str = "engine.quote";
pub const NEXT: &str = "engine.next";
pub const EPISODE: &str = "engine.episode";
pub const REFRESH_OWN: &str = "x.refresh_own";
pub const PUBLISH: &str = "draft.publish";
pub const SEND: &str = "reply.send";
pub const PRESS: &str = "draft.press";
pub const DESCRIBE: &str = "x.describe";
pub const MADE: &str = "engine.made";
pub const REMIX: &str = "engine.remix";
pub const VERSION: &str = "engine.version";
pub const RETRY: &str = "engine.retry";
/// Remixes made a pass: a beta, for his approval, so a few at a time.
const REMIXES_PER_PASS: usize = 2;

/// Comma says this when it is spacing X reads out; a moment later it works.
const TOO_MANY_READS: &str = "Too many X reads";
/// Reply options are only written at the end: a repeat costs one X read and one generation.
const SUGGEST_TRIES: u32 = 3;
const REFRESH_TRIES: u32 = 2;

/// Reply options for a candidate. Asking twice before it finishes is one task.
#[must_use]
pub fn suggest_task(post_id: &str, handle: &str) -> NewTask {
    NewTask::new(
        SUGGEST,
        format!("Suggesting replies to @{handle}"),
        Lane::User,
        Pool::User,
    )
    .payload(json!({ "post_id": post_id }))
    .owned_by(format!("candidate:{post_id}"))
    .tries(SUGGEST_TRIES)
}

/// Reply options for a pasted link.
pub fn suggest_url_task(url: &str) -> Result<NewTask, ReplyError> {
    let id = reply::status_id(url).ok_or_else(|| ReplyError::NotAPost(url.to_owned()))?;
    Ok(NewTask::new(
        SUGGEST_URL,
        "Suggesting replies to a pasted post",
        Lane::User,
        Pool::User,
    )
    .payload(json!({ "url": url }))
    .owned_by(format!("url:{id}"))
    .tries(SUGGEST_TRIES))
}

#[must_use]
pub fn quote_task(post_id: &str, handle: &str) -> NewTask {
    NewTask::new(
        QUOTE,
        format!("Drafting a quote of @{handle}"),
        Lane::User,
        Pool::User,
    )
    .payload(json!({ "post_id": post_id }))
    .owned_by(format!("candidate:{post_id}"))
    .deduped_on(format!("quote:{post_id}"))
}

/// Drafts a story, or quotes it. Both write the story's drafts, so they share a key.
#[must_use]
pub fn story_task(story_id: i64, quote: bool) -> NewTask {
    let (kind, title) = if quote {
        (STORY_QUOTE, "Drafting a quote")
    } else {
        (STORY, "Drafting a story")
    };
    NewTask::new(kind, title, Lane::User, Pool::User)
        .payload(json!({ "story_id": story_id }))
        .owned_by(format!("story:{story_id}"))
}

/// The best story the engine has not handled yet, by the button or on the engine's timer.
#[must_use]
pub fn next_task(lane: Lane) -> NewTask {
    NewTask::new(NEXT, "Drafting the next story", lane, Pool::of(lane)).deduped_on(NEXT)
}

/// Drafts stories made from his own work: the ship log, the weekly post, the week plan, an encore.
#[must_use]
pub fn made_task(story_ids: &[i64], what: &str) -> NewTask {
    NewTask::new(
        MADE,
        format!("Drafting {what}"),
        Lane::Background,
        Pool::Background,
    )
    .payload(json!({ "story_ids": story_ids }))
    .deduped_on(format!(
        "made:{}",
        story_ids
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(",")
    ))
}

/// Writes one version of a project story again, at his request.
#[must_use]
pub fn version_task(version_id: i64) -> NewTask {
    NewTask::new(VERSION, "Writing a version again", Lane::User, Pool::User)
        .payload(json!({ "version_id": version_id }))
        .deduped_on(format!("version:{version_id}"))
}

/// Writes a project story again with his reason first: the plan and every version.
#[must_use]
pub fn retry_task(story_id: i64, retry_id: i64) -> NewTask {
    NewTask::new(
        RETRY,
        "Rewriting a story with your note",
        Lane::User,
        Pool::User,
    )
    .payload(json!({ "story_id": story_id, "retry_id": retry_id }))
    .owned_by(format!("story:{story_id}"))
    .deduped_on(format!("retry:{story_id}"))
}

/// Looks for outlier posts, breaks their formats down and drafts remixes for Suggestions.
#[must_use]
pub fn remix_task() -> NewTask {
    NewTask::new(
        REMIX,
        "Remixing a viral format",
        Lane::Background,
        Pool::Background,
    )
    .deduped_on(REMIX)
}

/// A read of the user's own profile. Never calls the model, so it has a worker of its own.
#[must_use]
pub fn refresh_own_task(lane: Lane) -> NewTask {
    NewTask::new(REFRESH_OWN, "Reading your profile on X", lane, Pool::Io)
        .deduped_on(REFRESH_OWN)
        .tries(REFRESH_TRIES)
}

/// Opens X's composer with a reply in it. Opening it twice would write the text twice.
#[must_use]
pub fn compose_task(post_id: &str, text: &str, suggestion_id: Option<i64>) -> NewTask {
    NewTask::new(COMPOSE, "Opening X to reply", Lane::User, Pool::Io)
        .payload(json!({ "post_id": post_id, "text": text, "suggestion_id": suggestion_id }))
        .owned_by(format!("candidate:{post_id}"))
        .deduped_on(format!("compose:{post_id}"))
}

/// Send now: Comma presses Reply with the text he chose. Pressing twice would reply twice.
#[must_use]
pub fn send_task(post_id: &str, text: &str, suggestion_id: Option<i64>) -> NewTask {
    NewTask::new(SEND, "Sending your reply", Lane::User, Pool::Io)
        .payload(json!({ "post_id": post_id, "text": text, "suggestion_id": suggestion_id }))
        .owned_by(format!("candidate:{post_id}"))
        .deduped_on(format!("send:{post_id}"))
}

/// Has the vision model read a fresh post's pictures, so the card can say what they show.
#[must_use]
pub fn describe_task(post_id: &str) -> NewTask {
    NewTask::new(
        DESCRIBE,
        "Reading a post's pictures",
        Lane::Background,
        Pool::Background,
    )
    .payload(json!({ "post_id": post_id }))
    .owned_by(format!("candidate:{post_id}"))
    .deduped_on(format!("describe:{post_id}"))
}

/// Schedule now or Post now on a draft.
#[must_use]
pub fn press_task(draft: DraftId, text: Option<&str>, press: Press) -> NewTask {
    let title = match press {
        Press::Schedule => "Scheduling your post on X",
        Press::Post => "Posting on X",
    };
    NewTask::new(PRESS, title, Lane::User, Pool::Io)
        .payload(json!({ "draft_id": draft, "text": text, "press": press }))
        .owned_by(format!("draft:{draft}"))
        .deduped_on(format!("press:{draft}"))
}

#[must_use]
pub fn publish_task(draft: DraftId, mode: PublishMode) -> NewTask {
    NewTask::new(PUBLISH, "Opening X to post", Lane::User, Pool::Io)
        .payload(json!({ "draft_id": draft, "mode": mode }))
        .owned_by(format!("draft:{draft}"))
}

/// What X Manager's handlers are built on.
#[derive(Clone)]
pub struct Env {
    pub model: Arc<dyn ModelClient>,
    pub store: Store,
    pub bridge: BridgeClient,
    /// For reads nobody is watching: its own browser tabs, so the user's page never moves.
    pub background_bridge: BridgeClient,
    /// What presses Reply, Schedule and Post for the autopilot and for Send now: Comma's
    /// background tab, or nothing at all in a dry run.
    pub hands: Arc<dyn Hands>,
    /// What opens X's composer for the user: Comma, or nothing in a dry run.
    pub composer: Arc<dyn Composer>,
    pub http: reqwest::Client,
    pub skills: Arc<SkillLibrary>,
    pub handle: OwnHandle,
}

/// Every handler X Manager provides.
#[must_use]
pub fn all(env: &Env, publisher: Arc<dyn Publisher>) -> Vec<Arc<dyn Handler>> {
    vec![
        Arc::new(Suggest {
            env: env.clone(),
            url: false,
        }),
        Arc::new(Suggest {
            env: env.clone(),
            url: true,
        }),
        Arc::new(Quote(env.clone())),
        Arc::new(Engine {
            env: env.clone(),
            kind: NEXT,
        }),
        Arc::new(Engine {
            env: env.clone(),
            kind: STORY,
        }),
        Arc::new(Engine {
            env: env.clone(),
            kind: STORY_QUOTE,
        }),
        Arc::new(Engine {
            env: env.clone(),
            kind: EPISODE,
        }),
        Arc::new(RefreshOwn(env.clone())),
        Arc::new(Reflect(env.clone())),
        Arc::new(Compose {
            composer: env.composer.clone(),
            store: env.store.clone(),
        }),
        Arc::new(Publish {
            publisher,
            store: env.store.clone(),
        }),
        Arc::new(SendNow(env.clone())),
        Arc::new(PressNow(env.clone())),
        Arc::new(Describe(env.clone())),
        Arc::new(Made(env.clone())),
        Arc::new(Rewrite(env.clone())),
        Arc::new(Retry(env.clone())),
        Arc::new(Remix(env.clone())),
    ]
}

fn bridge_error(error: &BridgeError) -> TaskError {
    match error {
        BridgeError::Transport(_) => TaskError::Retry(error.to_string()),
        BridgeError::Tool(text) if text.starts_with(TOO_MANY_READS) => {
            TaskError::Retry(error.to_string())
        }
        _ => TaskError::Fatal(error.to_string()),
    }
}

/// A model server that refused the connection or answered 5xx is being restarted by the
/// watchdog; output that did not parse would come back the same.
fn write_error(error: &WriteError) -> TaskError {
    match error {
        WriteError::Model(CompleteError::Model(
            ModelError::Transport(_)
            | ModelError::Stream(_)
            | ModelError::Status { status: 500.., .. },
        )) => TaskError::Retry(error.to_string()),
        _ => TaskError::Fatal(error.to_string()),
    }
}

fn reply_error(error: &ReplyError) -> TaskError {
    match error {
        ReplyError::Bridge(error) => bridge_error(error),
        ReplyError::Write(error) => write_error(error),
        _ => TaskError::Fatal(error.to_string()),
    }
}

#[derive(Deserialize)]
struct PostPayload {
    post_id: String,
}

#[derive(Deserialize)]
struct UrlPayload {
    url: String,
}

#[derive(Deserialize)]
struct StoryPayload {
    story_id: i64,
}

/// Reply options for a candidate, or for a pasted link. Only the last step writes, so a repeat
/// after a restart costs one X read and one generation and nothing else.
struct Suggest {
    env: Env,
    url: bool,
}

#[async_trait]
impl Handler for Suggest {
    fn spec(&self) -> Spec {
        Spec {
            kind: if self.url { SUGGEST_URL } else { SUGGEST },
            requeue: true,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let env = &self.env;
        let model =
            Labelled::new(&*env.model, ctx.task().lane, "Suggesting replies").task(Purpose::Reply);
        ctx.progress("Reading the post and writing options").await;
        let suggestions = if self.url {
            let UrlPayload { url } = ctx.payload()?;
            reply::suggest(
                &model,
                &env.http,
                &env.bridge,
                &env.store,
                &env.skills,
                &url,
            )
            .await
        } else {
            let PostPayload { post_id } = ctx.payload()?;
            // The options he asked for show their work too, under the post's own trace.
            let work = reply::suggest_for_candidate(
                &model,
                &env.http,
                &env.bridge,
                &env.store,
                &env.skills,
                &post_id,
            );
            trace::scope(&env.store, format!("reply:{post_id}"), work).await
        }
        .map_err(|error| reply_error(&error))?;
        let kept = suggestions
            .replies
            .iter()
            .map(|reply| (reply.kind.clone(), reply.text.clone()))
            .collect();
        let mut done = Done::of(&suggestions)?;
        done.write = Some(Write::ReplySuggestions {
            parent_id: suggestions.post.id,
            kept,
            step_id: suggestions.step,
        });
        Ok(done)
    }
}

/// Quote drafts of a fresh post, into the Queue.
struct Quote(Env);

#[async_trait]
impl Handler for Quote {
    fn spec(&self) -> Spec {
        Spec {
            kind: QUOTE,
            requeue: false,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let PostPayload { post_id } = ctx.payload()?;
        let env = &self.0;
        let model =
            Labelled::new(&*env.model, ctx.task().lane, "Drafting a quote").task(Purpose::Quote);
        ctx.progress("Writing quote drafts").await;
        let work =
            pipeline::draft_candidate_quote(&model, &env.http, &env.store, &env.skills, &post_id);
        let report = Box::pin(trace::scope(&env.store, format!("reply:{post_id}"), work)).await?;
        Done::of(&report)
    }
}

/// The pipeline marks a story processed and stores drafts part-way through, so none of these is
/// repeated: after a restart they fail and the user presses the button again.
impl From<PipelineError> for TaskError {
    fn from(error: PipelineError) -> Self {
        Self::Fatal(error.to_string())
    }
}

struct Engine {
    env: Env,
    kind: &'static str,
}

#[async_trait]
impl Handler for Engine {
    fn spec(&self) -> Spec {
        Spec {
            kind: self.kind,
            requeue: false,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let env = &self.env;
        let label = match self.kind {
            STORY_QUOTE => "Drafting a quote",
            EPISODE => "Drafting a build-in-public episode",
            _ => "Drafting a story",
        };
        // Quoting someone's post may use the cloud; writing from a story, with the profile, may not.
        let task = if self.kind == STORY_QUOTE {
            Purpose::Quote
        } else if self.kind == EPISODE {
            // Build-in-public posts about his own projects have their own route.
            Purpose::ShipLog
        } else {
            Purpose::Post
        };
        let model = Labelled::new(&*env.model, ctx.task().lane, label).task(task);
        ctx.progress("Writing and checking drafts").await;
        if self.kind == NEXT {
            return match pipeline::draft_next(&model, &env.http, &env.store, &env.skills).await {
                // Nothing new is not a failure: the timer simply comes round again.
                Err(PipelineError::NothingToDo) => Done::of(&Value::Null),
                Err(error) => Err(error.into()),
                Ok(reports) => Done::of(&reports),
            };
        }
        let StoryPayload { story_id } = ctx.payload()?;
        let report = if self.kind == STORY_QUOTE {
            pipeline::draft_quote(&model, &env.http, &env.store, &env.skills, story_id).await
        } else {
            pipeline::draft_story(&model, &env.http, &env.store, &env.skills, story_id).await
        }?;
        Done::of(&report)
    }
}

#[derive(Deserialize)]
struct MadePayload {
    story_ids: Vec<i64>,
}

/// Drafts one made story by the story pipeline. Posts about his own projects (the ship log, the
/// week plan, the weekly post, an encore) use the `ship` model, which has its own route; a remix
/// uses `model`. A story that cannot be drafted says why instead of failing the others.
async fn draft_one(
    env: &Env,
    model: &dyn ModelClient,
    ship: &dyn ModelClient,
    story_id: i64,
) -> Result<Value, TaskError> {
    let made = env.store.made_for_story(story_id).await?;
    let own_work = made.is_some_and(|made| made.kind != "remix");
    let model = if own_work { ship } else { model };
    Ok(
        match pipeline::draft_story(model, &env.http, &env.store, &env.skills, story_id).await {
            Ok(report) => serde_json::to_value(report)?,
            Err(error) => json!({ "story_id": story_id, "skipped": error.to_string() }),
        },
    )
}

/// Drafts made stories, several at once when the post route starts in the cloud.
async fn draft_made(
    env: &Env,
    model: &dyn ModelClient,
    ship: &dyn ModelClient,
    story_ids: &[i64],
) -> Result<Vec<Value>, TaskError> {
    let at_once = model.parallel(Purpose::Post).max(1);
    let drafting: Vec<_> = story_ids
        .iter()
        .map(|&story_id| draft_one(env, model, ship, story_id))
        .collect();
    let results: Vec<Result<Value, TaskError>> = futures_util::stream::iter(drafting)
        .buffer_unordered(at_once)
        .collect()
        .await;
    results.into_iter().collect()
}

struct Made(Env);

#[async_trait]
impl Handler for Made {
    fn spec(&self) -> Spec {
        Spec {
            kind: MADE,
            requeue: false,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let env = &self.0;
        let MadePayload { story_ids } = ctx.payload()?;
        let model = Labelled::new(&*env.model, ctx.task().lane, "Drafting from your own work")
            .task(Purpose::Post);
        let ship = Labelled::new(&*env.model, ctx.task().lane, "Drafting from your own work")
            .task(Purpose::ShipLog);
        ctx.progress("Writing and checking drafts").await;
        Done::of(&draft_made(env, &model, &ship, &story_ids).await?)
    }
}

#[derive(Deserialize)]
struct VersionPayload {
    version_id: i64,
}

struct Rewrite(Env);

#[async_trait]
impl Handler for Rewrite {
    fn spec(&self) -> Spec {
        Spec {
            kind: VERSION,
            requeue: false,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let env = &self.0;
        let VersionPayload { version_id } = ctx.payload()?;
        // The same route as every post about his own projects.
        let model = Labelled::new(&*env.model, ctx.task().lane, "Writing a version again")
            .task(Purpose::ShipLog);
        ctx.progress("Writing and checking one version").await;
        let version =
            pipeline::rewrite_version(&model, &env.http, &env.store, &env.skills, version_id)
                .await?;
        Done::of(&version)
    }
}

#[derive(Deserialize)]
struct RetryPayload {
    retry_id: i64,
}

struct Retry(Env);

#[async_trait]
impl Handler for Retry {
    fn spec(&self) -> Spec {
        Spec {
            kind: RETRY,
            requeue: false,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let env = &self.0;
        let RetryPayload { retry_id } = ctx.payload()?;
        let model = Labelled::new(
            &*env.model,
            ctx.task().lane,
            "Rewriting a story with your note",
        )
        .task(Purpose::ShipLog);
        ctx.progress("Planning and writing it again with your note")
            .await;
        let report =
            pipeline::retry_story(&model, &env.http, &env.store, &env.skills, retry_id).await?;
        Done::of(&report)
    }
}

struct Remix(Env);

#[async_trait]
impl Handler for Remix {
    fn spec(&self) -> Spec {
        Spec {
            kind: REMIX,
            requeue: false,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let env = &self.0;
        let model = Labelled::new(&*env.model, ctx.task().lane, "Remixing a viral format")
            .task(Purpose::Post);
        ctx.progress("Looking for outlier posts").await;
        let stories = shiplog::remix::run(
            &model,
            &env.http,
            &env.store,
            &env.handle,
            chrono::Utc::now(),
            REMIXES_PER_PASS,
        )
        .await?;
        ctx.progress("Writing remixes").await;
        Done::of(&draft_made(env, &model, &model, &stories).await?)
    }
}

/// Reads the user's profile and its replies page, one read after the other.
struct RefreshOwn(Env);

#[async_trait]
impl Handler for RefreshOwn {
    fn spec(&self) -> Spec {
        Spec {
            kind: REFRESH_OWN,
            requeue: true,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let env = &self.0;
        let (bridge, read) = match ctx.task().lane {
            Lane::Background => (&env.background_bridge, XRead::scheduled(ReadPurpose::Own)),
            Lane::User | Lane::Interactive => (&env.bridge, XRead::by_user(ReadPurpose::Own)),
        };
        ctx.progress("Reading your posts, then your replies").await;
        let refreshed = xlab::refresh_profile(bridge, read, &env.store, &env.handle)
            .await
            .map_err(|error| match error {
                RefreshError::Bridge(error) => bridge_error(&error),
                RefreshError::Store(error) => TaskError::Fatal(error.to_string()),
            })?;
        // Whatever the read stored is measured now: features, percentiles, and the decisions
        // his own posts reveal.
        env.store.measure_posts(env.handle.clone()).await?;
        // His posts and replies join the voice corpus (the sources that are on).
        let never = env.store.never_mention().await?;
        env.store.copy_x_lines(env.handle.clone(), never).await?;
        Done::of(&refreshed)
    }
}

/// Reflects on the decisions nobody has reflected on yet, one model call each. The first of a
/// burst waits a minute in the queue, so the rest of the burst is read by the same task.
struct Reflect(Env);

#[async_trait]
impl Handler for Reflect {
    fn spec(&self) -> Spec {
        Spec {
            kind: REFLECT_KIND,
            requeue: true,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let env = &self.0;
        // What he decided leaves the machine only while learning may (`learning_to_cloud`).
        let model = Labelled::new(&*env.model, ctx.task().lane, "Learning from a decision")
            .task(Purpose::Learn);
        let never = env.store.never_mention().await?;
        let mut applied = Vec::new();
        while let Some(pending) = env.store.next_to_reflect().await? {
            ctx.progress("Reading one decision").await;
            let rules = env.store.rules().await?;
            match reflect::reflect(&model, &pending, &rules, &never).await {
                Ok(verdict) => {
                    let done = env
                        .store
                        .finish_reflection(pending.id, "learn route".to_owned(), verdict)
                        .await?;
                    applied.push(done.op);
                }
                Err(error @ WriteError::Model(_)) => return Err(write_error(&error)),
                Err(error) => {
                    // Unusable output would come back the same: leave this decision unread.
                    tracing::warn!(%error, decision = pending.id, "reflection output unusable");
                    env.store.skip_reflection(pending.id).await?;
                }
            }
        }
        Done::of(&applied)
    }
}

#[derive(Serialize)]
struct ReplyOpened {
    #[serde(flatten)]
    published: Published,
    /// What Asterick now looks for on X.
    attempt: Option<ReplyAttempt>,
}

#[derive(Deserialize)]
struct ComposePayload {
    post_id: String,
    text: String,
    suggestion_id: Option<i64>,
}

/// Opens X's composer with a chosen reply in it and starts looking for the reply on X. The
/// attempt opens even when the composer could not, as the user posts from the link instead.
struct Compose<C> {
    composer: C,
    store: Store,
}

#[async_trait]
impl<C: Composer> Handler for Compose<C> {
    fn spec(&self) -> Spec {
        Spec {
            kind: COMPOSE,
            requeue: false,
            cancellable: false,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let ComposePayload {
            post_id,
            text,
            suggestion_id,
        } = ctx.payload()?;
        let published = compose_reply(&self.composer, &post_id, &text)
            .await
            .map_err(|error| TaskError::Fatal(error.to_string()))?;
        self.store
            .open_reply_attempt(post_id.clone(), text, suggestion_id, chrono::Utc::now())
            .await?;
        Done::of(&ReplyOpened {
            published,
            attempt: self.store.reply_attempt(post_id).await?,
        })
    }
}

/// Reads a fresh post's pictures with the vision route; the notes are what the card shows and
/// what the reply writer is told later, so nothing is described twice.
struct Describe(Env);

#[async_trait]
impl Handler for Describe {
    fn spec(&self) -> Spec {
        Spec {
            kind: DESCRIBE,
            requeue: true,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let PostPayload { post_id } = ctx.payload()?;
        let env = &self.0;
        let Some(post) = env.store.candidate_post(post_id.clone()).await? else {
            return Done::of(&Value::Null);
        };
        let model = Labelled::new(&*env.model, ctx.task().lane, "Reading a post's pictures")
            .task(Purpose::Vision);
        ctx.progress("Describing the pictures").await;
        let work = seen::look(&model, &env.http, &env.store, &post);
        let seen = trace::scope(&env.store, format!("reply:{post_id}"), work).await;
        Done::of(&seen.notes)
    }
}

#[derive(Deserialize)]
struct SendPayload {
    post_id: String,
    text: String,
    suggestion_id: Option<i64>,
}

/// Send now: Comma presses Reply under the replies grant, with only the checks that are not his
/// call. A failed press fails the task, which the page shows.
struct SendNow(Env);

#[async_trait]
impl Handler for SendNow {
    fn spec(&self) -> Spec {
        Spec {
            kind: SEND,
            requeue: false,
            cancellable: false,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let SendPayload {
            post_id,
            text,
            suggestion_id,
        } = ctx.payload()?;
        let env = &self.0;
        let send = replies::SendCtx {
            store: &env.store,
            hands: &*env.hands,
            handle: &env.handle,
        };
        ctx.progress("Pressing Reply on X").await;
        let row = replies::send_for_you(&send, &post_id, &text, suggestion_id)
            .await
            .map_err(|error| TaskError::Fatal(error.to_string()))?;
        Done::of(&row)
    }
}

#[derive(Deserialize)]
struct PressPayload {
    draft_id: DraftId,
    text: Option<String>,
    press: Press,
}

/// Schedule now or Post now: Comma presses Schedule or Post under the posts grant.
struct PressNow(Env);

#[async_trait]
impl Handler for PressNow {
    fn spec(&self) -> Spec {
        Spec {
            kind: PRESS,
            requeue: false,
            cancellable: false,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let PressPayload {
            draft_id,
            text,
            press,
        } = ctx.payload()?;
        let env = &self.0;
        let settings = autopilot::published_settings();
        let posts_ctx = posts::Ctx {
            model: &*env.model,
            store: &env.store,
            hands: &*env.hands,
            http: &env.http,
            handle: &env.handle,
            settings: &settings,
        };
        ctx.progress("Pressing on X").await;
        let row = posts::press_for_you(&posts_ctx, draft_id, text, press, chrono::Utc::now())
            .await
            .map_err(|error| TaskError::Fatal(error.to_string()))?;
        Done::of(&row)
    }
}

#[derive(Serialize)]
struct Publication {
    #[serde(flatten)]
    published: Published,
    /// What Asterick will now look for on X.
    attempt: Option<PublishInfo>,
}

#[derive(Deserialize)]
struct PublishPayload {
    draft_id: DraftId,
    mode: PublishMode,
}

/// Opens the composer for an approved draft and starts looking for the post. Running as a task,
/// the attempt is opened even when the page that pressed Post has gone.
struct Publish {
    publisher: Arc<dyn Publisher>,
    store: Store,
}

#[async_trait]
impl Handler for Publish {
    fn spec(&self) -> Spec {
        Spec {
            kind: PUBLISH,
            requeue: false,
            cancellable: false,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let PublishPayload { draft_id, mode } = ctx.payload()?;
        let draft = self.store.approved_draft(draft_id).await?;
        let published = self
            .publisher
            .publish(&draft, mode)
            .await
            .map_err(|error| TaskError::Fatal(error.to_string()))?;
        self.store
            .open_attempt(draft_id, mode, chrono::Utc::now())
            .await?;
        Done::of(&Publication {
            published,
            attempt: self.store.draft(draft_id).await?.publish,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use chrono::Utc;
    use futures_util::stream;

    use super::*;
    use crate::engine::reply::tests::{Replier, candidate};
    use crate::model::{ChatRequest, ChatStream, ModelError};
    use crate::store::{STOPPED, TaskState};
    use crate::tasks::Runner;
    use crate::xlab::publish::{ApprovedDraft, Composed, PublishError};

    /// A model that never answers: the process dies while it waits.
    struct Silent;

    #[async_trait]
    impl ModelClient for Silent {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            std::future::pending().await
        }
    }

    /// A model that counts its requests and answers none of them.
    struct Counting(Arc<AtomicUsize>);

    #[async_trait]
    impl ModelClient for Counting {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(Box::pin(stream::empty()))
        }
    }

    /// Opens nothing: counts the calls, and never returns when `stuck`.
    struct Opener {
        calls: Arc<AtomicUsize>,
        stuck: bool,
    }

    #[async_trait]
    impl Composer for Opener {
        async fn compose(&self, _: Value) -> Option<Composed> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.stuck {
                std::future::pending::<()>().await;
            }
            Some(Composed {
                ok: true,
                gif_attached: false,
                note: String::new(),
            })
        }
    }

    /// A database file that is removed with it.
    struct TempDb(PathBuf);

    impl TempDb {
        fn new() -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            Self(
                std::env::temp_dir()
                    .join(format!("asterick-{}-{nanos}.sqlite", std::process::id())),
            )
        }
    }

    impl Drop for TempDb {
        fn drop(&mut self) {
            for suffix in ["", "-wal", "-shm"] {
                let mut name = self.0.clone().into_os_string();
                name.push(suffix);
                let _ = std::fs::remove_file(name);
            }
        }
    }

    /// Answers a reflection with one new rule, and keeps the system prompts it is asked with.
    struct Reflector;

    #[async_trait]
    impl ModelClient for Reflector {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let reply = json!({"op": "add", "rule_id": null, "about": "opener",
                               "text": "opens with a capital and no 'bro'"});
            Ok(Box::pin(stream::iter([
                Ok(crate::model::ChatEvent::TextDelta(reply.to_string())),
                Ok(crate::model::ChatEvent::Done {
                    finish: crate::model::FinishReason::Stop,
                    usage: None,
                }),
            ])))
        }
    }

    /// Keeps the instructions of the last request, and skips the story.
    struct Reading(Arc<std::sync::Mutex<String>>);

    #[async_trait]
    impl ModelClient for Reading {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            *self.0.lock().unwrap() = request.messages[0].text().to_owned();
            Ok(Box::pin(stream::iter([
                Ok(crate::model::ChatEvent::TextDelta(
                    r#"{"skip": "no"}"#.to_owned(),
                )),
                Ok(crate::model::ChatEvent::Done {
                    finish: crate::model::FinishReason::Stop,
                    usage: None,
                }),
            ])))
        }
    }

    #[tokio::test]
    async fn rejecting_a_draft_as_not_my_voice_leaves_a_scoped_line_for_the_next_one() {
        let store = Store::open_in_memory().unwrap();
        let draft = store
            .create_draft("bro this is wild".into(), Some("take".into()))
            .await
            .unwrap();
        store
            .reject_draft(draft, Some("not my voice".into()))
            .await
            .unwrap();
        // The task that will reflect is queued, a minute out so a burst is one task.
        let queued = store
            .tasks(crate::store::TaskFilter {
                kind: Some(REFLECT_KIND.to_owned()),
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(queued.len(), 1);
        assert!(queued[0].run_after <= Utc::now() + chrono::TimeDelta::seconds(61));

        let ctx = TaskCtx {
            task: queued[0].clone(),
            store: store.clone(),
        };
        Reflect(env(&store, Arc::new(Reflector)))
            .run(&ctx)
            .await
            .unwrap();

        // Live at once, as a candidate, with the decision behind it, for drafts of that kind.
        let rules = store.rules().await.unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].status, "candidate");
        assert_eq!(rules[0].scope_format.as_deref(), Some("take"));
        assert_eq!(rules[0].because.as_ref().unwrap()["reason"], "not my voice");
        let learned = store.learned_prompt("original", "other").await.unwrap();
        // The next draft of that kind and format reads it in its prompt.
        let seen = Arc::new(std::sync::Mutex::new(String::new()));
        crate::engine::write::write(
            &Reading(seen.clone()),
            "HEADLINE: a",
            "",
            &learned.text,
            "",
            &crate::engine::guidance::Guidance::plain(),
        )
        .await
        .unwrap();
        assert!(
            seen.lock()
                .unwrap()
                .contains("for take drafts: opens with a capital and no 'bro'")
        );
        // And nothing was left to reflect on.
        assert_eq!(store.unreflected().await.unwrap(), 0);
    }

    fn env(store: &Store, model: Arc<dyn ModelClient>) -> Env {
        let http = reqwest::Client::new();
        // Nothing listens here: the web search for context fails, which a suggestion survives.
        let bridge =
            BridgeClient::new(http.clone(), "http://127.0.0.1:9").with_ledger(store.clone());
        Env {
            model,
            store: store.clone(),
            background_bridge: bridge.clone(),
            hands: Arc::new(bridge.clone()),
            composer: Arc::new(bridge.clone()),
            bridge,
            http,
            skills: Arc::new(SkillLibrary::empty()),
            handle: "me".into(),
        }
    }

    async fn store_with_candidate(store: &Store) {
        store
            .seed_authors(vec![("xenovacom", true)], "me".into())
            .await
            .unwrap();
        candidate(store, "77", 2).await;
    }

    async fn count(store: &Store, sql: &'static str) -> i64 {
        store
            .call(move |conn| Ok(conn.query_row(sql, [], |row| row.get(0))?))
            .await
            .unwrap()
    }

    async fn running(store: &Store, id: i64) -> bool {
        store.task(id).await.unwrap().unwrap().state == TaskState::Running
    }

    async fn until(mut done: impl AsyncFnMut() -> bool) {
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while !done().await {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_restart_requeues_a_suggestion_and_fails_a_compose() {
        let db = TempDb::new();
        let composed = Arc::new(AtomicUsize::new(0));
        let (suggest, compose) = {
            let store = Store::open(&db.0).unwrap();
            store_with_candidate(&store).await;
            let handlers: Vec<Arc<dyn Handler>> = vec![
                Arc::new(Suggest {
                    env: env(&store, Arc::new(Silent)),
                    url: false,
                }),
                Arc::new(Compose {
                    composer: Opener {
                        calls: composed.clone(),
                        stuck: true,
                    },
                    store: store.clone(),
                }),
            ];
            let runner = Runner::new(store.clone(), handlers);
            let (suggest, _) = store
                .enqueue(suggest_task("77", "xenovacom"))
                .await
                .unwrap();
            let (compose, _) = store
                .enqueue(compose_task("77", "hello", None))
                .await
                .unwrap();
            let workers = [
                tokio::spawn({
                    let runner = runner.clone();
                    async move { runner.step(Pool::User).await }
                }),
                tokio::spawn({
                    let runner = runner.clone();
                    async move { runner.step(Pool::Io).await }
                }),
            ];
            until(async || running(&store, suggest.id).await && running(&store, compose.id).await)
                .await;
            // The process dies: both futures are dropped where they stand and nothing is recorded.
            for worker in workers {
                worker.abort();
                let _ = worker.await;
            }
            (suggest.id, compose.id)
        };

        let store = Store::open(&db.0).unwrap();
        let handlers: Vec<Arc<dyn Handler>> = vec![
            Arc::new(Suggest {
                env: env(&store, Arc::new(Replier)),
                url: false,
            }),
            Arc::new(Compose {
                composer: Opener {
                    calls: composed.clone(),
                    stuck: false,
                },
                store: store.clone(),
            }),
        ];
        let runner = Runner::new(store.clone(), handlers);
        runner.recover().await.unwrap();

        let again = store.task(suggest).await.unwrap().unwrap();
        assert_eq!(
            (again.state, again.attempts, again.progress),
            (TaskState::Queued, 1, None)
        );
        assert!(again.run_after <= Utc::now());
        let lost = store.task(compose).await.unwrap().unwrap();
        assert_eq!(
            (lost.state, lost.error.as_deref()),
            (TaskState::Failed, Some(STOPPED))
        );

        assert!(runner.step(Pool::User).await.unwrap());
        assert!(!runner.step(Pool::Io).await.unwrap());
        let done = store.task(suggest).await.unwrap().unwrap();
        assert_eq!((done.state, done.attempts), (TaskState::Done, 2));
        assert_eq!(
            count(&store, "SELECT COUNT(*) FROM reply_suggestions").await,
            1
        );
        assert_eq!(
            count(
                &store,
                "SELECT COUNT(*) FROM reply_candidates WHERE state = 'suggested'"
            )
            .await,
            1
        );
        assert_eq!(composed.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn composing_a_reply_opens_the_composer_and_an_attempt() {
        let store = Store::open_in_memory().unwrap();
        store_with_candidate(&store).await;
        let calls = Arc::new(AtomicUsize::new(0));
        let handler = Compose {
            composer: Opener {
                calls,
                stuck: false,
            },
            store: store.clone(),
        };
        let runner = Runner::new(store.clone(), vec![Arc::new(handler)]);
        let (task, _) = store
            .enqueue(compose_task("77", "does it run offline?", None))
            .await
            .unwrap();

        runner.step(Pool::Io).await.unwrap();
        let task = store.task(task.id).await.unwrap().unwrap();
        assert_eq!(task.state, TaskState::Done);
        let opened = task.result.unwrap();
        assert_eq!(opened["kind"], "opened_on_x");
        assert_eq!(opened["attempt"]["stage"], "posting");
        let fresh = store.fresh_posts("me".into()).await.unwrap();
        assert!(fresh[0].reply.is_some());
    }

    /// A publisher that takes its time, as Comma does when X is slow.
    struct Slow;

    #[async_trait]
    impl Publisher for Slow {
        async fn publish(
            &self,
            _: &ApprovedDraft,
            _: PublishMode,
        ) -> Result<Published, PublishError> {
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            Ok(Published::AwaitingUser {
                intent_url: "https://x.com/intent/post".into(),
            })
        }
    }

    #[tokio::test]
    async fn a_slow_publish_still_opens_its_attempt_after_the_page_has_gone() {
        let store = Store::open_in_memory().unwrap();
        let draft = store.create_draft("ship it".into(), None).await.unwrap();
        store.approve_draft(draft, "ship it".into()).await.unwrap();
        let runner = Runner::new(
            store.clone(),
            vec![Arc::new(Publish {
                publisher: Arc::new(Slow),
                store: store.clone(),
            })],
        );
        // Nobody waits for this task: the page that pressed Post is gone.
        let (task, _) = store
            .enqueue(publish_task(draft, PublishMode::Post))
            .await
            .unwrap();
        runner.step(Pool::Io).await.unwrap();

        assert_eq!(
            store.task(task.id).await.unwrap().unwrap().state,
            TaskState::Done
        );
        assert!(store.draft(draft).await.unwrap().publish.is_some());
    }

    #[tokio::test]
    async fn the_button_and_the_timer_share_one_engine_task_and_a_restart_does_not_rerun_it() {
        let store = Store::open_in_memory().unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let engine = |kind| {
            Arc::new(Engine {
                env: env(&store, Arc::new(Counting(calls.clone()))),
                kind,
            }) as Arc<dyn Handler>
        };
        let runner = Runner::new(store.clone(), vec![engine(NEXT), engine(STORY)]);

        let (timer, _) = store.enqueue(next_task(Lane::Background)).await.unwrap();
        let (button, deduped) = store.enqueue(next_task(Lane::User)).await.unwrap();
        assert!(deduped);
        assert_eq!((button.id, button.pool), (timer.id, Pool::User));
        assert!(runner.step(Pool::User).await.unwrap());
        assert!(!runner.step(Pool::Background).await.unwrap());
        let ran = store
            .tasks(crate::store::TaskFilter {
                kind: Some(NEXT.into()),
                ..Default::default()
            })
            .await
            .unwrap();
        // No story to draft is not a failure, and nothing was asked of the model.
        assert_eq!((ran.len(), ran[0].state), (1, TaskState::Done));

        let (drafting, _) = store.enqueue(story_task(5, false)).await.unwrap();
        store.claim_task(Pool::User, Utc::now()).await.unwrap();
        runner.recover().await.unwrap();
        assert!(!runner.step(Pool::User).await.unwrap());
        let stopped = store.task(drafting.id).await.unwrap().unwrap();
        assert_eq!(
            (stopped.state, stopped.error.as_deref()),
            (TaskState::Failed, Some(STOPPED))
        );
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }
}
