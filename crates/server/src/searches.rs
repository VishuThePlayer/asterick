//! Routes for the search watch: the saved searches, what each has found, and whether the watch
//! is running (Setup shows why not when it is off).

use asterick_core::engine::search::{self, Settings};
use asterick_core::store::Search;
use asterick_core::xai::KEY_ENV;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, put};
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::routes::AppState;

/// What the routes know about the watch's setup.
#[derive(Debug, Clone)]
pub struct Info {
    pub settings: Settings,
    pub xai_key_set: bool,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/searches", get(overview).post(add))
        .route("/api/searches/{id}", delete(remove))
        .route("/api/searches/{id}/pause", put(pause))
        .route("/api/searches/{id}/auto", put(auto))
}

#[derive(Serialize)]
struct Xai {
    key_env: &'static str,
    key_set: bool,
    model: String,
    /// Posts and profiles xAI billed in the last 24 hours, and the cap on posts.
    posts_today: u32,
    profiles_today: u32,
    daily_post_cap: u32,
}

#[derive(Serialize)]
struct Watch {
    backend: search::Backend,
    every_minutes: i64,
    /// Why nothing is running, when nothing is.
    off_reason: Option<String>,
}

#[derive(Serialize)]
struct Overview {
    searches: Vec<Search>,
    watch: Watch,
    xai: Xai,
}

async fn overview(State(state): State<AppState>) -> Result<Json<Overview>, ApiError> {
    let info = &state.x_search;
    let (posts_today, profiles_today) = state.agent.store.xai_fetched_today(Utc::now()).await?;
    Ok(Json(Overview {
        searches: state.agent.store.searches().await?,
        watch: Watch {
            backend: info.settings.backend,
            every_minutes: info.settings.every_minutes,
            off_reason: search::off_reason(&info.settings, info.xai_key_set),
        },
        xai: Xai {
            key_env: KEY_ENV,
            key_set: info.xai_key_set,
            model: info.settings.model.clone(),
            posts_today,
            profiles_today,
            daily_post_cap: info.settings.daily_post_cap,
        },
    }))
}

#[derive(Deserialize)]
struct NewSearch {
    query: String,
}

async fn add(
    State(state): State<AppState>,
    Json(body): Json<NewSearch>,
) -> Result<Json<Search>, ApiError> {
    let every = state.x_search.settings.every_minutes;
    Ok(Json(state.agent.store.add_search(body.query, every).await?))
}

async fn remove(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.remove_search(id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Auto {
    on: bool,
}

/// `PUT /api/searches/{id}/auto {"on": bool}`: the autopilot may send replies under this search's
/// posts on its own (on), or only draft them (off).
async fn auto(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<Auto>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.set_search_auto(id, body.on).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Pause {
    paused: bool,
}

async fn pause(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<Pause>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.set_search_paused(id, body.paused).await?;
    Ok(StatusCode::NO_CONTENT)
}
