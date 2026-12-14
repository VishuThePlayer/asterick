//! Phone access. A Cloudflare quick tunnel, started from Settings and owned by the job engine,
//! points at this server. Anything that arrives through it is a phone's: it must carry the
//! session cookie issued in exchange for the pairing code, and it may reach only the screens a
//! phone has. Requests from this machine are not touched.
//!
//! The job engine keeps the tunnel process, the pairing code and the list of paired phones.
//! This module decides what a request may do and asks the engine only whether a token is good.
//!
//! Show mode is the second kind of session: started on the laptop for a few hours, it gets the
//! whole desktop app. Its locks are few and fixed: the tunnel controls, saved secrets and the
//! test and debugging routes stay on the laptop, and its access ends at its end time.

use asterick_core::bridge::for_job_engine;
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
    "/api/tasks",
];

/// The first segments of the job engine's API that a phone never reaches, even when paired:
/// secrets, machine control, debugging and the tunnel's own controls.
const JOBS_LOCAL_ONLY: &[&str] = &[
    "vault",
    "comma",
    // Gemini web straight to Comma (`/v1/gemini/chat`, `/v1/gemini/cancel`): the owner's Google
    // account, the same as a raw Comma call. AI Studio's routes (`/v1/aistudio/...`) likewise.
    "gemini",
    "aistudio",
    "local",
    "extension",
    "bridge",
    "system",
    "remote",
    "test",
];

/// What a show session may call in Asterick's own API: the routes behind every desktop screen.
/// Anything not listed answers "laptop only", so a route added later starts out refused.
const SHOW_PREFIXES: &[&str] = &[
    "/api/sessions",
    "/api/status",
    "/api/x",
    "/api/events",
    "/api/tasks",
    "/api/system",
    "/api/providers",
    "/api/me",
    "/api/replies",
    "/api/engine",
    "/api/authors",
    "/api/skipped-authors",
    "/api/searches",
    "/api/autopilot",
    "/api/learning",
    "/api/drafts",
    "/api/voice",
    "/api/skills",
    "/api/projects",
    "/api/now-building",
    "/api/never-mention",
    "/api/shiplog",
    "/api/media",
    "/api/build-in-public",
    "/api/github",
    "/api/chat",
    "/api/routing",
];

/// The first segments of the job engine's API that a show session may reach: what the desktop's
/// Job Manager and model controls call. Not the tunnel controls (`remote`), saved logins
/// (`vault`), raw Comma calls, the test forms or the bridge, nor anything not listed here.
const JOBS_SHOW: &[&str] = &[
    "agent", "discover", "jobs", "llm", "local", "memory", "profile", "queue", "runs", "settings",
    "system",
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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Refusal {
    /// A path written to slip past the checks below.
    BadPath,
    /// Something only the laptop does.
    LocalOnly,
    /// A show session past its end time.
    Ended,
}

/// The kind of session a token is, as the job engine reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Phone,
    Show,
}

/// True when the path is written to slip past the prefix checks. The job engine would resolve
/// these after the check, so none of them is let through.
fn is_trick(lowered: &str) -> bool {
    ["..", "%2e", "%2f", "%5c", "\\", "//"]
        .iter()
        .any(|trick| lowered.contains(trick))
}

fn under(lowered: &str, prefix: &str) -> bool {
    lowered
        .strip_prefix(prefix)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Decides, for a request from a phone, whether its path and method are allowed.
fn check_phone_request(method: &Method, path: &str) -> Result<(), Refusal> {
    let lowered = path.to_ascii_lowercase();
    if is_trick(&lowered) {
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
    let listed = PHONE_PREFIXES.iter().any(|prefix| under(&lowered, prefix));
    // Cancelling a task changes what the laptop is doing.
    let cancel = lowered.starts_with("/api/tasks/") && lowered.ends_with("/cancel");
    if listed && !cancel {
        Ok(())
    } else {
        Err(Refusal::LocalOnly)
    }
}

/// Decides, for a request from a show session, whether its path is allowed. Every method is: show
/// mode is the owner working as he does at the laptop. Only listed areas are reachable.
fn check_show_request(path: &str) -> Result<(), Refusal> {
    let lowered = path.to_ascii_lowercase();
    if is_trick(&lowered) {
        return Err(Refusal::BadPath);
    }
    if !lowered.starts_with("/api/") {
        return Ok(());
    }
    if let Some(rest) = lowered.strip_prefix("/api/jobs/") {
        let first = rest.split('/').next().unwrap_or_default();
        return if JOBS_SHOW.contains(&first) {
            Ok(())
        } else {
            Err(Refusal::LocalOnly)
        };
    }
    if SHOW_PREFIXES.iter().any(|prefix| under(&lowered, prefix)) {
        Ok(())
    } else {
        Err(Refusal::LocalOnly)
    }
}

/// True while a show session's end time is still ahead. No end time means closed.
fn show_open(ends_at: Option<i64>, now_ms: i64) -> bool {
    ends_at.is_some_and(|end| now_ms < end)
}

/// What a signed-in session of `kind` may do with this request.
fn decide(
    kind: Kind,
    ends_at: Option<i64>,
    now_ms: i64,
    method: &Method,
    path: &str,
) -> Result<(), Refusal> {
    match kind {
        Kind::Phone => check_phone_request(method, path),
        Kind::Show if !show_open(ends_at, now_ms) => Err(Refusal::Ended),
        Kind::Show => check_show_request(path),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|since| i64::try_from(since.as_millis()).ok())
        // A clock that cannot be read closes show mode rather than keeping it open.
        .unwrap_or(i64::MAX)
}

/// The caller's address as Cloudflare saw it, for the pairing lockout and the audit trail.
fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("cf-connecting-ip")
        .and_then(|value| value.to_str().ok())
        .map_or_else(|| "unknown".to_owned(), |ip| ip.chars().take(64).collect())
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
    /// `"phone"` or `"show"`; an older job engine sends neither, which means a phone.
    #[serde(default)]
    kind: Option<String>,
    /// When a show session ends, in Unix milliseconds.
    #[serde(default, rename = "endsAt")]
    ends_at: Option<i64>,
}

impl Verified {
    fn kind(&self) -> Kind {
        if self.kind.as_deref() == Some("show") {
            Kind::Show
        } else {
            Kind::Phone
        }
    }
}

/// Asks the job engine whether phone access is on and the token is one it issued. A job engine
/// that is down answers no, so phone access fails closed. `action` names a change, which the
/// engine writes to show mode's audit trail when the token is a show session's.
async fn verify(
    state: &AppState,
    token: &str,
    ip: &str,
    action: Option<&str>,
) -> Result<Verified, ()> {
    let reply = for_job_engine(state.http.post(format!(
        "{}/remote/verify",
        state.jobs_url.trim_end_matches('/')
    )))
    .json(&json!({ "token": token, "ip": ip, "action": action }))
    .send()
    .await
    .map_err(|_| ())?;
    reply.json().await.map_err(|_| ())
}

/// Who a request came from, put into its extensions by [`guard`] for the chat audit trail.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Caller {
    /// `local`, `show` or `phone`.
    pub kind: &'static str,
    /// A show or phone session's short id: the first 8 hex of its token's SHA-256, never the token.
    pub id: Option<String>,
    pub ip: Option<String>,
}

impl Caller {
    pub const LOCAL: Self = Self {
        kind: "local",
        id: None,
        ip: None,
    };
}

fn short_id(token: &str) -> String {
    use sha2::Digest;
    use std::fmt::Write;
    sha2::Sha256::digest(token.as_bytes())
        .iter()
        .take(4)
        .fold(String::new(), |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        })
}

/// The gate in front of every route.
pub async fn guard(State(state): State<AppState>, mut request: Request, next: Next) -> Response {
    let authority = request
        .uri()
        .authority()
        .map(axum::http::uri::Authority::as_str);
    if !is_remote(request.headers(), authority) {
        request.extensions_mut().insert(Caller::LOCAL);
        return next.run(request).await;
    }
    let path = request.uri().path();
    if path == "/api/auth/session" || path == "/api/auth/login" {
        return next.run(request).await;
    }
    // What neither kind of session may reach is refused before the token is checked.
    if let (Err(phone), Err(show)) = (
        check_phone_request(request.method(), path),
        check_show_request(path),
    ) {
        return refusal(if phone == Refusal::BadPath || show == Refusal::BadPath {
            Refusal::BadPath
        } else {
            Refusal::LocalOnly
        });
    }
    // The page that asks for the pairing code has to load before anyone has one.
    if !path.starts_with("/api/") {
        return next.run(request).await;
    }
    let token = session_token(request.headers())
        .unwrap_or_default()
        .to_owned();
    let ip = client_ip(request.headers());
    let changes = !matches!(*request.method(), Method::GET | Method::HEAD);
    let action = changes.then(|| format!("{} {path}", request.method()));
    match verify(&state, &token, &ip, action.as_deref()).await {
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
        Ok(verified) => {
            let kind = verified.kind();
            if let Err(why) = decide(
                kind,
                verified.ends_at,
                now_ms(),
                request.method(),
                request.uri().path(),
            ) {
                return refusal(why);
            }
            if let (Kind::Show, Some(action)) = (kind, &action) {
                tracing::info!(%ip, %action, "show mode session made a change");
            }
            request.extensions_mut().insert(Caller {
                kind: match kind {
                    Kind::Show => "show",
                    Kind::Phone => "phone",
                },
                id: Some(short_id(&token)),
                ip: Some(ip),
            });
            next.run(request).await
        }
    }
}

fn refusal(why: Refusal) -> Response {
    match why {
        Refusal::BadPath => refuse(
            StatusCode::BAD_REQUEST,
            "BAD_REQUEST",
            "That path is not allowed.",
        ),
        Refusal::LocalOnly => refuse(
            StatusCode::FORBIDDEN,
            "LOCAL_ONLY",
            "This can only be done on the laptop.",
        ),
        Refusal::Ended => refuse(
            StatusCode::UNAUTHORIZED,
            "UNAUTHENTICATED",
            "Show mode has ended.",
        ),
    }
}

/// `{ remote, authed, kind, ends_at }`: whether this request came through the tunnel, and if so
/// whether its cookie is a paired phone's or a show session's, and when a show session ends.
pub async fn session(State(state): State<AppState>, request: Request) -> Json<Value> {
    let authority = request
        .uri()
        .authority()
        .map(axum::http::uri::Authority::as_str);
    if !is_remote(request.headers(), authority) {
        return Json(json!({ "remote": false, "authed": true }));
    }
    let token = session_token(request.headers()).unwrap_or_default();
    let ip = client_ip(request.headers());
    let Ok(verified) = verify(&state, token, &ip, None).await else {
        return Json(json!({ "remote": true, "authed": false }));
    };
    let kind = verified.kind();
    let authed = verified.running
        && verified.valid
        && (kind == Kind::Phone || show_open(verified.ends_at, now_ms()));
    if !authed {
        return Json(json!({ "remote": true, "authed": false }));
    }
    Json(match kind {
        Kind::Phone => json!({ "remote": true, "authed": true }),
        Kind::Show => json!({
            "remote": true,
            "authed": true,
            "kind": "show",
            "ends_at": verified.ends_at,
        }),
    })
}

#[derive(Deserialize)]
pub struct Login {
    code: String,
}

#[derive(Deserialize)]
struct Exchanged {
    token: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default, rename = "endsAt")]
    ends_at: Option<i64>,
}

/// How long the cookie lives: 30 days for a phone, until the show ends for a show session.
fn cookie_max_age(exchanged: &Exchanged, now_ms: i64) -> u32 {
    if exchanged.kind.as_deref() != Some("show") {
        return COOKIE_MAX_AGE;
    }
    let left = exchanged.ends_at.unwrap_or(0).saturating_sub(now_ms) / 1000;
    u32::try_from(left.max(1)).unwrap_or(1).min(COOKIE_MAX_AGE)
}

#[derive(Deserialize)]
struct Refused {
    message: Option<String>,
}

/// Exchanges the pairing code for a session cookie. The job engine counts wrong codes, in all and
/// per address.
pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(login): Json<Login>,
) -> Response {
    let ip = client_ip(&headers);
    let reply = for_job_engine(state.http.post(format!(
        "{}/remote/exchange",
        state.jobs_url.trim_end_matches('/')
    )))
    .json(&json!({ "code": login.code, "ip": ip }))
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
    let Ok(exchanged) = reply.json::<Exchanged>().await else {
        return refuse(
            StatusCode::BAD_GATEWAY,
            "BAD_GATEWAY",
            "The job engine sent no session.",
        );
    };
    let max_age = cookie_max_age(&exchanged, now_ms());
    if exchanged.kind.as_deref() == Some("show") {
        tracing::info!(%ip, "show mode session paired");
    }
    let token = exchanged.token;
    let cookie =
        format!("{COOKIE}={token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age={max_age}");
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
            (&post, "/api/jobs/gemini/chat"),
            (&post, "/api/jobs/gemini/cancel"),
            (&post, "/api/jobs/aistudio/chat"),
            (&get, "/api/aistudio/health"),
            (&get, "/api/aistudio/status"),
            (&post, "/api/jobs/GEMINI/chat"),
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

    const NOW: i64 = 1_000_000;
    const LATER: Option<i64> = Some(NOW + 1);

    fn show(method: &Method, path: &str) -> Result<(), Refusal> {
        decide(Kind::Show, LATER, NOW, method, path)
    }

    #[test]
    fn a_show_session_reaches_every_desktop_screen_and_its_changes() {
        let (get, post, put, delete) = (Method::GET, Method::POST, Method::PUT, Method::DELETE);
        for (method, path) in [
            (&get, "/"),
            (&get, "/c/12"),
            (&get, "/assets/index.js"),
            (&get, "/api/sessions"),
            (&post, "/api/sessions"),
            (&get, "/api/sessions/1/messages"),
            (&post, "/api/sessions/1/messages"),
            (&post, "/api/sessions/1/stop"),
            (&put, "/api/sessions/1/choice"),
            (&put, "/api/sessions/1/workdir"),
            (&post, "/api/sessions/1/permissions/7"),
            (&delete, "/api/sessions/1"),
            // Trash and restore are reversible, so show mode has both; purging is the laptop's.
            (&post, "/api/sessions/1/restore"),
            (&get, "/api/sessions/trash"),
            (&get, "/api/chat/models"),
            (&get, "/api/chat/folders"),
            (&get, "/api/drafts"),
            (&post, "/api/drafts/4/post"),
            (&post, "/api/drafts/4/schedule"),
            (&post, "/api/replies/compose"),
            (&post, "/api/replies/candidates/9/send"),
            (&put, "/api/autopilot/x/mode"),
            (&get, "/api/x/feed"),
            (&get, "/api/me/analytics"),
            (&get, "/api/learning/overview"),
            (&delete, "/api/voice/lines/3"),
            (&post, "/api/tasks/3/cancel"),
            (&get, "/api/system"),
            (&get, "/api/status"),
            (&get, "/api/events"),
            (&get, "/api/jobs/jobs"),
            (&Method::PATCH, "/api/jobs/jobs/abc"),
            (&delete, "/api/jobs/jobs/abc"),
            (&post, "/api/jobs/queue"),
            (&post, "/api/jobs/discover"),
            (&get, "/api/jobs/runs/abc/events"),
            (&post, "/api/jobs/runs/abc/stop"),
            (&put, "/api/jobs/profile"),
            (&put, "/api/jobs/settings"),
            (&post, "/api/jobs/local/start"),
            (&get, "/api/jobs/system/resources"),
            (&get, "/api/jobs/llm/status"),
        ] {
            assert_eq!(show(method, path), Ok(()), "{method} {path}");
        }
    }

    #[test]
    fn a_show_session_never_reaches_the_tunnel_secrets_or_test_routes() {
        let (get, post) = (Method::GET, Method::POST);
        for (method, path) in [
            // The tunnel and pairing: no starting, extending, re-pairing or reading the code.
            (&get, "/api/jobs/remote/status"),
            (&post, "/api/jobs/remote/start"),
            (&post, "/api/jobs/remote/stop"),
            (&post, "/api/jobs/remote/revoke"),
            (&post, "/api/jobs/remote/exchange"),
            (&post, "/api/jobs/remote/verify"),
            (&post, "/api/jobs/remote/show/start"),
            (&post, "/api/jobs/remote/show/stop"),
            (&get, "/api/jobs/REMOTE/status"),
            // Saved logins and raw Comma calls.
            (&get, "/api/jobs/vault"),
            (&post, "/api/jobs/vault/save"),
            (&post, "/api/jobs/comma/call"),
            // Test and debugging routes.
            (&get, "/api/jobs/test/form"),
            (&get, "/api/jobs/bridge"),
            (&post, "/api/jobs/extension/reload"),
            // Deleting a chat for good: the 30-day purge does it, or the laptop.
            (&Method::DELETE, "/api/trash/1"),
            (&Method::DELETE, "/api/trash"),
            // Anything not on the list, including look-alike prefixes.
            (&get, "/api/jobs/new-thing"),
            (&get, "/api/jobs/"),
            (&get, "/api/unknown"),
            (&get, "/api/sessionsx"),
            (&post, "/api/drafts2"),
            (&get, "/api/auth/other"),
            (&get, "/api/"),
        ] {
            assert_eq!(
                show(method, path),
                Err(Refusal::LocalOnly),
                "{method} {path}"
            );
        }
    }

    #[test]
    fn a_show_session_cannot_climb_out_with_path_tricks() {
        for path in [
            "/api/sessions/../jobs/remote/status",
            "/api/jobs/runs/../remote/start",
            "/api/jobs/runs/%2e%2e/vault",
            "/api/jobs/runs/%2E%2E/remote/status",
            "/api/jobs/runs%2fremote",
            "/api/jobs//remote/status",
            "/api/jobs/runs/..%5cvault",
            "/api/x\\..\\jobs",
            "/assets/../api/jobs/remote/status",
        ] {
            assert_eq!(show(&Method::GET, path), Err(Refusal::BadPath), "{path}");
        }
    }

    #[test]
    fn ai_studio_stays_on_the_laptop() {
        for path in ["/api/aistudio/health", "/api/aistudio/status", "/api/jobs/aistudio/chat"] {
            assert_eq!(show(&Method::GET, path), Err(Refusal::LocalOnly), "{path}");
            assert_eq!(
                decide(Kind::Phone, None, NOW, &Method::GET, path),
                Err(Refusal::LocalOnly),
                "{path}"
            );
        }
    }

    #[test]
    fn a_show_session_may_change_routes_and_a_phone_may_not() {
        for method in [Method::GET, Method::PUT, Method::POST, Method::DELETE] {
            for path in ["/api/routing", "/api/routing/local", "/api/routing/reply/test"] {
                assert_eq!(show(&method, path), Ok(()), "{method} {path}");
                assert_eq!(
                    decide(Kind::Phone, None, NOW, &method, path),
                    Err(Refusal::LocalOnly),
                    "{method} {path}"
                );
            }
        }
    }

    #[test]
    fn show_access_ends_at_its_end_time() {
        let path = "/api/sessions";
        assert_eq!(decide(Kind::Show, LATER, NOW, &Method::GET, path), Ok(()));
        for ends_at in [Some(NOW), Some(NOW - 1), None] {
            assert_eq!(
                decide(Kind::Show, ends_at, NOW, &Method::GET, path),
                Err(Refusal::Ended)
            );
            assert_eq!(
                decide(Kind::Show, ends_at, NOW, &Method::GET, "/"),
                Err(Refusal::Ended)
            );
        }
        assert!(!show_open(Some(NOW), i64::MAX));
    }

    #[test]
    fn a_phone_session_keeps_its_own_rules() {
        // Paths show mode allows stay refused for a phone, and the phone's own list is unchanged.
        for (method, path) in [
            (Method::GET, "/api/sessions"),
            (Method::POST, "/api/sessions/1/messages"),
            (Method::PUT, "/api/jobs/settings"),
            (Method::POST, "/api/jobs/local/start"),
            (Method::POST, "/api/tasks/3/cancel"),
            (Method::DELETE, "/api/sessions/1"),
            (Method::DELETE, "/api/trash/1"),
            (Method::DELETE, "/api/trash"),
        ] {
            assert_eq!(
                decide(Kind::Phone, None, NOW, &method, path),
                Err(Refusal::LocalOnly),
                "{path}"
            );
        }
        assert_eq!(
            decide(
                Kind::Phone,
                None,
                NOW,
                &Method::POST,
                "/api/drafts/4/publish"
            ),
            Ok(())
        );
        // A phone has no end time, and an old job engine that sends no kind means a phone.
        let old: Verified =
            serde_json::from_value(json!({ "running": true, "valid": true })).expect("parses");
        assert_eq!(old.kind(), Kind::Phone);
        let show: Verified = serde_json::from_value(
            json!({ "running": true, "valid": true, "kind": "show", "endsAt": 5 }),
        )
        .expect("parses");
        assert_eq!((show.kind(), show.ends_at), (Kind::Show, Some(5)));
    }

    #[test]
    fn a_show_cookie_lives_only_until_the_show_ends() {
        let exchanged = |kind: Option<&str>, ends_at| Exchanged {
            token: "t".into(),
            kind: kind.map(str::to_owned),
            ends_at,
        };
        assert_eq!(cookie_max_age(&exchanged(None, None), NOW), COOKIE_MAX_AGE);
        assert_eq!(
            cookie_max_age(&exchanged(Some("phone"), None), NOW),
            COOKIE_MAX_AGE
        );
        assert_eq!(
            cookie_max_age(&exchanged(Some("show"), Some(NOW + 7_200_000)), NOW),
            7_200
        );
        assert_eq!(
            cookie_max_age(&exchanged(Some("show"), Some(NOW - 5)), NOW),
            1
        );
        assert_eq!(cookie_max_age(&exchanged(Some("show"), None), NOW), 1);
    }

    #[test]
    fn the_session_cookie_is_found_among_others() {
        let map = headers(&[("cookie", "theme=dark; asterick_session=abc123; other=1")]);
        assert_eq!(session_token(&map), Some("abc123"));
        assert_eq!(session_token(&headers(&[("cookie", "theme=dark")])), None);
    }
}
