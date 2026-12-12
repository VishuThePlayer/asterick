//! The Build in public tab of X Manager: projects synced from GitHub, today's candidate stories,
//! the drafts Claude wrote with its reasoning, and the posts made with their views. Reading only,
//! apart from the GitHub sync button.

use asterick_core::github::{self, GhCli, Synced};
use asterick_core::shiplog::pick::Candidate;
use asterick_core::store::{BipStory, Project, ProjectPosts};
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{TimeDelta, Utc};
use serde::Serialize;

use crate::error::ApiError;
use crate::routes::AppState;

/// How far back the tab lists stories.
const HISTORY: TimeDelta = TimeDelta::days(30);
const STORIES_SHOWN: usize = 60;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/build-in-public", get(overview))
        .route("/api/github/sync", post(sync_now))
}

#[derive(Serialize)]
struct ProjectView {
    #[serde(flatten)]
    project: Project,
    #[serde(flatten)]
    posts: ProjectPosts,
}

#[derive(Serialize)]
struct Overview {
    projects: Vec<ProjectView>,
    /// Each postable project's work so far today and the verdict the day's pick gives it.
    candidates: Vec<Candidate>,
    stories: Vec<BipStory>,
}

async fn overview(State(state): State<AppState>) -> Result<Json<Overview>, ApiError> {
    let store = &state.agent.store;
    let mut posts = store.project_posts().await?;
    let projects = store
        .projects()
        .await?
        .into_iter()
        .map(|project| ProjectView {
            posts: posts
                .remove(&project.name.to_lowercase())
                .unwrap_or_default(),
            project,
        })
        .collect();
    let candidates = state.ship_log.maker(0).candidates_today(Utc::now()).await?;
    Ok(Json(Overview {
        projects,
        candidates,
        stories: store
            .bip_stories(Utc::now() - HISTORY, STORIES_SHOWN)
            .await?,
    }))
}

/// Lists the repos and reads recent commits now, instead of waiting for the next sync.
async fn sync_now(State(state): State<AppState>) -> Result<Json<Synced>, ApiError> {
    github::sync(&state.agent.store, &GhCli, Some(state.clone_root.as_path()))
        .await
        .map(Json)
        .map_err(|error| ApiError::Conflict(error.to_string()))
}
