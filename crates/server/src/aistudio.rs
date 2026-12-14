//! Google AI Studio around the chat: its page health and its pause state, read from the jobs
//! API's bridge (Comma's `aistudio_health` tool and `GET /v1/comma/aistudio-status`) the way
//! Neon's are. Laptop only: no phone or show-session list names `/api/aistudio`.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use crate::neon::{bridge, health_view};
use crate::routes::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/aistudio/health", get(health))
        .route("/api/aistudio/status", get(status))
}

/// The last health read and when, so polling pages do not each make Comma read AI Studio's page.
static HEALTH: Mutex<Option<(Instant, Value)>> = Mutex::new(None);
const HEALTH_FRESH: Duration = Duration::from_secs(600);

/// `GET /api/aistudio/health`: the controls Comma could not find on AI Studio's page and the
/// drift it saw, `{ ok, missing, drift, checked_at }`, or `{ ok: false, error }`.
async fn health(State(state): State<AppState>) -> Json<Value> {
    {
        let cached = HEALTH.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, value)) = cached.as_ref()
            && at.elapsed() < HEALTH_FRESH
        {
            return Json(value.clone());
        }
    }
    let read = bridge(&state, "aistudio_health", None).await;
    let failed = read.is_err();
    let view = health_view(read);
    // A failure is not kept: the next look tries again.
    if !failed {
        *HEALTH.lock().unwrap_or_else(PoisonError::into_inner) =
            Some((Instant::now(), view.clone()));
    }
    Json(view)
}

/// `GET /api/aistudio/status`: whether AI Studio is paused (`{ paused, since?, message? }`), with
/// whatever else the bridge says about its lanes and caps, or `{ paused: false, error }`.
async fn status(State(state): State<AppState>) -> Json<Value> {
    Json(status_view(
        bridge(&state, "/comma/aistudio-status", None).await,
    ))
}

fn status_view(read: Result<Value, String>) -> Value {
    match read {
        Ok(mut status) => {
            let paused = status["paused"].as_bool().unwrap_or(false);
            if status.is_object() {
                status["paused"] = json!(paused);
                status
            } else {
                json!({ "paused": paused })
            }
        }
        Err(error) => json!({ "paused": false, "error": error }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_status_always_says_whether_it_is_paused() {
        let paused = status_view(Ok(
            json!({ "paused": true, "since": "2026-12-15T10:00:00Z", "lanes": 2 }),
        ));
        assert_eq!(
            (&paused["paused"], &paused["lanes"]),
            (&json!(true), &json!(2))
        );
        assert_eq!(status_view(Ok(json!({})))["paused"], false);
        assert_eq!(status_view(Ok(Value::Null))["paused"], false);
        let down = status_view(Err("The jobs API is not running".to_owned()));
        assert_eq!(down["paused"], false);
        assert!(down["error"].is_string());
    }
}
