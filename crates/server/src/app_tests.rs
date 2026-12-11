//! The first tests that build the whole router: a real server on a local port, a scripted model
//! and the real abilities, so a request travels the way it does in production.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use asterick_core::bridge::BridgeClient;
use asterick_core::model::{
    ChatEvent, ChatRequest, ChatStream, FinishReason, GatedModel, ModelClient, ModelError,
};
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
}

/// An in-memory store with one fresh post by `xenovacom` that has 2 replies, so no thread is read.
async fn test_app() -> App {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let config = Config::load(&root.join("asterick.toml")).unwrap();
    let store = Store::open_in_memory().unwrap();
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
        },
    )
    .unwrap();
    let sync = LearningSync::new(store.clone(), gated.clone(), handle.clone(), gated.watch())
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
            series: None,
            runner,
            handle,
            reply_schedule: schedule,
            bridge,
            http,
            model_url: "http://127.0.0.1:9/v1".into(),
            jobs_url: "http://127.0.0.1:9".into(),
            checker,
            sync,
            monitor,
            gate: gated.watch(),
        },
        &root.join("web/dist"),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    App { base, model }
}

async fn until(mut done: impl AsyncFnMut() -> bool) {
    tokio::time::timeout(Duration::from_secs(10), async {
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
    app.model.release.add_permits(1);

    // A new client, later: the task is done, with its options on the candidate.
    until(async || get(&app, &format!("/api/tasks/{id}")).await["state"] == "done").await;
    let posts = get(&app, "/api/replies/candidates").await;
    let suggest = &posts[0]["suggest"];
    assert_eq!(suggest["state"], "done");
    assert_eq!(
        suggest["result"]["replies"][0]["text"],
        "does it still fall over on arm64 builds?"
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
    assert_eq!(app.model.calls.load(Ordering::SeqCst), 1);
}
