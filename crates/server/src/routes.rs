use std::sync::Arc;

use asterick_core::agent::{Agent, AgentError, AgentEvent};
use asterick_core::bridge::{BridgeClient, READS_PER_DAY};
use asterick_core::engine::authors::Schedule;
use asterick_core::engine::pipeline;
use asterick_core::model::{GateSnapshot, Lane, Message};
use asterick_core::providers::{Router as ModelRouter, Usage};
use asterick_core::skills::SkillLibrary;
use asterick_core::store::{
    Draft, DraftId, FeedItem, NewTask, OwnHandle, PostSummary, ReadMeter, Report, Rule, SessionId,
    SessionSummary, Stage, SyncTrigger, Task, TaskEvent, TaskFilter, TaskState, TimedMessage,
};
use asterick_core::tasks::{CancelError, Runner, handlers};
use asterick_core::xlab::checker::{self, Preview, Rehearsal};
use asterick_core::xlab::publish::{self, PublishMode};
use axum::extract::Query;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, delete, get, patch, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use futures_util::{Stream, StreamExt};
use serde::Deserialize;
use tokio::sync::{Notify, mpsc, watch};
use tokio_stream::wrappers::{BroadcastStream, IntervalStream, ReceiverStream, WatchStream};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::abilities::Abilities;
use crate::config::Series;

use crate::error::ApiError;
use crate::learning_eval;
use crate::learning_sync::{LearningSync, SyncStatus};
use crate::system::{SystemMonitor, SystemSnapshot};

#[derive(Clone)]
pub struct AppState {
    /// The general chat agent; its model and store serve every route.
    pub agent: Arc<Agent>,
    pub abilities: Arc<Abilities>,
    pub skills: Arc<SkillLibrary>,
    /// The build-in-public series, when switched on.
    pub series: Option<Series>,
    pub runner: Arc<Runner>,
    pub handle: OwnHandle,
    pub bridge: BridgeClient,
    pub http: reqwest::Client,
    /// The model server's API root, probed by the status route.
    pub model_url: Arc<str>,
    /// The job engine sidecar's API root.
    pub jobs_url: Arc<str>,
    /// Wakes the checker that looks for posts sent to X.
    pub checker: Arc<Notify>,
    pub sync: LearningSync,
    pub monitor: SystemMonitor,
    pub gate: watch::Receiver<GateSnapshot>,
    pub reply_schedule: Schedule,
    /// Chooses the model provider for each request, and keeps the usage counters.
    pub router: Arc<ModelRouter>,
}

const LIST_LIMIT: usize = 100;

pub fn router(state: AppState, web_dir: &std::path::Path) -> Router {
    Router::new()
        .route("/api/sessions", get(list_sessions).post(create_session))
        .route("/api/sessions/{id}", delete(delete_session))
        .route("/api/x/session", get(x_session))
        .route("/api/status", get(status))
        .route("/api/jobs/{*path}", any(crate::jobs_proxy::forward))
        .route("/api/auth/session", get(crate::remote::session))
        .route("/api/auth/login", post(crate::remote::login))
        .route("/api/x/feed", get(x_feed))
        .route("/api/events", get(events))
        .route("/api/tasks", get(list_tasks))
        .route("/api/tasks/{id}", get(get_task))
        .route("/api/tasks/{id}/cancel", post(cancel_task))
        .route("/api/system", get(system))
        .route("/api/system/stream", get(system_stream))
        .route("/api/providers/usage", get(provider_usage))
        .route("/api/learning/sync", get(sync_status).post(sync_now))
        .route("/api/learning/sync/settings", put(sync_settings))
        .route("/api/learning/rules", get(list_rules).post(add_rule))
        .route("/api/learning/rules/{id}", patch(update_rule))
        .route("/api/learning/learner", get(learner_state))
        .route("/api/learning/ledger", get(rule_ledger))
        .route("/api/learning/eval", post(run_eval))
        .route("/api/me/posts", get(my_posts))
        .route("/api/me/refresh", post(refresh_my_posts))
        .route("/api/engine/next", post(engine_next))
        .route("/api/replies/suggest", post(suggest_replies))
        .route("/api/engine/stories/{id}", post(engine_story))
        .route("/api/engine/stories/{id}/quote", post(engine_quote))
        .route("/api/x/report", get(x_report))
        .merge(crate::replies::routes())
        .merge(crate::autopilot::routes())
        .merge(crate::knowledge::routes())
        .route(
            "/api/sessions/{id}/messages",
            post(send_message).get(list_messages),
        )
        .route("/api/drafts", get(list_drafts))
        .route("/api/drafts/{id}/approve", post(approve_draft))
        .route("/api/drafts/{id}/reject", post(reject_draft))
        .route("/api/drafts/{id}/publish", post(publish_draft))
        .route("/api/drafts/verify/preview", get(preview_verification))
        .route("/api/drafts/{id}/verify", post(verify_draft))
        .route("/api/drafts/{id}/posted", post(mark_posted))
        .route("/api/drafts/{id}/not-posted", post(mark_not_posted))
        .route("/api/drafts/{id}/restore-siblings", post(restore_siblings))
        // Client-side routes (/today, /studio, …) all load the single-page app.
        .fallback_service(
            ServeDir::new(web_dir).fallback(ServeFile::new(web_dir.join("index.html"))),
        )
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::remote::guard,
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn create_session(State(state): State<AppState>) -> Result<Json<SessionId>, ApiError> {
    Ok(Json(state.agent.store.create_session().await?))
}

async fn list_messages(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Result<Json<Vec<TimedMessage>>, ApiError> {
    Ok(Json(
        state.agent.store.session_messages_timed(session).await?,
    ))
}

#[derive(Deserialize)]
struct SendMessage {
    text: String,
}

/// Appends the user's message and streams the agent's run as server-sent events.
async fn send_message(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    Json(body): Json<SendMessage>,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>>>, ApiError> {
    state
        .agent
        .store
        .append(session, Message::User { content: body.text })
        .await?;

    let kind = state.agent.store.session_kind(session).await?;
    let agent = Arc::clone(state.abilities.for_kind(&kind));
    let note = state.abilities.note(&kind).await?;

    let (events, receiver) = mpsc::channel(64);
    tokio::spawn(async move {
        match agent.run(session, &note, &events).await {
            Ok(()) | Err(AgentError::Disconnected) => {}
            Err(error) => {
                tracing::warn!(%session, %error, "agent run failed");
                let failure = AgentEvent::Error {
                    message: error.to_string(),
                };
                if events.send(failure).await.is_err() {
                    tracing::debug!(%session, "client left before the error was delivered");
                }
            }
        }
    });

    let stream = ReceiverStream::new(receiver).map(|event| Event::default().json_data(event));
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

async fn list_drafts(State(state): State<AppState>) -> Result<Json<Vec<Draft>>, ApiError> {
    Ok(Json(state.agent.store.open_drafts().await?))
}

#[derive(Deserialize)]
struct Approval {
    text: String,
}

/// The user's approval, with their final text. This is the only route that approves drafts.
async fn approve_draft(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    Json(body): Json<Approval>,
) -> Result<(), ApiError> {
    Ok(state.agent.store.approve_draft(id, body.text).await?)
}

#[derive(Deserialize, Default)]
struct Rejection {
    reason: Option<String>,
}

async fn reject_draft(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    body: Option<Json<Rejection>>,
) -> Result<(), ApiError> {
    let reason = body.and_then(|Json(rejection)| rejection.reason);
    Ok(state.agent.store.reject_draft(id, reason).await?)
}

#[derive(Deserialize, Default)]
struct PublishRequest {
    #[serde(default)]
    mode: PublishMode,
}

/// How long a request waits for a task to finish before it answers with the running task.
const WAIT_FOR_TASK: std::time::Duration = std::time::Duration::from_secs(175);

#[derive(serde::Serialize)]
pub struct Queued {
    task: Task,
    /// An open task of the same work was already there, so nothing new was queued.
    deduped: bool,
}

/// Queues a task and answers at once with it.
pub async fn queue(state: &AppState, new: NewTask) -> Result<Response, ApiError> {
    let (task, deduped) = state.agent.store.enqueue(new).await?;
    Ok((StatusCode::ACCEPTED, Json(Queued { task, deduped })).into_response())
}

/// Queues a task and answers with its result when it ends within the wait, as the route used to.
/// A client that leaves does not stop the task.
pub async fn answer_when_done(state: &AppState, new: NewTask) -> Result<Response, ApiError> {
    let store = &state.agent.store;
    let (task, deduped) = store.enqueue(new).await?;
    let ended = tokio::time::timeout(WAIT_FOR_TASK, async {
        let mut changes = store.subscribe_tasks();
        loop {
            match store.task(task.id).await? {
                Some(task) if matches!(task.state, TaskState::Queued | TaskState::Running) => {
                    let _ = changes.recv().await;
                }
                other => break Ok::<_, ApiError>(other),
            }
        }
    })
    .await;
    match ended {
        Ok(Ok(Some(task))) => match (task.state, task.error, task.result) {
            (TaskState::Done, _, result) => Ok(Json(result).into_response()),
            (_, error, _) => Err(ApiError::TaskFailed(
                error.unwrap_or_else(|| "The task did not finish".into()),
            )),
        },
        Ok(Ok(None)) => Err(CancelError::Unknown(task.id).into()),
        Ok(Err(error)) => Err(error),
        Err(_) => Ok((StatusCode::ACCEPTED, Json(Queued { task, deduped })).into_response()),
    }
}

/// Opens X's composer with the draft and starts looking for the post it will become. The work
/// is a task, so the attempt is opened even if this page goes away while Comma is slow; the
/// answer waits for it so the page can fall back to the compose link.
async fn publish_draft(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    body: Option<Json<PublishRequest>>,
) -> Result<Response, ApiError> {
    let mode = body.map(|Json(request)| request.mode).unwrap_or_default();
    let draft = state.agent.store.approved_draft(id).await?;
    publish::validate(&draft, mode)?;
    answer_when_done(&state, handlers::publish_task(id, mode)).await
}

/// The matcher over stored posts for every approved draft. Reads nothing and writes nothing.
async fn preview_verification(
    State(state): State<AppState>,
) -> Result<Json<Vec<Preview>>, ApiError> {
    Ok(Json(
        checker::preview(&state.agent.store, &state.handle).await?,
    ))
}

#[derive(Deserialize, Default)]
struct VerifyQuery {
    /// Judge a fresh read without keeping anything.
    #[serde(default)]
    dry_run: bool,
    /// Moves the window of candidate posts back, to test against posts that are already old.
    since: Option<DateTime<Utc>>,
}

#[derive(serde::Serialize)]
#[serde(untagged)]
enum Verification {
    Rehearsal(Rehearsal),
    Draft(Box<Draft>),
}

/// Asks for a check now. The checker makes the read; this only brings the check forward, so
/// pressing it twice reads X once. A dry run reads X here, judges it and forgets it.
async fn verify_draft(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    Query(query): Query<VerifyQuery>,
) -> Result<Json<Verification>, ApiError> {
    let store = &state.agent.store;
    if query.dry_run {
        let rehearsal =
            checker::rehearse(store, &state.bridge, &state.handle, id, query.since).await?;
        return Ok(Json(Verification::Rehearsal(rehearsal)));
    }
    if store.draft(id).await?.stage != Stage::Posted {
        store.check_now(id, Utc::now()).await?;
        if query.since.is_some() {
            checker::settle(store, &state.handle, Some(id), query.since).await?;
        } else {
            state.checker.notify_one();
        }
    }
    Ok(Json(Verification::Draft(Box::new(store.draft(id).await?))))
}

#[derive(Deserialize, Default)]
struct PostedRequest {
    /// The post's link, or its status id.
    url: Option<String>,
    post_id: Option<String>,
}

/// The user says the draft is on X, with the post's link when they have it.
async fn mark_posted(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    body: Option<Json<PostedRequest>>,
) -> Result<Json<Draft>, ApiError> {
    let request = body.map(|Json(request)| request).unwrap_or_default();
    let store = &state.agent.store;
    store
        .mark_posted(id, request.url.or(request.post_id), state.handle.clone())
        .await?;
    Ok(Json(store.draft(id).await?))
}

#[derive(Deserialize, Default)]
struct NotPostedRequest {
    /// Turns down this possible match instead of the whole attempt.
    declined: Option<String>,
}

async fn mark_not_posted(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    body: Option<Json<NotPostedRequest>>,
) -> Result<Json<Draft>, ApiError> {
    let request = body.map(|Json(request)| request).unwrap_or_default();
    let store = &state.agent.store;
    match request.declined {
        Some(post) => store.decline_candidate(id, post).await?,
        None => store.cancel_attempt(id).await?,
    }
    Ok(Json(store.draft(id).await?))
}

#[derive(serde::Serialize)]
struct Restored {
    restored: usize,
}

async fn restore_siblings(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
) -> Result<Json<Restored>, ApiError> {
    Ok(Json(Restored {
        restored: state.agent.store.restore_siblings(id).await?,
    }))
}

async fn list_sessions(
    State(state): State<AppState>,
) -> Result<Json<Vec<SessionSummary>>, ApiError> {
    Ok(Json(state.agent.store.recent_sessions(LIST_LIMIT).await?))
}

async fn my_posts(State(state): State<AppState>) -> Result<Json<Vec<PostSummary>>, ApiError> {
    Ok(Json(
        state
            .agent
            .store
            .own_posts(state.handle.clone(), LIST_LIMIT)
            .await?,
    ))
}

/// Queues a read of the user's own profile through the browser extension.
async fn refresh_my_posts(State(state): State<AppState>) -> Result<Response, ApiError> {
    queue(&state, handlers::refresh_own_task(Lane::User)).await
}

/// Queues drafting the best story the engine has not handled yet. A minute or two on a local
/// model.
async fn engine_next(State(state): State<AppState>) -> Result<Response, ApiError> {
    queue(&state, handlers::next_task(Lane::User)).await
}

async fn engine_story(
    State(state): State<AppState>,
    Path(story_id): Path<i64>,
) -> Result<Response, ApiError> {
    if state.agent.store.story_items(story_id).await?.is_empty() {
        return Err(pipeline::PipelineError::EmptyStory(story_id).into());
    }
    queue(&state, handlers::story_task(story_id, false)).await
}

/// Queues quote drafts of a story that is an X post. Nothing is sent: the drafts land in the
/// Queue and the user presses Quote and then Post there.
async fn engine_quote(
    State(state): State<AppState>,
    Path(story_id): Path<i64>,
) -> Result<Response, ApiError> {
    pipeline::ensure_quotable(&state.agent.store, story_id).await?;
    queue(&state, handlers::story_task(story_id, true)).await
}

#[derive(serde::Serialize)]
struct XReport {
    #[serde(flatten)]
    report: Report,
    reads: ReadMeter,
    read_limit: u32,
}

/// What the user's posts earned, with plain counts and medians, and how many X reads were made.
async fn x_report(State(state): State<AppState>) -> Result<Json<XReport>, ApiError> {
    let store = &state.agent.store;
    Ok(Json(XReport {
        report: store.report(state.handle.clone()).await?,
        reads: store.x_read_meter().await?,
        read_limit: READS_PER_DAY,
    }))
}

#[derive(Deserialize)]
struct ReplyRequest {
    url: String,
}

/// Queues reply options for someone else's post; the user sends the one they like from X.
async fn suggest_replies(
    State(state): State<AppState>,
    Json(body): Json<ReplyRequest>,
) -> Result<Response, ApiError> {
    queue(&state, handlers::suggest_url_task(&body.url)?).await
}

async fn x_session(State(state): State<AppState>) -> Result<Json<SessionId>, ApiError> {
    Ok(Json(state.agent.store.x_manager_session().await?))
}

async fn delete_session(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.delete_session(session).await?;
    Ok(StatusCode::NO_CONTENT)
}

const FEED_PAGE: usize = 50;

#[derive(Deserialize)]
struct FeedQuery {
    before: Option<DateTime<Utc>>,
    limit: Option<usize>,
}

async fn x_feed(
    State(state): State<AppState>,
    Query(query): Query<FeedQuery>,
) -> Result<Json<Vec<FeedItem>>, ApiError> {
    let limit = query.limit.unwrap_or(FEED_PAGE).min(FEED_PAGE);
    Ok(Json(state.agent.store.feed(query.before, limit).await?))
}

/// What screens refresh from: new X Manager feed items, draft and post changes, learning runs and
/// the GPU queue.
async fn events(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, axum::Error>>> {
    let feed =
        BroadcastStream::new(state.agent.store.subscribe_feed()).filter_map(|kind| async move {
            // A lagged receiver skipped some notices; the next one still triggers a full reload.
            kind.ok().map(|kind| {
                Event::default().json_data(serde_json::json!({ "type": "feed", "kind": kind }))
            })
        });
    // A lagged receiver missed some changes; one more reload covers them.
    let drafts = BroadcastStream::new(state.agent.store.subscribe_drafts())
        .map(|_| Event::default().json_data(serde_json::json!({ "type": "drafts" })));
    let learning = WatchStream::new(state.sync.changes())
        .map(|()| Event::default().json_data(serde_json::json!({ "type": "learning" })));
    let gate = WatchStream::new(state.gate).map(|gate| {
        Event::default().json_data(GateEvent {
            kind: "gate",
            gate: &gate,
        })
    });
    // A lagged receiver missed some changes; the screen fetches the active tasks when it
    // reconnects, and the next event corrects the rest.
    let tasks =
        BroadcastStream::new(state.agent.store.subscribe_tasks()).filter_map(|event| async move {
            event.ok().map(|event| {
                Event::default().json_data(TaskNotice {
                    kind: "task",
                    event,
                })
            })
        });
    Sse::new(futures_util::stream::select(
        feed,
        futures_util::stream::select(
            drafts,
            futures_util::stream::select(learning, futures_util::stream::select(gate, tasks)),
        ),
    ))
    .keep_alive(KeepAlive::default())
}

#[derive(serde::Serialize)]
struct TaskNotice {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(flatten)]
    event: TaskEvent,
}

#[derive(Deserialize)]
struct TaskQuery {
    kind: Option<String>,
    /// A state, or `active` for queued and running.
    state: Option<String>,
    owner: Option<String>,
    limit: Option<usize>,
}

async fn list_tasks(
    State(state): State<AppState>,
    Query(query): Query<TaskQuery>,
) -> Result<Json<Vec<Task>>, ApiError> {
    let filter = TaskFilter {
        kind: query.kind,
        state: query.state,
        owner: query.owner,
        limit: query.limit.map(|limit| limit.min(LIST_LIMIT)),
    };
    Ok(Json(state.agent.store.tasks(filter).await?))
}

async fn get_task(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Task>, ApiError> {
    let task = state.agent.store.task(id).await?;
    Ok(Json(task.ok_or(CancelError::Unknown(id))?))
}

async fn cancel_task(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Task>, ApiError> {
    Ok(Json(state.runner.cancel(id).await?))
}

#[derive(serde::Serialize)]
struct GateEvent<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(flatten)]
    gate: &'a GateSnapshot,
}

async fn sync_status(State(state): State<AppState>) -> Result<Json<SyncStatus>, ApiError> {
    Ok(Json(state.sync.status().await?))
}

#[derive(Deserialize)]
struct SyncSettings {
    auto: bool,
    every_minutes: u64,
}

async fn sync_settings(
    State(state): State<AppState>,
    Json(body): Json<SyncSettings>,
) -> Result<Json<SyncStatus>, ApiError> {
    state
        .sync
        .set_schedule(body.auto, body.every_minutes)
        .await?;
    Ok(Json(state.sync.status().await?))
}

/// Starts a learning run and returns at once; the run's progress arrives as events.
async fn sync_now(
    State(state): State<AppState>,
) -> Result<(StatusCode, Json<SyncStatus>), ApiError> {
    let started = state.sync.start(SyncTrigger::Manual).await?;
    let mut status = state.sync.status().await?;
    status.already_running = !started;
    Ok((StatusCode::ACCEPTED, Json(status)))
}

async fn system(State(state): State<AppState>) -> Json<SystemSnapshot> {
    Json(state.monitor.snapshot())
}

/// What each model did today, who served each kind of work, and the routes.
async fn provider_usage(State(state): State<AppState>) -> Result<Json<Usage>, ApiError> {
    Ok(Json(state.router.usage().await?))
}

const SYSTEM_EVERY: std::time::Duration = std::time::Duration::from_secs(2);

/// A snapshot every two seconds. While this stream is open the monitor samples programs, memory
/// and the model; it stops shortly after the last stream closes.
async fn system_stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, axum::Error>>> {
    let watching = state.monitor.watch();
    let monitor = state.monitor;
    let ticks = IntervalStream::new(tokio::time::interval(SYSTEM_EVERY));
    let stream = ticks.map(move |_| {
        let _ = &watching;
        Event::default().json_data(monitor.snapshot())
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

/// How many ledger rows the Learned page asks for.
const LEDGER_ROWS: usize = 30;

async fn list_rules(State(state): State<AppState>) -> Result<Json<Vec<Rule>>, ApiError> {
    Ok(Json(state.agent.store.rules().await?))
}

#[derive(Deserialize)]
struct NewRule {
    file: String,
    text: String,
}

async fn add_rule(
    State(state): State<AppState>,
    Json(body): Json<NewRule>,
) -> Result<Json<i64>, ApiError> {
    Ok(Json(
        state
            .agent
            .store
            .add_user_rule(body.file, body.text)
            .await?,
    ))
}

#[derive(Deserialize)]
struct RuleChange {
    text: Option<String>,
    status: Option<String>,
}

async fn update_rule(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<RuleChange>,
) -> Result<StatusCode, ApiError> {
    state
        .agent
        .store
        .update_rule(id, body.text, body.status)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// His voice profile, the house rules his data supports and how the last offline test went.
async fn learner_state(
    State(state): State<AppState>,
) -> Result<Json<learning_eval::Learner>, ApiError> {
    Ok(Json(learning_eval::learner(&state.agent.store).await?))
}

/// The newest changes to the rules, and the ones that were refused.
async fn rule_ledger(
    State(state): State<AppState>,
) -> Result<Json<Vec<asterick_core::store::LedgerRow>>, ApiError> {
    Ok(Json(state.agent.store.ledger(LEDGER_ROWS).await?))
}

/// Queues the offline test of the waiting voice profile now, instead of tonight.
async fn run_eval(State(state): State<AppState>) -> Result<Response, ApiError> {
    queue(&state, learning_eval::task(Lane::User)).await
}

#[derive(serde::Serialize)]
struct Status {
    model: bool,
    bridge: bool,
}

/// Whether the model server and the browser extension answer, for the UI's status dots.
async fn status(State(state): State<AppState>) -> Json<Status> {
    let models = format!("{}/models", state.model_url.trim_end_matches('/'));
    let model = state.http.get(models).timeout(STATUS_TIMEOUT).send();
    let (model, bridge) = tokio::join!(model, state.bridge.is_connected());
    Json(Status {
        model: model.is_ok_and(|response| response.status().is_success()),
        bridge,
    })
}

const STATUS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
