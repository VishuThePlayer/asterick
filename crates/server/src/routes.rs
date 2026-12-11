use std::sync::Arc;

use asterick_core::agent::{Agent, AgentError, AgentEvent};
use asterick_core::bridge::BridgeClient;
use asterick_core::engine::pipeline::{self, Report};
use asterick_core::engine::reply::{self, Suggestions};
use asterick_core::model::{GateSnapshot, Labelled, Lane, Message};
use asterick_core::store::{
    Draft, DraftId, FeedItem, PostSummary, Rule, SessionId, SessionSummary, StorySummary,
    SyncTrigger, TimedMessage,
};
use asterick_core::xlab::publish::{PublishMode, Published, Publisher};
use asterick_core::xlab::{self, Refreshed};
use axum::extract::Query;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::{any, delete, get, patch, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use futures_util::{Stream, StreamExt};
use serde::Deserialize;
use tokio::sync::{mpsc, watch};
use tokio_stream::wrappers::{BroadcastStream, IntervalStream, ReceiverStream, WatchStream};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::error::ApiError;
use crate::learning_sync::{LearningSync, SyncStatus};
use crate::system::{SystemMonitor, SystemSnapshot};

#[derive(Clone)]
pub struct AppState {
    pub agent: Arc<Agent>,
    /// Same model and store, X tools and prompt: serves the X Manager session.
    pub x_agent: Arc<Agent>,
    pub publisher: Arc<dyn Publisher>,
    pub handle: Arc<str>,
    pub bridge: BridgeClient,
    pub http: reqwest::Client,
    /// The model server's API root, probed by the status route.
    pub model_url: Arc<str>,
    /// The job engine sidecar's API root.
    pub jobs_url: Arc<str>,
    pub sync: LearningSync,
    pub monitor: SystemMonitor,
    pub gate: watch::Receiver<GateSnapshot>,
}

const LIST_LIMIT: usize = 100;

pub fn router(state: AppState, web_dir: &std::path::Path) -> Router {
    Router::new()
        .route("/api/sessions", get(list_sessions).post(create_session))
        .route("/api/sessions/{id}", delete(delete_session))
        .route("/api/x/session", get(x_session))
        .route("/api/status", get(status))
        .route("/api/jobs/{*path}", any(crate::jobs_proxy::forward))
        .route("/api/x/feed", get(x_feed))
        .route("/api/events", get(events))
        .route("/api/system", get(system))
        .route("/api/system/stream", get(system_stream))
        .route("/api/learning/sync", get(sync_status).post(sync_now))
        .route("/api/learning/sync/settings", put(sync_settings))
        .route("/api/learning/rules", get(list_rules).post(add_rule))
        .route(
            "/api/learning/rules/{id}",
            patch(update_rule).delete(delete_rule),
        )
        .route("/api/stories", get(list_stories))
        .route("/api/me/posts", get(my_posts))
        .route("/api/me/refresh", post(refresh_my_posts))
        .route("/api/engine/next", post(engine_next))
        .route("/api/replies/suggest", post(suggest_replies))
        .route("/api/engine/stories/{id}", post(engine_story))
        .route(
            "/api/sessions/{id}/messages",
            post(send_message).get(list_messages),
        )
        .route("/api/drafts", get(list_drafts).post(create_draft))
        .route("/api/drafts/{id}/approve", post(approve_draft))
        .route("/api/drafts/{id}/reject", post(reject_draft))
        .route("/api/drafts/{id}/publish", post(publish_draft))
        // Client-side routes (/today, /studio, …) all load the single-page app.
        .fallback_service(
            ServeDir::new(web_dir).fallback(ServeFile::new(web_dir.join("index.html"))),
        )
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

    let is_x = state.agent.store.session_kind(session).await? == "x_manager";
    let (agent, note) = if is_x {
        let brief = xlab::state_brief(&state.agent.store, &state.handle).await?;
        (Arc::clone(&state.x_agent), brief)
    } else {
        (Arc::clone(&state.agent), String::new())
    };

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
struct NewDraft {
    text: String,
    hook_type: Option<String>,
}

async fn create_draft(
    State(state): State<AppState>,
    Json(body): Json<NewDraft>,
) -> Result<Json<DraftId>, ApiError> {
    Ok(Json(
        state
            .agent
            .store
            .create_draft(body.text, body.hook_type)
            .await?,
    ))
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

async fn publish_draft(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    body: Option<Json<PublishRequest>>,
) -> Result<Json<Published>, ApiError> {
    let mode = body.map(|Json(request)| request.mode).unwrap_or_default();
    let draft = state.agent.store.approved_draft(id).await?;
    Ok(Json(state.publisher.publish(&draft, mode).await?))
}

async fn list_sessions(
    State(state): State<AppState>,
) -> Result<Json<Vec<SessionSummary>>, ApiError> {
    Ok(Json(state.agent.store.recent_sessions(LIST_LIMIT).await?))
}

async fn list_stories(State(state): State<AppState>) -> Result<Json<Vec<StorySummary>>, ApiError> {
    Ok(Json(state.agent.store.recent_stories(LIST_LIMIT).await?))
}

async fn my_posts(State(state): State<AppState>) -> Result<Json<Vec<PostSummary>>, ApiError> {
    let handle = state.handle.to_string();
    Ok(Json(
        state
            .agent
            .store
            .posts_by_handle(handle, LIST_LIMIT)
            .await?,
    ))
}

/// Reads the user's own profile once through the browser extension and stores the snapshot.
async fn refresh_my_posts(State(state): State<AppState>) -> Result<Json<Refreshed>, ApiError> {
    Ok(Json(
        xlab::refresh_profile(&state.bridge, &state.agent.store, &state.handle).await?,
    ))
}

/// Drafts the best story the engine has not handled yet. Takes a minute or two on a local model.
async fn engine_next(State(state): State<AppState>) -> Result<Json<Report>, ApiError> {
    let model = Labelled::new(&*state.agent.model, Lane::User, "Drafting a story");
    let report = pipeline::draft_next(&model, &state.http, &state.agent.store).await?;
    Ok(Json(report))
}

async fn engine_story(
    State(state): State<AppState>,
    Path(story_id): Path<i64>,
) -> Result<Json<Report>, ApiError> {
    let model = Labelled::new(&*state.agent.model, Lane::User, "Drafting a story");
    let report = pipeline::draft_story(&model, &state.http, &state.agent.store, story_id).await?;
    Ok(Json(report))
}

#[derive(Deserialize)]
struct ReplyRequest {
    url: String,
}

/// Reply options for someone else's post; the user sends the one they like from X itself.
async fn suggest_replies(
    State(state): State<AppState>,
    Json(body): Json<ReplyRequest>,
) -> Result<Json<Suggestions>, ApiError> {
    let model = Labelled::new(&*state.agent.model, Lane::User, "Suggesting replies");
    Ok(Json(
        reply::suggest(
            &model,
            &state.bridge,
            &state.agent.store,
            &state.handle,
            &body.url,
        )
        .await?,
    ))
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

/// What screens refresh from: new X Manager feed items, learning runs and the GPU queue.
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
    let learning = WatchStream::new(state.sync.changes())
        .map(|()| Event::default().json_data(serde_json::json!({ "type": "learning" })));
    let gate = WatchStream::new(state.gate).map(|gate| {
        Event::default().json_data(GateEvent {
            kind: "gate",
            gate: &gate,
        })
    });
    Sse::new(futures_util::stream::select(
        feed,
        futures_util::stream::select(learning, gate),
    ))
    .keep_alive(KeepAlive::default())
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
    let started = state.sync.start(SyncTrigger::Manual);
    let mut status = state.sync.status().await?;
    status.already_running = !started;
    Ok((StatusCode::ACCEPTED, Json(status)))
}

async fn system(State(state): State<AppState>) -> Json<SystemSnapshot> {
    Json(state.monitor.snapshot())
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

async fn delete_rule(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.delete_rule(id).await?;
    Ok(StatusCode::NO_CONTENT)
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
