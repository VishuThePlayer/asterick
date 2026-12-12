//! The learning routes: the rules, the learning runs and what every post earned. The work is in `asterick_core`; this file is HTTP only.

use asterick_core::store::{GroupMedian, PostOutcome, Rule, SyncTrigger, Voice};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::learning_sync::SyncStatus;
use crate::routes::AppState;

/// The newest measured posts a page is given.
const OUTCOME_ROWS: usize = 100;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/learning/sync", get(sync_status).post(sync_now))
        .route("/api/learning/rules", get(list_rules).post(add_rule))
        .route(
            "/api/learning/rules/{id}",
            patch(update_rule).delete(delete_rule),
        )
        .route("/api/learning/overview", get(overview))
        .route("/api/learning/outcomes", get(outcomes))
}

async fn sync_status(State(state): State<AppState>) -> Result<Json<SyncStatus>, ApiError> {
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

/// "Is it learning?" in one answer: how he writes, how the posts did, the last run.
#[derive(Serialize)]
struct Overview {
    /// The description of how he writes that every writer reads; none before ten posts.
    voice: Option<Voice>,
    medians: Vec<GroupMedian>,
    sync: SyncStatus,
}

async fn overview(State(state): State<AppState>) -> Result<Json<Overview>, ApiError> {
    let store = &state.agent.store;
    Ok(Json(Overview {
        voice: store.live_voice().await?,
        medians: store.outcome_medians().await?,
        sync: state.sync.status().await?,
    }))
}
