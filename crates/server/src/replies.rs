//! Routes for the reply loop: the watched accounts, the fresh posts it finds, and what the user
//! does with them. None of them approves, posts or sends; Post is pressed on X.

use asterick_core::bridge::{READS_PER_DAY, SCHEDULED_READS_PER_DAY};
use asterick_core::engine::authors::{self, Pause};
use asterick_core::engine::pipeline::{self, Report as EngineReport};
use asterick_core::engine::reply::{self, Suggestions};
use asterick_core::model::{Labelled, Lane};
use asterick_core::store::{AuthorsPanel, CandidateState, FreshPost, ReadMeter};
use asterick_core::xlab::publish::{self, Published};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::routes::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/authors", get(authors_panel).post(add_author))
        .route("/api/authors/{handle}", delete(remove_author))
        .route("/api/authors/{handle}/pin", put(pin_author))
        .route("/api/replies/loop", put(switch_loop))
        .route("/api/replies/loop/resume", post(resume_loop))
        .route("/api/replies/candidates", get(fresh_posts))
        .route("/api/replies/candidates/{id}/suggest", post(suggest))
        .route("/api/replies/candidates/{id}/quote", post(quote))
        .route("/api/replies/candidates/{id}/dismiss", post(dismiss))
        .route("/api/replies/compose", post(compose))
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

async fn fresh_posts(State(state): State<AppState>) -> Result<Json<Vec<FreshPost>>, ApiError> {
    Ok(Json(
        state.agent.store.fresh_posts(state.handle.clone()).await?,
    ))
}

/// Reply options for a fresh post. Reads a thread only when the post has 5 replies or more.
async fn suggest(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Suggestions>, ApiError> {
    let model = Labelled::new(&*state.agent.model, Lane::User, "Suggesting replies");
    Ok(Json(
        reply::suggest_for_candidate(
            &model,
            &state.bridge,
            &state.agent.store,
            &state.skills,
            &state.handle,
            &id,
        )
        .await?,
    ))
}

/// Drafts quotes of a fresh post into the Queue. Reads nothing from X.
async fn quote(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<EngineReport>, ApiError> {
    let model = Labelled::new(&*state.agent.model, Lane::User, "Drafting a quote");
    Ok(Json(
        pipeline::draft_candidate_quote(
            &model,
            &state.http,
            &state.agent.store,
            &state.skills,
            &id,
        )
        .await?,
    ))
}

async fn dismiss(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state
        .agent
        .store
        .set_candidate_state(id, CandidateState::Dismissed)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Compose {
    post_id: String,
    text: String,
}

/// Opens X's composer with the chosen reply written in it. The user presses Post there.
async fn compose(
    State(state): State<AppState>,
    Json(body): Json<Compose>,
) -> Result<Json<Published>, ApiError> {
    Ok(Json(
        publish::compose_reply(&state.bridge, &body.post_id, &body.text).await?,
    ))
}
