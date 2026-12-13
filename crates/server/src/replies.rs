//! Routes for the reply loop: the watched accounts, the fresh posts it finds, and what the user
//! does with them. None of them approves, posts or sends; Post is pressed on X.

use asterick_core::bridge::{READS_PER_DAY, SCHEDULED_READS_PER_DAY};
use asterick_core::engine::authors::{self, Pause};
use asterick_core::engine::reply::ReplyError;
use asterick_core::store::{
    AuthorsPanel, FreshBySource, FreshPost, ReadMeter, ReplyAttempt, SkippedAuthor, StoreError,
};
use asterick_core::tasks::handlers;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use chrono::{TimeDelta, Utc};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::routes::{AppState, answer_when_done, queue};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/authors", get(authors_panel).post(add_author))
        .route("/api/authors/{handle}", delete(remove_author))
        .route("/api/authors/{handle}/pin", put(pin_author))
        .route("/api/authors/{handle}/auto", put(auto_author))
        .route("/api/authors/{handle}/follows", put(follows_author))
        .route("/api/skipped-authors", get(skipped).post(skip))
        .route("/api/skipped-authors/{handle}", delete(unskip))
        .route("/api/replies/loop", put(switch_loop))
        .route("/api/replies/loop/resume", post(resume_loop))
        .route("/api/replies/candidates", get(fresh_posts))
        .route("/api/replies/candidates/{id}/suggest", post(suggest))
        .route("/api/replies/candidates/{id}/quote", post(quote))
        .route("/api/replies/candidates/{id}/dismiss", post(dismiss))
        .route("/api/replies/candidates/{id}/check", post(check))
        .route("/api/replies/compose", post(compose))
        .route("/api/replies/attempts/{id}/verify", post(verify_attempt))
        .route("/api/replies/attempts/{id}/posted", post(attempt_posted))
        .route(
            "/api/replies/attempts/{id}/not-posted",
            post(attempt_not_posted),
        )
}

#[derive(Serialize)]
struct LoopStatus {
    on: bool,
    pause: Pause,
    /// `HH:MM-HH:MM`, in the configured zone.
    window: String,
    /// Minutes between reads of one account, after any stretching to fit the budget.
    cadence_minutes: i64,
    reads: ReadMeter,
    read_limit: u32,
    scheduled_limit: u32,
    /// Posts young enough to reply to that the reading found, per hour over the last six.
    fresh_per_hour: f64,
    /// Fresh original posts per hour by where they were first seen, over the last six hours.
    fresh_by_source: FreshBySource,
}

#[derive(Serialize)]
struct AuthorsView {
    #[serde(flatten)]
    panel: AuthorsPanel,
    reply_loop: LoopStatus,
}

async fn authors_panel(State(state): State<AppState>) -> Result<Json<AuthorsView>, ApiError> {
    let store = &state.agent.store;
    let panel = store.authors_panel(state.handle.clone()).await?;
    let active = panel
        .authors
        .iter()
        .filter(|author| author.status == asterick_core::store::AuthorStatus::Active)
        .count();
    let schedule = state.reply_schedule;
    Ok(Json(AuthorsView {
        panel,
        reply_loop: LoopStatus {
            on: !authors::is_switched_off(store).await?,
            pause: authors::pause_now(store).await?,
            window: format!(
                "{}-{}",
                schedule.opens.format("%H:%M"),
                schedule.closes.format("%H:%M")
            ),
            cadence_minutes: schedule.cadence_for(active).num_minutes(),
            reads: store.x_read_meter().await?,
            read_limit: READS_PER_DAY,
            scheduled_limit: SCHEDULED_READS_PER_DAY,
            fresh_per_hour: store.fresh_per_hour(chrono::Utc::now()).await?,
            fresh_by_source: store.fresh_by_source(chrono::Utc::now()).await?,
        },
    }))
}

#[derive(Deserialize)]
struct AddAuthor {
    handle: String,
}

/// Adds a handle, or admits a suggested one. It reads nothing: the account is read when the loop
/// next has a free slot for it.
async fn add_author(
    State(state): State<AppState>,
    Json(body): Json<AddAuthor>,
) -> Result<Json<String>, ApiError> {
    let handle = state
        .agent
        .store
        .add_author(body.handle, state.handle.clone())
        .await?;
    Ok(Json(handle))
}

async fn remove_author(
    State(state): State<AppState>,
    Path(handle): Path<String>,
) -> Result<StatusCode, ApiError> {
    state
        .agent
        .store
        .remove_author(handle, state.handle.clone())
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The authors Asterick never replies to or quotes.
async fn skipped(State(state): State<AppState>) -> Result<Json<Vec<SkippedAuthor>>, ApiError> {
    Ok(Json(state.agent.store.skipped_authors().await?))
}

#[derive(Deserialize)]
struct Skip {
    handle: String,
}

async fn skip(
    State(state): State<AppState>,
    Json(body): Json<Skip>,
) -> Result<Json<String>, ApiError> {
    Ok(Json(
        state.agent.store.skip_author(body.handle, false).await?,
    ))
}

async fn unskip(
    State(state): State<AppState>,
    Path(handle): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.unskip_author(handle).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Pin {
    pinned: bool,
}

async fn pin_author(
    State(state): State<AppState>,
    Path(handle): Path<String>,
    Json(body): Json<Pin>,
) -> Result<StatusCode, ApiError> {
    state
        .agent
        .store
        .set_author_pinned(handle, body.pinned, state.handle.clone())
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Auto {
    on: bool,
}

/// `PUT /api/authors/{handle}/auto {"on": bool}`: the autopilot may send replies under this
/// account's posts on its own (on), or only draft them (off).
async fn auto_author(
    State(state): State<AppState>,
    Path(handle): Path<String>,
    Json(body): Json<Auto>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.set_author_auto(handle, body.on).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `PUT /api/authors/{handle}/follows {"on": bool}`: the account follows him back, set by hand.
/// Its posts sort first and score higher, since a reply between mutuals counts most on X.
async fn follows_author(
    State(state): State<AppState>,
    Path(handle): Path<String>,
    Json(body): Json<Auto>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.set_follows_me(handle, body.on).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Switch {
    on: bool,
}

/// The kill switch for the reply loop. Comma's own pause stops every read.
async fn switch_loop(
    State(state): State<AppState>,
    Json(body): Json<Switch>,
) -> Result<StatusCode, ApiError> {
    authors::switch(&state.agent.store, body.on).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Lets the loop read again after walls.
async fn resume_loop(State(state): State<AppState>) -> Result<StatusCode, ApiError> {
    state.agent.store.resume_reply_reads().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Minutes before pictures that could not be read are tried again.
const DESCRIBE_RETRY_MINUTES: i64 = 5;

/// The fresh posts. A post shown with pictures nobody has read yet gets them read by the vision
/// route in the background, so its card can say what they show. A read that ended with pictures
/// still unread (every vision model out of quota) is tried again after a few minutes.
async fn fresh_posts(State(state): State<AppState>) -> Result<Json<Vec<FreshPost>>, ApiError> {
    let store = &state.agent.store;
    let posts = store.fresh_posts(state.handle.clone()).await?;
    let retry_before = Utc::now() - TimeDelta::minutes(DESCRIBE_RETRY_MINUTES);
    for post in &posts {
        let unread = post
            .pictures
            .iter()
            .any(|picture| picture.description.is_none());
        let due = post.describe.as_ref().is_none_or(|task| {
            task.finished_at
                .is_some_and(|finished| finished < retry_before)
        });
        if unread && due {
            store.enqueue(handlers::describe_task(&post.id)).await?;
        }
    }
    Ok(Json(posts))
}

/// The handle of a candidate that is still in the list, or the reason it is not.
async fn candidate_handle(state: &AppState, id: &str) -> Result<String, ApiError> {
    let post = state.agent.store.candidate_post(id.to_owned()).await?;
    Ok(post.ok_or(ReplyError::PostMissing)?.handle)
}

/// Queues reply options for a fresh post. Reads a thread only when the post has 5 replies or
/// more. The options are kept with the task, so they are there when the user comes back.
async fn suggest(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let handle = candidate_handle(&state, &id).await?;
    queue(&state, handlers::suggest_task(&id, &handle)).await
}

/// Queues quote drafts of a fresh post for the Queue. Reads nothing from X.
async fn quote(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let handle = candidate_handle(&state, &id).await?;
    queue(&state, handlers::quote_task(&id, &handle)).await
}

#[derive(Deserialize, Default)]
struct Dismissal {
    /// Why, for the learner: `not my topic`, `nothing to add`, `bad options`, `too late`,
    /// `sensitive`. A second call with only the reason sets it.
    reason: Option<String>,
}

async fn dismiss(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Dismissal>>,
) -> Result<StatusCode, ApiError> {
    let reason = body.and_then(|Json(body)| body.reason);
    state.agent.store.dismiss_candidate(id, reason).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Compose {
    post_id: String,
    text: String,
    /// The option picked, when the page knows which; otherwise the one with this text.
    suggestion_id: Option<i64>,
}

/// Opens X's composer with the chosen reply written in it, and starts looking for the reply on
/// X. The user presses Post there. The answer waits for the task so the page can fall back to
/// the compose link; a page that leaves does not stop it.
async fn compose(
    State(state): State<AppState>,
    Json(body): Json<Compose>,
) -> Result<Response, ApiError> {
    if body.text.trim().is_empty() {
        return Err(StoreError::Invalid("the reply text is empty".to_owned()).into());
    }
    candidate_handle(&state, &body.post_id).await?;
    let task = handlers::compose_task(&body.post_id, &body.text, body.suggestion_id);
    answer_when_done(&state, task).await
}

/// "Check again": looks for the user's reply now. A reply sent before Asterick was watching for
/// it gets an attempt dated from the first suggestion made for the post.
async fn check(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Option<ReplyAttempt>>, ApiError> {
    candidate_handle(&state, &id).await?;
    state
        .agent
        .store
        .check_reply(id.clone(), Utc::now())
        .await?;
    state.checker.notify_one();
    Ok(Json(state.agent.store.reply_attempt(id).await?))
}

async fn verify_attempt(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    state
        .agent
        .store
        .check_reply_attempt(id, Utc::now())
        .await?;
    state.checker.notify_one();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
struct PostedReply {
    /// The reply's link, or its status id.
    url: Option<String>,
}

/// The user says the reply is on X, with its link when they have it.
async fn attempt_posted(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    body: Option<Json<PostedReply>>,
) -> Result<StatusCode, ApiError> {
    let url = body.and_then(|Json(body)| body.url);
    state
        .agent
        .store
        .mark_reply_posted(id, url, state.handle.clone())
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
struct NotPostedReply {
    /// Turns down this possible match instead of the whole attempt.
    declined: Option<String>,
}

async fn attempt_not_posted(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    body: Option<Json<NotPostedReply>>,
) -> Result<StatusCode, ApiError> {
    let store = &state.agent.store;
    match body.and_then(|Json(body)| body.declined) {
        Some(post) => store.decline_reply_candidate(id, post).await?,
        None => store.cancel_reply_attempt(id).await?,
    }
    Ok(StatusCode::NO_CONTENT)
}
