//! Job Manager talks to the TypeScript job engine (the sidecar under jobs/) through the harness,
//! so the UI has one origin and one place to add auth. Responses stream through unchanged, which
//! keeps run event streams live.

use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::routes::AppState;

/// Request bodies above this are refused; the job API takes JSON and resume files.
const MAX_BODY: usize = 20 * 1024 * 1024;

pub async fn forward(
    State(state): State<AppState>,
    Path(path): Path<String>,
    request: Request,
) -> Response {
    let (parts, body) = request.into_parts();
    let query = parts
        .uri
        .query()
        .map(|query| format!("?{query}"))
        .unwrap_or_default();
    let url = format!("{}/{path}{query}", state.jobs_url.trim_end_matches('/'));
    let Ok(body) = axum::body::to_bytes(body, MAX_BODY).await else {
        return (StatusCode::PAYLOAD_TOO_LARGE, "request too large").into_response();
    };

    let mut upstream = state
        .http
        .request(parts.method, url)
        // The job API treats state-changing calls without this header as cross-site requests.
        .header("x-applyer", "1")
        .body(body);
    if let Some(content_type) = parts.headers.get(header::CONTENT_TYPE) {
        upstream = upstream.header(header::CONTENT_TYPE, content_type);
    }

    match upstream.send().await {
        Ok(reply) => {
            let mut response = Response::builder().status(reply.status().as_u16());
            if let Some(value) = reply
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|value| HeaderValue::from_bytes(value.as_bytes()).ok())
            {
                response = response.header(header::CONTENT_TYPE, value);
            }
            response
                .body(Body::from_stream(reply.bytes_stream()))
                .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
        }
        Err(error) => {
            tracing::warn!(%error, "job engine unreachable");
            (
                StatusCode::BAD_GATEWAY,
                axum::Json(serde_json::json!({ "error": "the job engine is not running" })),
            )
                .into_response()
        }
    }
}
