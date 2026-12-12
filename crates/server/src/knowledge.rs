//! Routes for what Asterick knows about the user's work: skills, projects, the Now building
//! line, the never-mention list and the build-in-public series. Nothing here posts or sends.

use asterick_core::context::estimate_chars;
use asterick_core::engine::backlog::{self, Episode};
use asterick_core::projects::{self, Refreshed};
use asterick_core::skills::{INDEX_LINES, SkillMeta};
use asterick_core::store::{
    Commit, EpisodeProgress, NeverTerm, NewProject, Project, ProjectPatch, StoreError,
};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{TimeDelta, Utc};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::routes::AppState;

const ACTIVITY_COMMITS: usize = 200;
const ACTIVITY_DAYS: i64 = 14;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/skills", get(list_skills))
        .route("/api/skills/{name}", get(read_skill))
        .route("/api/projects", get(list_projects).post(add_project))
        .route(
            "/api/projects/{id}",
            axum::routing::patch(update_project).delete(delete_project),
        )
        .route("/api/projects/{id}/refresh", post(refresh_project))
        .route("/api/projects/{id}/activity", get(project_activity))
        .route("/api/now-building", get(get_note).put(put_note))
        .route("/api/never-mention", get(list_terms).post(add_term))
        .route("/api/never-mention/{id}", delete(delete_term))
        .route("/api/backlog", get(backlog))
        .route("/api/backlog/{seq}/posted", post(mark_posted))
}

#[derive(Serialize)]
struct SkillList {
    skills: Vec<SkillMeta>,
    /// Lines the chat's skill index takes in its system prompt, out of `index_limit`.
    index_lines: usize,
    index_limit: usize,
    index_tokens: u32,
}

async fn list_skills(State(state): State<AppState>) -> Json<SkillList> {
    state.skills.refresh();
    let index = state.skills.index(None);
    Json(SkillList {
        skills: state.skills.visible(None),
        index_lines: index.lines().count().saturating_sub(1),
        index_limit: INDEX_LINES,
        index_tokens: estimate_chars(index.chars().count()),
    })
}

#[derive(Deserialize)]
struct FileQuery {
    file: Option<String>,
}

/// A skill's playbook, or one of its reference files, under the header `read_skill` gives it.
async fn read_skill(
    State(state): State<AppState>,
    Path(name): Path<String>,
    Query(query): Query<FileQuery>,
) -> Result<Json<Text>, StatusCode> {
    state.skills.refresh();
    state
        .skills
        .read(&name, query.file.as_deref())
        .map(|text| Json(Text { text }))
        .map_err(|_| StatusCode::NOT_FOUND)
}

async fn list_projects(State(state): State<AppState>) -> Result<Json<Vec<Project>>, ApiError> {
    Ok(Json(state.agent.store.projects().await?))
}

#[derive(Deserialize)]
struct NewProjectBody {
    name: String,
    #[serde(default)]
    summary: String,
    link: Option<String>,
    /// A folder on this machine; it must hold a git repository.
    repo_path: Option<String>,
}

#[derive(Serialize)]
struct Added {
    project: Project,
    /// What the first read found, when the project has a repository.
    read: Option<Refreshed>,
}

async fn add_project(
    State(state): State<AppState>,
    Json(body): Json<NewProjectBody>,
) -> Result<Json<Added>, ApiError> {
    let repo_path = body
        .repo_path
        .map(|path| path.trim().to_owned())
        .filter(|path| !path.is_empty());
    let (project, read) = projects::add(
        &state.agent.store,
        NewProject {
            name: body.name,
            summary: body.summary,
            link: body.link,
            repo_path,
        },
    )
    .await?;
    Ok(Json(Added { project, read }))
}

#[derive(Deserialize)]
struct ProjectBody {
    name: Option<String>,
    summary: Option<String>,
    link: Option<String>,
    status: Option<String>,
    read_repo: Option<bool>,
    may_post: Option<bool>,
}

async fn update_project(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<ProjectBody>,
) -> Result<Json<Project>, ApiError> {
    Ok(Json(
        state
            .agent
            .store
            .update_project(
                id,
                ProjectPatch {
                    name: body.name,
                    summary: body.summary,
                    link: body.link,
                    status: body.status,
                    read_repo: body.read_repo,
                    may_post: body.may_post,
                },
            )
            .await?,
    ))
}

async fn delete_project(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.delete_project(id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn refresh_project(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<Json<Refreshed>, ApiError> {
    Ok(Json(projects::refresh(&state.agent.store, id).await?))
}

#[derive(Deserialize)]
struct ActivityQuery {
    days: Option<i64>,
}

/// The stored commits, with any that hold a never-mention term hidden now, not only at ingest.
async fn project_activity(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Query(query): Query<ActivityQuery>,
) -> Result<Json<Vec<Commit>>, ApiError> {
    let store = &state.agent.store;
    let days = query.days.unwrap_or(ACTIVITY_DAYS).clamp(1, 90);
    let never = store.never_mention().await?;
    let commits = store
        .commits_since(id, Utc::now() - TimeDelta::days(days), ACTIVITY_COMMITS)
        .await?;
    Ok(Json(
        commits
            .into_iter()
            .filter(|commit| never.find(&commit.subject).is_none())
            .collect(),
    ))
}

#[derive(Serialize, Deserialize)]
struct Text {
    text: String,
}

async fn get_note(State(state): State<AppState>) -> Result<Json<Text>, ApiError> {
    Ok(Json(Text {
        text: state.agent.store.now_building().await?.unwrap_or_default(),
    }))
}

async fn put_note(
    State(state): State<AppState>,
    Json(note): Json<Text>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.set_now_building(&note.text).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_terms(State(state): State<AppState>) -> Result<Json<Vec<NeverTerm>>, ApiError> {
    Ok(Json(state.agent.store.never_mention_terms().await?))
}

#[derive(Deserialize)]
struct TermBody {
    term: String,
    #[serde(default)]
    note: String,
}

async fn add_term(
    State(state): State<AppState>,
    Json(body): Json<TermBody>,
) -> Result<StatusCode, ApiError> {
    state
        .agent
        .store
        .add_never_term(&body.term, &body.note)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_term(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.delete_never_term(id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
struct EpisodeView {
    #[serde(flatten)]
    episode: Episode,
    /// `waiting`, `drafted`, `posted` or `stuck` (three tries produced no draft).
    state: &'static str,
    drafts: i64,
}

#[derive(Serialize)]
struct Backlog {
    /// Whether the schedule is switched on in `asterick.toml`.
    on: bool,
    per_day: Option<usize>,
    gap_minutes: Option<i64>,
    started_today: usize,
    /// The episode the next slot will draft; `None` once the series has caught up.
    next: Option<i64>,
    episodes: Vec<EpisodeView>,
}

async fn backlog(State(state): State<AppState>) -> Result<Json<Backlog>, ApiError> {
    let store = &state.agent.store;
    let Some(series) = &state.series else {
        return Ok(Json(Backlog {
            on: false,
            per_day: None,
            gap_minutes: None,
            started_today: 0,
            next: None,
            episodes: Vec::new(),
        }));
    };
    let episodes =
        backlog::load(&series.file).map_err(|error| StoreError::Invalid(error.to_string()))?;
    let progress = store.backlog_progress().await?;
    let started_today = store
        .backlog_runs_since(series.plan.day_start(Utc::now()))
        .await?
        .len();
    let next = backlog::next(&episodes, &progress).map(|episode| episode.seq);
    let views = episodes
        .into_iter()
        .map(|episode| {
            let row: Option<&EpisodeProgress> = progress.iter().find(|row| row.seq == episode.seq);
            let state = match row {
                Some(row) if row.posted => "posted",
                Some(row) if row.drafts > 0 => "drafted",
                Some(_) if Some(episode.seq) != next => "stuck",
                _ => "waiting",
            };
            EpisodeView {
                drafts: row.map_or(0, |row| row.drafts),
                episode,
                state,
            }
        })
        .collect();
    Ok(Json(Backlog {
        on: true,
        per_day: Some(series.plan.per_day()),
        gap_minutes: Some(series.plan.gap().num_minutes()),
        started_today,
        next,
        episodes: views,
    }))
}

/// The user says this episode is already posted, so the schedule skips it.
async fn mark_posted(
    State(state): State<AppState>,
    Path(seq): Path<i64>,
) -> Result<StatusCode, ApiError> {
    if let Some(series) = &state.series {
        let episodes =
            backlog::load(&series.file).map_err(|error| StoreError::Invalid(error.to_string()))?;
        if episodes.iter().all(|episode| episode.seq != seq) {
            return Err(StoreError::Missing("that episode does not exist".to_owned()).into());
        }
    }
    state.agent.store.mark_episode_posted(seq).await?;
    Ok(StatusCode::NO_CONTENT)
}
