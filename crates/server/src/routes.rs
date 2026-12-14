use std::sync::Arc;

use asterick_core::agent::{Agent, AgentError, AgentEvent};
use asterick_core::bridge::{BridgeClient, READS_PER_DAY};
use asterick_core::engine::authors::Schedule;
use asterick_core::engine::pipeline;
use asterick_core::model::{GateSnapshot, Lane, Message};
use asterick_core::providers::{Router as ModelRouter, Usage};
use asterick_core::skills::SkillLibrary;
use asterick_core::store::{
    Draft, DraftId, FeedItem, FeedKind, NewTask, OwnHandle, ReadMeter, Report, SessionId,
    SessionSummary, Stage, Task, TaskEvent, TaskFilter, TaskState, TimedMessage,
};
use asterick_core::tasks::{CancelError, Runner, handlers};
use asterick_core::xlab::checker::{self, Rehearsal};
use asterick_core::xlab::publish::{self, PublishMode};
use axum::extract::Query;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use futures_util::{Stream, StreamExt};
use serde::Deserialize;
use tokio::sync::{Notify, broadcast, mpsc, watch};
use tokio_stream::wrappers::{BroadcastStream, IntervalStream, WatchStream};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::abilities::Abilities;

use crate::error::ApiError;
use crate::learning_sync::LearningSync;
use crate::live::{Head, LiveRuns, RunNotice};
use crate::system::{SystemMonitor, SystemSnapshot};

#[derive(Clone)]
pub struct AppState {
    /// The general chat agent; its model and store serve every route.
    pub agent: Arc<Agent>,
    pub abilities: Arc<Abilities>,
    pub skills: Arc<SkillLibrary>,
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
    /// Which models do which job, as changed from the app.
    pub routing: Arc<crate::routing::RoutingService>,
    /// The ship log: where screenshots go, and whether the home feed is read.
    pub ship_log: Arc<crate::shiplog::ShipLog>,
    /// Where exports are dropped for the voice corpus.
    pub voice_dir: Arc<std::path::PathBuf>,
    /// How the search watch is set up.
    pub x_search: Arc<crate::searches::Info>,
    /// Where local clones live, so a GitHub sync finds them.
    pub clone_root: Arc<std::path::PathBuf>,
    /// `[chat] models`: what the chat picker offers first.
    pub chat_models: Arc<Vec<String>>,
    /// Chat runs in flight, so a page opened mid-turn can watch the rest and stop it.
    pub live: Arc<LiveRuns>,
    /// Relay's API root (`http://127.0.0.1:8799/v1`) and the caller name it counts by, for
    /// Neon's health, pause state and kept chats.
    pub relay_url: Arc<str>,
    pub relay_caller: Arc<str>,
    /// `[neon]`: the bridge Neon's health, pause state and kept chats are read from directly,
    /// unless `via = "relay"`.
    pub neon: Arc<asterick_core::providers::NeonConfig>,
    /// Where a backup is made before the trash is purged.
    pub backups: Arc<std::path::PathBuf>,
    /// The last probe of the local model server, shared by every route that asks.
    pub local_up: Arc<UpCache>,
}

/// How long one probe of the local model stands for.
const PROBE_FOR: std::time::Duration = std::time::Duration::from_secs(10);
/// A port nothing listens on can take 2 s to refuse on Windows; a local server answers far sooner.
const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(300);

/// One probe of the local model for everyone who asks within [`PROBE_FOR`]: the status poll, the
/// model picker and the routing page share it, and callers arriving mid-probe wait for its answer.
#[derive(Default)]
pub struct UpCache {
    last: tokio::sync::Mutex<Option<(std::time::Instant, bool)>>,
}

impl UpCache {
    pub async fn get_or<F>(&self, probe: impl FnOnce() -> F) -> bool
    where
        F: Future<Output = bool>,
    {
        let mut last = self.last.lock().await;
        if let Some((at, up)) = *last
            && at.elapsed() < PROBE_FOR
        {
            return up;
        }
        let up = probe().await;
        *last = Some((std::time::Instant::now(), up));
        up
    }
}

const LIST_LIMIT: usize = 100;

pub fn router(state: AppState, web_dir: &std::path::Path) -> Router {
    Router::new()
        .route("/api/sessions", get(list_sessions).post(create_session))
        .merge(crate::trash::routes())
        .route("/api/status", get(status))
        .route("/api/jobs/{*path}", any(crate::jobs_proxy::forward))
        .route("/api/auth/session", get(crate::remote::session))
        .route("/api/auth/login", post(crate::remote::login))
        .route("/api/x/feed", get(x_feed))
        .route("/api/events", get(events))
        .route("/api/tasks", get(list_tasks))
        .route("/api/tasks/{id}", get(get_task).delete(dismiss_task))
        .route("/api/tasks/{id}/cancel", post(cancel_task))
        .route("/api/system", get(system))
        .route("/api/system/stream", get(system_stream))
        .route("/api/providers/usage", get(provider_usage))
        .route("/api/me/refresh", post(refresh_my_posts))
        .route("/api/replies/suggest", post(suggest_replies))
        .route("/api/engine/stories/{id}", post(engine_story))
        .route("/api/engine/stories/{id}/quote", post(engine_quote))
        .route("/api/x/report", get(x_report))
        .merge(crate::replies::routes())
        .merge(crate::searches::routes())
        .merge(crate::autopilot::routes())
        .merge(crate::learning::routes())
        .merge(crate::xpages::routes())
        .merge(crate::voice::routes())
        .merge(crate::knowledge::routes())
        .merge(crate::shiplog::routes())
        .merge(crate::bip::routes())
        .merge(crate::chat::routes())
        .merge(crate::neon::routes())
        .merge(crate::aistudio::routes())
        .merge(crate::permissions::routes())
        .merge(crate::worktree::routes())
        .merge(crate::routing::routes())
        .route(
            "/api/sessions/{id}/messages",
            post(send_message).get(list_messages),
        )
        .route("/api/sessions/{id}/continue", post(continue_reply))
        .route("/api/sessions/{id}/again", post(ask_again))
        .route("/api/sessions/{id}/artifacts/save", post(save_artifact))
        .route("/api/sessions/{id}/live", get(live_run))
        .route("/api/sessions/{id}/stop", post(stop_run))
        .route("/api/drafts/{id}/approve", post(approve_draft))
        .route("/api/drafts/{id}/reject", post(reject_draft))
        .route("/api/drafts/{id}/publish", post(publish_draft))
        .route("/api/drafts/{id}/verify", post(verify_draft))
        .route("/api/drafts/{id}/posted", post(mark_posted))
        .route("/api/drafts/{id}/not-posted", post(mark_not_posted))
        .route("/api/drafts/{id}/restore-siblings", post(restore_siblings))
        // Client-side routes (/today, /studio, …) all load the single-page app.
        .fallback_service(
            ServeDir::new(web_dir).fallback(ServeFile::new(web_dir.join("index.html"))),
        )
        // Inside the guard: a refused request never reads the database.
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::trash::gate,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::remote::guard,
        ))
        // Brotli or gzip for whatever the browser takes; server-sent events are never buffered (the default predicate
        // leaves text/event-stream, images and tiny bodies alone).
        .layer(tower_http::compression::CompressionLayer::new())
        .layer(axum::middleware::from_fn(cache_headers))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Hashed build files are kept for a year; the page itself is checked every time, so a new build is seen at once.
async fn cache_headers(request: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let path = request.uri().path().to_owned();
    let mut response = next.run(request).await;
    let html = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|kind| kind.starts_with("text/html"));
    let ok = response.status().is_success();
    let headers = response.headers_mut();
    if let Some(value) = cache_value(&path, ok, html)
        && !headers.contains_key(axum::http::header::CACHE_CONTROL)
    {
        headers.insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static(value),
        );
    }
    response
}

/// The `cache-control` of a page or build file: a year for a hashed file that was found (a missing one falls back to
/// the page, which must not be kept), `no-cache` for the page. None for the API, which says its own.
pub(crate) fn cache_value(path: &str, ok: bool, html: bool) -> Option<&'static str> {
    if path.starts_with("/api/") {
        None
    } else if path.starts_with("/assets/") && ok && !html {
        Some("public, max-age=31536000, immutable")
    } else {
        Some("no-cache")
    }
}

/// A new chat. A repeat with the same `Idempotency-Key` returns the chat the first one made.
/// What a new chat starts with, so the first message needs one round trip: its choice and its
/// working folder. Both optional; an empty body makes a plain chat.
#[derive(Debug, Default, Deserialize)]
struct NewSession {
    #[serde(default)]
    choice: Option<crate::chat::ChoiceChange>,
    #[serde(default)]
    workdir: Option<String>,
}

async fn create_session(
    State(state): State<AppState>,
    caller: Option<axum::Extension<crate::remote::Caller>>,
    headers: axum::http::HeaderMap,
    body: Option<Json<NewSession>>,
) -> Result<Json<SessionId>, ApiError> {
    let caller = crate::trash::caller_of(caller.as_deref(), &headers);
    let setup = body.map(|Json(setup)| setup).unwrap_or_default();
    // The folder is checked before the chat is made, so a bad one leaves no empty chat behind.
    let workdir = match setup.workdir.filter(|text| !text.trim().is_empty()) {
        Some(text) => Some(crate::chat::checked_workdir(&state, &text)?),
        None => None,
    };
    let id = state.agent.store.create_session_by(caller).await?;
    if let Some(choice) = setup.choice {
        crate::chat::apply(&state, id, choice).await?;
    }
    if workdir.is_some() {
        state.agent.store.set_chat_workdir(id, workdir).await?;
    }
    Ok(Json(id))
}

/// The chat's log, with an `ETag` of its bytes: a refetch on window focus that finds nothing new is a 304 with no body.
async fn list_messages(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    headers: axum::http::HeaderMap,
) -> Result<Response, ApiError> {
    let log: Vec<TimedMessage> = state.agent.store.session_messages_timed(session).await?;
    let body = serde_json::to_vec(&log).map_err(|error| {
        ApiError::from(asterick_core::store::StoreError::Invalid(error.to_string()))
    })?;
    let tag = format!("\"{:016x}-{}\"", fnv1a(&body), body.len());
    let fresh = headers
        .get(axum::http::header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|seen| {
            seen.split(',')
                .any(|one| one.trim().trim_start_matches("W/") == tag)
        });
    // Kept by the browser but asked about every time, so the page never reads a stale log.
    let revalidate = (axum::http::header::CACHE_CONTROL, "no-cache".to_owned());
    let etag = (axum::http::header::ETAG, tag);
    if fresh {
        return Ok((StatusCode::NOT_MODIFIED, [etag, revalidate]).into_response());
    }
    let kind = (
        axum::http::header::CONTENT_TYPE,
        "application/json".to_owned(),
    );
    Ok(([etag, kind, revalidate], body).into_response())
}

/// FNV-1a over the bytes: a stable, fast fingerprint for an `ETag` (not a security hash).
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

#[derive(Deserialize)]
struct SendMessage {
    #[serde(default)]
    text: String,
    /// Try again after a failed or stopped run: his last message is answered where it stands,
    /// with the tool steps that finished kept. No text is sent.
    #[serde(default)]
    retry: bool,
    /// The model picked for this chat (`auto` or a route step), saved on the session.
    #[serde(default)]
    model: Option<String>,
    /// `off`, `low` or `high`, saved on the session.
    #[serde(default)]
    thinking: Option<String>,
    /// Pictures of this chat he put in the message ("Use in next message"), by id.
    #[serde(default)]
    attachments: Vec<String>,
}

/// Streams the agent's answer to the user's message as server-sent events. The message is
/// stored once a model has taken it, so one no model answered is not left in the chat.
async fn send_message(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    Json(body): Json<SendMessage>,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>>>, ApiError> {
    if body.model.is_some() || body.thinking.is_some() {
        let change = crate::chat::ChoiceChange {
            model: body.model,
            thinking: body.thinking,
            ..crate::chat::ChoiceChange::default()
        };
        crate::chat::apply(&state, session, change).await?;
    }
    if body.retry {
        return stream_run(&state, session, Run::Retry).await;
    }
    let mut content = body.text;
    // A picture he attached is named in his message, so a model can see which one he means and
    // pass it to generate_image as from_image. Never the bytes.
    for id in body.attachments.iter().take(6) {
        let Some(image) = state.agent.store.chat_image(session, id).await? else {
            return Err(asterick_core::store::StoreError::Invalid(format!(
                "there is no picture {id} in this chat"
            ))
            .into());
        };
        let prompt = if image.prompt.is_empty() {
            String::new()
        } else {
            format!(", \"{}\"", image.prompt.replace('"', "'"))
        };
        content = format!(
            "{content}\n\n[attached image {}: {}x{}{prompt}]",
            image.id, image.width, image.height
        );
    }
    let user = Message::User { content };
    stream_run(&state, session, Run::Answer(user)).await
}

#[derive(Deserialize, Default)]
struct AgainBody {
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    thinking: Option<String>,
}

/// Ask again (and Retry on another model): the newest answer is kept as an earlier version,
/// and the question is answered anew, streamed like a message.
async fn ask_again(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    body: Option<Json<AgainBody>>,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>>>, ApiError> {
    let body = body.map(|Json(body)| body).unwrap_or_default();
    if body.model.is_some() || body.thinking.is_some() {
        let change = crate::chat::ChoiceChange {
            model: body.model,
            thinking: body.thinking,
            ..crate::chat::ChoiceChange::default()
        };
        crate::chat::apply(&state, session, change).await?;
    }
    stream_run(&state, session, Run::Again).await
}

/// Carries on the session's last reply where the output limit cut it off (the Continue button),
/// streamed like an answer.
async fn continue_reply(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>>>, ApiError> {
    stream_run(&state, session, Run::Continue).await
}

#[derive(Deserialize)]
struct ArtifactFile {
    path: String,
    content: String,
}

#[derive(Deserialize)]
struct SaveArtifact {
    files: Vec<ArtifactFile>,
    /// Only part of it could be read (a Canvas): the permission card says so.
    #[serde(default)]
    incomplete: bool,
}

/// Save to folder: an artifact's files written through `write_file`, streamed like a reply so its
/// permission questions show. 409 `no_workdir` when the chat has no working folder (the UI opens
/// the folder picker); 400 for a path that could leave the folder or too many or too big files.
async fn save_artifact(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    Json(body): Json<SaveArtifact>,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>>>, ApiError> {
    use asterick_core::artifacts::{MAX_FILE_BYTES, MAX_FILES, safe_path};
    if state
        .agent
        .store
        .chat_setup(session)
        .await?
        .workdir
        .is_none()
    {
        return Err(ApiError::Conflict(
            "no_workdir: pick a working folder for this chat first".to_owned(),
        ));
    }
    if body.files.is_empty() || body.files.len() > MAX_FILES {
        return Err(bad_request(format!(
            "an artifact saves 1 to {MAX_FILES} files"
        )));
    }
    let mut files = Vec::with_capacity(body.files.len());
    for file in body.files {
        let Some(path) = safe_path(&file.path) else {
            return Err(bad_request(format!(
                "{} is not a path inside the working folder",
                file.path
            )));
        };
        if file.content.len() > MAX_FILE_BYTES {
            return Err(bad_request(format!("{path} is over 512 KB")));
        }
        files.push((path, file.content));
    }
    stream_run(&state, session, Run::Save(files, body.incomplete)).await
}

fn bad_request(why: String) -> ApiError {
    asterick_core::store::StoreError::Invalid(why).into()
}

/// What a streamed agent run does.
pub(crate) enum Run {
    Answer(Message),
    /// Try again: his last message, which has no final answer, answered from the log as it
    /// stands. 409 when it already has one.
    Retry,
    /// Ask again: the newest answer is kept as an earlier version and the question answered anew.
    Again,
    Continue,
    /// Save to folder: (path, content) of each file, and whether it may be incomplete.
    Save(Vec<(String, String)>, bool),
    /// The Image chip: a picture with no chat-model step.
    Draw(asterick_core::images::DrawArgs),
    /// A picture saved into the working folder, under an optional name.
    SaveImage {
        image: String,
        name: Option<String>,
    },
}

pub(crate) async fn stream_run(
    state: &AppState,
    session: SessionId,
    run: Run,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>> + use<>>, ApiError> {
    let kind = state.agent.store.session_kind(session).await?;
    let agent = Arc::clone(state.abilities.for_kind(&kind));
    let note = state.abilities.note(&kind).await?;
    // The page draws every stored message, earlier versions of answers too: `before` counts them all.
    let shown = state.agent.store.session_messages_timed(session).await?;
    let last = shown
        .iter()
        .rev()
        .find(|timed| !timed.superseded)
        .map(|timed| &timed.message);
    // A question in the chat once: the same words sent again after a run that stored them and
    // failed or was stopped are answered where they stand, not appended a second time.
    let reused = matches!(
        (&run, last, shown.last()),
        (Run::Answer(Message::User { content }), Some(Message::User { content: was }), Some(end))
            if content == was && !end.superseded
    );
    let in_force: Vec<Message> = shown
        .iter()
        .filter(|timed| !timed.superseded)
        .map(|timed| timed.message.clone())
        .collect();
    let waiting = asterick_core::agent::awaits_answer(&in_force);
    // The same words after tool steps ran (an old client's Try again): a retry too.
    let retried = !reused
        && waiting
        && matches!(&run, Run::Answer(Message::User { content })
            if in_force.iter().rev().find_map(|message| match message {
                Message::User { content } => Some(content),
                _ => None,
            }) == Some(content));
    if matches!(run, Run::Retry) && !waiting {
        return Err(ApiError::Conflict(
            "nothing to try again: the last message already has an answer".to_owned(),
        ));
    }
    let run = if retried { Run::Retry } else { run };
    let before = shown.len() - usize::from(reused);
    let key = match &run {
        Run::Draw(args) => args.request_id.clone(),
        _ => None,
    };
    let user = match &run {
        Run::Answer(Message::User { content }) => Some(content.clone()),
        // A drawing stores his message itself, at once.
        Run::Answer(_)
        | Run::Retry
        | Run::Again
        | Run::Continue
        | Run::Save(..)
        | Run::Draw(_)
        | Run::SaveImage { .. } => None,
    };

    let (events, receiver) = mpsc::channel(64);
    // The run is the server's from here: the client leaving does not stop it, Stop does.
    let watcher = state
        .live
        .start(session, user, before, receiver)
        .map_err(|busy| ApiError::Conflict(busy.to_string()))?;
    if let Some(key) = key {
        state.live.set_key(session, key);
    }
    // Only once the run is this chat's: a busy chat refuses before anything is changed.
    if matches!(run, Run::Again)
        && let Err(error) = state.agent.store.supersede_answer(session).await
    {
        state.live.stop(session);
        return Err(error.into());
    }
    tokio::spawn(async move {
        let result = match run {
            // The log already ends with his message.
            Run::Answer(_) if reused => agent.run(session, &note, &events).await,
            Run::Again | Run::Retry => agent.run(session, &note, &events).await,
            Run::Answer(user) => agent.answer(session, user, &note, &events).await,
            Run::Continue => agent.continue_reply(session, &note, &events).await,
            Run::Save(files, incomplete) => {
                agent.save_files(session, files, incomplete, &events).await
            }
            Run::Draw(args) => agent.draw_turn(session, args, &events).await,
            Run::SaveImage { image, name } => {
                agent
                    .save_image(session, &image, name.as_deref(), &events)
                    .await
            }
        };
        match result {
            Ok(()) | Err(AgentError::Disconnected) => {}
            Err(error) => {
                tracing::warn!(%session, %error, "agent run failed");
                let failure = AgentEvent::failure(&error);
                if events.send(failure).await.is_err() {
                    tracing::debug!(%session, "client left before the error was delivered");
                }
            }
        }
    });

    // The page that sent it learns where the run begins in the stored log, so a reload mid-run
    // never draws the run twice.
    let started =
        Event::default().json_data(serde_json::json!({ "type": "started", "before": before }));
    let stream = futures_util::stream::iter(std::iter::once(started)).chain(watch(watcher));
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

/// A run's events as server-sent events, until it ends. A watcher that fell too far behind is
/// let go; it attaches again and is given everything so far.
fn watch(
    events: broadcast::Receiver<AgentEvent>,
) -> impl Stream<Item = Result<Event, axum::Error>> + use<> {
    BroadcastStream::new(events)
        .take_while(|event| std::future::ready(event.is_ok()))
        .filter_map(|event| std::future::ready(event.ok()))
        .map(|event| Event::default().json_data(event))
}

#[derive(serde::Serialize)]
struct Attached {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(flatten)]
    head: Head,
}

/// The run in flight on a session, for a page opened or reloaded mid-turn: an `attached` event
/// saying what it answers, every event so far, `caught_up`, then the rest as it comes. 204 when
/// none is running.
async fn live_run(State(state): State<AppState>, Path(session): Path<SessionId>) -> Response {
    attach_response(&state, session)
}

/// [`live_run`]'s answer, also given to a repeated draw request so it watches the first.
pub(crate) fn attach_response(state: &AppState, session: SessionId) -> Response {
    let Some(attached) = state.live.attach(session) else {
        return StatusCode::NO_CONTENT.into_response();
    };
    let head = Event::default().json_data(Attached {
        kind: "attached",
        head: attached.head,
    });
    let replay = attached
        .replay
        .into_iter()
        .map(|event| Event::default().json_data(event));
    // Said once the replay is over, so the page times the quiet from the run, not from attaching.
    let caught_up = Event::default().json_data(serde_json::json!({ "type": "caught_up" }));
    let stream = futures_util::stream::iter(
        std::iter::once(head)
            .chain(replay)
            .chain(std::iter::once(caught_up)),
    )
    .chain(watch(attached.events));
    Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response()
}

/// Stops the session's run, whoever started it. `{ stopped }` is false when none was running.
async fn stop_run(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "stopped": state.live.stop(session) }))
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
    if body.text.trim().is_empty() {
        return Err(
            asterick_core::store::StoreError::Invalid("the post text is empty".to_owned()).into(),
        );
    }
    publish::check_length(&body.text)?;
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

/// Queues a read of the user's own profile through the browser extension.
async fn refresh_my_posts(State(state): State<AppState>) -> Result<Response, ApiError> {
    queue(&state, handlers::refresh_own_task(Lane::User)).await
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

const FEED_PAGE: usize = 50;

#[derive(Deserialize)]
struct FeedQuery {
    before: Option<DateTime<Utc>>,
    limit: Option<usize>,
    /// Only items of this kind; the Drafts tab asks for `news`.
    kind: Option<FeedKind>,
}

async fn x_feed(
    State(state): State<AppState>,
    Query(query): Query<FeedQuery>,
) -> Result<Json<Vec<FeedItem>>, ApiError> {
    let limit = query.limit.unwrap_or(FEED_PAGE).min(FEED_PAGE);
    Ok(Json(
        state
            .agent
            .store
            .feed(query.before, query.kind, limit)
            .await?,
    ))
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
    // A chat starting or ending a run, so an open page attaches to one it did not start.
    let runs = BroadcastStream::new(state.live.notices()).filter_map(|notice| async move {
        notice.ok().map(|notice| {
            Event::default().json_data(RunEvent {
                kind: "run",
                notice,
            })
        })
    });
    // A chat trashed, restored or purged anywhere, so its open page and the list follow at once.
    let sessions = BroadcastStream::new(state.agent.store.subscribe_sessions()).filter_map(
        |notice| async move {
            notice.ok().map(|notice| {
                Event::default().json_data(serde_json::json!({
                    "type": "session",
                    "session": notice.session,
                    "change": notice.change,
                }))
            })
        },
    );
    // A route change, so an open routing page reloads (or warns a draft that it is stale).
    let routing =
        BroadcastStream::new(state.routing.subscribe()).filter_map(|revision| async move {
            revision.ok().map(|revision| {
                Event::default().json_data(
                    serde_json::json!({ "type": "routing_changed", "revision": revision }),
                )
            })
        });
    // A background process started, stopped or found ended, so another tab's list follows.
    let processes = state.abilities.processes().map_or_else(
        || futures_util::stream::empty().boxed(),
        |processes| {
            BroadcastStream::new(processes.subscribe())
                .filter_map(|session| async move {
                    session.ok().map(|session| {
                        Event::default().json_data(
                            serde_json::json!({ "type": "processes", "session": session }),
                        )
                    })
                })
                .boxed()
        },
    );
    Sse::new(futures_util::stream::select(
        futures_util::stream::select(
            futures_util::stream::select(feed, sessions),
            futures_util::stream::select(runs, futures_util::stream::select(routing, processes)),
        ),
        futures_util::stream::select(
            drafts,
            futures_util::stream::select(learning, futures_util::stream::select(gate, tasks)),
        ),
    ))
    .keep_alive(KeepAlive::default())
}

#[derive(serde::Serialize)]
struct RunEvent {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(flatten)]
    notice: RunNotice,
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

/// `DELETE /api/tasks/{id}`: removes a finished pasted-link reply card (kind `reply.suggest_url`).
/// 204; 404 for any other task or one still working.
async fn dismiss_task(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    if state.agent.store.dismiss_link_task(id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(CancelError::Unknown(id).into())
    }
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

#[derive(serde::Serialize)]
struct Status {
    model: bool,
    bridge: bool,
    /// Whether any chat step can answer: the local model is up, or a cloud step has a key.
    chat: bool,
}

/// Whether the model server and the browser extension answer, for the UI's status dots, and
/// whether chat can answer, for its composer.
/// Whether the local model server answers its model list.
pub async fn local_model_up(state: &AppState) -> bool {
    state.local_up.get_or(|| probe_local(state)).await
}

/// Connects first with a short timeout, so a server that is off is known at once; only one that
/// accepts is asked for its model list.
async fn probe_local(state: &AppState) -> bool {
    let models = format!("{}/models", state.model_url.trim_end_matches('/'));
    let Ok(url) = reqwest::Url::parse(&models) else {
        return false;
    };
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
        return false;
    };
    let connect = tokio::net::TcpStream::connect((host.trim_matches(['[', ']']), port));
    if !matches!(
        tokio::time::timeout(CONNECT_TIMEOUT, connect).await,
        Ok(Ok(_))
    ) {
        return false;
    }
    let model = state.http.get(models).timeout(STATUS_TIMEOUT).send().await;
    model.is_ok_and(|response| response.status().is_success())
}

async fn status(State(state): State<AppState>) -> Json<Status> {
    let (model, bridge) = tokio::join!(local_model_up(&state), state.bridge.is_connected());
    Json(Status {
        model,
        bridge,
        chat: model || state.router.chat_has_cloud(),
    })
}

const STATUS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
