//! Neon around the chat: the artifact preview's frame, Gemini's page health, its CAPTCHA pause and
//! kept chats (from the bridge, or through Relay with `[neon] via = "relay"`), and the pictures of
//! a chat: drawing, serving, saving, deleting.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use asterick_core::images::{DrawArgs, Size};
use asterick_core::store::{ChatImage, SessionId, StoreError};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::Stream;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::error::ApiError;
use crate::routes::{AppState, Run, stream_run};

/// The preview's shell: our ~60 lines that write the artifact's page in place and report back.
const FRAME: &str = include_str!("../assets/artifact-frame.html");

/// The preview frame's policy: an opaque origin (`sandbox allow-scripts`), no network, inline
/// code and data: modules only. `net` adds esm.sh and the Tailwind CDN, for that preview alone.
#[must_use]
pub fn frame_policy(net: bool) -> String {
    let (script, connect, style) = if net {
        (
            "'unsafe-inline' data: https://esm.sh https://cdn.tailwindcss.com",
            "https://esm.sh",
            "'unsafe-inline' https://esm.sh",
        )
    } else {
        ("'unsafe-inline' data:", "'none'", "'unsafe-inline'")
    };
    format!(
        "sandbox allow-scripts; default-src 'none'; script-src {script}; style-src {style}; \
         img-src data: blob:; font-src data:; media-src data: blob:; connect-src {connect}; \
         frame-src 'none'; form-action 'none'; base-uri 'none'"
    )
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/artifact-frame", get(artifact_frame))
        .route("/api/neon/health", get(health))
        .route("/api/neon/status", get(status))
        .route("/api/neon/kept/{chat}", delete(forget))
        .route("/api/sessions/{id}/images", get(list_images).post(draw))
        .route(
            "/api/sessions/{id}/images/{image}",
            get(image_file).delete(delete_image),
        )
        .route("/api/sessions/{id}/images/{image}/save", post(save_image))
}

#[derive(Deserialize)]
struct FrameQuery {
    #[serde(default)]
    net: Option<String>,
}

/// `GET /artifact-frame`, with its own headers: never inherits the app's policy, never readable
/// from another origin, never sniffed.
async fn artifact_frame(Query(query): Query<FrameQuery>) -> Response {
    let net = query.net.as_deref() == Some("1");
    let mut response = FRAME.into_response();
    let headers = response.headers_mut();
    let policy = HeaderValue::from_str(&frame_policy(net))
        .unwrap_or_else(|_| HeaderValue::from_static("sandbox; default-src 'none'"));
    headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// One call to Relay; its body as JSON, or why it could not be had.
async fn relay(state: &AppState, path: &str, body: Option<Value>) -> Result<Value, String> {
    let url = format!("{}{path}", state.relay_url.trim_end_matches('/'));
    let request = match body {
        Some(body) => state.http.post(&url).json(&body),
        None => state.http.get(&url),
    };
    let response = request
        .header("x-caller", state.relay_caller.as_ref())
        .timeout(Duration::from_secs(70))
        .send()
        .await
        .map_err(|error| {
            if error.is_connect() {
                format!("Relay is not running ({}).", state.relay_url)
            } else {
                error.to_string()
            }
        })?;
    let status = response.status();
    let value: Value = response.json().await.unwrap_or(Value::Null);
    if status.is_success() {
        Ok(value)
    } else {
        Err(value["error"]["message"]
            .as_str()
            .map_or_else(|| format!("Relay answered {status}"), str::to_owned))
    }
}

/// One read of Neon's state: from the bridge directly, or from Relay when `[neon] via = "relay"`.
/// `relay_path` is Relay's route, `tool` the bridge's Comma tool (or a `GET` path when it starts
/// with `/`).
async fn neon_read(
    state: &AppState,
    relay_path: &str,
    tool: &str,
    args: Option<Value>,
) -> Result<Value, String> {
    if state.neon.via == asterick_core::providers::NeonVia::Relay {
        return relay(state, relay_path, args).await;
    }
    bridge(state, tool, args).await
}

/// One call to the jobs API's bridge: a Comma tool through `/v1/comma/call`, or a `GET` of
/// `tool` when it is a path. The tool's `result`, or why it could not be had.
pub(crate) async fn bridge(
    state: &AppState,
    tool: &str,
    args: Option<Value>,
) -> Result<Value, String> {
    let base = state.neon.bridge.trim_end_matches('/');
    let request = if tool.starts_with('/') {
        state.http.get(format!("{base}{tool}"))
    } else {
        state.http.post(format!("{base}/comma/call")).json(&json!({
            "tool": tool,
            "client": state.neon.client,
            "args": args.unwrap_or_else(|| json!({})),
        }))
    };
    // The bridge refuses a state-changing call without `x-asterick: 1` (403 MISSING_HEADER).
    let response = asterick_core::bridge::for_job_engine(request)
        .timeout(Duration::from_secs(70))
        .send()
        .await
        .map_err(|error| {
            if error.is_connect() {
                format!("The jobs API is not running ({base}).")
            } else {
                error.to_string()
            }
        })?;
    let status = response.status();
    let value: Value = response.json().await.unwrap_or(Value::Null);
    bridge_result(status.as_u16(), value)
}

/// The bridge's answer as the value Relay would have given: a tool's `result`, a plain body as it
/// is, or the failure's words.
fn bridge_result(status: u16, value: Value) -> Result<Value, String> {
    if value["ok"] == false || !(200..300).contains(&status) {
        return Err(value["error"]["message"]
            .as_str()
            .or_else(|| value["error"].as_str())
            .map_or_else(|| format!("the jobs API answered {status}"), str::to_owned));
    }
    if value["ok"] == true {
        return Ok(value["result"].clone());
    }
    Ok(value)
}

/// The last health read and when, so polling pages do not each make Comma read Gemini's page.
static HEALTH: Mutex<Option<(Instant, Value)>> = Mutex::new(None);
const HEALTH_FRESH: Duration = Duration::from_secs(600);

/// What broke on Gemini's page, for the drift banner: the controls Comma could not find and the
/// degraded notes it saw three times in a row. `ok` when neither.
pub(crate) fn health_view(read: Result<Value, String>) -> Value {
    match read {
        Ok(probe) => {
            let mut missing: Vec<String> = Vec::new();
            for field in ["required_missing", "missing"] {
                for name in probe[field].as_array().into_iter().flatten() {
                    if let Some(name) = name.as_str()
                        && !missing.iter().any(|known| known == name)
                    {
                        missing.push(name.to_owned());
                    }
                }
            }
            let drift = probe["drift"].as_array().cloned().unwrap_or_default();
            json!({
                "ok": missing.is_empty() && drift.is_empty(),
                "missing": missing,
                "drift": drift,
                "checked_at": probe["checked_at"].clone(),
            })
        }
        Err(error) => json!({ "ok": false, "missing": [], "drift": [], "error": error }),
    }
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    {
        let cached = HEALTH.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, value)) = cached.as_ref()
            && at.elapsed() < HEALTH_FRESH
        {
            return Json(value.clone());
        }
    }
    let read = neon_read(&state, "/gemini/health", "gemini_health", None).await;
    let failed = read.is_err();
    let view = health_view(read);
    // A failure is not kept: the next look tries again.
    if !failed {
        *HEALTH.lock().unwrap_or_else(PoisonError::into_inner) =
            Some((Instant::now(), view.clone()));
    }
    Json(view)
}

/// Whether Gemini web is paused for a CAPTCHA he must tick: `{ paused, since?, message? }`.
async fn status(State(state): State<AppState>) -> Json<Value> {
    match neon_read(&state, "/gemini/status", "/comma/gemini-status", None).await {
        Ok(status) => Json(json!({
            "paused": status["paused"].as_bool().unwrap_or(false),
            "since": status["since"].clone(),
            "message": status["message"].clone(),
        })),
        Err(error) => Json(json!({ "paused": false, "error": error })),
    }
}

/// Deletes a chat kept for "Open in Gemini" and drops it from Comma's kept list.
async fn forget(
    State(state): State<AppState>,
    Path(chat): Path<String>,
) -> Result<Json<Value>, ApiError> {
    if chat.is_empty()
        || chat.len() > 64
        || !chat
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(StoreError::Invalid("that is not a Gemini chat id".to_owned()).into());
    }
    neon_read(
        &state,
        "/gemini/forget",
        "gemini_forget",
        Some(json!({ "chat_id": chat })),
    )
    .await
    .map(Json)
    .map_err(ApiError::TaskFailed)
}

async fn list_images(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
) -> Result<Json<Vec<ChatImage>>, ApiError> {
    Ok(Json(state.agent.store.chat_images(session).await?))
}

/// The Image chip: draws with no chat-model step, streamed like a reply. 409 `no_image_route`
/// when nothing on the image route can draw, or the chat is locked to this machine.
async fn draw(
    State(state): State<AppState>,
    Path(session): Path<SessionId>,
    Json(args): Json<DrawArgs>,
) -> Result<Response, ApiError> {
    // The same request again (a stream that dropped, then Try again): watch the first draw.
    if let Some(key) = &args.request_id
        && state.live.runs_key(session, key)
    {
        return Ok(crate::routes::attach_response(&state, session));
    }
    if state.agent.images.is_none() {
        return Err(ApiError::Conflict(
            "no_image_route: no image model is on the image route; add comma:gemini-web to \
             [routing] image"
                .to_owned(),
        ));
    }
    if state.agent.store.chat_choice(session).await?.private {
        return Err(ApiError::Conflict(
            "locked: this chat is locked to this machine, and pictures are drawn by Gemini in \
             the cloud"
                .to_owned(),
        ));
    }
    let args = args.checked().map_err(StoreError::Invalid)?;
    for id in args.from_image.iter().chain(&args.reference_images) {
        if state.agent.store.chat_image(session, id).await?.is_none() {
            return Err(StoreError::Missing(format!("picture {id} in this chat")).into());
        }
    }
    Ok(stream_run(&state, session, Run::Draw(args))
        .await?
        .into_response())
}

#[derive(Deserialize)]
struct ImageQuery {
    #[serde(default)]
    size: Option<String>,
    /// Sent as a download, named from the prompt.
    #[serde(default)]
    download: Option<String>,
}

/// A picture of this chat: the original, `?size=preview` (640 px WebP) or `?size=tiny`. Another
/// chat's id is not found.
async fn image_file(
    State(state): State<AppState>,
    Path((session, id)): Path<(SessionId, String)>,
    Query(query): Query<ImageQuery>,
) -> Result<Response, ApiError> {
    let images = state
        .agent
        .images
        .as_ref()
        .ok_or_else(|| StoreError::Missing("pictures in this chat".to_owned()))?;
    let image = state
        .agent
        .store
        .chat_image(session, &id)
        .await?
        .ok_or_else(|| StoreError::Missing(format!("picture {id}")))?;
    let (size, mime) = match query.size.as_deref() {
        Some("preview") => (Size::Preview, "image/webp"),
        Some("tiny") => (Size::Tiny, "image/png"),
        _ => (Size::Original, image.mime.as_str()),
    };
    let bytes = tokio::fs::read(images.file(session, &image, size))
        .await
        .map_err(|_| StoreError::Missing(format!("the file of picture {id}")))?;
    let mut response = bytes.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime).unwrap_or_else(|_| HeaderValue::from_static("image/png")),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    if query.download.as_deref() == Some("1") {
        let ext = image.path.rsplit('.').next().unwrap_or("png");
        let name = format!(
            "{}.{ext}",
            asterick_core::artifacts::file_stem(&image.prompt, &image.id)
        );
        if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")) {
            headers.insert(header::CONTENT_DISPOSITION, value);
        }
    }
    Ok(response)
}

async fn delete_image(
    State(state): State<AppState>,
    Path((session, id)): Path<(SessionId, String)>,
) -> Result<StatusCode, ApiError> {
    let images = state
        .agent
        .images
        .as_ref()
        .ok_or_else(|| StoreError::Missing("pictures in this chat".to_owned()))?;
    if images.delete(session, &id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StoreError::Missing(format!("picture {id}")).into())
    }
}

#[derive(Deserialize, Default)]
struct SaveImage {
    #[serde(default)]
    name: Option<String>,
}

/// Save to folder for a picture: `images/<name>.<ext>` in the working folder, after one question.
/// 409 `no_workdir` when the chat has none (the UI opens the folder picker).
async fn save_image(
    State(state): State<AppState>,
    Path((session, id)): Path<(SessionId, String)>,
    body: Option<Json<SaveImage>>,
) -> Result<Sse<impl Stream<Item = Result<Event, axum::Error>>>, ApiError> {
    if state
        .agent
        .store
        .chat_setup(session)
        .await?
        .workdir
        .is_none()
    {
        return Err(ApiError::Conflict(
            "no_workdir: pick a working folder for this chat first".to_owned(),
        ));
    }
    if state.agent.store.chat_image(session, &id).await?.is_none() {
        return Err(StoreError::Missing(format!("picture {id}")).into());
    }
    let name = body
        .and_then(|Json(body)| body.name)
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty());
    stream_run(&state, session, Run::SaveImage { image: id, name }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bridge_answer_reads_as_relay_s() {
        let probe = json!({ "ok": true, "result": { "missing": [] } });
        assert_eq!(bridge_result(200, probe).unwrap(), json!({ "missing": [] }));
        let status = json!({ "paused": true, "lanes": [] });
        assert_eq!(bridge_result(200, status.clone()).unwrap(), status);
        let failed = json!({ "ok": false, "error": { "code": "comma_offline", "message": "Comma is not connected." } });
        assert_eq!(
            bridge_result(200, failed).unwrap_err(),
            "Comma is not connected."
        );
        assert_eq!(
            bridge_result(403, json!({ "error": "only Asterick" })).unwrap_err(),
            "only Asterick"
        );
        assert!(bridge_result(502, Value::Null).unwrap_err().contains("502"));
    }

    #[test]
    fn the_frame_has_no_network_until_it_is_allowed() {
        let closed = frame_policy(false);
        assert!(closed.starts_with("sandbox allow-scripts;"));
        assert!(closed.contains("connect-src 'none'"));
        assert!(!closed.contains("esm.sh") && !closed.contains("allow-same-origin"));
        let open = frame_policy(true);
        assert!(open.contains(
            "script-src 'unsafe-inline' data: https://esm.sh https://cdn.tailwindcss.com"
        ));
        assert!(open.contains("connect-src https://esm.sh"));
        assert!(open.contains("frame-src 'none'"));
    }

    #[test]
    fn health_names_what_broke() {
        let view = health_view(Ok(
            json!({ "missing": ["stop"], "required_missing": ["composer"], "drift": [] }),
        ));
        assert_eq!(view["missing"], json!(["composer", "stop"]));
        assert_eq!(view["ok"], false);
        assert_eq!(
            health_view(Ok(json!({ "missing": [], "drift": [] })))["ok"],
            true
        );
        assert!(health_view(Err("Relay is not running".to_owned()))["error"].is_string());
    }
}
