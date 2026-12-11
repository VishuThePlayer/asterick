//! Phone access. A Cloudflare quick tunnel, started from Settings and owned by the job engine,
//! points at this server. Anything that arrives through it is a phone's: it must carry the
//! session cookie issued in exchange for the pairing code, and it may reach only the screens a
//! phone has. Requests from this machine are not touched.
//!
//! The job engine keeps the tunnel process, the pairing code and the list of paired phones.
//! This module decides what a request may do and asks the engine only whether a token is good.

use axum::Json;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::routes::AppState;

const COOKIE: &str = "asterick_session";
/// A paired phone stays signed in for 30 days.
const COOKIE_MAX_AGE: u32 = 60 * 60 * 24 * 30;

/// What a phone may call, after pairing. Everything else answers "laptop only".
const PHONE_PREFIXES: &[&str] = &[
    "/api/status",
    "/api/events",
    "/api/drafts",
    "/api/replies/candidates",
    "/api/replies/attempts",
    "/api/replies/compose",
    "/api/engine/next",
    "/api/tasks",
];

/// The first segments of the job engine's API that a phone never reaches, even when paired:
/// secrets, machine control, debugging and the tunnel's own controls.
const JOBS_LOCAL_ONLY: &[&str] = &[
    "vault",
    "comma",
    "local",
    "extension",
    "bridge",
    "system",
    "remote",
    "test",
];

/// True when the request did not originate on this machine, judged from its headers alone: the
/// tunnel always adds Cloudflare's, and the host the browser used is the tunnel's.
pub fn is_remote(headers: &HeaderMap, authority: Option<&str>) -> bool {
    let joined = |name: &str| {
        headers
            .get_all(name)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .collect::<Vec<_>>()
            .join(",")
    };
    if ["cf-connecting-ip", "cf-ray", "cdn-loop"]
        .iter()
        .any(|name| headers.contains_key(*name))
    {
        return true;
    }
    if joined("x-forwarded-for")
        .split(',')
        .map(str::trim)
        .any(|ip| !ip.is_empty() && !is_loopback_ip(ip))
    {
        return true;
    }
    let forwarded_host = joined("x-forwarded-host");
    if !forwarded_host.is_empty() && !is_loopback_host(&forwarded_host) {
        return true;
    }
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .or(authority);
    host.is_some_and(|host| !is_loopback_host(host))
}

fn is_loopback_ip(ip: &str) -> bool {
    matches!(ip, "127.0.0.1" | "::1" | "::ffff:127.0.0.1")
}

fn is_loopback_host(host: &str) -> bool {
    let name = match host.strip_prefix('[') {
        Some(rest) => rest.split(']').next().unwrap_or(rest),
        None => host.split(':').next().unwrap_or(host),
    };
    name.eq_ignore_ascii_case("localhost") || is_loopback_ip(name)
}

/// Why a paired phone may not make a request, if it may not.
#[derive(Debug, PartialEq, Eq)]
enum Refusal {
    /// A path written to slip past the checks below.
    BadPath,
    /// Something only the laptop does.
    LocalOnly,
}

/// Decides, for a request from a phone, whether its path and method are allowed.
fn check_phone_request(method: &Method, path: &str) -> Result<(), Refusal> {
    let lowered = path.to_ascii_lowercase();
    // The job engine would resolve these after the check, so none of them is let through.
    if ["..", "%2e", "%2f", "%5c", "\\", "//"]
        .iter()
        .any(|trick| lowered.contains(trick))
    {
        return Err(Refusal::BadPath);
    }
    if !lowered.starts_with("/api/") {
        // The app itself: scripts, styles and the page every route loads.
        return Ok(());
    }
    if let Some(rest) = lowered.strip_prefix("/api/jobs/") {
        let first = rest.split('/').next().unwrap_or_default();
        let settings_write = first == "settings" && method != Method::GET;
        return if JOBS_LOCAL_ONLY.contains(&first) || settings_write {
            Err(Refusal::LocalOnly)
        } else {
            Ok(())
        };
    }
    let listed = PHONE_PREFIXES.iter().any(|prefix| {
        lowered
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    });
    // Cancelling a task changes what the laptop is doing.
    let cancel = lowered.starts_with("/api/tasks/") && lowered.ends_with("/cancel");
    if listed && !cancel {
        Ok(())
    } else {
        Err(Refusal::LocalOnly)
    }
}

fn refuse(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "code": code, "error": message }))).into_response()
}

fn session_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find_map(|(name, value)| (name == COOKIE).then_some(value))
}

#[derive(Deserialize)]
struct Verified {
    running: bool,
    valid: bool,
}

/// Asks the job engine whether phone access is on and the token is one it issued. A job engine
/// that is down answers no, so phone access fails closed.
async fn verify(state: &AppState, token: &str) -> Result<Verified, ()> {
    let reply = state
        .http
        .post(format!(
            "{}/remote/verify",
            state.jobs_url.trim_end_matches('/')
        ))
        .header("x-asterick", "1")
        .json(&json!({ "token": token }))
        .send()
        .await
        .map_err(|_| ())?;
    reply.json().await.map_err(|_| ())
}

/// The gate in front of every route.
pub async fn guard(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let authority = request
        .uri()
        .authority()
        .map(axum::http::uri::Authority::as_str);
    if !is_remote(request.headers(), authority) {
        return next.run(request).await;
    }
    let path = request.uri().path();
    if path == "/api/auth/session" || path == "/api/auth/login" {
        return next.run(request).await;
    }
    match check_phone_request(request.method(), path) {
        Err(Refusal::BadPath) => {
            return refuse(
                StatusCode::BAD_REQUEST,
                "BAD_REQUEST",
                "That path is not allowed.",
            );
        }
        Err(Refusal::LocalOnly) => {
            return refuse(
                StatusCode::FORBIDDEN,
                "LOCAL_ONLY",
                "This can only be done on the laptop.",
            );
        }
        Ok(()) => {}
    }
    // The page that asks for the pairing code has to load before anyone has one.
    if !path.starts_with("/api/") {
        return next.run(request).await;
    }
    let token = session_token(request.headers()).unwrap_or_default();
    match verify(&state, token).await {
        Err(()) => refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "UNAVAILABLE",
            "The job engine is not running, so phone access is closed.",
        ),
        Ok(Verified { running: false, .. }) => refuse(
            StatusCode::FORBIDDEN,
            "REMOTE_OFF",
            "Phone access is turned off on the laptop.",
        ),
        Ok(Verified { valid: false, .. }) => refuse(
            StatusCode::UNAUTHORIZED,
            "UNAUTHENTICATED",
            "Enter the pairing code.",
        ),
        Ok(_) => next.run(request).await,
    }
}

/// `{ remote, authed }`: whether this request came through the tunnel, and if so whether its
/// cookie is a paired phone's.
pub async fn session(State(state): State<AppState>, request: Request) -> Json<Value> {
    let authority = request
        .uri()
        .authority()
        .map(axum::http::uri::Authority::as_str);
    if !is_remote(request.headers(), authority) {
        return Json(json!({ "remote": false, "authed": true }));
    }
    let token = session_token(request.headers()).unwrap_or_default();
    let authed = matches!(
        verify(&state, token).await,
        Ok(Verified {
            running: true,
            valid: true
        })
    );
    Json(json!({ "remote": true, "authed": authed }))
}

#[derive(Deserialize)]
pub struct Login {
    code: String,
}

#[derive(Deserialize)]
struct Exchanged {
    token: String,
}

#[derive(Deserialize)]
struct Refused {
    message: Option<String>,
}

/// Exchanges the pairing code for a session cookie. The job engine counts wrong codes.
pub async fn login(State(state): State<AppState>, Json(login): Json<Login>) -> Response {
    let reply = state
        .http
        .post(format!(
            "{}/remote/exchange",
            state.jobs_url.trim_end_matches('/')
        ))
        .header("x-asterick", "1")
        .json(&json!({ "code": login.code }))
        .send()
        .await;
    let Ok(reply) = reply else {
        return refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "UNAVAILABLE",
            "The job engine is not running, so phone access is closed.",
        );
    };
    if !reply.status().is_success() {
        let message = reply
            .json::<Refused>()
            .await
            .ok()
            .and_then(|refused| refused.message)
            .unwrap_or_else(|| "Wrong code.".into());
        return refuse(StatusCode::UNAUTHORIZED, "UNAUTHENTICATED", &message);
    }
    let Ok(Exchanged { token }) = reply.json().await else {
        return refuse(
            StatusCode::BAD_GATEWAY,
            "BAD_GATEWAY",
            "The job engine sent no session.",
        );
    };
    let cookie = format!(
        "{COOKIE}={token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age={COOKIE_MAX_AGE}"
    );
    let Ok(cookie) = HeaderValue::from_str(&cookie) else {
        return refuse(
            StatusCode::BAD_GATEWAY,
            "BAD_GATEWAY",
            "The job engine sent a bad session.",
        );
    };
    ([(header::SET_COOKIE, cookie)], Json(json!({ "ok": true }))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.append(*name, HeaderValue::from_static(value));
        }
        map
    }

    #[test]
    fn requests_from_this_machine_are_not_remote() {
        assert!(!is_remote(&headers(&[("host", "127.0.0.1:8790")]), None));
        assert!(!is_remote(&headers(&[("host", "localhost:5173")]), None));
        assert!(!is_remote(&headers(&[("host", "[::1]:8790")]), None));
        assert!(!is_remote(&headers(&[]), None));
    }

    #[test]
    fn a_tunnel_marker_or_a_foreign_host_is_remote() {
        let local = ("host", "127.0.0.1:8790");
        assert!(is_remote(&headers(&[local, ("cf-ray", "abc")]), None));
        assert!(is_remote(
            &headers(&[local, ("cf-connecting-ip", "1.2.3.4")]),
            None
        ));
        assert!(is_remote(
            &headers(&[local, ("cdn-loop", "cloudflare")]),
            None
        ));
        assert!(is_remote(
            &headers(&[local, ("x-forwarded-for", "127.0.0.1, 8.8.8.8")]),
            None
        ));
        assert!(is_remote(
            &headers(&[local, ("x-forwarded-host", "a.trycloudflare.com")]),
            None
        ));
        assert!(is_remote(
            &headers(&[("host", "a.trycloudflare.com")]),
            None
        ));
        assert!(is_remote(&headers(&[]), Some("a.trycloudflare.com")));
    }

    #[test]
    fn a_phone_reaches_its_screens_and_nothing_that_controls_the_laptop() {
        let get = Method::GET;
        let post = Method::POST;
        for (method, path) in [
            (&get, "/"),
            (&get, "/assets/index.js"),
            (&get, "/api/drafts"),
            (&post, "/api/drafts/4/approve"),
            (&post, "/api/drafts/4/publish"),
            (&get, "/api/replies/candidates"),
            (&post, "/api/replies/candidates/9/dismiss"),
            (&get, "/api/events"),
            (&get, "/api/tasks"),
            (&get, "/api/jobs/runs"),
            (&get, "/api/jobs/runs/abc/events"),
            (&post, "/api/jobs/runs/abc/stop"),
            (&get, "/api/jobs/settings"),
        ] {
            assert_eq!(check_phone_request(method, path), Ok(()), "{path}");
        }
        for (method, path) in [
            (&post, "/api/jobs/comma/call"),
            (&post, "/api/jobs/local/start"),
            (&post, "/api/jobs/local/stop"),
            (&get, "/api/jobs/vault"),
            (&post, "/api/jobs/system/resources"),
            (&post, "/api/jobs/extension/reload"),
            (&get, "/api/jobs/bridge"),
            (&post, "/api/jobs/remote/start"),
            (&post, "/api/jobs/remote/stop"),
            (&get, "/api/jobs/remote/status"),
            (&post, "/api/jobs/remote/revoke"),
            (&post, "/api/jobs/remote/exchange"),
            (&Method::PUT, "/api/jobs/settings"),
            (&get, "/api/jobs/COMMA/call"),
            (&get, "/api/jobs/test/form"),
            (&get, "/api/system"),
            (&get, "/api/system/stream"),
            (&get, "/api/sessions"),
            (&post, "/api/sessions/1/messages"),
            (&get, "/api/learning/rules"),
            (&post, "/api/tasks/3/cancel"),
            (&post, "/api/drafts2"),
        ] {
            assert_eq!(
                check_phone_request(method, path),
                Err(Refusal::LocalOnly),
                "{path}"
            );
        }
    }

    #[test]
    fn a_path_that_climbs_out_of_the_allowed_area_is_refused() {
        for path in [
            "/api/jobs/runs/../vault",
            "/api/jobs/runs/%2e%2e/vault",
            "/api/jobs/runs/%2E%2E/vault",
            "/api/jobs/runs%2fx",
            "/api/jobs//vault",
            "/api/jobs/runs/..%5cvault",
        ] {
            assert_eq!(
                check_phone_request(&Method::GET, path),
                Err(Refusal::BadPath),
                "{path}"
            );
        }
    }

    #[test]
    fn the_session_cookie_is_found_among_others() {
        let map = headers(&[("cookie", "theme=dark; asterick_session=abc123; other=1")]);
        assert_eq!(session_token(&map), Some("abc123"));
        assert_eq!(session_token(&headers(&[("cookie", "theme=dark")])), None);
    }
}
