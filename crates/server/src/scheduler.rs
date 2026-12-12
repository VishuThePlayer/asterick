//! Background loops. Every write they make is a single transaction, so they need no shutdown
//! handling: stopping the process mid-loop loses at most the fetch in flight.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use asterick_core::bridge::{BridgeClient, BridgeError};
use asterick_core::engine::authors::{self, Idle, Schedule, Step};
use asterick_core::engine::backlog::{self, Plan};
use asterick_core::engine::news::FetchError;
use asterick_core::engine::news::{self, Source, SourceKind};
use asterick_core::engine::search;
use asterick_core::model::Lane;
use asterick_core::projects;
use asterick_core::store::{DRAFT_SHELF_LIFE, OwnHandle, Store, StoreError};
use asterick_core::tasks::handlers;
use asterick_core::xlab::checker;
use chrono::Utc;
use tokio::sync::Notify;
use tokio::time::{Instant, MissedTickBehavior};

const TICK: Duration = Duration::from_secs(60);
/// The engine stops drafting while this many drafts wait: more would only bury the good ones.
const MAX_WAITING_DRAFTS: usize = 6;
/// How often the checker looks for a check that has come due.
const VERIFY_TICK: Duration = Duration::from_secs(5);
/// A failed source is tried again soon rather than after its full interval.
const RETRY_AFTER: Duration = Duration::from_mins(5);
const PRUNE_EVERY: Duration = Duration::from_hours(24);

/// Fetches each source when it falls due, one at a time.
pub async fn ingest_loop(
    store: Store,
    http: reqwest::Client,
    bridge: BridgeClient,
    own: OwnHandle,
    sources: Vec<Source>,
) {
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut due = vec![Instant::now(); sources.len()];

    loop {
        ticker.tick().await;
        for (source, due) in sources.iter().zip(&mut due) {
            if Instant::now() < *due {
                continue;
            }
            *due = Instant::now() + source.every;
            match ingest(&store, &http, &bridge, &own, source).await {
                Ok(new) => tracing::info!(source = source.label(), new, "ingested news"),
                Err(error) => {
                    tracing::warn!(source = source.label(), %error, "ingest failed");
                    // Trying X again soon after a wall, a refused read or a miss of the tab-free
                    // read only spends more reads. Only a bridge that is down is worth retrying.
                    if source.kind != SourceKind::X
                        || matches!(
                            error,
                            IngestError::Fetch(FetchError::Bridge(BridgeError::Transport(_)))
                        )
                    {
                        *due = Instant::now() + RETRY_AFTER.min(source.every);
                    }
                }
            }
        }
    }
}

#[derive(Debug, thiserror::Error)]
enum IngestError {
    #[error(transparent)]
    Fetch(#[from] FetchError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

async fn ingest(
    store: &Store,
    http: &reqwest::Client,
    bridge: &BridgeClient,
    own: &OwnHandle,
    source: &Source,
) -> Result<usize, IngestError> {
    let fetched = news::fetch(http, bridge, source).await?;
    if !fetched.reposted.is_empty() {
        let account = source
            .url
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or_default();
        store
            .suggest_authors(
                fetched.reposted,
                format!("reposted by @{account}"),
                own.clone(),
            )
            .await?;
    }
    Ok(store.record_news(fetched.items).await?)
}

/// Queues one drafting run per interval. A run writes one story when the local model writes,
/// since back-to-back local generation overheats the laptop's GPU, and a few at once when the post
/// route starts in the cloud (`[providers] parallel`).
pub async fn engine_loop(store: Store, every: Duration) {
    let mut ticker = tokio::time::interval(every);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // The first tick fires immediately; skip it so a restart does not start generating at once.
    ticker.tick().await;
    loop {
        ticker.tick().await;
        match store.expire_and_count_waiting(DRAFT_SHELF_LIFE).await {
            Ok(waiting) if waiting >= MAX_WAITING_DRAFTS => {
                tracing::debug!(waiting, "engine paused: drafts are waiting for the user");
                continue;
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%error, "counting waiting drafts failed");
                continue;
            }
        }
        // The button and the timer share one task, so a story is never drafted twice.
        match store.enqueue(handlers::next_task(Lane::Background)).await {
            Ok((task, deduped)) => {
                tracing::debug!(task = task.id, deduped, "engine queued a story");
            }
            Err(error) => tracing::warn!(%error, "queueing the engine failed"),
        }
    }
}

/// Drafts the next build-in-public episode whenever the day's plan says one is due. It does not
/// wait for the news engine's pause: the series goes ahead of news.
pub async fn backlog_loop(store: Store, plan: Plan, file: PathBuf) {
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        ticker.tick().await;
        let now = Utc::now();
        // A day's ship log takes a slot of the series: fresh commits come before the fixed list.
        let started = match store.series_runs_since(plan.day_start(now)).await {
            Ok(started) => started,
            Err(error) => {
                tracing::warn!(%error, "reading the backlog schedule failed");
                continue;
            }
        };
        if !plan.due(now, &started) {
            continue;
        }
        let episodes = match backlog::load(&file) {
            Ok(episodes) => episodes,
            Err(error) => {
                tracing::warn!(%error, "build-in-public backlog unreadable");
                continue;
            }
        };
        let next = match store.backlog_progress().await {
            Ok(progress) => backlog::next(&episodes, &progress).cloned(),
            Err(error) => {
                tracing::warn!(%error, "reading the backlog progress failed");
                continue;
            }
        };
        let Some(episode) = next else {
            tracing::debug!("build-in-public backlog is caught up");
            continue;
        };
        let id = match store
            .start_episode(episode.seq, episode.title, episode.facts)
            .await
        {
            Ok(id) => id,
            Err(error) => {
                tracing::warn!(%error, "starting an episode failed");
                continue;
            }
        };
        match store.enqueue(handlers::episode_task(id)).await {
            Ok((task, _)) => {
                tracing::info!(episode = episode.seq, task = task.id, "queued an episode");
            }
            Err(error) => {
                tracing::warn!(episode = episode.seq, %error, "queueing an episode failed");
            }
        }
    }
}

/// Reads each project's git log on an interval. A repo that cannot be read is warned about once
/// until it reads again.
pub async fn projects_loop(store: Store, every: Duration) {
    let mut ticker = tokio::time::interval(every);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut failing = HashSet::new();
    loop {
        ticker.tick().await;
        let all = match store.projects().await {
            Ok(all) => all,
            Err(error) => {
                tracing::warn!(%error, "listing projects failed");
                continue;
            }
        };
        for project in all
            .iter()
            .filter(|project| project.read_repo && project.repo_path.is_some())
        {
            match projects::refresh(&store, project.id).await {
                Ok(read) => {
                    failing.remove(&project.id);
                    tracing::debug!(
                        project = project.name,
                        new = read.new,
                        dropped = read.dropped,
                        "read git log"
                    );
                }
                Err(error) if failing.insert(project.id) => {
                    tracing::warn!(project = project.name, %error, "reading a project's repository failed");
                }
                Err(_) => {}
            }
        }
    }
}

/// Queues a read of the user's profile on an interval so every post gets views at several ages.
pub async fn own_posts_loop(store: Store, every: Duration) {
    let mut ticker = tokio::time::interval(every);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        match store
            .enqueue(handlers::refresh_own_task(Lane::Background))
            .await
        {
            Ok((task, deduped)) => {
                tracing::debug!(task = task.id, deduped, "queued a profile read");
            }
            Err(error) => tracing::warn!(%error, "queueing a profile read failed"),
        }
    }
}

/// Looks for the posts the user sent to X's composer: wakes every few seconds, or when a route
/// asks, and reads X once for everything that is due.
pub async fn verify_loop(bridge: BridgeClient, store: Store, handle: OwnHandle, wake: Arc<Notify>) {
    loop {
        tokio::select! {
            () = tokio::time::sleep(VERIFY_TICK) => {}
            () = wake.notified() => {}
        }
        if let Err(error) = checker::check_due(&store, &bridge, &handle, Utc::now()).await {
            tracing::warn!(%error, "checking for sent posts failed");
        }
    }
}

/// Runs the saved searches one at a time, the one whose turn it is each minute, and feeds the
/// fresh posts they find to the reply loop.
pub async fn search_loop(mut watch: search::Watch, store: Store, own: OwnHandle) {
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        match watch.run_next(&store, &own, Utc::now()).await {
            Ok(search::Step::Ran {
                query,
                backend,
                posts,
                candidates,
            }) => tracing::info!(query, ?backend, posts, candidates, "ran a search"),
            Ok(search::Step::Failed { query, reason }) => {
                tracing::warn!(query, reason, "a search failed; it backs off");
            }
            Ok(search::Step::Idle(search::Idle::NoKey)) => {
                tracing::debug!("searches wait: the xAI key is not set");
            }
            Ok(search::Step::Idle(_)) => {}
            Err(error) => tracing::warn!(%error, "the search watch failed"),
        }
    }
}

/// Reads the watched accounts one at a time inside the user's active hours, and keeps the fresh
/// posts it finds. Cleans out old data once a day.
pub async fn reply_loop(bridge: BridgeClient, store: Store, own: OwnHandle, schedule: Schedule) {
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut last_prune: Option<Instant> = None;
    loop {
        ticker.tick().await;
        if last_prune.is_none_or(|at| at.elapsed() >= PRUNE_EVERY) {
            last_prune = Some(Instant::now());
            match store.prune(own.clone()).await {
                Ok(pruned) => tracing::info!(?pruned, "cleaned out old posts"),
                Err(error) => tracing::warn!(%error, "cleaning out old posts failed"),
            }
            // The ledger and the work steps it served keep 14 days.
            if let Err(error) = store.prune_provider_calls().await {
                tracing::warn!(%error, "cleaning out the model ledger failed");
            }
        }
        match authors::read_next(&bridge, &store, &own, &schedule, Utc::now()).await {
            Ok(Step::Read { handle, found }) => tracing::info!(
                account = handle,
                posts = found.posts,
                new_candidates = found.new_candidates,
                out_of_band = found.out_of_band,
                "read a watched account"
            ),
            Ok(Step::Walled(handle)) => {
                tracing::warn!(
                    account = handle,
                    "X showed a wall; the reply loop is paused"
                );
            }
            Ok(Step::Failed { handle, reason }) => {
                tracing::warn!(account = handle, reason, "reading a watched account failed");
            }
            Ok(Step::Idle(Idle::OverBudget)) => {
                tracing::debug!("reply reads wait: the day's budget is used");
            }
            Ok(Step::Idle(_)) => {}
            Err(error) => tracing::warn!(%error, "the reply loop failed"),
        }
    }
}
