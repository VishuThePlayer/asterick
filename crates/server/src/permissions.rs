//! His answers to a chat's questions, its grants, and Undo of an edit. There is no route that
//! lists waiting questions and none that creates a grant: a grant is only ever his answer.

use std::sync::Arc;

use asterick_core::chat::{Answer, AnswerError, Permissions, UndoError};
use asterick_core::store::{GrantKind, SessionId, StoreError};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Serialize;

use crate::error::ApiError;
use crate::routes::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/sessions/{id}/permissions/{ask}", post(answer))
        .route("/api/sessions/{id}/grants", get(grants))
        .route("/api/sessions/{id}/grants/{grant}", delete(revoke))
        .route("/api/sessions/{id}/undo/{call}", post(undo))
}

fn engine(state: &AppState) -> Result<&Arc<Permissions>, Response> {
    state.abilities.permissions.as_ref().ok_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "permissions are not running",
        )
            .into_response()
    })
}

fn plain(status: StatusCode, text: &impl ToString) -> Response {
    (
        status,
        Json(serde_json::json!({ "error": text.to_string() })),
    )
        .into_response()
}

/// 204 when the waiting question took the answer; 404 when none waits under that id in this
/// chat; 422 for an answer the question did not offer (it stays open).
async fn answer(
    State(state): State<AppState>,
    Path((session, ask)): Path<(SessionId, String)>,
    Json(answer): Json<Answer>,
) -> Response {
    let permissions = match engine(&state) {
        Ok(permissions) => permissions,
        Err(response) => return response,
    };
    match permissions.answer(session, &ask, answer) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error @ AnswerError::NotWaiting) => plain(StatusCode::NOT_FOUND, &error),
        Err(error @ AnswerError::NotOffered) => plain(StatusCode::UNPROCESSABLE_ENTITY, &error),
    }
}

#[derive(Serialize)]
struct GrantView {
    id: i64,
    kind: GrantKind,
    prefix: String,
    /// `None` is always.
    seconds_left: Option<i64>,
}

async fn grants(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Result<Response, ApiError> {
    let permissions = match engine(&state) {
        Ok(permissions) => permissions,
        Err(response) => return Ok(response),
    };
    let now = permissions.now();
    let rows: Vec<GrantView> = permissions
        .grants(session)
        .await?
        .into_iter()
        .map(|grant| GrantView {
            id: grant.id,
            kind: grant.kind,
            prefix: grant.prefix,
            seconds_left: grant.expires_at.map(|end| (end - now).num_seconds().max(0)),
        })
        .collect();
    Ok(Json(rows).into_response())
}

async fn revoke(
    State(state): State<AppState>,
    Path((session, grant)): Path<(SessionId, i64)>,
) -> Result<Response, ApiError> {
    let permissions = match engine(&state) {
        Ok(permissions) => permissions,
        Err(response) => return Ok(response),
    };
    match permissions.revoke(session, grant).await {
        Ok(()) => Ok(StatusCode::NO_CONTENT.into_response()),
        Err(StoreError::Missing(why)) => Ok(plain(StatusCode::NOT_FOUND, &why)),
        Err(error) => Err(error.into()),
    }
}

/// Puts back what an edit replaced; 409 when the file changed since.
async fn undo(
    State(state): State<AppState>,
    Path((session, call)): Path<(SessionId, String)>,
) -> Response {
    let permissions = match engine(&state) {
        Ok(permissions) => permissions,
        Err(response) => return response,
    };
    match permissions.undo(session, &call).await {
        Ok(label) => Json(serde_json::json!({ "label": label })).into_response(),
        Err(error @ UndoError::Missing) => plain(StatusCode::NOT_FOUND, &error),
        Err(error @ UndoError::Changed) => plain(StatusCode::CONFLICT, &error),
        Err(error @ UndoError::Failed(_)) => plain(StatusCode::INTERNAL_SERVER_ERROR, &error),
    }
}
