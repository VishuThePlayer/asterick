mod abilities;
mod aistudio;
#[cfg(test)]
mod app_tests;
mod autopilot;
mod bench;
mod bip;
mod chat;
mod config;
mod error;
mod jobs_proxy;
mod knowledge;
mod learning;
mod learning_sync;
mod live;
mod neon;
mod permissions;
mod remote;
mod replies;
mod routes;
mod routing;
mod scheduler;
mod searches;
mod shiplog;
mod system;
mod trash;
mod voice;
mod worktree;
mod xpages;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use asterick_core::autopilot::DryHands;
use asterick_core::bridge::BridgeClient;
use asterick_core::engine::authors;
use asterick_core::engine::search;
use asterick_core::model::{GatedModel, ModelClient, OpenAiClient};
use asterick_core::providers::{Router, Setup};
use asterick_core::store::{OwnHandle, Store};
use asterick_core::tasks::Runner;
use tokio::sync::watch;
use tracing_subscriber::EnvFilter;

use crate::abilities::{Abilities, Mounted, Services};
use crate::config::Config;
use crate::learning_sync::LearningSync;
use crate::routes::AppState;
use crate::system::SystemMonitor;

#[tokio::main]
#[allow(clippy::too_many_lines, reason = "start-up reads top to bottom")]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.first().is_some_and(|arg| arg == "bench") {
        return bench::run(&args[1..]).await;
    }
    if args.first().is_some_and(|arg| arg == "shiplog") {
        return shiplog::cli(&args[1..]).await;
    }
    let config_path = args
        .first()
        .map_or_else(|| PathBuf::from("asterick.toml"), PathBuf::from);
    let config = Config::load(&config_path)?;
    for line in asterick_core::providers::rules::aistudio_warnings(&config.aistudio) {
        tracing::warn!("{line}");
    }

    if let Some(parent) = config.database.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("creating {}", parent.display()))?;
    }
    // A database that has migrations to apply is copied first, and the copy checked; if that fails,
    // nothing is migrated.
    let backups = config
        .database
        .parent()
        .map_or_else(|| PathBuf::from("backups"), |parent| parent.join("backups"));
    let store = Store::open_with_backup(&config.database, &backups)
        .with_context(|| format!("opening {}", config.database.display()))?;

    // The X Manager conversation always exists; the UI pins it.
    store.x_manager_session().await?;
    store.set_trash_days(config.chat.trash_days);

    let http = reqwest::Client::builder()
        .user_agent(concat!("asterick/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .build()?;
    let model = model_client(&config, &http)?;
    // Background reads and interactive work use separate browser tabs, so a scheduled X read
    // never moves the page a chat is reading.
    let bridge =
        BridgeClient::new(http.clone(), config.comma.endpoint.as_str()).with_ledger(store.clone());
    let own_handle = OwnHandle::from(config.x.handle.as_str());
    // His posts are measured after each read of his profile; this catches up on the ones stored
    // before that existed and on any read made while Asterick was off.
    let measured = store.measure_posts(own_handle.clone()).await?;
    tracing::info!(
        posts = measured.posts,
        decisions = measured.decisions,
        "measured his own posts"
    );
    store
        .sync_config_skips(config.autopilot.replies.skip_authors.clone())
        .await
        .context("[autopilot.replies] skip_authors")?;
    let schedule = config.reply_first.schedule()?;
    if authors::seed(&store, &own_handle).await? {
        tracing::info!("listed the first accounts to watch");
    }

    // Every caller shares one gate: one generation at a time, with a pause after each that
    // follows the GPU's temperature.
    let (totals_in, totals) = watch::channel(None);
    let (temperature_in, temperature) = watch::channel(None);
    tokio::spawn(system::watch_gpu(totals_in, temperature_in));
    let gated = Arc::new(GatedModel::new(Arc::new(model), temperature));
    // Everything asks the router. The local model is its first stop and the only one for private
    // work; Gemini and Groq take what the privacy rule allows when the routes say so.
    let keys = config.provider_keys();
    tracing::info!(
        gemini = keys.gemini.len(),
        groq = keys.groq.len(),
        openrouter = keys.openrouter.len(),
        "cloud API keys set"
    );
    let provider_routes = config
        .routing
        .resolve_with(config.providers.privacy)
        .context("[routing]")?;
    config.chat.check()?;
    let router = Arc::new(Router::new(Setup {
        http: http.clone(),
        store: store.clone(),
        local: gated.clone(),
        local_name: config.model.name.clone(),
        config: &config.providers,
        routes: provider_routes,
        keys,
    }));
    // What the app changed (and the local-model switch) is in force before any loop asks.
    let routing = Arc::new(
        routing::RoutingService::start(
            store.clone(),
            router.clone(),
            config.routing.clone(),
            &config.providers,
            &config.chat.models,
            true,
        )
        .await
        .context("routing")?,
    );
    let model: Arc<dyn ModelClient> = router.clone();
    let monitor = SystemMonitor::start(
        gated.clone(),
        totals,
        http.clone(),
        model_origin(&config.model.base_url).to_owned(),
    );

    // A dry run runs everything but the press: Comma is never called for a reply or a post.
    let dry = config.autopilot.dry_run.then_some(DryHands);
    if dry.is_some() {
        tracing::warn!("[autopilot] dry_run is on: nothing will be pressed or opened on X");
    }
    let services = Services {
        model: model.clone(),
        store: store.clone(),
        bridge: bridge.clone(),
        http: http.clone(),
        dry,
    };
    let Mounted {
        abilities,
        skills,
        checker,
    } = abilities::mount(&config, &own_handle, schedule, services)?;
    abilities.spawn_loops();
    shiplog::seed_repos(&store, &config.projects.repos).await?;
    if let Some(every) = config.projects.read_every() {
        tokio::spawn(scheduler::projects_loop(store.clone(), every));
    }
    if let Some(every) = config.projects.github_every() {
        tokio::spawn(scheduler::github_loop(
            store.clone(),
            every,
            config.projects.clone_root.clone(),
        ));
    }
    let ship_log = Arc::new(shiplog::ShipLog::new(
        &config.ship_log,
        store.clone(),
        own_handle.clone(),
    )?);
    if config.ship_log.enabled {
        // Proof pictures for measured posts, and the playbook of how project posts were written.
        if let Some(shots) = &ship_log.shots {
            asterick_core::shiplog::shots::publish(shots.clone());
        }
        asterick_core::shiplog::playbook::publish(asterick_core::shiplog::playbook::PATH.into());
        // A project post that needs a picture and has none asks Comma for a screenshot.
        asterick_core::shiplog::capture::publish(Arc::new(bridge.clone()));
        tokio::spawn(shiplog::run((*ship_log).clone()));
    }
    let xai = asterick_core::xai::XaiClient::from_env(http.clone(), &config.x_search.model);
    anyhow::ensure!(
        config.x_search.every_minutes > 0,
        "[x_search] every_minutes must be above 0; set enabled = false to switch the watch off"
    );
    if config.x_search.enabled {
        let seeded = store
            .seed_searches(
                config.x_search.queries.clone(),
                config.x_search.every_minutes,
            )
            .await?;
        if seeded {
            tracing::info!("saved the first searches to watch");
        }
        match search::off_reason(&config.x_search, xai.is_some()) {
            None => {
                let watch = search::Watch::new(
                    config.x_search.clone(),
                    bridge.named("asterick-auto"),
                    xai.clone(),
                )
                .within(schedule);
                tokio::spawn(scheduler::search_loop(
                    watch,
                    store.clone(),
                    own_handle.clone(),
                ));
            }
            Some(why) => tracing::warn!(why, "the search watch is off"),
        }
    }
    let x_search = Arc::new(searches::Info {
        settings: config.x_search.clone(),
        xai_key_set: xai.is_some(),
    });

    let voice_dir = Arc::new(config.voice_imports_dir());
    let sync = LearningSync::new(store.clone(), model.clone(), own_handle.clone()).await?;
    let runner = start_tasks(&abilities, &sync, &store).await?;
    let state = AppState {
        agent: abilities.chat().clone(),
        abilities,
        skills,
        runner,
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
        router,
        routing,
        ship_log,
        voice_dir,
        x_search,
        clone_root: Arc::new(config.projects.clone_root.clone()),
        chat_models: Arc::new(config.chat.models.clone()),
        live: Arc::default(),
        relay_url: config.providers.relay.base_url.as_str().into(),
        relay_caller: config.providers.relay.caller.as_str().into(),
        neon: Arc::new(config.neon.clone()),
        backups: Arc::new(backups),
        local_up: Arc::default(),
    };
    // Chats whose time in the trash is over are purged at startup and once a day.
    tokio::spawn(trash::purge_loop(state.clone()));
    let app = routes::router(state, &config.web_dir);

    let listener = tokio::net::TcpListener::bind(config.bind)
        .await
        .with_context(|| format!("binding {}", config.bind))?;
    tracing::info!(address = %config.bind, model = config.model.name, "asterick listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

fn model_client(config: &Config, http: &reqwest::Client) -> anyhow::Result<OpenAiClient> {
    let model = OpenAiClient::new(
        http.clone(),
        &config.model.base_url,
        &config.model.name,
        config.model.api_key()?,
    );
    Ok(if config.model.thinking {
        model
    } else {
        model.without_thinking()
    })
}

/// Starts the task workers. Tasks the last process left running are settled first.
async fn start_tasks(
    abilities: &Abilities,
    sync: &LearningSync,
    store: &Store,
) -> anyhow::Result<Arc<Runner>> {
    let mut handlers = abilities.task_handlers();
    handlers.push(sync.handler());
    let runner = Runner::new(store.clone(), handlers);
    runner.start().await?;
    Ok(runner)
}

/// The model server's address without its `/v1` path, where `/metrics` and `/slots` live.
fn model_origin(base_url: &str) -> &str {
    let base_url = base_url.trim_end_matches('/');
    base_url.strip_suffix("/v1").unwrap_or(base_url)
}

async fn shutdown_signal() {
    if let Err(error) = tokio::signal::ctrl_c().await {
        tracing::error!(%error, "cannot listen for shutdown signal; stop the process to exit");
        std::future::pending::<()>().await;
    }
}
