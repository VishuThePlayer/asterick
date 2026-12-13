//! The chat picker: the models a chat may use, each chat's model, thinking level and private
//! lock, the caps he sets on a model's chat calls, and the folder a chat's file tools read.

use std::path::PathBuf;

use asterick_core::chat::{Mode, key_of};
use asterick_core::model::Thinking;
use asterick_core::providers::{ChatModel, HopSpec};
use asterick_core::store::{ChatCap, ChatChoice, SessionId, StoreError};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::routes::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/chat/models", get(models))
        .route("/api/chat/caps", get(caps).put(set_cap))
        .route("/api/sessions/{id}/choice", get(choice).put(set_choice))
        .route("/api/sessions/{id}/workdir", get(workdir).put(set_workdir))
        .route("/api/sessions/{id}/commands/{call}/stop", post(stop_command))
}

/// The terminal pane's Stop: ends the command that call is running and lets the turn go on.
/// 204 when one was running, 404 when none is.
async fn stop_command(
    State(state): State<AppState>,
    Path((session, call)): Path<(SessionId, String)>,
) -> StatusCode {
    if state.abilities.stops.stop(session, &call) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
}

/// Every model in `[chat] models`, then every other routed model, with its cap and whether it
/// can answer now.
async fn models(State(state): State<AppState>) -> Json<Vec<ChatModel>> {
    let (mut rows, up) = tokio::join!(
        state.router.chat_models(&state.chat_models),
        crate::routes::local_model_up(&state)
    );
    // The router cannot tell whether the local model server is running; the status probe can.
    if !up {
        for row in rows
            .iter_mut()
            .filter(|row| row.id == "glm" && row.available)
        {
            row.available = false;
            row.why_not = Some("GLM is not running".to_owned());
        }
    }
    Json(rows)
}

async fn caps(State(state): State<AppState>) -> Result<Json<Vec<ChatCap>>, ApiError> {
    Ok(Json(state.agent.store.chat_caps().await?))
}

/// Sets a model's chat cap; with neither limit it is removed and the model is unlimited.
async fn set_cap(
    State(state): State<AppState>,
    Json(cap): Json<ChatCap>,
) -> Result<Json<Vec<ChatCap>>, ApiError> {
    step(&cap.step)?;
    let store = &state.agent.store;
    store.set_chat_cap(cap).await?;
    Ok(Json(store.chat_caps().await?))
}

async fn choice(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Result<Json<ChatChoice>, ApiError> {
    Ok(Json(state.agent.store.chat_choice(session).await?))
}

/// What changes; a field left out keeps its value.
#[derive(Debug, Default, Deserialize)]
pub struct ChoiceChange {
    pub model: Option<String>,
    pub thinking: Option<String>,
    pub private: Option<bool>,
    /// Set only from his click on the mode switch; never from anything the model writes.
    pub mode: Option<Mode>,
}

async fn set_choice(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    Json(change): Json<ChoiceChange>,
) -> Result<Json<ChatChoice>, ApiError> {
    Ok(Json(apply(&state, session, change).await?))
}

/// Saves a change to a chat's choice and answers with the whole of it.
pub async fn apply(
    state: &AppState,
    session: SessionId,
    change: ChoiceChange,
) -> Result<ChatChoice, ApiError> {
    let store = &state.agent.store;
    let mut choice = store.chat_choice(session).await?;
    if let Some(model) = change.model {
        if model != "auto" {
            step(&model)?;
        }
        choice.model = model;
    }
    if let Some(thinking) = change.thinking {
        if Thinking::named(&thinking).is_none() {
            return Err(invalid(format!(
                "thinking is off, low or high, not {thinking:?}"
            )));
        }
        choice.thinking = thinking;
    }
    if let Some(private) = change.private {
        choice.private = private;
    }
    if let Some(mode) = change.mode {
        choice.mode = mode;
    }
    store.set_chat_choice(session, choice.clone()).await?;
    Ok(choice)
}

/// The most project folders the chip lists.
const MAX_FOLDERS: usize = 200;

#[derive(Debug, Serialize)]
pub struct Folder {
    pub name: String,
    pub path: String,
}

/// A chat's working directory, and the project folders it can be set to.
#[derive(Debug, Serialize)]
pub struct WorkdirView {
    pub workdir: Option<String>,
    /// `[projects] clone_root`.
    pub root: String,
    pub folders: Vec<Folder>,
}

#[derive(Debug, Deserialize)]
pub struct WorkdirChange {
    /// None clears it.
    pub workdir: Option<String>,
}

async fn workdir(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Result<Json<WorkdirView>, ApiError> {
    Ok(Json(workdir_view(&state, session).await?))
}

/// Sets the folder; it must be an existing folder under `[projects] clone_root`.
async fn set_workdir(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    Json(change): Json<WorkdirChange>,
) -> Result<Json<WorkdirView>, ApiError> {
    let picked = match change.workdir.filter(|text| !text.trim().is_empty()) {
        None => None,
        Some(text) => Some(checked_folder(&state.clone_root, &text)?),
    };
    state.agent.store.set_chat_workdir(session, picked).await?;
    Ok(Json(workdir_view(&state, session).await?))
}

/// `given` as an absolute folder inside `root`, links resolved before the comparison.
fn checked_folder(root: &std::path::Path, given: &str) -> Result<PathBuf, ApiError> {
    let path = std::path::absolute(given.trim())
        .map_err(|error| invalid(format!("{given:?}: {error}")))?;
    if !path.is_dir() {
        return Err(invalid(format!("{given:?} is not a folder")));
    }
    let inside = match (key_of(root), key_of(&path)) {
        (Ok(root), Ok(path)) => path != root && path.is_under(root.as_str()),
        _ => false,
    };
    if !inside {
        return Err(invalid(format!(
            "pick a folder under {}, not {given:?}",
            root.display()
        )));
    }
    Ok(path)
}

async fn workdir_view(state: &AppState, session: SessionId) -> Result<WorkdirView, ApiError> {
    let setup = state.agent.store.chat_setup(session).await?;
    let root = state.clone_root.as_path().to_path_buf();
    let listed = root.clone();
    let folders = tokio::task::spawn_blocking(move || project_folders(&listed))
        .await
        .unwrap_or_default();
    Ok(WorkdirView {
        workdir: setup.workdir.map(|dir| dir.display().to_string()),
        root: root.display().to_string(),
        folders,
    })
}

/// The folders right under `root`, by name; hidden ones left out.
fn project_folders(root: &std::path::Path) -> Vec<Folder> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut folders: Vec<Folder> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| {
            let name = entry.file_name().to_str()?.to_owned();
            (!name.starts_with('.')).then(|| Folder {
                path: entry.path().display().to_string(),
                name,
            })
        })
        .collect();
    folders.sort_by_key(|folder| folder.name.to_lowercase());
    folders.truncate(MAX_FOLDERS);
    folders
}

fn step(step: &str) -> Result<HopSpec, ApiError> {
    step.parse()
        .map_err(|error| invalid(format!("{step:?}: {error}")))
}

fn invalid(why: String) -> ApiError {
    StoreError::Invalid(why).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_workdir_must_be_a_folder_under_the_clone_root() {
        let root = std::env::temp_dir().join(format!("asterick-workdir-{}", std::process::id()));
        std::fs::create_dir_all(root.join("project")).unwrap();
        std::fs::write(root.join("file.txt"), "x").unwrap();
        let inside = root.join("project");
        assert!(checked_folder(&root, inside.to_str().unwrap()).is_ok());
        for refused in [
            root.clone(),
            root.join("file.txt"),
            root.join("missing"),
            root.join("project").join("..").join(".."),
        ] {
            assert!(
                checked_folder(&root, refused.to_str().unwrap()).is_err(),
                "{refused:?}"
            );
        }
        let names: Vec<String> = project_folders(&root).into_iter().map(|f| f.name).collect();
        assert_eq!(names, ["project"]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
