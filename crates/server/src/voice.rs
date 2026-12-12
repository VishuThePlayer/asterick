//! Routes for the voice corpus review page: what is stored for each source, the switches, the
//! deletes, the imports folder and its upload box, and the check that a judge cannot tell his
//! lines from the drafts. Only lines he sent are ever stored; see `asterick_core::engine::corpus`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use asterick_core::engine::imports::{self, Scanned};
use asterick_core::engine::voice_check::{self, CheckError, Outcome};
use asterick_core::model::{Labelled, Lane, Purpose};
use asterick_core::store::{Store, StoreError, VoicePanel};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path as UrlPath, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::error::ApiError;
use crate::routes::AppState;

/// The biggest file the upload box takes: an X archive can be large.
const UPLOAD_LIMIT: usize = 4 * 1024 * 1024 * 1024;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/voice", get(panel))
        .route("/api/voice/sources/{source}", delete(delete_source))
        .route("/api/voice/sources/{source}/on", put(switch))
        .route("/api/voice/sources/{source}/name", put(name))
        .route("/api/voice/lines/{id}", delete(delete_line))
        .route("/api/voice/scan", post(scan_now))
        .route(
            "/api/voice/upload",
            post(upload).layer(DefaultBodyLimit::max(UPLOAD_LIMIT)),
        )
        .route("/api/voice/check", post(check))
}

#[derive(Serialize)]
struct PanelView {
    #[serde(flatten)]
    panel: VoicePanel,
    /// Where imports are dropped.
    folder: String,
}

async fn panel(State(state): State<AppState>) -> Result<Json<PanelView>, ApiError> {
    Ok(Json(PanelView {
        panel: state.agent.store.voice_panel().await?,
        folder: state.voice_dir.display().to_string(),
    }))
}

#[derive(Deserialize)]
struct On {
    on: bool,
}

async fn switch(
    State(state): State<AppState>,
    UrlPath(source): UrlPath<String>,
    Json(body): Json<On>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.set_voice_source(source, body.on).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Name {
    name: String,
}

/// The name he is under in `WhatsApp` and `LinkedIn` files, or his X account id; then the folder is
/// read again, so files that were waiting for it go in.
async fn name(
    State(state): State<AppState>,
    UrlPath(source): UrlPath<String>,
    Json(body): Json<Name>,
) -> Result<Json<Scanned>, ApiError> {
    let store = &state.agent.store;
    store.set_voice_name(source, body.name).await?;
    Ok(Json(imports::scan(store, &state.voice_dir).await?))
}

async fn delete_source(
    State(state): State<AppState>,
    UrlPath(source): UrlPath<String>,
) -> Result<Json<usize>, ApiError> {
    Ok(Json(state.agent.store.delete_voice_source(source).await?))
}

async fn delete_line(
    State(state): State<AppState>,
    UrlPath(id): UrlPath<i64>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.delete_voice_line(id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn scan_now(State(state): State<AppState>) -> Result<Json<Scanned>, ApiError> {
    Ok(Json(
        imports::scan(&state.agent.store, &state.voice_dir).await?,
    ))
}

#[derive(Deserialize)]
struct Upload {
    name: String,
}

/// The file name alone: no folders, no dots at the start.
fn safe_name(name: &str) -> Option<String> {
    let base = name
        .rsplit(['/', '\\'])
        .next()?
        .trim()
        .trim_start_matches('.');
    (!base.is_empty()).then(|| base.to_owned())
}

/// Saves an uploaded file into the imports folder and reads it. The body is the file itself.
async fn upload(
    State(state): State<AppState>,
    Query(query): Query<Upload>,
    body: Body,
) -> Result<Json<Scanned>, ApiError> {
    let name = safe_name(&query.name)
        .ok_or_else(|| ApiError::Conflict("that file has no usable name".into()))?;
    tokio::fs::create_dir_all(&*state.voice_dir)
        .await
        .map_err(|error| ApiError::Conflict(format!("cannot create the folder: {error}")))?;
    let target = state.voice_dir.join(&name);
    let partial = state.voice_dir.join(format!(".{name}.part"));
    let written = save(&partial, body).await;
    match written {
        Ok(()) => tokio::fs::rename(&partial, &target).await,
        Err(error) => Err(error),
    }
    .map_err(|error| ApiError::Conflict(format!("cannot save the file: {error}")))?;
    Ok(Json(
        imports::scan(&state.agent.store, &state.voice_dir).await?,
    ))
}

async fn save(path: &Path, body: Body) -> std::io::Result<()> {
    let mut file = tokio::fs::File::create(path).await?;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(std::io::Error::other)?;
        file.write_all(&chunk).await?;
    }
    file.flush().await
}

/// A judge reads his real X lines beside lines Asterick wrote.
async fn check(State(state): State<AppState>) -> Result<Json<Outcome>, ApiError> {
    let model =
        Labelled::new(&*state.router, Lane::User, "Checking the voice").task(Purpose::Judge);
    match voice_check::run(&model, &state.agent.store).await {
        Ok(outcome) => Ok(Json(outcome)),
        Err(CheckError::Store(error)) => Err(error.into()),
        Err(error) => Err(ApiError::Conflict(error.to_string())),
    }
}

/// Reads the imports folder when Asterick starts and every ten minutes after.
pub async fn import_loop(store: Store, dir: Arc<PathBuf>) {
    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(600));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        match imports::scan(&store, &dir).await {
            Ok(scanned) if scanned.files > 0 => {
                tracing::info!(
                    files = scanned.files,
                    added = scanned.added,
                    "imported his messages"
                );
            }
            Ok(_) => {}
            Err(StoreError::Invalid(why)) => tracing::warn!(why, "an import was refused"),
            Err(error) => tracing::warn!(%error, "reading the imports folder failed"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::safe_name;

    #[test]
    fn an_uploaded_name_cannot_leave_the_folder() {
        assert_eq!(safe_name("../../etc/x.zip").as_deref(), Some("x.zip"));
        assert_eq!(safe_name("C:\\a\\chat.txt").as_deref(), Some("chat.txt"));
        assert_eq!(safe_name(".."), None);
    }
}
