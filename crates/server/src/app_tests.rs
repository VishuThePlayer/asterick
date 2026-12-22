//! The first tests that build the whole router: a real server on a local port, a scripted model
//! and the real abilities, so a request travels the way it does in production.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use asterick_core::bridge::BridgeClient;
use asterick_core::model::{
    ChatEvent, ChatRequest, ChatStream, FinishReason, GatedModel, ModelClient, ModelError,
};
use asterick_core::providers::{Keys, Router, RoutingConfig, Setup};
use asterick_core::store::{OwnHandle, Store};
use asterick_core::tasks::Runner;
use async_trait::async_trait;
use chrono::{TimeDelta, Utc};
use futures_util::stream;
use serde_json::{Value, json};
use tokio::sync::{Semaphore, watch};

use crate::abilities::{Mounted, Services};
use crate::config::Config;
use crate::learning_sync::LearningSync;
use crate::routes::{self, AppState};
use crate::system::SystemMonitor;

/// Answers every request with one reply option, once it is let go.
struct Replier {
    calls: AtomicUsize,
    release: Semaphore,
}

#[async_trait]
impl ModelClient for Replier {
    async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.release.acquire().await.unwrap().forget();
        let reply = json!({"replies": [
            {"kind": "question", "text": "does it still fall over on arm64 builds?"}
        ]});
        let events = [
            Ok(ChatEvent::TextDelta(reply.to_string())),
            Ok(ChatEvent::Done {
                finish: FinishReason::Stop,
                usage: None,
            }),
        ];
        Ok(Box::pin(stream::iter(events)))
    }
}

struct App {
    base: String,
    model: Arc<Replier>,
    store: Store,
    router: Arc<Router>,
}

/// An in-memory store with one fresh post by `xenovacom` that has 2 replies, so no thread is read.
async fn test_app() -> App {
    test_app_with_jobs("http://127.0.0.1:9").await
}

fn test_ship_log(store: &Store) -> Arc<crate::shiplog::ShipLog> {
    let config = crate::config::ShipLogConfig::default();
    Arc::new(crate::shiplog::ShipLog::new(&config, store.clone(), OwnHandle::from("me")).unwrap())
}

#[allow(
    clippy::too_many_lines,
    reason = "one fixture builds the whole app, state by state"
)]
async fn test_app_with_jobs(jobs_url: &str) -> App {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    // A fixed test copy, not the live asterick.toml: the owner's own settings must not move these tests.
    let config =
        Config::load(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src/testdata/asterick.toml"))
            .unwrap();
    let store = Store::open_in_memory().unwrap();
    let kept = store.clone();
    let handle = OwnHandle::from("me");
    store
        .seed_authors(vec![("xenovacom", true)], handle.clone())
        .await
        .unwrap();
    let page = serde_json::from_value(json!({
        "page": "https://x.com/xenovacom", "captured_at": Utc::now(),
        "profile_followers": 4000, "stopped_by_wall": false,
        "posts": [{
            "id": "77", "handle": "xenovacom", "author": "Xenova",
            "created_at": Utc::now() - TimeDelta::minutes(15), "text": "we shipped webgpu support",
            "replies": 2, "reposts": 0, "likes": 4, "bookmarks": null, "views": 800,
            "media_type": "none", "has_link": false, "is_repost": false, "is_reply": false,
            "quoted_id": null, "is_ad": false
        }],
    }))
    .unwrap();
    store
        .record_author_page(
            "xenovacom".into(),
            page,
            handle.clone(),
            TimeDelta::minutes(90),
        )
        .await
        .unwrap();

    let http = reqwest::Client::new();
    // Nothing listens here: the context search fails, which a suggestion survives.
    let bridge = BridgeClient::new(http.clone(), "http://127.0.0.1:9").with_ledger(store.clone());
    let model = Arc::new(Replier {
        calls: AtomicUsize::new(0),
        release: Semaphore::new(0),
    });
    let (_cool, temperature) = watch::channel(Some(40));
    let (_, totals) = watch::channel(None);
    let gated = Arc::new(GatedModel::new(model.clone(), temperature));
    let schedule = config.reply_first.schedule().unwrap();
    let router = Arc::new(Router::new(Setup {
        http: http.clone(),
        store: store.clone(),
        local: gated.clone(),
        local_name: "test-model".into(),
        config: &config.providers,
        routes: RoutingConfig::default().resolve().unwrap(),
        keys: Keys::default(),
    }));
    // The code's defaults as the file layer, so the tests keep the local model first.
    let routing = Arc::new(
        crate::routing::RoutingService::start(
            store.clone(),
            router.clone(),
            RoutingConfig::default(),
            &config.providers,
            &config.chat.models,
            true,
        )
        .await
        .unwrap(),
    );
    let kept_router = router.clone();
    let Mounted {
        abilities,
        skills,
        checker,
    } = crate::abilities::mount(
        &config,
        &handle,
        schedule,
        Services {
            model: gated.clone(),
            store: store.clone(),
            bridge: bridge.clone(),
            http: http.clone(),
            dry: None,
        },
    )
    .unwrap();
    let sync = LearningSync::new(store.clone(), gated.clone(), handle.clone())
        .await
        .unwrap();
    let mut handlers = abilities.task_handlers();
    handlers.push(sync.handler());
    let runner = Runner::new(store.clone(), handlers);
    runner.start().await.unwrap();
    let monitor = SystemMonitor::start(gated.clone(), totals, http.clone(), String::new());
    let app = routes::router(
        AppState {
            agent: abilities.chat().clone(),
            abilities,
            skills,
            runner,
            handle,
            reply_schedule: schedule,
            bridge,
            http,
            model_url: "http://127.0.0.1:9/v1".into(),
            jobs_url: jobs_url.into(),
            checker,
            sync,
            monitor,
            gate: gated.watch(),
            router,
            routing,
            ship_log: test_ship_log(&store),
            voice_dir: Arc::new(root.join("voice-imports")),
            x_search: Arc::new(crate::searches::Info {
                settings: asterick_core::engine::search::Settings::default(),
                xai_key_set: false,
            }),
            clone_root: Arc::new(root.join("clones")),
            chat_models: Arc::new(crate::config::ChatConfig::default().models),
            live: Arc::default(),
            relay_url: "http://127.0.0.1:9/v1".into(),
            relay_caller: "asterick".into(),
            neon: Arc::new(asterick_core::providers::NeonConfig {
                bridge: "http://127.0.0.1:9/v1".into(),
                ..asterick_core::providers::NeonConfig::default()
            }),
            backups: Arc::new(
                std::env::temp_dir().join(format!("asterick-backups-{}", uuid_like())),
            ),
            local_up: Arc::default(),
        },
        &root.join("web/dist"),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    App {
        base,
        model,
        store: kept,
        router: kept_router,
    }
}

/// A name no other test run uses.
fn uuid_like() -> String {
    format!(
        "{}-{}",
        std::process::id(),
        Utc::now().timestamp_nanos_opt().unwrap_or_default()
    )
}

async fn until(mut done: impl AsyncFnMut() -> bool) {
    tokio::time::timeout(Duration::from_secs(40), async {
        while !done().await {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

async fn post(app: &App, path: &str) -> (u16, Value) {
    let response = reqwest::Client::new()
        .post(format!("{}{path}", app.base))
        .send()
        .await
        .unwrap();
    (response.status().as_u16(), response.json().await.unwrap())
}

async fn post_json(app: &App, path: &str, body: Value) -> (u16, Value) {
    let response = reqwest::Client::new()
        .post(format!("{}{path}", app.base))
        .json(&body)
        .send()
        .await
        .unwrap();
    (response.status().as_u16(), response.json().await.unwrap())
}

async fn get(app: &App, path: &str) -> Value {
    reqwest::Client::new()
        .get(format!("{}{path}", app.base))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

#[tokio::test]
async fn a_suggestion_finishes_after_the_client_is_gone_and_is_there_when_the_page_returns() {
    let app = test_app().await;

    // The page presses Suggest and leaves: the model has not answered and nobody is connected.
    let (status, queued) = post(&app, "/api/replies/candidates/77/suggest").await;
    assert_eq!(status, 202);
    let id = queued["task"]["id"].as_i64().unwrap();
    assert_eq!(queued["deduped"], false);
    until(async || app.model.calls.load(Ordering::SeqCst) == 1).await;
    // One call writes the options, a second (the judge) checks them against the post.
    app.model.release.add_permits(2);

    // A new client, later: the task is done, with its options on the candidate.
    until(async || get(&app, &format!("/api/tasks/{id}")).await["state"] == "done").await;
    let posts = get(&app, "/api/replies/candidates").await;
    let suggest = &posts[0]["suggest"];
    assert_eq!(suggest["state"], "done");
    assert_eq!(
        suggest["result"]["replies"][0]["text"],
        "Does it still fall over on arm64 builds?"
    );
    assert_eq!(posts[0]["suggested"], true);

    // Pressing again while a run waits at the gate, which pauses after every generation, is the
    // same run: one entry in the queue, and the model has not been asked again.
    let (_, second) = post(&app, "/api/replies/candidates/77/suggest").await;
    let (status, third) = post(&app, "/api/replies/candidates/77/suggest").await;
    assert_eq!(status, 202);
    assert_eq!(third["task"]["id"], second["task"]["id"]);
    assert_eq!(third["deduped"], true);
    let tasks = get(&app, "/api/tasks?kind=reply.suggest&owner=candidate:77").await;
    assert_eq!(tasks.as_array().unwrap().len(), 2);
    assert_eq!(app.model.calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn things_the_user_names_that_do_not_exist_are_not_found() {
    let app = test_app().await;

    let (status, body) = post(&app, "/api/replies/attempts/9999/verify").await;
    assert_eq!(status, 404);
    assert_eq!(body["error"], "that reply attempt does not exist");
    let (status, _) = post(&app, "/api/replies/attempts/9999/posted").await;
    assert_eq!(status, 404);
    let (status, _) = post(&app, "/api/replies/candidates/nope/dismiss").await;
    assert_eq!(status, 404);
    let (status, _) = post_json(&app, "/api/drafts/9999/approve", json!({ "text": "hi" })).await;
    assert_eq!(status, 404);
    let (status, _) = post(&app, "/api/drafts/9999/schedule").await;
    assert_eq!(status, 404);
    let (status, _) = post_json(
        &app,
        "/api/replies/candidates/nope/send",
        json!({ "text": "hi" }),
    )
    .await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn approval_needs_text_that_fits_on_x() {
    let app = test_app().await;
    let (status, _) = post_json(&app, "/api/drafts/1/approve", json!({ "text": "  \n" })).await;
    assert_eq!(status, 422);
    let long = "a".repeat(281);
    let (status, body) = post_json(&app, "/api/drafts/1/approve", json!({ "text": long })).await;
    assert_eq!(status, 422);
    assert!(body["error"].as_str().unwrap().contains("280"));
}

#[tokio::test]
async fn a_reply_without_text_is_refused_before_the_post_is_looked_up() {
    let app = test_app().await;
    let (status, body) = post_json(
        &app,
        "/api/replies/compose",
        json!({ "post_id": "nope", "text": " " }),
    )
    .await;
    assert_eq!(status, 422);
    assert_eq!(body["error"], "the reply text is empty");
}

/// A stand-in for the job engine: it knows one pairing code and one session token, and counts the
/// calls that reach a route a phone must never reach.
struct Engine {
    running: AtomicBool,
    forbidden_calls: AtomicUsize,
    show_actions: AtomicUsize,
}

async fn engine_stub(running: bool) -> (String, Arc<Engine>) {
    use axum::Json;
    use axum::extract::State;
    use axum::http::StatusCode;
    use axum::routing::{any, get, post};

    let engine = Arc::new(Engine {
        running: AtomicBool::new(running),
        forbidden_calls: AtomicUsize::new(0),
        show_actions: AtomicUsize::new(0),
    });
    let router = axum::Router::new()
        .route(
            "/remote/verify",
            post(
                |State(engine): State<Arc<Engine>>, Json(body): Json<Value>| async move {
                    let now = chrono::Utc::now().timestamp_millis();
                    let running = engine.running.load(Ordering::SeqCst);
                    // A show session that is on, and one whose end time has passed (a job
                    // engine that did not notice yet, so Asterick's own check must stop it).
                    let show = match body["token"].as_str() {
                        Some("show-on") => Some(now + 3_600_000),
                        Some("show-over") => Some(now - 1),
                        _ => None,
                    };
                    if let Some(ends_at) = show {
                        if body["action"].is_string() {
                            engine.show_actions.fetch_add(1, Ordering::SeqCst);
                        }
                        return Json(json!({
                            "running": running, "valid": true, "kind": "show", "endsAt": ends_at,
                        }));
                    }
                    Json(json!({
                        "running": running,
                        "valid": body["token"] == "paired-phone",
                    }))
                },
            ),
        )
        .route(
            "/remote/exchange",
            post(|Json(body): Json<Value>| async move {
                if body["code"] == "ABCD2345" {
                    (StatusCode::OK, Json(json!({ "token": "paired-phone" })))
                } else {
                    (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({ "message": "Wrong code." })),
                    )
                }
            }),
        )
        .route("/runs", get(|| async { Json(json!({ "runs": [] })) }))
        .route(
            "/{*anything}",
            any(|State(engine): State<Arc<Engine>>| async move {
                engine.forbidden_calls.fetch_add(1, Ordering::SeqCst);
                "reached"
            }),
        )
        .with_state(engine.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await });
    (url, engine)
}

/// What the tunnel adds to every request it forwards.
fn through_tunnel(
    request: reqwest::RequestBuilder,
    cookie: Option<&str>,
) -> reqwest::RequestBuilder {
    let request = request
        .header("cf-connecting-ip", "203.0.113.7")
        .header("cf-ray", "8a1b2c3d4e5f-BOM");
    match cookie {
        Some(token) => request.header("cookie", format!("asterick_session={token}")),
        None => request,
    }
}

#[tokio::test]
async fn a_phone_needs_the_pairing_session_and_is_kept_out_of_the_laptop_only_areas() {
    let (jobs, engine) = engine_stub(true).await;
    let app = test_app_with_jobs(&jobs).await;
    let client = reqwest::Client::new();
    let url = |path: &str| format!("{}{path}", app.base);

    // From this machine nothing changes: no cookie, and the whole API is open.
    let local = client.get(url("/api/jobs/runs")).send().await.unwrap();
    assert_eq!(local.status(), 200);
    let local = client.get(url("/api/jobs/vault")).send().await.unwrap();
    assert_eq!(local.status(), 200);
    assert_eq!(engine.forbidden_calls.swap(0, Ordering::SeqCst), 1);

    // Through the tunnel without a session, or with a wrong one: not signed in.
    for cookie in [None, Some("stolen")] {
        let phone = through_tunnel(client.get(url("/api/jobs/runs")), cookie);
        assert_eq!(phone.send().await.unwrap().status(), 401);
        let phone = through_tunnel(client.get(url("/api/drafts")), cookie);
        assert_eq!(phone.send().await.unwrap().status(), 401);
    }

    // Paired, a phone reads its runs.
    let phone = through_tunnel(client.get(url("/api/jobs/runs")), Some("paired-phone"));
    assert_eq!(phone.send().await.unwrap().status(), 200);

    // Paired, it still cannot reach Comma, the model, the vault, system or settings writes, or
    // the tunnel's own controls. None of these requests gets as far as the job engine.
    for (method, path) in [
        ("POST", "/api/jobs/comma/call"),
        ("POST", "/api/jobs/local/start"),
        ("POST", "/api/jobs/local/stop"),
        ("GET", "/api/jobs/vault"),
        ("DELETE", "/api/jobs/vault/example.com"),
        ("GET", "/api/jobs/system/resources"),
        ("PUT", "/api/jobs/settings"),
        ("POST", "/api/jobs/remote/start"),
        ("POST", "/api/jobs/remote/stop"),
        ("POST", "/api/jobs/remote/revoke"),
        ("GET", "/api/jobs/remote/status"),
        ("POST", "/api/jobs/remote/exchange"),
        ("POST", "/api/jobs/extension/reload"),
        ("GET", "/api/jobs/test/form"),
        ("GET", "/api/system"),
        ("GET", "/api/system/stream"),
        ("POST", "/api/sessions"),
        ("GET", "/api/learning/rules"),
    ] {
        let method = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
        let phone = through_tunnel(
            client.request(method.clone(), url(path)),
            Some("paired-phone"),
        );
        let response = phone.send().await.unwrap();
        assert_eq!(response.status(), 403, "{method} {path}");
        let body: Value = response.json().await.unwrap();
        assert_eq!(body["code"], "LOCAL_ONLY", "{method} {path}");
    }
    assert_eq!(engine.forbidden_calls.load(Ordering::SeqCst), 0);

    // The queue and the fresh posts are the phone's to work.
    let phone = through_tunnel(client.get(url("/api/drafts")), Some("paired-phone"));
    assert_eq!(phone.send().await.unwrap().status(), 200);
    let phone = through_tunnel(
        client.get(url("/api/replies/candidates")),
        Some("paired-phone"),
    );
    assert_eq!(phone.send().await.unwrap().status(), 200);

    // The app itself loads without a session, so the pairing screen can be shown.
    let page = through_tunnel(client.get(url("/")), None)
        .send()
        .await
        .unwrap();
    assert_ne!(page.status(), 401);
    assert_ne!(page.status(), 403);

    // Phone access turned off on the laptop: even a paired phone is shut out.
    engine.running.store(false, Ordering::SeqCst);
    let phone = through_tunnel(client.get(url("/api/jobs/runs")), Some("paired-phone"));
    let response = phone.send().await.unwrap();
    assert_eq!(response.status(), 403);
    assert_eq!(
        response.json::<Value>().await.unwrap()["code"],
        "REMOTE_OFF"
    );
}

#[tokio::test]
async fn a_show_session_gets_the_desktop_app_but_not_the_tunnel_secrets_or_tests() {
    let (jobs, engine) = engine_stub(true).await;
    let app = test_app_with_jobs(&jobs).await;
    let client = reqwest::Client::new();
    let url = |path: &str| format!("{}{path}", app.base);
    let show = |method: reqwest::Method, path: &str, token: &str| {
        through_tunnel(client.request(method, url(path)), Some(token))
    };

    // The desktop screens' data, chat included, which a phone is refused.
    for path in ["/api/sessions", "/api/chat/models", "/api/drafts", "/api/jobs/runs"] {
        let response = show(reqwest::Method::GET, path, "show-on").send().await.unwrap();
        assert_eq!(response.status(), 200, "{path}");
    }
    let created = show(reqwest::Method::POST, "/api/sessions", "show-on")
        .send()
        .await
        .unwrap();
    assert_eq!(created.status(), 200);
    assert_eq!(engine.show_actions.load(Ordering::SeqCst), 1);

    // The hard locks: none of these reaches the job engine.
    for (method, path) in [
        ("GET", "/api/jobs/remote/status"),
        ("POST", "/api/jobs/remote/start"),
        ("POST", "/api/jobs/remote/show/start"),
        ("POST", "/api/jobs/remote/revoke"),
        ("GET", "/api/jobs/vault"),
        ("GET", "/api/jobs/test/form"),
        ("POST", "/api/jobs/comma/call"),
    ] {
        let method = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
        let response = show(method.clone(), path, "show-on").send().await.unwrap();
        assert_eq!(response.status(), 403, "{method} {path}");
    }
    assert_eq!(engine.forbidden_calls.load(Ordering::SeqCst), 0);

    // Its session says when it ends, so the banner can.
    let session: Value = show(reqwest::Method::GET, "/api/auth/session", "show-on")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(session["kind"], "show");
    assert!(session["ends_at"].is_i64());

    // Past its end time, nothing answers, even if the job engine still says valid.
    let over = show(reqwest::Method::GET, "/api/sessions", "show-over")
        .send()
        .await
        .unwrap();
    assert_eq!(over.status(), 401);
    let session: Value = show(reqwest::Method::GET, "/api/auth/session", "show-over")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(session, json!({ "remote": true, "authed": false }));

    // Turning remote access off ends show sessions too.
    engine.running.store(false, Ordering::SeqCst);
    let off = show(reqwest::Method::GET, "/api/sessions", "show-on")
        .send()
        .await
        .unwrap();
    assert_eq!(off.status(), 403);
}

#[tokio::test]
async fn the_pairing_code_is_exchanged_for_a_cookie() {
    let (jobs, _engine) = engine_stub(true).await;
    let app = test_app_with_jobs(&jobs).await;
    let client = reqwest::Client::new();
    let login = |code: &str| {
        through_tunnel(client.post(format!("{}/api/auth/login", app.base)), None)
            .json(&json!({ "code": code }))
    };

    let wrong = login("NOPE").send().await.unwrap();
    assert_eq!(wrong.status(), 401);
    assert!(wrong.headers().get("set-cookie").is_none());

    let right = login("ABCD2345").send().await.unwrap();
    assert_eq!(right.status(), 200);
    let cookie = right.headers()["set-cookie"].to_str().unwrap();
    assert!(
        cookie.starts_with("asterick_session=paired-phone;"),
        "{cookie}"
    );
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"));

    let session = |cookie: Option<&str>| {
        through_tunnel(client.get(format!("{}/api/auth/session", app.base)), cookie)
    };
    let before: Value = session(None).send().await.unwrap().json().await.unwrap();
    assert_eq!(before, json!({ "remote": true, "authed": false }));
    let after: Value = session(Some("paired-phone"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after, json!({ "remote": true, "authed": true }));
    let laptop = get(&app, "/api/auth/session").await;
    assert_eq!(laptop, json!({ "remote": false, "authed": true }));
}

#[tokio::test]
async fn phone_access_is_closed_when_the_job_engine_is_down() {
    let app = test_app().await;
    let phone = through_tunnel(
        reqwest::Client::new().get(format!("{}/api/drafts", app.base)),
        Some("paired-phone"),
    );
    assert_eq!(phone.send().await.unwrap().status(), 503);
}

/// A project story with a plan and two versions: one that cleared the bar, one that did not.
async fn planned_story(store: &Store) -> (i64, Vec<i64>) {
    use asterick_core::store::{NewMade, NewVersion, StoryPlan, VersionVerdict};

    let story_id = store
        .record_made(NewMade {
            kind: "shiplog",
            key: "shiplog:2026-12-12".into(),
            title: "Asterick: cut the prompt".into(),
            brief: "Write it.".into(),
            facts: vec!["Shipped: cut the prompt to 1,155 tokens".into()],
            not_before: None,
            source_post_id: None,
            media: Vec::new(),
            project: Some("Asterick".into()),
            thinking: String::new(),
        })
        .await
        .unwrap();
    store
        .save_story_plan(
            story_id,
            StoryPlan {
                number: "1,155 tokens".into(),
                ..StoryPlan::default()
            },
        )
        .await
        .unwrap();
    let version = |text: &str, verdict| NewVersion {
        angle: "the number first".into(),
        format: "measured".into(),
        text: text.into(),
        why: String::new(),
        score: Some(9.0),
        scores: None,
        verdict,
        reason: String::new(),
        picture: asterick_core::store::PictureCall::default(),
    };
    let ids = store
        .save_versions(
            story_id,
            1,
            vec![
                version(
                    "Asterick's prompt is 1,155 tokens now",
                    VersionVerdict::Cleared,
                ),
                version(
                    "Cut Asterick's prompt to 1,155 tokens",
                    VersionVerdict::Failed,
                ),
            ],
        )
        .await
        .unwrap();
    (story_id, ids)
}

#[tokio::test]
async fn the_build_in_public_tab_shows_a_storys_versions_and_takes_his_choice() {
    let app = test_app().await;
    let (story_id, ids) = planned_story(&app.store).await;

    // A version that cleared the bar becomes a waiting draft; the tab says when it is looked at.
    let (status, carried) = post_json(
        &app,
        &format!("/api/build-in-public/versions/{}/choose", ids[0]),
        json!({}),
    )
    .await;
    assert_eq!((status, &carried["held"]), (200, &json!(false)));
    let tab = get(&app, "/api/build-in-public").await;
    let shown = &tab["stories"][0];
    assert_eq!(shown["plan"]["number"], "1,155 tokens");
    assert_eq!(shown["versions"].as_array().unwrap().len(), 2);
    assert_eq!(shown["versions"][0]["chosen_by"], "you");
    let draft = carried["draft"].to_string();
    assert_eq!(tab["auto"][&draft]["state"], "waiting");
    assert!(tab["posting"]["hold_minutes"].is_number());

    // One under the bar is held. Text that does not fit on X is refused. Rejecting clears it all.
    let (_, carried) = post_json(
        &app,
        &format!("/api/build-in-public/versions/{}/choose", ids[1]),
        json!({}),
    )
    .await;
    assert_eq!(carried["held"], true);
    let client = reqwest::Client::new();
    let long = client
        .put(format!(
            "{}/api/build-in-public/versions/{}",
            app.base, ids[1]
        ))
        .json(&json!({ "text": "a".repeat(281) }))
        .send()
        .await
        .unwrap();
    assert_eq!(long.status().as_u16(), 422);
    let rejected = client
        .post(format!(
            "{}/api/build-in-public/stories/{story_id}/reject",
            app.base
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(rejected.status().as_u16(), 204);
    let tab = get(&app, "/api/build-in-public").await;
    assert!(tab["auto"].as_object().unwrap().is_empty());
    assert!(tab["stories"][0]["versions"][1]["chosen_by"].is_null());
    let (status, _) = post_json(&app, "/api/build-in-public/versions/999/choose", json!({})).await;
    assert_eq!(status, 404);
}

#[test]
fn the_committed_file_holds_the_safety_layers_ceilings() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let config = Config::load(&root.join("asterick.toml")).unwrap();
    assert!(!config.autopilot.dry_run);
    assert_eq!(
        config.autopilot.posts.press,
        asterick_core::autopilot::Press::Schedule
    );
    let replies = &config.autopilot.replies;
    // The owner, 2026-12-22: "no reply limit"; these only stop a runaway loop.
    assert_eq!((replies.per_hour, replies.per_day), (60, 1000));
    assert_eq!(replies.per_author_per_day, 5);
    assert_eq!((replies.min_gap_minutes, replies.max_gap_minutes), (2, 6));
    assert_eq!(
        (&*replies.window_start, &*replies.window_end),
        ("08:00", "23:59")
    );
    assert_eq!(replies.auto_kinds, ["add", "take", "question"]);
    let reading = &config.reply_first;
    assert_eq!(
        (&*reading.window_start, &*reading.window_end),
        ("09:00", "23:00")
    );
}

#[tokio::test]
#[allow(
    clippy::too_many_lines,
    reason = "one walk through every route of the safety layer"
)]
async fn the_safety_routes_set_modes_and_limits_flag_accounts_and_stop_everything() {
    let app = test_app().await;
    let client = reqwest::Client::new();
    let put = |path: &'static str, body: Value| {
        let client = client.clone();
        let url = format!("{}{path}", app.base);
        async move { client.put(url).json(&body).send().await.unwrap() }
    };
    let panel = get(&app, "/api/autopilot").await;
    assert_eq!(panel["replies"]["mode"], "draft");
    assert_eq!(panel["posts"]["mode"], "draft");
    assert_eq!(panel["dry_run"], false);
    assert_eq!(panel["ceilings"]["replies"]["per_hour"], 60);
    assert_eq!(panel["limits"]["replies"]["per_day"], 1000);
    assert_eq!(panel["today"]["replies"]["remaining"], 1000);
    assert_eq!(panel["today"]["replies"]["waiting"], 0);

    // A mode, then limits at or below the ceilings; anything looser is refused and not stored.
    assert_eq!(
        put("/api/autopilot/replies/mode", json!({"mode": "auto"}))
            .await
            .status(),
        204
    );
    assert_eq!(get(&app, "/api/autopilot").await["replies"]["mode"], "auto");
    for loose in [
        json!({"replies": {"per_hour": 61}}),
        json!({"replies": {"kinds": ["reaction"]}}),
        json!({"replies": {"send_from": "07:00"}}),
        json!({"posts": {"per_day": 9}}),
        json!({"replies": {"nonsense": 1}}),
    ] {
        let refused = put("/api/autopilot/limits", loose).await;
        assert_eq!(refused.status(), 422);
    }
    assert_eq!(
        get(&app, "/api/autopilot").await["limits"]["replies"]["per_hour"],
        60
    );
    let tighter = put(
        "/api/autopilot/limits",
        json!({"replies": {"per_day": 5, "kinds": ["take"]}}),
    )
    .await;
    assert_eq!(tighter.status(), 200);
    let panel = get(&app, "/api/autopilot").await;
    assert_eq!(panel["limits"]["replies"]["per_day"], 5);
    assert_eq!(panel["limits"]["replies"]["kinds"], json!(["take"]));
    assert_eq!(panel["ceilings"]["replies"]["per_day"], 1000);
    assert_eq!(panel["today"]["replies"]["remaining"], 5);
    // The file now sends to any account (the owner's 2026-12-15 choice); his own switch turns it off.
    assert_eq!(
        put("/api/autopilot/limits", json!({"replies": {"auto_reply_any": false}})).await.status(),
        200
    );
    assert_eq!(
        get(&app, "/api/autopilot").await["limits"]["replies"]["auto_reply_any"],
        false
    );
    let any = put(
        "/api/autopilot/limits",
        json!({"replies": {"auto_reply_any": true}}),
    )
    .await;
    assert_eq!(any.status(), 200);
    assert_eq!(
        get(&app, "/api/autopilot").await["limits"]["replies"]["auto_reply_any"],
        true
    );

    // The flags per account and per search.
    assert_eq!(
        put("/api/authors/xenovacom/auto", json!({"on": true}))
            .await
            .status(),
        204
    );
    let authors = get(&app, "/api/authors").await;
    let xenova = authors["authors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|author| author["handle"] == "xenovacom")
        .unwrap();
    assert_eq!(xenova["auto_reply"], true);
    assert_eq!(xenova["follows_me"], false);
    assert_eq!(
        put("/api/authors/xenovacom/follows", json!({"on": true}))
            .await
            .status(),
        204
    );
    let authors = get(&app, "/api/authors").await;
    assert!(
        authors["authors"]
            .as_array()
            .unwrap()
            .iter()
            .any(|author| author["handle"] == "xenovacom" && author["follows_me"] == true)
    );
    assert_eq!(
        put("/api/authors/nobody/auto", json!({"on": true}))
            .await
            .status(),
        422
    );
    assert_eq!(
        put("/api/searches/99/auto", json!({"on": true}))
            .await
            .status(),
        422
    );

    // He opened X Manager.
    assert!(app.store.autopilot_seen().await.unwrap().is_none());
    assert!(
        get(&app, "/api/autopilot").await["auto_falls_back_at"].is_null(),
        "no fall-back time before he has opened X Manager"
    );
    let seen = client
        .post(format!("{}/api/autopilot/seen", app.base))
        .send()
        .await
        .unwrap();
    assert_eq!(seen.status(), 204);
    let seen_at = app.store.autopilot_seen().await.unwrap().unwrap();
    let falls_at: chrono::DateTime<chrono::Utc> = get(&app, "/api/autopilot").await
        ["auto_falls_back_at"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(falls_at - seen_at, chrono::TimeDelta::hours(18));

    // Stop everything: both channels off, and the reading of accounts off.
    assert!(
        get(&app, "/api/authors").await["reply_loop"]["on"]
            .as_bool()
            .unwrap()
    );
    let stopped = client
        .post(format!("{}/api/autopilot/stop", app.base))
        .send()
        .await
        .unwrap();
    assert_eq!(stopped.status(), 204);
    let panel = get(&app, "/api/autopilot").await;
    assert_eq!(panel["replies"]["mode"], "off");
    assert_eq!(panel["posts"]["mode"], "off");
    assert!(
        !get(&app, "/api/authors").await["reply_loop"]["on"]
            .as_bool()
            .unwrap()
    );
    // Choosing a mode switches a channel back on.
    assert_eq!(
        put("/api/autopilot/posts/mode", json!({"mode": "draft"}))
            .await
            .status(),
        204
    );
    assert_eq!(get(&app, "/api/autopilot").await["posts"]["mode"], "draft");
}

async fn put_json(app: &App, path: &str, body: Value) -> (u16, Value) {
    let response = reqwest::Client::new()
        .put(format!("{}{path}", app.base))
        .json(&body)
        .send()
        .await
        .unwrap();
    (response.status().as_u16(), response.json().await.unwrap())
}

#[tokio::test]
async fn a_chat_keeps_its_model_thinking_and_lock_and_the_picker_lists_every_model() {
    let app = test_app().await;
    let models = get(&app, "/api/chat/models").await;
    let ids: Vec<&str> = models
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    for step in crate::config::ChatConfig::default().models {
        assert!(ids.contains(&step.as_str()), "{step} is offered");
    }
    let neon = models
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == "relay:gemini-web:Neon")
        .unwrap();
    assert_eq!(neon["group"], "Gemini web");
    assert_eq!(neon["thinking"], serde_json::json!(["off", "low", "high"]));
    assert!(neon["cap"].is_null());
    // The test app's local model is not running, so GLM says so.
    let glm = models.as_array().unwrap().iter().find(|row| row["id"] == "glm").unwrap();
    assert_eq!((&glm["available"], &glm["why_not"]), (&serde_json::json!(false), &serde_json::json!("GLM is not running")));
    let sonnet = models.as_array().unwrap().iter().find(|row| row["id"] == "relay:claude:sonnet").unwrap();
    assert_eq!(sonnet["thinking"], serde_json::json!(["off", "low", "high"]));

    let (_, session) = post(&app, "/api/sessions").await;
    let path = format!("/api/sessions/{session}/choice");
    assert_eq!(get(&app, &path).await["model"], "auto");
    let (status, saved) = put_json(
        &app,
        &path,
        serde_json::json!({ "model": "relay:gemini-web:Neon", "thinking": "high" }),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(saved["thinking"], "high");
    let (_, locked) = put_json(&app, &path, serde_json::json!({ "private": true })).await;
    assert_eq!(
        (&locked["model"], locked["private"].as_bool()),
        (&serde_json::json!("relay:gemini-web:Neon"), Some(true))
    );
    let (status, _) = put_json(&app, &path, serde_json::json!({ "thinking": "max" })).await;
    assert_eq!(status, 422);
    let (status, _) = put_json(&app, &path, serde_json::json!({ "model": "nobody" })).await;
    assert_eq!(status, 422);

    let (status, caps) = put_json(
        &app,
        "/api/chat/caps",
        serde_json::json!({ "step": "relay:claude:opus", "per_day": 3, "per_hour": null }),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(caps[0]["per_day"], 3);
}

#[tokio::test]
async fn a_chat_run_goes_on_without_its_client_and_a_page_opened_later_watches_and_stops_it() {
    let app = test_app().await;
    let client = reqwest::Client::new();
    let (_, session) = post(&app, "/api/sessions").await;
    let session = session.as_i64().unwrap();
    let messages = format!("{}/api/sessions/{session}/messages", app.base);
    let live = format!("{}/api/sessions/{session}/live", app.base);
    assert_eq!(client.get(&live).send().await.unwrap().status(), 204);

    // The page that sent the message is closed before the model answers.
    let sent = client
        .post(&messages)
        .json(&json!({"text": "hello"}))
        .send()
        .await
        .unwrap();
    assert_eq!(sent.status(), 200);
    drop(sent);
    until(async || app.model.calls.load(Ordering::SeqCst) == 1).await;

    // A page opened now learns what the run answers, and a second message is refused.
    let watching = client.get(&live).send().await.unwrap();
    assert_eq!(watching.status(), 200);
    let (status, _) = post_json(
        &app,
        &format!("/api/sessions/{session}/messages"),
        json!({"text": "again"}),
    )
    .await;
    assert_eq!(status, 409);
    app.model.release.add_permits(1);
    let body = watching.text().await.unwrap();
    assert!(body.contains(r#""type":"attached""#), "{body}");
    assert!(
        body.contains(r#""user":"hello""#) && body.contains(r#""before":0"#),
        "{body}"
    );
    assert!(body.contains(r#""type":"caught_up""#), "{body}");
    assert!(body.contains(r#""type":"finished""#), "{body}");
    until(async || {
        get(&app, &format!("/api/sessions/{session}/messages"))
            .await
            .as_array()
            .is_some_and(|log| log.len() == 2)
    })
    .await;
    assert_eq!(client.get(&live).send().await.unwrap().status(), 204);

    // Stop from any page ends the run, and the chat takes a message again.
    let sent = client
        .post(&messages)
        .json(&json!({"text": "more"}))
        .send()
        .await
        .unwrap();
    until(async || app.model.calls.load(Ordering::SeqCst) == 2).await;
    let (_, stopped) = post(&app, &format!("/api/sessions/{session}/stop")).await;
    assert_eq!(stopped["stopped"], true);
    sent.text().await.unwrap();
    assert_eq!(client.get(&live).send().await.unwrap().status(), 204);
    let (_, again) = post(&app, &format!("/api/sessions/{session}/stop")).await;
    assert_eq!(again["stopped"], false);
}

#[tokio::test]
async fn the_send_stream_starts_with_before_and_an_unanswered_question_is_not_stored_twice() {
    let app = test_app().await;
    let client = reqwest::Client::new();
    let (_, session) = post(&app, "/api/sessions").await;
    let id: asterick_core::store::SessionId = serde_json::from_value(session.clone()).unwrap();
    let path = format!("/api/sessions/{session}/messages");
    let url = format!("{}{path}", app.base);
    // A run stored his question and then failed: the log ends with it, unanswered.
    let question = asterick_core::model::Message::User {
        content: "hello".into(),
    };
    app.store.append(id, question).await.unwrap();

    app.model.release.add_permits(1);
    let body = client
        .post(&url)
        .json(&json!({"text": "hello"}))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let first = body.lines().find_map(|line| line.strip_prefix("data:")).unwrap();
    let first: Value = serde_json::from_str(first.trim()).unwrap();
    assert_eq!(first, json!({"type": "started", "before": 0}), "{body}");
    assert!(body.contains(r#""type":"finished""#), "{body}");
    let log = get(&app, &path).await;
    let roles: Vec<&str> = log.as_array().unwrap().iter().map(|m| m["role"].as_str().unwrap()).collect();
    assert_eq!(roles, ["user", "assistant"], "{log}");

    // Different words are a new question, appended after the answer.
    app.model.release.add_permits(1);
    let body = client
        .post(&url)
        .json(&json!({"text": "and then?"}))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let first = body.lines().find_map(|line| line.strip_prefix("data:")).unwrap();
    let first: Value = serde_json::from_str(first.trim()).unwrap();
    assert_eq!(first, json!({"type": "started", "before": 2}), "{body}");
    let log = get(&app, &path).await;
    assert_eq!(log.as_array().unwrap().len(), 4, "{log}");
}

#[tokio::test]
async fn retry_after_a_tool_step_answers_the_stored_question_and_stores_it_once() {
    use asterick_core::model::{Message, ToolCall};
    let app = test_app().await;
    let client = reqwest::Client::new();
    let (_, session) = post(&app, "/api/sessions").await;
    let id: asterick_core::store::SessionId = serde_json::from_value(session.clone()).unwrap();
    let path = format!("/api/sessions/{session}/messages");
    let url = format!("{}{path}", app.base);
    // A run stored his question, ran a tool, then failed: the log ends with the tool result.
    let call = ToolCall { id: "c1".into(), name: "read_file".into(), arguments: "{}".into() };
    for message in [
        Message::User { content: "hello".into() },
        Message::Assistant { content: String::new(), tool_calls: vec![call] },
        Message::Tool { tool_call_id: "c1".into(), content: "text".into(), sources: Vec::new() },
    ] {
        app.store.append(id, message).await.unwrap();
    }
    app.model.release.add_permits(1);
    let body = client.post(&url).json(&json!({"retry": true})).send().await.unwrap().text().await.unwrap();
    let first = body.lines().find_map(|line| line.strip_prefix("data:")).unwrap();
    let first: Value = serde_json::from_str(first.trim()).unwrap();
    assert_eq!(first, json!({"type": "started", "before": 3}), "{body}");
    assert!(body.contains(r#""type":"finished""#), "{body}");
    let log = get(&app, &path).await;
    let roles: Vec<&str> = log.as_array().unwrap().iter().map(|m| m["role"].as_str().unwrap()).collect();
    assert_eq!(roles, ["user", "assistant", "tool", "assistant"], "{log}");
    // Answered now: nothing to try again.
    let refused = client.post(&url).json(&json!({"retry": true})).send().await.unwrap();
    assert_eq!(refused.status(), 409);

    // An old client sends the same words again after a tool step: also answered where it stands.
    let (_, other) = post(&app, "/api/sessions").await;
    let other_id: asterick_core::store::SessionId = serde_json::from_value(other.clone()).unwrap();
    let call = ToolCall { id: "c2".into(), name: "read_file".into(), arguments: "{}".into() };
    for message in [
        Message::User { content: "again?".into() },
        Message::Assistant { content: String::new(), tool_calls: vec![call] },
        Message::Tool { tool_call_id: "c2".into(), content: "text".into(), sources: Vec::new() },
    ] {
        app.store.append(other_id, message).await.unwrap();
    }
    app.model.release.add_permits(1);
    let other_path = format!("/api/sessions/{other}/messages");
    let body = client
        .post(format!("{}{other_path}", app.base))
        .json(&json!({"text": "again?"}))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(body.contains(r#""before":3"#), "{body}");
    let log = get(&app, &other_path).await;
    let users = log.as_array().unwrap().iter().filter(|m| m["role"] == "user").count();
    assert_eq!(users, 1, "{log}");
}

#[tokio::test]
async fn a_new_chat_is_made_with_its_choice_in_one_call() {
    let app = test_app().await;
    let (status, id) = post_json(&app, "/api/sessions", json!({"choice": {"mode": "plan", "build": "files"}})).await;
    assert_eq!(status, 200, "{id}");
    let choice = get(&app, &format!("/api/sessions/{id}/choice")).await;
    assert_eq!((choice["mode"].as_str(), choice["build"].as_str()), (Some("plan"), Some("files")), "{choice}");
    // No body is a plain chat, as before.
    let (status, _) = post(&app, "/api/sessions").await;
    assert_eq!(status, 200);
    // A folder outside the clone root is refused.
    let (status, _) = post_json(&app, "/api/sessions", json!({"workdir": "C:/Windows"})).await;
    assert_eq!(status, 422);
}

#[tokio::test]
async fn the_log_answers_304_to_its_etag_and_pages_are_compressed_but_events_are_not() {
    let app = test_app().await;
    let client = reqwest::Client::new();
    let (_, id) = post(&app, "/api/sessions").await;
    let url = format!("{}/api/sessions/{id}/messages", app.base);
    let first = client.get(&url).send().await.unwrap();
    let tag = first.headers()["etag"].to_str().unwrap().to_owned();
    let again = client.get(&url).header("if-none-match", &tag).send().await.unwrap();
    assert_eq!(again.status(), 304);
    // A long JSON body is compressed when asked; the events stream never is.
    let models = client.get(format!("{}/api/routing", app.base)).header("accept-encoding", "gzip").send().await.unwrap();
    assert_eq!(models.headers().get("content-encoding").map(|v| v.to_str().unwrap()), Some("gzip"));
    let events = client.get(format!("{}/api/events", app.base)).header("accept-encoding", "gzip, br").send().await.unwrap();
    assert!(events.headers().get("content-encoding").is_none());
    // A hashed build file is kept for a year; the page is checked every time.
    let page = client.get(format!("{}/", app.base)).send().await.unwrap();
    assert_eq!(page.headers()["cache-control"], "no-cache");
    // A build file that is not there falls back to the page, which is never kept.
    let missing = client.get(format!("{}/assets/missing-0000.js", app.base)).send().await.unwrap();
    assert_eq!(missing.headers()["cache-control"], "no-cache");
    assert_eq!(routes::cache_value("/assets/index-abc.js", true, false), Some("public, max-age=31536000, immutable"));
    assert_eq!(routes::cache_value("/api/status", true, false), None);
}

#[tokio::test]
async fn ask_again_keeps_the_answer_as_an_earlier_version() {
    let app = test_app().await;
    let (_, session) = post(&app, "/api/sessions").await;
    let id: asterick_core::store::SessionId = serde_json::from_value(session.clone()).unwrap();
    for message in [
        asterick_core::model::Message::User { content: "hello".into() },
        asterick_core::model::Message::Assistant { content: "first".into(), tool_calls: Vec::new() },
    ] {
        app.store.append(id, message).await.unwrap();
    }
    app.model.release.add_permits(1);
    let body = reqwest::Client::new()
        .post(format!("{}/api/sessions/{session}/again", app.base))
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(body.contains(r#""type":"finished""#), "{body}");
    let log = get(&app, &format!("/api/sessions/{session}/messages")).await;
    let log = log.as_array().unwrap();
    assert_eq!(log.len(), 3, "{log:?}");
    assert_eq!(log[1]["superseded"], true);
    assert!(log[2].get("superseded").is_none());
    // The model is told the conversation without the earlier version.
    let context = app.store.session_messages(id).await.unwrap();
    assert_eq!(context.len(), 2);
}

#[tokio::test]
async fn the_local_model_probe_is_shared_for_ten_seconds() {
    let cache = routes::UpCache::default();
    let probes = AtomicUsize::new(0);
    let probe = || async {
        probes.fetch_add(1, Ordering::SeqCst);
        false
    };
    assert!(!cache.get_or(probe).await);
    assert!(!cache.get_or(probe).await);
    assert_eq!(probes.load(Ordering::SeqCst), 1);
}

// The routing page's API.

async fn send(app: &App, method: reqwest::Method, path: &str, body: Value) -> (u16, Value) {
    let response = reqwest::Client::new()
        .request(method, format!("{}{path}", app.base))
        .json(&body)
        .send()
        .await
        .unwrap();
    (response.status().as_u16(), response.json().await.unwrap())
}

fn job<'a>(state: &'a Value, name: &str) -> &'a Value {
    state["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|job| job["job"] == name)
        .unwrap()
}

fn steps_of(state: &Value, name: &str) -> Vec<String> {
    job(state, name)["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|step| step["step"].as_str().unwrap().to_owned())
        .collect()
}

const FLASH: &str = "gemini:gemini-3.5-flash";
const LITE: &str = "gemini:gemini-3.1-flash-lite";

#[tokio::test]
async fn get_routing_lists_every_job_with_its_source() {
    let app = test_app().await;
    let state = get(&app, "/api/routing").await;
    assert_eq!(state["revision"], 0);
    assert_eq!(state["jobs"].as_array().unwrap().len(), 12);
    let reply = job(&state, "reply");
    assert_eq!(reply["source"], "code_default");
    assert_eq!(reply["steps"].as_array().unwrap().len(), 8);
    assert!(job(&state, "private_chat")["locked"].is_string());
    assert_eq!(job(&state, "private_chat")["addable"].as_array().unwrap().len(), 0);
    // No key is set here, so a Gemini step reads as such, and glm is down (nothing listens).
    let flash = &reply["steps"][3];
    assert_eq!(flash["state"]["kind"], "no_key");
    assert_eq!(job(&state, "post")["needs_local"], true);
    // The picker greys out what the rules refuse, with the server's reason.
    let vision = job(&state, "vision");
    let glm = vision["addable"].as_array().unwrap().iter().find(|a| a["step"] == "glm").unwrap();
    assert_eq!(glm["allowed"], false);
    assert!(glm["why_not"].as_str().unwrap().contains("pictures"));
}

#[tokio::test]
async fn put_with_a_stale_revision_is_409_and_changes_nothing() {
    let app = test_app().await;
    let body = json!({ "base_revision": 0, "changes": { "reply": [FLASH, LITE] } });
    let (status, state) = put_json(&app, "/api/routing", body.clone()).await;
    assert_eq!(status, 200, "{state}");
    assert_eq!(state["revision"], 1);
    assert_eq!(steps_of(&state, "reply"), [FLASH, LITE]);
    assert_eq!(job(&state, "reply")["source"], "override");
    let (status, refused) = put_json(&app, "/api/routing", json!({ "base_revision": 0, "changes": { "reply": ["glm"] } })).await;
    assert_eq!(status, 409);
    assert_eq!(refused["revision"], 1);
    assert_eq!(steps_of(&get(&app, "/api/routing").await, "reply"), [FLASH, LITE]);
    assert_eq!(app.router.table().revision, 1);
}

#[tokio::test]
async fn put_that_breaks_a_rule_is_422_and_changes_nothing() {
    let app = test_app().await;
    for changes in [
        json!({ "check": ["relay:claude:sonnet"] }),
        json!({ "reply": [FLASH, FLASH] }),
        json!({ "reply": ["gemini:gemini-9-ultra"] }),
        json!({ "vision": [FLASH, "glm"] }),
    ] {
        let (status, refused) =
            put_json(&app, "/api/routing", json!({ "base_revision": 0, "changes": changes })).await;
        assert_eq!(status, 422, "{changes} {refused}");
        assert_ne!(refused["violations"].as_array().unwrap().len(), 0);
    }
    assert_eq!(app.store.route_revisions(10).await.unwrap().len(), 0);
    assert_eq!(app.router.table().revision, 0);
    let (_, report) = post_json(&app, "/api/routing/check", json!({ "changes": { "reply": [FLASH, FLASH] } })).await;
    assert_eq!(report["violations"][0]["rule"], "duplicate");
}

#[tokio::test]
async fn put_private_chat_is_422() {
    let app = test_app().await;
    for name in ["private_chat", "other"] {
        let (status, refused) =
            put_json(&app, "/api/routing", json!({ "base_revision": 0, "changes": { name: ["glm"] } })).await;
        assert_eq!(status, 422);
        assert_eq!(refused["violations"][0]["rule"], "locked");
    }
}

#[tokio::test]
async fn reset_returns_the_file_route() {
    let app = test_app().await;
    let file = steps_of(&get(&app, "/api/routing").await, "study");
    put_json(&app, "/api/routing", json!({ "base_revision": 0, "changes": { "study": [FLASH, "glm"] } })).await;
    let (status, state) = send(&app, reqwest::Method::DELETE, "/api/routing/study", json!({ "base_revision": 1 })).await;
    assert_eq!(status, 200, "{state}");
    assert_eq!(steps_of(&state, "study"), file);
    assert_eq!(job(&state, "study")["source"], "code_default");
    assert_eq!(app.store.route_revisions(1).await.unwrap()[0].source, "reset");
    let (status, _) = send(&app, reqwest::Method::DELETE, "/api/routing/study", json!({ "base_revision": 2 })).await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn undo_restores_the_state_before_that_revision_as_a_new_revision() {
    let app = test_app().await;
    put_json(&app, "/api/routing", json!({ "base_revision": 0, "changes": { "study": [FLASH, "glm"] } })).await;
    let (_, state) = send(&app, reqwest::Method::PUT, "/api/routing/local", json!({ "off": true, "base_revision": 1 })).await;
    assert_eq!(state["local_off"], true);
    assert_eq!(job(&state, "study")["steps"][1]["state"]["kind"], "off");
    let (status, state) = post_json(&app, "/api/routing/undo", json!({ "revision": 1, "base_revision": 2 })).await;
    assert_eq!(status, 200, "{state}");
    assert_eq!(state["revision"], 3);
    // The state before revision 1: no override, and the switch as it was then (on).
    assert_eq!(job(&state, "study")["source"], "code_default");
    assert_eq!(state["local_off"], false);
    let history = get(&app, "/api/routing/history?limit=5").await;
    assert_eq!(history[0]["source"], "undo:1");
    assert_eq!(history.as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn undo_to_a_state_that_no_longer_passes_is_refused() {
    use asterick_core::store::RoutingSnapshot;
    let app = test_app().await;
    // A state from before a rule existed, then a change after it.
    let old = RoutingSnapshot {
        overrides: [(asterick_core::model::Purpose::Reply, vec![FLASH.to_owned(), FLASH.to_owned()])].into(),
        local_off: false,
    };
    app.store.save_routing(None, old, "manual".into(), None).await.unwrap();
    app.store.save_routing(None, RoutingSnapshot::default(), "manual".into(), None).await.unwrap();
    let (status, refused) = post_json(&app, "/api/routing/undo", json!({ "revision": 2, "base_revision": 2 })).await;
    assert_eq!(status, 422, "{refused}");
    assert_eq!(refused["violations"][0]["rule"], "duplicate");
}

#[tokio::test]
async fn a_cards_writer_state_is_its_routes_own_and_not_the_local_models() {
    use asterick_core::autopilot::{published_settings, quiet_until};
    let app = test_app().await;
    // No local model runs here, and the reply route still has a cloud step that can write.
    assert_eq!(get(&app, "/api/status").await["model"], false);
    let panel = get(&app, "/api/autopilot").await;
    assert!(panel["replies"]["writer_down"].is_null(), "{}", panel["replies"]);
    // Quiet hours are said when they apply, with the hour they end, and only for replies.
    let quiet = quiet_until(chrono::Utc::now(), &published_settings().replies);
    assert_eq!(panel["replies"]["quiet"].is_null(), quiet.is_none(), "{}", panel["replies"]);
    if let Some((_, clock)) = quiet {
        assert_eq!(panel["replies"]["quiet"]["until"], clock);
    }
    assert!(panel["posts"]["quiet"].is_null());
    // With the local model alone on the route, the blocker is named.
    let changes = json!({ "reply": ["glm"], "quote": ["glm"] });
    let (status, saved) = put_json(&app, "/api/routing", json!({ "base_revision": 0, "changes": changes })).await;
    assert_eq!(status, 200, "{saved}");
    let panel = get(&app, "/api/autopilot").await;
    assert_eq!(panel["replies"]["writer_down"]["why"], "No reply model can answer: glm is not running");
    assert!(panel["replies"]["writer_down"]["until"].is_null());
}

#[tokio::test]
async fn haiku_is_refused_on_every_route_and_in_a_chat_and_is_never_offered() {
    let app = test_app().await;
    for job in ["check", "shiplog", "reply"] {
        let changes = json!({ job: ["relay:claude:opus", "relay:claude:haiku"] });
        let (status, refused) = put_json(&app, "/api/routing", json!({ "base_revision": 0, "changes": changes })).await;
        assert_eq!(status, 422, "{job}: {refused}");
        let haiku = refused["violations"].as_array().unwrap().iter().find(|violation| violation["rule"] == "haiku");
        let haiku = haiku.unwrap_or_else(|| panic!("{job}: {refused}"));
        assert_eq!(haiku["step"], "relay:claude:haiku");
        assert!(haiku["message"].as_str().unwrap().contains("Claude Sonnet or Claude Opus"), "{haiku}");
    }
    // Nothing was saved, and no route, picker row or model to add names it.
    let state = get(&app, "/api/routing").await;
    assert_eq!(state["revision"], 0);
    assert!(!state.to_string().to_lowercase().contains("haiku"), "{state}");
    assert!(!crate::config::ChatConfig::default().models.iter().any(|step| step.contains("haiku")));
    // The owner's file: the second reader (the judge) is Opus first, and it names Haiku nowhere.
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let file = Config::load(&root.join("asterick.toml")).unwrap();
    let routes = file.routing.steps();
    assert_eq!(routes[&asterick_core::model::Purpose::Check], ["relay:claude:opus", FLASH]);
    assert_eq!(routes[&asterick_core::model::Purpose::ShipLog], ["relay:claude:sonnet", "relay:claude:opus"]);
    assert!(!routes.values().flatten().chain(&file.chat.models).any(|step| step.contains("haiku")));
}

#[tokio::test]
async fn an_override_that_fails_at_start_is_dropped_and_noted() {
    use asterick_core::model::Purpose;
    use asterick_core::store::RoutingSnapshot;
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let config = Config::load(&root.join("asterick.toml")).unwrap();
    let store = Store::open_in_memory().unwrap();
    let saved = RoutingSnapshot {
        overrides: [
            (Purpose::PrivateChat, vec!["glm".to_owned()]),
            (Purpose::Study, vec![FLASH.to_owned(), "glm".to_owned()]),
        ]
        .into(),
        local_off: true,
    };
    store.save_routing(None, saved, "manual".into(), None).await.unwrap();
    let (_, temperature) = watch::channel(Some(40));
    let model = Arc::new(Replier {
        calls: AtomicUsize::new(0),
        release: Semaphore::new(0),
    });
    let router = Arc::new(Router::new(Setup {
        http: reqwest::Client::new(),
        store: store.clone(),
        local: Arc::new(GatedModel::new(model, temperature)),
        local_name: "test-model".into(),
        config: &config.providers,
        routes: RoutingConfig::default().resolve().unwrap(),
        keys: Keys::default(),
    }));
    let service = crate::routing::RoutingService::start(
        store.clone(),
        router.clone(),
        RoutingConfig::default(),
        &config.providers,
        &[],
        true,
    )
    .await
    .unwrap();
    let state = service.state(false).await.unwrap();
    assert_eq!(state.boot_notes.len(), 1, "{:?}", state.boot_notes);
    assert!(state.boot_notes[0].contains("Private chat"));
    // The good change and the switch are kept.
    let saved = store.routing().await.unwrap();
    assert_eq!(saved.snapshot.overrides.len(), 1);
    assert!(saved.snapshot.local_off && router.table().local_off);
    assert_eq!(store.route_revisions(1).await.unwrap()[0].source, "boot-drop");
    assert_eq!(router.table().revision, saved.revision);
}

#[tokio::test]
async fn test_route_does_not_call_a_capped_step() {
    use asterick_core::providers::{Cap, Key};
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let config = Config::load(&root.join("asterick.toml")).unwrap();
    let mut providers = config.providers.clone();
    // Nothing listens here: a call that was made would fail, not answer.
    providers.gemini.base_url = "http://127.0.0.1:9".into();
    providers.caps = vec![Cap {
        step: FLASH.into(),
        per_day: Some(0),
        per_hour: None,
        tasks: vec![],
    }];
    let store = Store::open_in_memory().unwrap();
    let (_, temperature) = watch::channel(Some(40));
    let model = Arc::new(Replier {
        calls: AtomicUsize::new(0),
        release: Semaphore::new(0),
    });
    let keys = Keys {
        gemini: vec![Key {
            env: "GEMINI_API_KEY".into(),
            value: "test".into(),
        }],
        ..Keys::default()
    };
    let router = Arc::new(Router::new(Setup {
        http: reqwest::Client::new(),
        store: store.clone(),
        local: Arc::new(GatedModel::new(model.clone(), temperature)),
        local_name: "test-model".into(),
        config: &providers,
        routes: RoutingConfig::default().resolve().unwrap(),
        keys,
    }));
    let service = crate::routing::RoutingService::start(
        store.clone(),
        router,
        RoutingConfig::default(),
        &providers,
        &[],
        true,
    )
    .await
    .unwrap();
    let run = service
        .test(asterick_core::model::Purpose::Study, Some(vec![FLASH.into(), "glm".into()]), false, false)
        .await
        .unwrap();
    let outcomes: Vec<String> = run
        .results
        .iter()
        .map(|result| format!("{:?} {}", result.outcome, result.words))
        .collect();
    assert_eq!(outcomes, ["NotCalled its cap is reached", "NotCalled not running; a test does not start it"]);
    assert_eq!(store.step_ledger("gemini".into(), "gemini-3.5-flash".into(), String::new(), Utc::now() - TimeDelta::days(1)).await.unwrap().calls, 0);
    assert_eq!(model.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn test_route_does_not_start_the_local_model() {
    let app = test_app().await;
    let (status, run) = post_json(&app, "/api/routing/private_chat/test", json!({})).await;
    assert_eq!(status, 200, "{run}");
    assert_eq!(run["results"][0]["outcome"], "not_called");
    assert!(run["results"][0]["words"].as_str().unwrap().contains("does not start it"));
    assert_eq!(app.model.calls.load(Ordering::SeqCst), 0);
    // A draft is held to the rules before anything is called.
    let (status, _) = post_json(&app, "/api/routing/reply/test", json!({ "steps": [FLASH, FLASH] })).await;
    assert_eq!(status, 422);
}

#[tokio::test]
async fn a_preset_preview_writes_nothing() {
    let app = test_app().await;
    let (status, preview) = post_json(&app, "/api/routing/presets/free_first/preview", json!({ "jobs": "all" })).await;
    assert_eq!(status, 200, "{preview}");
    // Replies start with Claude by default; free first puts the free models ahead.
    let reply = preview["changes"]["reply"].as_array().unwrap();
    assert_eq!(reply[0], "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free");
    assert_eq!(preview["violations"].as_array().unwrap().len(), 0);
    assert!(preview["unchanged"].as_array().unwrap().iter().any(|u| u["job"] == "private_chat"));
    let (_, best) = post_json(&app, "/api/routing/presets/best_quality/preview", json!({ "jobs": ["shiplog", "reply"] })).await;
    let shiplog = best["unchanged"].as_array().unwrap().iter().find(|u| u["job"] == "shiplog").unwrap();
    assert!(shiplog["why"].as_str().unwrap().contains("unmeasured"));
    assert_eq!(best["changes"]["reply"][0], "relay:claude:sonnet");
    let (_, local) = post_json(&app, "/api/routing/presets/no_local/preview", json!({ "jobs": "all" })).await;
    assert_eq!(local["local_off"], true);
    assert!(local["stops"].as_array().unwrap().iter().any(|job| job == "private_chat"));
    assert_eq!(app.store.route_revisions(10).await.unwrap().len(), 0);
    assert_eq!(get(&app, "/api/routing").await["revision"], 0);
    let presets = get(&app, "/api/routing/presets").await;
    assert_eq!(presets.as_array().unwrap().len(), 4);
    let suggestions = get(&app, "/api/routing/suggestions").await;
    assert!(suggestions.is_array());
}

#[tokio::test]
async fn the_preview_frame_has_its_own_closed_policy_and_net_adds_only_esm_sh() {
    let app = test_app().await;
    for (path, net) in [("/artifact-frame", false), ("/artifact-frame?net=1", true)] {
        let response = reqwest::get(format!("{}{path}", app.base)).await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        let headers = response.headers();
        let policy = headers["content-security-policy"].to_str().unwrap().to_owned();
        assert_eq!(policy, crate::neon::frame_policy(net));
        assert!(policy.starts_with("sandbox allow-scripts;"));
        assert_eq!(policy.contains("https://esm.sh"), net);
        assert_eq!(headers["cross-origin-resource-policy"], "same-origin");
        assert_eq!(headers["referrer-policy"], "no-referrer");
        assert_eq!(headers["x-content-type-options"], "nosniff");
        assert!(response.text().await.unwrap().contains("<script>"));
    }
}

#[tokio::test]
async fn saving_with_no_folder_is_409_no_workdir_and_pictures_stay_in_their_chat() {
    let app = test_app().await;
    let (_, session) = post(&app, "/api/sessions").await;
    let (_, other) = post(&app, "/api/sessions").await;
    let files = json!({ "files": [{ "path": "index.html", "content": "<p>hi</p>" }] });
    let (status, body) = post_json(&app, &format!("/api/sessions/{session}/artifacts/save"), files).await;
    assert_eq!(status, 409, "{body}");
    assert!(body.to_string().contains("no_workdir"), "{body}");
    // A picture of one chat is not found from another, and there is none to save.
    let image = asterick_core::store::ChatImage {
        id: "img_mine".into(),
        call_id: "chip-1".into(),
        path: "img_mine.png".into(),
        mime: "image/png".into(),
        width: 4,
        height: 4,
        bytes: 10,
        prompt: "a fox".into(),
        aspect: "1:1".into(),
        model: "relay:gemini-web".into(),
        parent_id: None,
        source: asterick_core::store::ImageSource::Chip,
        took_ms: 1,
        created_at: Utc::now(),
    };
    let id: asterick_core::store::SessionId = serde_json::from_value(session.clone()).unwrap();
    app.store.add_chat_image(id, image).await.unwrap();
    let listed = get(&app, &format!("/api/sessions/{session}/images")).await;
    assert_eq!(listed[0]["id"], "img_mine");
    assert!(listed[0].get("path").is_none(), "the file name stays on the server");
    let stranger = reqwest::get(format!("{}/api/sessions/{other}/images/img_mine", app.base)).await.unwrap();
    assert_eq!(stranger.status().as_u16(), 404);
    let (status, body) = post_json(&app, &format!("/api/sessions/{session}/images/img_mine/save"), json!({})).await;
    assert_eq!(status, 409, "{body}");
    assert!(body.to_string().contains("no_workdir"));
    // Drawing from a picture of another chat is refused before anything is sent.
    let (status, _) = post_json(&app, &format!("/api/sessions/{other}/images"), json!({ "prompt": "bluer", "from_image": "img_mine" })).await;
    assert_eq!(status, 404);
    let (status, _) = post_json(&app, &format!("/api/sessions/{session}/images"), json!({ "prompt": "x", "aspect_ratio": "21:9" })).await;
    assert_eq!(status, 422);
}

#[tokio::test]
async fn neon_health_and_status_say_when_the_bridge_is_not_running() {
    let app = test_app().await;
    let health = get(&app, "/api/neon/health").await;
    assert_eq!(health["ok"], false);
    assert!(
        health["error"]
            .as_str()
            .unwrap()
            .contains("The jobs API is not running"),
        "{health}"
    );
    let status = get(&app, "/api/neon/status").await;
    assert_eq!(status["paused"], false);
}

#[tokio::test]
async fn aistudio_health_and_status_say_when_the_bridge_is_not_running() {
    let app = test_app().await;
    let health = get(&app, "/api/aistudio/health").await;
    assert_eq!(health["ok"], false);
    assert!(
        health["error"].as_str().unwrap().contains("The jobs API is not running"),
        "{health}"
    );
    let status = get(&app, "/api/aistudio/status").await;
    assert_eq!(status["paused"], false);
    assert!(status["error"].is_string(), "{status}");
}

#[tokio::test]
async fn a_working_folder_deleted_after_it_was_picked_reads_as_missing() {
    let app = test_app().await;
    let (_, session) = post(&app, "/api/sessions").await;
    let id: asterick_core::store::SessionId = serde_json::from_value(session.clone()).unwrap();
    let gone = std::env::temp_dir().join(format!("asterick-gone-{}-{}", std::process::id(), Utc::now().timestamp_nanos_opt().unwrap_or_default()));
    std::fs::create_dir_all(&gone).unwrap();
    app.store.set_chat_workdir(id, Some(gone.clone())).await.unwrap();
    assert_eq!(get(&app, &format!("/api/sessions/{session}/workdir")).await["exists"], true);
    std::fs::remove_dir(&gone).unwrap();
    let view = get(&app, &format!("/api/sessions/{session}/workdir")).await;
    assert_eq!(view["exists"], false);
    assert_eq!(view["workdir"], gone.display().to_string());
}

// The chat trash.

async fn status_and_body(response: reqwest::Response) -> (u16, Value) {
    let status = response.status().as_u16();
    (status, response.json().await.unwrap_or(Value::Null))
}

fn chat_id(value: &Value) -> asterick_core::store::SessionId {
    serde_json::from_value(value.clone()).unwrap()
}

fn picture(id: &str) -> asterick_core::store::ChatImage {
    asterick_core::store::ChatImage {
        id: id.into(),
        call_id: "chip-1".into(),
        path: format!("{id}.png"),
        mime: "image/png".into(),
        width: 4,
        height: 4,
        bytes: 10,
        prompt: "a fox".into(),
        aspect: "1:1".into(),
        model: "comma:gemini-web".into(),
        parent_id: None,
        source: asterick_core::store::ImageSource::Chip,
        took_ms: 1,
        created_at: Utc::now(),
    }
}

#[tokio::test]
async fn a_deleted_chat_answers_410_until_restored_and_every_change_is_audited() {
    let app = test_app().await;
    let client = reqwest::Client::new();
    let url = |path: String| format!("{}{path}", app.base);
    let (_, made) = post(&app, "/api/sessions").await;
    let session = chat_id(&made);
    app.store
        .append(session, asterick_core::model::Message::User { content: "draw a fox".into() })
        .await
        .unwrap();
    app.store.add_chat_image(session, picture("img_fox")).await.unwrap();

    let (status, info) = status_and_body(
        client
            .delete(url(format!("/api/sessions/{made}")))
            .header("user-agent", "python-requests/2.32")
            .header("x-asterick-caller", "neon_check")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(status, 200, "{info}");
    assert!(info["purge_at"].is_string() && info["deleted_at"].is_string(), "{info}");

    // Every route that opens it says it was deleted, with what Restore needs.
    let (status, gone) = status_and_body(client.get(url(format!("/api/sessions/{made}/messages"))).send().await.unwrap()).await;
    assert_eq!((status, gone["code"].as_str()), (410, Some("deleted")), "{gone}");
    assert_eq!(gone["title"], "draw a fox");
    assert!(gone["purge_at"].is_string());
    let (status, _) = post_json(&app, &format!("/api/sessions/{made}/messages"), json!({ "text": "hi" })).await;
    assert_eq!(status, 410, "a trashed chat takes no message");
    let (status, _) = post_json(&app, &format!("/api/sessions/{made}/images"), json!({ "prompt": "x" })).await;
    assert_eq!(status, 410, "a trashed chat takes no draw");
    let (status, _) = status_and_body(client.get(url(format!("/api/sessions/{made}/images/img_fox"))).send().await.unwrap()).await;
    assert_eq!(status, 410, "its pictures are hidden too");
    assert!(get(&app, "/api/sessions").await.as_array().unwrap().iter().all(|chat| chat["id"] != made));
    let trash = get(&app, "/api/sessions/trash").await;
    assert_eq!((trash[0]["id"].clone(), trash[0]["deleted_by"].as_str()), (made.clone(), Some("local")));

    let (status, _) = post(&app, &format!("/api/sessions/{made}/restore")).await;
    assert_eq!(status, 200);
    let log = get(&app, &format!("/api/sessions/{made}/messages")).await;
    assert_eq!(log.as_array().unwrap().len(), 1);
    assert_eq!(get(&app, &format!("/api/sessions/{made}/images")).await[0]["id"], "img_fox");

    // Purged: the rows go, the id answers 410 purged for good; an id never issued is 404.
    client.delete(url(format!("/api/sessions/{made}"))).send().await.unwrap();
    let (status, purged) = status_and_body(client.delete(url(format!("/api/trash/{made}"))).send().await.unwrap()).await;
    assert_eq!((status, purged["purged"].as_bool()), (200, Some(true)), "{purged}");
    let (status, gone) = status_and_body(client.get(url(format!("/api/sessions/{made}/messages"))).send().await.unwrap()).await;
    assert_eq!((status, gone["code"].as_str()), (410, Some("purged")));
    let (status, _) = post(&app, &format!("/api/sessions/{made}/restore")).await;
    assert_eq!(status, 410);
    let (status, _) = status_and_body(client.get(url("/api/sessions/999999/messages".into())).send().await.unwrap()).await;
    assert_eq!(status, 404);
    assert_eq!(app.store.chat_images(session).await.unwrap(), Vec::new());

    let trail = app.store.chat_audit(session).await.unwrap();
    let actions: Vec<(&str, &str)> = trail.iter().map(|row| (row.action.as_str(), row.caller.as_str())).collect();
    assert_eq!(actions, [("create", "local"), ("trash", "local"), ("restore", "local"), ("trash", "local"), ("purge", "local")]);
    assert_eq!(
        (trail[1].caller_id.as_deref(), trail[1].user_agent.as_deref(), trail[1].images),
        (Some("neon_check"), Some("python-requests/2.32"), 1)
    );

    // A retried create with the same key is the same chat.
    let keyed = || client.post(url("/api/sessions".into())).header("idempotency-key", "new-chat-1");
    let first: Value = keyed().send().await.unwrap().json().await.unwrap();
    let again: Value = keyed().send().await.unwrap().json().await.unwrap();
    assert_eq!(first, again);
}

#[tokio::test]
async fn a_chat_with_a_run_going_is_not_deleted_and_says_how_to_stop_it() {
    let app = test_app().await;
    let client = reqwest::Client::new();
    let (_, made) = post(&app, "/api/sessions").await;
    let sent = client
        .post(format!("{}/api/sessions/{made}/messages", app.base))
        .json(&json!({ "text": "hello" }))
        .send()
        .await
        .unwrap();
    until(async || app.model.calls.load(Ordering::SeqCst) == 1).await;
    let (status, busy) = status_and_body(client.delete(format!("{}/api/sessions/{made}", app.base)).send().await.unwrap()).await;
    assert_eq!((status, busy["code"].as_str(), busy["what"].as_str()), (409, Some("busy"), Some("answering")), "{busy}");
    assert!(busy["error"].as_str().unwrap().contains("Stop it to delete"));
    assert!(get(&app, "/api/sessions").await.as_array().unwrap().iter().any(|chat| chat["id"] == made));
    // A run that slipped into a chat already in the trash: purging it waits.
    let id = chat_id(&made);
    app.store.trash_session(id, asterick_core::store::ChatCaller::internal()).await.unwrap();
    let (status, _) = status_and_body(client.delete(format!("{}/api/trash/{made}", app.base)).send().await.unwrap()).await;
    assert_eq!(status, 409, "a running chat is not purged");
    app.store.restore_session(id, asterick_core::store::ChatCaller::internal()).await.unwrap();
    // Stop, then delete: the chat goes to the trash.
    let (_, stopped) = post(&app, &format!("/api/sessions/{made}/stop")).await;
    assert_eq!(stopped["stopped"], true);
    sent.text().await.unwrap();
    until(async || client.get(format!("{}/api/sessions/{made}/live", app.base)).send().await.unwrap().status() == 204).await;
    let (status, _) = status_and_body(client.delete(format!("{}/api/sessions/{made}", app.base)).send().await.unwrap()).await;
    assert_eq!(status, 200);
    app.model.release.add_permits(1);
}

#[tokio::test]
async fn show_mode_trashes_and_restores_but_only_the_laptop_purges() {
    let (jobs, _engine) = engine_stub(true).await;
    let app = test_app_with_jobs(&jobs).await;
    let client = reqwest::Client::new();
    let (_, made) = post(&app, "/api/sessions").await;
    let as_remote = |method: reqwest::Method, path: String, token: &str| {
        through_tunnel(client.request(method, format!("{}{path}", app.base)), Some(token))
    };
    let trashed = as_remote(reqwest::Method::DELETE, format!("/api/sessions/{made}"), "show-on").send().await.unwrap();
    assert_eq!(trashed.status(), 200);
    for token in ["show-on", "paired-phone"] {
        for path in [format!("/api/trash/{made}"), "/api/trash".to_owned()] {
            let refused = as_remote(reqwest::Method::DELETE, path.clone(), token).send().await.unwrap();
            assert_eq!(refused.status(), 403, "{token} {path}");
        }
    }
    // A phone does not reach chats at all.
    let phone = as_remote(reqwest::Method::POST, format!("/api/sessions/{made}/restore"), "paired-phone").send().await.unwrap();
    assert_eq!(phone.status(), 403);
    let restored = as_remote(reqwest::Method::POST, format!("/api/sessions/{made}/restore"), "show-on").send().await.unwrap();
    assert_eq!(restored.status(), 200);
    let trail = app.store.chat_audit(chat_id(&made)).await.unwrap();
    let actions: Vec<(&str, &str)> = trail.iter().map(|row| (row.action.as_str(), row.caller.as_str())).collect();
    assert_eq!(actions, [("create", "local"), ("trash", "show"), ("restore", "show")]);
    assert_eq!(trail[1].ip.as_deref(), Some("203.0.113.7"));
    assert_eq!(trail[1].caller_id.as_ref().map(String::len), Some(8), "a short id, never the token");
}
