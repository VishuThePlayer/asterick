//! Background loops. Every write they make is a single transaction, so they need no shutdown
//! handling: stopping the process mid-loop loses at most the fetch in flight.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use asterick_core::bridge::BridgeClient;
use asterick_core::engine::authors::{self, Idle, Schedule, Step};
use asterick_core::engine::search;
use asterick_core::github;
use asterick_core::model::Lane;
use asterick_core::projects;
use asterick_core::store::{DRAFT_SHELF_LIFE, OwnHandle, Store};
use asterick_core::tasks::handlers;
use asterick_core::xlab::checker;
use chrono::Utc;
use tokio::sync::Notify;
use tokio::time::{Instant, MissedTickBehavior};

const TICK: Duration = Duration::from_secs(60);
/// How often drafts past their shelf life are expired.
const EXPIRY_EVERY: Duration = Duration::from_mins(10);
/// How often the checker looks for a check that has come due.
const VERIFY_TICK: Duration = Duration::from_secs(5);
const PRUNE_EVERY: Duration = Duration::from_hours(24);

/// Lets drafts that nobody decided on expire once their shelf life is over.
pub async fn expiry_loop(store: Store) {
    let mut ticker = tokio::time::interval(EXPIRY_EVERY);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        if let Err(error) = store.expire_and_count_waiting(DRAFT_SHELF_LIFE).await {
            tracing::warn!(%error, "expiring old drafts failed");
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

/// Syncs the projects with GitHub on an interval: the repo list, then the commits of the active
/// repos that have no local clone. A failure is warned about once until a sync works again.
pub async fn github_loop(store: Store, every: Duration, clone_root: PathBuf) {
    let mut ticker = tokio::time::interval(every);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut failing = false;
    loop {
        ticker.tick().await;
        match github::sync(&store, &github::GhCli, Some(&clone_root)).await {
            Ok(done) => {
                failing = false;
                tracing::debug!(
                    repos = done.repos,
                    added = done.added,
                    commits = done.commits,
                    "synced with GitHub"
                );
            }
            Err(error) if !failing => {
                failing = true;
                tracing::warn!(%error, "syncing with GitHub failed");
            }
            Err(_) => {}
        }
    }
}
