//! The chat picker: the models a chat may use, each chat's model, thinking level and private
//! lock, and the caps he sets on a model's chat calls.

use asterick_core::model::Thinking;
use asterick_core::providers::{ChatModel, HopSpec};
use asterick_core::store::{ChatCap, ChatChoice, SessionId, StoreError};
use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;

use crate::error::ApiError;
use crate::routes::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/chat/models", get(models))
        .route("/api/chat/caps", get(caps).put(set_cap))
        .route("/api/sessions/{id}/choice", get(choice).put(set_choice))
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
        for row in rows.iter_mut().filter(|row| row.id == "glm" && row.available) {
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
    store.set_chat_choice(session, choice.clone()).await?;
    Ok(choice)
}

fn step(step: &str) -> Result<HopSpec, ApiError> {
    step.parse()
        .map_err(|error| invalid(format!("{step:?}: {error}")))
}

fn invalid(why: String) -> ApiError {
    StoreError::Invalid(why).into()
}
