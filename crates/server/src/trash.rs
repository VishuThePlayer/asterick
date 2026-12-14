//! The chat trash over HTTP. `DELETE /api/sessions/{id}` moves a chat to the trash (refused while
//! it runs), `POST /api/sessions/{id}/restore` brings it back, `GET /api/sessions/trash` lists it.
//! Purging lives under `/api/trash`, outside every remote list, so only the laptop reaches it.
//! A trashed chat answers 410 on every route that opens it ([`gate`]).

use std::path::Path;
use std::time::Duration;

use asterick_core::store::{ChatCaller, SessionId, Store, StoreError, TrashInfo, Trashed};
use axum::extract::{Path as UrlPath, Request, State};
use axum::http::HeaderMap;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};
use chrono::Utc;

use crate::error::ApiError;
use crate::remote::Caller;
use crate::routes::AppState;

/// How often the trash is checked for chats whose 30 days are over.
const PURGE_EVERY: Duration = Duration::from_hours(24);
/// A purge goes ahead only with a backup at least this fresh; otherwise one is made first.
const BACKUP_FRESH: Duration = Duration::from_hours(24);

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/sessions/{id}", delete(trash))
        .route("/api/sessions/{id}/restore", post(restore))
        .route("/api/sessions/trash", get(list))
        .route("/api/trash/{id}", delete(purge))
        .route("/api/trash", delete(purge_all))
}

/// The audit trail's caller: who the guard said it was, the browser or script it said it was, and
/// the create's Idempotency-Key. The headers are recorded, never trusted.
pub fn caller_of(caller: Option<&Caller>, headers: &HeaderMap) -> ChatCaller {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.chars().take(200).collect::<String>())
            .filter(|value| !value.is_empty())
    };
    let caller = caller.cloned().unwrap_or(Caller::LOCAL);
    // A script names itself; a remote session keeps its own id.
    let caller_id = caller.id.or_else(|| header("x-asterick-caller"));
    ChatCaller {
        caller: caller.kind.to_owned(),
        caller_id,
        ip: caller.ip,
        user_agent: header("user-agent"),
        request_key: header("idempotency-key"),
    }
}

/// Every route under `/api/sessions/{id}/...` that opens a chat answers 410 for one in the trash
/// or purged, before its handler runs, so no route added later can forget. Restore, Stop and the
/// live view are let through.
pub async fn gate(State(state): State<AppState>, request: Request, next: Next) -> Response {
    if let Some(session) = opened_session(request.uri().path())
        && let Err(StoreError::Gone(gone)) = state.agent.store.session_kind(session).await
    {
        return ApiError::from(StoreError::Gone(gone)).into_response();
    }
    next.run(request).await
}

/// The chat a path opens: `/api/sessions/<id>/<more>`, but not restore, stop or live.
fn opened_session(path: &str) -> Option<SessionId> {
    let rest = path.strip_prefix("/api/sessions/")?;
    let (id, more) = rest.split_once('/')?;
    if more.is_empty() || ["restore", "stop", "live"].contains(&more) {
        return None;
    }
    let id: i64 = id.parse().ok()?;
    serde_json::from_value(serde_json::json!(id)).ok()
}

async fn trash(
    State(state): State<AppState>,
    UrlPath(session): UrlPath<SessionId>,
    caller: Option<Extension<Caller>>,
    headers: HeaderMap,
) -> Result<Json<TrashInfo>, ApiError> {
    // Refused, not deferred: a delete that fires later with nobody watching is the surprise
    // this is meant to end.
    if let Some(what) = state.live.busy(session) {
        return Err(ApiError::Busy(what));
    }
    let caller = caller_of(caller.as_deref(), &headers);
    Ok(Json(state.agent.store.trash_session(session, caller).await?))
}

async fn restore(
    State(state): State<AppState>,
    UrlPath(session): UrlPath<SessionId>,
    caller: Option<Extension<Caller>>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let caller = caller_of(caller.as_deref(), &headers);
    state.agent.store.restore_session(session, caller).await?;
    Ok(Json(serde_json::json!({ "restored": true })))
}

async fn list(State(state): State<AppState>) -> Result<Json<Vec<Trashed>>, ApiError> {
    Ok(Json(state.agent.store.trashed_sessions().await?))
}

async fn purge(
    State(state): State<AppState>,
    UrlPath(session): UrlPath<SessionId>,
    caller: Option<Extension<Caller>>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    if let Some(what) = state.live.busy(session) {
        return Err(ApiError::Busy(what));
    }
    let caller = caller_of(caller.as_deref(), &headers);
    let purged = purge_one(&state, session, caller, false).await?;
    Ok(Json(serde_json::json!({ "purged": purged })))
}

async fn purge_all(
    State(state): State<AppState>,
    caller: Option<Extension<Caller>>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let caller = caller_of(caller.as_deref(), &headers);
    let mut purged = 0;
    let mut skipped = Vec::new();
    for chat in state.agent.store.trashed_sessions().await? {
        if state.live.busy(chat.id).is_some() {
            skipped.push(chat.id);
            continue;
        }
        if purge_one(&state, chat.id, caller.clone(), false).await? {
            purged += 1;
        }
    }
    Ok(Json(
        serde_json::json!({ "purged": purged, "skipped": skipped }),
    ))
}

/// Purges one trashed chat: a fresh backup first, then its rows, then its picture folder.
async fn purge_one(
    state: &AppState,
    session: SessionId,
    caller: ChatCaller,
    auto: bool,
) -> Result<bool, ApiError> {
    let store = &state.agent.store;
    ensure_backup(store, &state.backups).await?;
    if !store.purge_session(session, caller.clone(), auto).await? {
        return Ok(false);
    }
    if let Some(images) = &state.agent.images {
        match images.forget_session(session).await {
            Ok(true) => {
                store
                    .record_chat_audit(session, "folder_removed", caller)
                    .await?;
            }
            Ok(false) => {}
            // The id is never handed out again, so a folder left behind only takes space.
            Err(error) => {
                tracing::warn!(%session, %error, "a purged chat's picture folder was left in place");
            }
        }
    }
    Ok(true)
}

/// Makes a backup when none in `dir` is newer than a day. A purge never runs without one.
async fn ensure_backup(store: &Store, dir: &Path) -> Result<(), ApiError> {
    if fresh_backup(dir) {
        return Ok(());
    }
    let copy = store.backup_into(dir.to_path_buf(), "pre-purge").await?;
    tracing::info!(backup = %copy.display(), "backed up the database before purging the trash");
    Ok(())
}

fn fresh_backup(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        entry
            .path()
            .extension()
            .is_some_and(|ext| ext == "sqlite")
            && entry
                .metadata()
                .and_then(|meta| meta.modified())
                .is_ok_and(|at| at.elapsed().is_ok_and(|age| age < BACKUP_FRESH))
    })
}

/// At startup and once a day: removes what an earlier purge left, then purges every chat whose
/// time in the trash is over. A chat with a run going is left for the next pass.
pub async fn purge_loop(state: AppState) {
    if let Some(images) = &state.agent.images {
        images.sweep_purged().await;
    }
    let mut every = tokio::time::interval(PURGE_EVERY);
    loop {
        every.tick().await;
        if let Err(error) = purge_expired(&state).await {
            tracing::warn!(%error, "the trash could not be purged");
        }
    }
}

async fn purge_expired(state: &AppState) -> Result<usize, ApiError> {
    let mut purged = 0;
    for session in state.agent.store.expired_trash(Utc::now()).await? {
        if state.live.busy(session).is_some() {
            continue;
        }
        if purge_one(state, session, ChatCaller::internal(), true).await? {
            purged += 1;
        }
    }
    if purged > 0 {
        tracing::info!(purged, "purged chats whose time in the trash was over");
    }
    Ok(purged)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_routes_that_open_a_chat_are_gated() {
        let id = |path: &str| opened_session(path).map(|session| session.to_string());
        assert_eq!(id("/api/sessions/27/messages").as_deref(), Some("27"));
        assert_eq!(id("/api/sessions/27/images/img_a").as_deref(), Some("27"));
        for open in [
            "/api/sessions/27",
            "/api/sessions/27/restore",
            "/api/sessions/27/stop",
            "/api/sessions/27/live",
            "/api/sessions/trash",
            "/api/sessions",
            "/api/sessions/x/messages",
        ] {
            assert_eq!(id(open), None, "{open}");
        }
    }

    #[test]
    fn a_script_names_itself_and_a_remote_session_keeps_its_id() {
        let mut headers = HeaderMap::new();
        headers.insert("x-asterick-caller", "neon_check".parse().unwrap());
        headers.insert("user-agent", "python-requests/2.32".parse().unwrap());
        let local = caller_of(None, &headers);
        assert_eq!(
            (local.caller.as_str(), local.caller_id.as_deref(), local.user_agent.as_deref()),
            ("local", Some("neon_check"), Some("python-requests/2.32"))
        );
        let show = Caller {
            kind: "show",
            id: Some("fbda164b".into()),
            ip: Some("203.0.113.7".into()),
        };
        let remote = caller_of(Some(&show), &headers);
        assert_eq!(
            (remote.caller.as_str(), remote.caller_id.as_deref(), remote.ip.as_deref()),
            ("show", Some("fbda164b"), Some("203.0.113.7"))
        );
    }
}
