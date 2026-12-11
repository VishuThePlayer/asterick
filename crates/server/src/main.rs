mod config;
mod error;
mod jobs_proxy;
mod learning_sync;
mod replies;
mod routes;
mod scheduler;
mod system;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use asterick_core::agent::Agent;
use asterick_core::bridge::BridgeClient;
use asterick_core::context::Budget;
use asterick_core::engine::authors::{self, Schedule};
use asterick_core::model::{GatedModel, ModelClient, OpenAiClient};
use asterick_core::store::{OwnHandle, Store};
use asterick_core::tools::{
    DraftStory, Drafts, NewsTop, PostStats, ReadWebPage, RememberRule, SaveDraft, ToolRegistry,
    WebSearch, XReadTimeline,
};
use asterick_core::xlab::X_MANAGER_PROMPT;
use asterick_core::xlab::publish::ComposerPublisher;
use tokio::sync::{Notify, watch};
use tracing_subscriber::EnvFilter;

use crate::config::Config;
use crate::learning_sync::LearningSync;
use crate::routes::AppState;
use crate::system::SystemMonitor;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let config_path = std::env::args_os()
        .nth(1)
        .map_or_else(|| PathBuf::from("asterick.toml"), PathBuf::from);
    let config = Config::load(&config_path)?;

    if let Some(parent) = config.database.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("creating {}", parent.display()))?;
    }
    let store = Store::open(&config.database)
        .with_context(|| format!("opening {}", config.database.display()))?;

    // The X Manager conversation always exists; the UI pins it.
    store.x_manager_session().await?;

    let http = reqwest::Client::builder()
        .user_agent(concat!("asterick/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .build()?;
    let model = OpenAiClient::new(
        http.clone(),
        &config.model.base_url,
        &config.model.name,
        config.model.api_key()?,
    );
    let model = if config.model.thinking {
        model
    } else {
        model.without_thinking()
    };
    // Background reads and interactive work use separate browser tabs, so a scheduled X read
    // never moves the page a chat is reading.
    let bridge =
        BridgeClient::new(http.clone(), config.comma.endpoint.as_str()).with_ledger(store.clone());
    let own_handle = OwnHandle::from(config.x.handle.as_str());
    let schedule = config.reply_first.schedule()?;
    if authors::seed(&store, &own_handle).await? {
        tracing::info!("listed the first accounts to watch");
    }
    let checker = start_x_loops(
        &config,
        &store,
        &http,
        bridge.named("asterick-auto"),
        &own_handle,
        schedule,
    );

    // Every caller shares one gate: one generation at a time, with a pause after each that
    // follows the GPU's temperature.
    let (totals_in, totals) = watch::channel(None);
    let (temperature_in, temperature) = watch::channel(None);
    tokio::spawn(system::watch_gpu(totals_in, temperature_in));
    let gated = Arc::new(GatedModel::new(Arc::new(model), temperature));
    let model: Arc<dyn ModelClient> = gated.clone();
    let monitor = SystemMonitor::start(
        gated.clone(),
        totals,
        http.clone(),
        model_origin(&config.model.base_url).to_owned(),
    );

    if let Some(every) = config.engine.draft_every() {
        tokio::spawn(scheduler::engine_loop(
            model.clone(),
            store.clone(),
            http.clone(),
            every,
        ));
    }

    let sync = LearningSync::new(
        store.clone(),
        model.clone(),
        own_handle.clone(),
        gated.watch(),
    )
    .await?;
    tokio::spawn(sync.clone().run_schedule());
    let (agent, x_agent) = agents(&config, &own_handle, &model, &store, &bridge, &http);
    let app = routes::router(
        AppState {
            agent: Arc::new(agent),
            x_agent: Arc::new(x_agent),
            publisher: Arc::new(ComposerPublisher::new(bridge.clone())),
            handle: own_handle.clone(),
            reply_schedule: schedule,
            bridge,
            http,
            model_url: config.model.base_url.as_str().into(),
            jobs_url: config.jobs.endpoint.as_str().into(),
            checker,
            sync,
            monitor,
            gate: gated.watch(),
        },
        &config.web_dir,
    );

    let listener = tokio::net::TcpListener::bind(config.bind)
        .await
        .with_context(|| format!("binding {}", config.bind))?;
    tracing::info!(address = %config.bind, model = config.model.name, "asterick listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

/// The loops that read X and the news in the background. Returns the handle that wakes the
/// checker for posts the user sent to X.
fn start_x_loops(
    config: &Config,
    store: &Store,
    http: &reqwest::Client,
    background: BridgeClient,
    handle: &OwnHandle,
    schedule: Schedule,
) -> Arc<Notify> {
    if let Some(every) = config.x.refresh_every() {
        tokio::spawn(scheduler::own_posts_loop(
            background.clone(),
            store.clone(),
            handle.clone(),
            every,
        ));
    }
    let checker = Arc::new(Notify::new());
    tokio::spawn(scheduler::verify_loop(
        background.clone(),
        store.clone(),
        handle.clone(),
        checker.clone(),
    ));
    tokio::spawn(scheduler::reply_loop(
        background.clone(),
        store.clone(),
        handle.clone(),
        schedule,
    ));
    tokio::spawn(scheduler::ingest_loop(
        store.clone(),
        http.clone(),
        background,
        handle.clone(),
        config.engine.sources(),
    ));
    checker
}

/// The model server's address without its `/v1` path, where `/metrics` and `/slots` live.
fn model_origin(base_url: &str) -> &str {
    let base_url = base_url.trim_end_matches('/');
    base_url.strip_suffix("/v1").unwrap_or(base_url)
}

/// The general chat agent and the X Manager agent: same model and store, different tools and
/// prompts.
fn agents(
    config: &Config,
    handle: &OwnHandle,
    model: &Arc<dyn ModelClient>,
    store: &Store,
    bridge: &BridgeClient,
    http: &reqwest::Client,
) -> (Agent, Agent) {
    let mut tools = ToolRegistry::default();
    tools.register(Arc::new(WebSearch::new(bridge.clone())));
    tools.register(Arc::new(ReadWebPage::new(bridge.clone())));
    tools.register(Arc::new(XReadTimeline::new(bridge.clone(), store.clone())));
    tools.register(Arc::new(SaveDraft::new(store.clone())));

    let mut x_tools = ToolRegistry::default();
    x_tools.register(Arc::new(WebSearch::new(bridge.clone())));
    x_tools.register(Arc::new(ReadWebPage::new(bridge.clone())));
    x_tools.register(Arc::new(XReadTimeline::new(bridge.clone(), store.clone())));
    x_tools.register(Arc::new(NewsTop::new(store.clone())));
    x_tools.register(Arc::new(DraftStory::new(
        model.clone(),
        http.clone(),
        store.clone(),
    )));
    x_tools.register(Arc::new(Drafts::new(store.clone())));
    x_tools.register(Arc::new(PostStats::new(store.clone(), handle.clone())));
    x_tools.register(Arc::new(RememberRule::new(store.clone())));

    let budget = Budget {
        window: config.model.window,
        output: config.model.output,
    };
    let agent = Agent {
        model: model.clone(),
        tools,
        store: store.clone(),
        system_prompt: config.system_prompt.clone(),
        budget,
        max_steps: config.model.max_steps,
    };
    let x_agent = Agent {
        model: model.clone(),
        tools: x_tools,
        store: store.clone(),
        system_prompt: X_MANAGER_PROMPT.to_owned(),
        budget,
        max_steps: config.model.max_steps,
    };
    (agent, x_agent)
}

async fn shutdown_signal() {
    if let Err(error) = tokio::signal::ctrl_c().await {
        tracing::error!(%error, "cannot listen for shutdown signal; stop the process to exit");
        std::future::pending::<()>().await;
    }
}
