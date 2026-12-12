//! The Build in public tab of X Manager: projects synced from GitHub, today's candidate stories,
//! each story's plan and every version written for it, the draft that will post and when, and
//! the posts made with their views. He can choose another version than the strict editor did,
//! change a version's words, have one written again, retry the story with his reason, or reject
//! it.

use std::collections::HashMap;

use asterick_core::autopilot::{self, Channel, Press, posts};
use asterick_core::github::{self, GhCli, Synced};
use asterick_core::shiplog::pick::Candidate;
use asterick_core::store::{
    BipStory, Carried, DraftAuto, DraftId, Project, ProjectPosts, StoreError,
};
use asterick_core::tasks::handlers;
use asterick_core::xlab::publish;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::routes::{AppState, answer_when_done};

/// How far back the tab lists stories.
const HISTORY: TimeDelta = TimeDelta::days(30);
const STORIES_SHOWN: usize = 60;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/build-in-public", get(overview))
        .route("/api/build-in-public/versions/{id}", put(edit_version))
        .route(
            "/api/build-in-public/versions/{id}/choose",
            post(choose_version),
        )
        .route(
            "/api/build-in-public/versions/{id}/rewrite",
            post(rewrite_version),
        )
        .route("/api/build-in-public/stories/{id}/retry", post(retry_story))
        .route(
            "/api/build-in-public/stories/{id}/reject",
            post(reject_story),
        )
        .route("/api/github/sync", post(sync_now))
}

#[derive(Serialize)]
struct ProjectView {
    #[serde(flatten)]
    project: Project,
    #[serde(flatten)]
    posts: ProjectPosts,
}

/// What decides when a waiting project post goes out.
#[derive(Serialize)]
struct Posting {
    /// Whether the posts autopilot is running; when it is not, nothing goes out by itself.
    running: bool,
    /// Why it is not running.
    why: Option<String>,
    /// The next minute a project post may go out, when one fits in the next day and a half.
    next_slot: Option<DateTime<Utc>>,
    /// How long a new draft rests, where Hold is one press, before the autopilot looks at it.
    hold_minutes: i64,
    /// Project posts a day, at most.
    per_day: u32,
    /// Whether Post now is offered beside Schedule.
    can_post_now: bool,
}

#[derive(Serialize)]
struct Overview {
    projects: Vec<ProjectView>,
    /// Each postable project's work so far today and the verdict the day's pick gives it.
    candidates: Vec<Candidate>,
    stories: Vec<BipStory>,
    /// What the autopilot will do with each draft still waiting, by draft id.
    auto: HashMap<DraftId, DraftAuto>,
    posting: Posting,
}

async fn overview(State(state): State<AppState>) -> Result<Json<Overview>, ApiError> {
    let store = &state.agent.store;
    let now = Utc::now();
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
    let candidates = state.ship_log.maker(0).candidates_today(now).await?;
    let stories = store.bip_stories(now - HISTORY, STORIES_SHOWN).await?;
    let settings = autopilot::published_settings();
    let waiting: Vec<DraftId> = stories
        .iter()
        .flat_map(|story| &story.drafts)
        .filter(|draft| matches!(draft.status.as_str(), "proposed" | "approved"))
        .map(|draft| draft.id)
        .collect();
    let auto = store
        .drafts_auto(waiting, TimeDelta::minutes(settings.posts.hold_minutes))
        .await?;
    let why = posts::blocked(store, &settings, Channel::Posts).await?;
    let posting = Posting {
        running: why.is_none(),
        why,
        next_slot: posts::next_project_slot(store, &state.handle, &settings, now).await?,
        hold_minutes: settings.posts.hold_minutes,
        per_day: settings.posts.project_per_day,
        can_post_now: settings.posts.press == Press::Post,
    };
    Ok(Json(Overview {
        projects,
        candidates,
        stories,
        auto,
        posting,
    }))
}

/// He chose this version: it becomes the story's draft. One that did not clear the bar is held.
async fn choose_version(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Carried>, ApiError> {
    Ok(Json(state.agent.store.choose_version(id).await?))
}

#[derive(Deserialize)]
struct NewText {
    text: String,
}

/// He changed a version's words. If the draft carries it, the draft takes them and is held.
async fn edit_version(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<NewText>,
) -> Result<StatusCode, ApiError> {
    if body.text.trim().is_empty() {
        return Err(StoreError::Invalid("the post text is empty".to_owned()).into());
    }
    publish::check_length(&body.text)?;
    state
        .agent
        .store
        .edit_version(id, body.text.trim().to_owned())
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Writes one version again. The answer waits for the writer; a slow one answers with the task.
async fn rewrite_version(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Response, ApiError> {
    // A version that is not there is his mistake, not a failure of the task.
    state.agent.store.story_version(id).await?;
    answer_when_done(&state, handlers::version_task(id)).await
}

#[derive(Deserialize)]
struct RetryReason {
    reason: String,
}

/// He asked for the story again and said why. The reason is kept at once (a posted story is
/// refused here), and the plan and every version are written again as a task. The answer waits
/// for the writer; a slow one answers with the task, and the card refreshes when it is done.
async fn retry_story(
    State(state): State<AppState>,
    Path(story_id): Path<i64>,
    Json(body): Json<RetryReason>,
) -> Result<Response, ApiError> {
    let retry = state.agent.store.begin_retry(story_id, body.reason).await?;
    answer_when_done(&state, handlers::retry_task(story_id, retry.id)).await
}

#[derive(Deserialize, Default)]
struct Rejection {
    reason: Option<String>,
}

/// He rejected the story: its waiting drafts are discarded and no version stays chosen.
async fn reject_story(
    State(state): State<AppState>,
    Path(story_id): Path<i64>,
    body: Option<Json<Rejection>>,
) -> Result<StatusCode, ApiError> {
    let store = &state.agent.store;
    let reason = body
        .and_then(|Json(rejection)| rejection.reason)
        .unwrap_or_else(|| "rejected the story".to_owned());
    for draft in store.drop_story_choice(story_id).await? {
        store.reject_draft(draft, Some(reason.clone())).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Lists the repos and reads recent commits now, instead of waiting for the next sync.
async fn sync_now(State(state): State<AppState>) -> Result<Json<Synced>, ApiError> {
    github::sync(&state.agent.store, &GhCli, Some(state.clone_root.as_path()))
        .await
        .map(Json)
        .map_err(|error| ApiError::Conflict(error.to_string()))
}
