//! The chat picker: the models a chat may use, each chat's model, thinking level and private
//! lock, the caps he sets on a model's chat calls, and the folder a chat's file tools read.

use std::path::PathBuf;

use asterick_core::chat::{Build, Mode, PathKey, key_of, write_reason};
use asterick_core::model::Thinking;
use asterick_core::providers::{ChatModel, HopSpec};
use asterick_core::store::{ChatCap, ChatChoice, SessionId, StoreError};
use axum::extract::{Path, Query, State};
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
        .route("/api/chat/folders", get(folders).post(create_folder))
        .route("/api/sessions/{id}/choice", get(choice).put(set_choice))
        .route("/api/sessions/{id}/workdir", get(workdir).put(set_workdir))
        .route("/api/sessions/{id}/commands/{call}/stop", post(stop_command))
        .route("/api/sessions/{id}/processes", get(processes))
        .route("/api/sessions/{id}/processes/{process}/stop", post(stop_process))
}

/// A background process as the side pane shows it: what it is, where it serves, and its last lines.
#[derive(Debug, Serialize)]
struct ProcessView {
    id: String,
    name: String,
    command: String,
    url: Option<String>,
    ended: bool,
    started_at: u64,
    tail: String,
}

/// What this chat left running in the background (`start_process`), newest first.
async fn processes(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Json<Vec<ProcessView>> {
    let Some(processes) = state.abilities.processes().cloned() else {
        return Json(Vec::new());
    };
    let list = tokio::task::spawn_blocking(move || {
        processes
            .of(session)
            .into_iter()
            .map(|entry| ProcessView {
                tail: asterick_core::tools::Processes::tail(&entry, 12),
                id: entry.id,
                name: entry.name,
                command: entry.command,
                url: entry.url,
                ended: entry.ended,
                started_at: entry.started_at,
            })
            .collect()
    })
    .await
    .unwrap_or_default();
    Json(list)
}

/// The side pane's Stop for a background process: it and everything it started. 404 when this
/// chat has no such process; 409 with what still runs when something of it did not end (the
/// row stays running).
async fn stop_process(
    State(state): State<AppState>,
    Path((session, process)): Path<(SessionId, String)>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(processes) = state.abilities.processes().cloned() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match tokio::task::spawn_blocking(move || processes.stop(session, &process)).await {
        Ok(Ok(_)) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => StatusCode::NOT_FOUND.into_response(),
        Ok(Err(error)) => (StatusCode::CONFLICT, Json(serde_json::json!({ "error": error.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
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
    /// The Build chip: auto, artifact or files.
    pub build: Option<Build>,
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
                "thinking is off, low, medium or high, not {thinking:?}"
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
    if let Some(build) = change.build {
        choice.build = build;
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

/// A chat's working directory. The folders it can be set to are listed by `/api/chat/folders`.
#[derive(Debug, Serialize)]
pub struct WorkdirView {
    pub workdir: Option<String>,
    /// False when the folder was picked and has since been deleted: the chip flags it.
    pub exists: bool,
    /// `[projects] clone_root`.
    pub root: String,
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

/// Sets the folder; it must be an existing folder at any depth under `[projects] clone_root`.
async fn set_workdir(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    Json(change): Json<WorkdirChange>,
) -> Result<Json<WorkdirView>, ApiError> {
    let picked = match change.workdir.filter(|text| !text.trim().is_empty()) {
        None => None,
        Some(text) => Some(checked_folder(&state.clone_root, &text, own_data(&state))?),
    };
    state.agent.store.set_chat_workdir(session, picked).await?;
    Ok(Json(workdir_view(&state, session).await?))
}

/// A working folder from its path, checked as a pick from the folder chip is.
pub(crate) fn checked_workdir(state: &AppState, text: &str) -> Result<PathBuf, ApiError> {
    checked_folder(&state.clone_root, text, own_data(state))
}

/// Asterick's own data and config: never a working folder.
fn own_data(state: &AppState) -> &[PathKey] {
    state
        .abilities
        .permissions
        .as_deref()
        .map_or(&[], |permissions| permissions.own_data())
}

#[derive(Debug, Deserialize)]
pub struct FoldersQuery {
    /// The folder to list; `[projects] clone_root` when absent.
    pub under: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct NewFolder {
    pub name: String,
}

/// The longest name a new folder may have.
const NEW_FOLDER_MAX: usize = 40;

/// Makes one new folder directly under the clone root, for the no-folder card's Create: `name`
/// is lower case letters, digits and dashes, at most 40 characters; `-2`, `-3` is added when it
/// is taken. Never a nested path, a dot or a separator, and it must pass the same checks as a
/// picked folder once it exists (or it is removed again).
async fn create_folder(
    State(state): State<AppState>,
    Json(body): Json<NewFolder>,
) -> Result<Json<Folder>, ApiError> {
    let root = state.clone_root.as_path().to_path_buf();
    let own = own_data(&state).to_vec();
    let made = tokio::task::spawn_blocking(move || new_folder(&root, &body.name, &own))
        .await
        .map_err(|error| invalid(format!("making the folder failed: {error}")))??;
    Ok(Json(made))
}

fn new_folder(root: &std::path::Path, name: &str, own: &[PathKey]) -> Result<Folder, ApiError> {
    let name = name.trim();
    let shaped = !name.is_empty()
        && name.len() <= NEW_FOLDER_MAX
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !shaped {
        return Err(invalid(format!(
            "{name:?}: a new folder's name is lower case letters, digits and dashes, at most {NEW_FOLDER_MAX} characters"
        )));
    }
    let free = (1..100)
        .map(|n| if n == 1 { name.to_owned() } else { format!("{name}-{n}") })
        .find(|candidate| !root.join(candidate).exists())
        .ok_or_else(|| invalid(format!("{name:?} and its numbered names are all taken")))?;
    let path = root.join(&free);
    std::fs::create_dir(&path).map_err(|error| invalid(format!("{free}: {error}")))?;
    let text = path.display().to_string();
    if let Err(refused) = checked_folder(root, &text, own) {
        let _ = std::fs::remove_dir(&path);
        return Err(refused);
    }
    Ok(Folder {
        name: free,
        path: text,
    })
}

/// One level of the folder browser.
#[derive(Debug, Serialize)]
pub struct FolderList {
    /// `[projects] clone_root`.
    pub root: String,
    /// The folder listed.
    pub under: String,
    /// The folder above `under`, or None at the root.
    pub parent: Option<String>,
    /// Whether `under` itself can be a chat's working folder (the root cannot).
    pub pickable: bool,
    pub folders: Vec<Folder>,
}

/// The folders inside `under`, any depth below the clone root; used before a chat exists too.
async fn folders(
    State(state): State<AppState>,
    Query(query): Query<FoldersQuery>,
) -> Result<Json<FolderList>, ApiError> {
    let root = state.clone_root.as_path().to_path_buf();
    let own = own_data(&state).to_vec();
    let under = query.under.filter(|text| !text.trim().is_empty());
    let list = tokio::task::spawn_blocking(move || folder_list(&root, under.as_deref(), &own))
        .await
        .map_err(|error| invalid(format!("listing the folders failed: {error}")))??;
    Ok(Json(list))
}

fn folder_list(
    root: &std::path::Path,
    under: Option<&str>,
    own: &[PathKey],
) -> Result<FolderList, ApiError> {
    let (dir, pickable) = match under {
        None => (root.to_path_buf(), false),
        Some(text) if is_root(root, text) => (root.to_path_buf(), false),
        Some(text) => (checked_folder(root, text, own)?, true),
    };
    let parent = if pickable {
        dir.parent().map(|up| up.display().to_string())
    } else {
        None
    };
    Ok(FolderList {
        root: root.display().to_string(),
        under: dir.display().to_string(),
        parent,
        pickable,
        folders: project_folders(&dir, own),
    })
}

/// Whether `given` names the clone root itself.
fn is_root(root: &std::path::Path, given: &str) -> bool {
    let Ok(path) = std::path::absolute(given.trim()) else {
        return false;
    };
    matches!((key_of(root), key_of(&path)), (Ok(root), Ok(path)) if root == path)
}

/// `given` as an absolute folder at any depth inside `root`, compared on canonical keys (links
/// and junctions resolved, `..` folded), and not a protected place: Asterick's own data, a `.git`
/// folder, sign-in or system folders.
fn checked_folder(
    root: &std::path::Path,
    given: &str,
    own: &[PathKey],
) -> Result<PathBuf, ApiError> {
    let text = given.trim();
    let lead: String = text.chars().take(2).collect();
    if matches!(lead.as_str(), "\\\\" | "//" | "\\/" | "/\\") {
        return Err(invalid(format!(
            "{given:?}: network and device paths are not allowed"
        )));
    }
    let path = std::path::absolute(text).map_err(|error| invalid(format!("{given:?}: {error}")))?;
    if !path.is_dir() {
        return Err(invalid(format!("{given:?} is not a folder")));
    }
    let (root_key, key) = match (key_of(root), key_of(&path)) {
        (Ok(root), Ok(path)) => (root, path),
        (_, Err(error)) => return Err(invalid(format!("{given:?}: {error}"))),
        (Err(error), _) => return Err(invalid(format!("the clone root: {error}"))),
    };
    if key == root_key || !key.is_under(root_key.as_str()) {
        return Err(invalid(format!(
            "pick a folder under {}, not {given:?}",
            root.display()
        )));
    }
    if let Some(reason) = write_reason(&key, own) {
        return Err(invalid(format!("{given:?} is protected: {reason}")));
    }
    Ok(path)
}

async fn workdir_view(state: &AppState, session: SessionId) -> Result<WorkdirView, ApiError> {
    let setup = state.agent.store.chat_setup(session).await?;
    let root = state.clone_root.as_path().to_path_buf();
    let exists = match &setup.workdir {
        Some(dir) => tokio::fs::metadata(dir).await.is_ok_and(|meta| meta.is_dir()),
        None => true,
    };
    Ok(WorkdirView {
        exists,
        workdir: setup.workdir.map(|dir| dir.display().to_string()),
        root: root.display().to_string(),
    })
}

/// The folders right inside `dir`, by name; hidden and protected ones left out.
fn project_folders(dir: &std::path::Path, own: &[PathKey]) -> Vec<Folder> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut folders: Vec<Folder> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter(|entry| key_of(&entry.path()).is_ok_and(|key| write_reason(&key, own).is_none()))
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

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("asterick-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn ok(root: &std::path::Path, path: &std::path::Path, own: &[PathKey]) -> bool {
        checked_folder(root, path.to_str().unwrap(), own).is_ok()
    }

    #[test]
    fn a_workdir_must_be_a_folder_under_the_clone_root() {
        let root = scratch("workdir");
        std::fs::create_dir_all(root.join("project")).unwrap();
        std::fs::write(root.join("file.txt"), "x").unwrap();
        assert!(ok(&root, &root.join("project"), &[]));
        for refused in [
            root.clone(),
            root.join("file.txt"),
            root.join("missing"),
            root.join("project").join("..").join(".."),
        ] {
            assert!(!ok(&root, &refused, &[]), "{refused:?}");
        }
        let names: Vec<String> = project_folders(&root, &[])
            .into_iter()
            .map(|f| f.name)
            .collect();
        assert_eq!(names, ["project"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn create_makes_one_folder_under_the_root_and_numbers_a_taken_name() {
        let root = scratch("create");
        let made = new_folder(&root, "vite-gradient", &[]).unwrap();
        assert_eq!(made.name, "vite-gradient");
        assert!(root.join("vite-gradient").is_dir());
        assert_eq!(new_folder(&root, "vite-gradient", &[]).unwrap().name, "vite-gradient-2");
        let long = "a".repeat(41);
        for refused in ["a/b", "a\\b", "..", ".git", "Has-Caps", "", "-lead", long.as_str()] {
            assert!(new_folder(&root, refused, &[]).is_err(), "{refused:?}");
        }
        // A protected place is refused and not left behind.
        let own = [key_of(&root.join("data")).unwrap()];
        assert!(new_folder(&root, "data", &own).is_err());
        assert!(!root.join("data").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_nested_folder_is_a_workdir() {
        let root = scratch("nested");
        let deep = root.join("org").join("repo").join("crates");
        std::fs::create_dir_all(&deep).unwrap();
        assert!(ok(&root, &deep, &[]));
        assert!(ok(&root, &root.join("org").join("repo"), &[]));
        // `..` that stays inside is folded and allowed.
        assert!(ok(&root, &deep.join("..").join(".."), &[]));
        let list = folder_list(&root, Some(root.join("org").to_str().unwrap()), &[]).unwrap();
        assert!(list.pickable);
        assert_eq!(
            list.parent.as_deref(),
            Some(root.display().to_string().as_str())
        );
        assert_eq!(
            list.folders
                .iter()
                .map(|f| f.name.as_str())
                .collect::<Vec<_>>(),
            ["repo"]
        );
        let top = folder_list(&root, None, &[]).unwrap();
        assert!(!top.pickable && top.parent.is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn escapes_are_refused() {
        let base = scratch("escape");
        let root = base.join("root");
        let outside = base.join("outside");
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        assert!(!ok(
            &root,
            &root.join("a").join("..").join("..").join("outside"),
            &[]
        ));
        assert!(!ok(&root, &outside, &[]));
        assert!(!ok(&base.join("root2"), &base.join("root2x"), &[]));
        for text in ["\\\\server\\share", "//server/share", "\\\\?\\C:\\"] {
            assert!(checked_folder(&root, text, &[]).is_err(), "{text}");
        }
        assert!(folder_list(&root, Some(outside.to_str().unwrap()), &[]).is_err());
        // A link inside the root that points out is judged by where it lands.
        let link = root.join("out");
        #[cfg(windows)]
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .is_ok_and(|out| out.status.success());
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&outside, &link).is_ok();
        if made {
            assert!(!ok(&root, &link, &[]));
        }
        #[cfg(windows)]
        {
            // Another drive is never under the root.
            assert!(!ok(&root, std::path::Path::new("Z:\\"), &[]));
        }
        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn protected_folders_are_refused() {
        let root = scratch("protected");
        let data = root.join("asterick-data");
        std::fs::create_dir_all(data.join("inner")).unwrap();
        std::fs::create_dir_all(root.join("repo").join(".git").join("hooks")).unwrap();
        std::fs::create_dir_all(root.join("repo").join("src")).unwrap();
        let own = [key_of(&data).unwrap()];
        assert!(!ok(&root, &data, &own));
        assert!(!ok(&root, &data.join("inner"), &own));
        assert!(!ok(&root, &root.join("repo").join(".git"), &own));
        assert!(!ok(
            &root,
            &root.join("repo").join(".git").join("hooks"),
            &own
        ));
        assert!(ok(&root, &root.join("repo").join("src"), &own));
        let names: Vec<String> = project_folders(&root, &own)
            .into_iter()
            .map(|f| f.name)
            .collect();
        assert_eq!(names, ["repo"]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
