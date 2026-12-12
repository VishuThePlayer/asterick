//! The learning routes: the rules and their ledger, the learning runs, what every post earned,
//! and the reviewer's measurements. The work is in `asterick_core`; this file is HTTP only.

use asterick_core::engine::reviewer::{BAR, MIN_PAIRS};
use asterick_core::model::Lane;
use asterick_core::store::{
    Calibration, GroupMedian, LedgerRow, PostOutcome, ReviewerRun, Rule, SyncTrigger, Voice,
};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::calibrate;
use crate::error::ApiError;
use crate::learning_sync::SyncStatus;
use crate::routes::AppState;

/// How many ledger rows a page asks for.
const LEDGER_ROWS: usize = 50;
/// The newest measured posts a page is given.
const OUTCOME_ROWS: usize = 100;
const REVIEWER_RUNS: usize = 5;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/learning/sync", get(sync_status).post(sync_now))
        .route("/api/learning/sync/settings", put(sync_settings))
        .route("/api/learning/rules", get(list_rules).post(add_rule))
        .route(
            "/api/learning/rules/{id}",
            patch(update_rule).delete(delete_rule),
        )
        .route("/api/learning/ledger", get(rule_ledger))
        .route("/api/learning/overview", get(overview))
        .route("/api/learning/outcomes", get(outcomes))
        .route("/api/learning/reviewer", get(reviewer))
        .route("/api/learning/reviewer/measure", post(measure_reviewer))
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

/// Deletes a rule for good; the ledger keeps its text.
async fn delete_rule(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.delete_rule(id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The newest changes to what the writer is taught, each with a plain sentence (`summary`).
async fn rule_ledger(State(state): State<AppState>) -> Result<Json<Vec<LedgerRow>>, ApiError> {
    Ok(Json(state.agent.store.ledger(LEDGER_ROWS).await?))
}

/// The reviewer as a page shows it: whether it decides, the measurement behind that, and the bar.
#[derive(Serialize)]
struct ReviewerView {
    /// Whether it may choose which draft goes out, and why, in plain words.
    #[serde(flatten)]
    calibration: Calibration,
    /// The share of comparisons it must get right, and how many it needs at least.
    bar: f64,
    min_pairs: usize,
    /// Its measurements, the newest first.
    runs: Vec<ReviewerRun>,
}

async fn reviewer_view(state: &AppState) -> Result<ReviewerView, ApiError> {
    let store = &state.agent.store;
    Ok(ReviewerView {
        calibration: store.reviewer_calibration().await?,
        bar: BAR,
        min_pairs: MIN_PAIRS,
        runs: store.reviewer_runs(REVIEWER_RUNS).await?,
    })
}

async fn reviewer(State(state): State<AppState>) -> Result<Json<ReviewerView>, ApiError> {
    Ok(Json(reviewer_view(&state).await?))
}

/// Queues a measurement of the reviewer now; the result arrives as a new row in the ledger.
async fn measure_reviewer(State(state): State<AppState>) -> Result<StatusCode, ApiError> {
    state
        .agent
        .store
        .enqueue(calibrate::task(Lane::User))
        .await?;
    Ok(StatusCode::ACCEPTED)
}

#[derive(Serialize)]
struct Outcomes {
    /// The median views and standing of his own posts, of the ones Asterick wrote and he sent,
    /// and of the ones autopilot sent, per kind.
    medians: Vec<GroupMedian>,
    /// Every measured post, the newest first.
    posts: Vec<PostOutcome>,
}

async fn outcomes(State(state): State<AppState>) -> Result<Json<Outcomes>, ApiError> {
    let store = &state.agent.store;
    let mut posts = store.outcomes().await?;
    posts.truncate(OUTCOME_ROWS);
    Ok(Json(Outcomes {
        medians: store.outcome_medians().await?,
        posts,
    }))
}

/// "Is it learning?" in one answer: how he writes, how the posts did, the last run and whether
/// the reviewer decides.
#[derive(Serialize)]
struct Overview {
    /// The description of how he writes that every writer reads; none before ten posts.
    voice: Option<Voice>,
    medians: Vec<GroupMedian>,
    sync: SyncStatus,
    reviewer: ReviewerView,
}

async fn overview(State(state): State<AppState>) -> Result<Json<Overview>, ApiError> {
    let store = &state.agent.store;
    Ok(Json(Overview {
        voice: store.live_voice().await?,
        medians: store.outcome_medians().await?,
        sync: state.sync.status().await?,
        reviewer: reviewer_view(&state).await?,
    }))
}
