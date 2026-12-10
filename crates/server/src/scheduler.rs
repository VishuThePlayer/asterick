//! Background loops. Every write they make is a single transaction, so they need no shutdown
//! handling: stopping the process mid-loop loses at most the fetch in flight.

use std::time::Duration;

use harness_core::bridge::BridgeClient;
use harness_core::engine::learn;
use harness_core::engine::news::FetchError;
use harness_core::engine::news::{self, Source};
use harness_core::engine::pipeline::{self, PipelineError};
use harness_core::engine::write::WriteError;
use harness_core::model::CompleteError;
use harness_core::model::ModelClient;
use harness_core::store::{Store, StoreError};
use harness_core::xlab;
use tokio::time::{Instant, MissedTickBehavior};

const TICK: Duration = Duration::from_secs(60);
/// The engine stops drafting while this many drafts wait: more would only bury the good ones.
const MAX_WAITING_DRAFTS: usize = 6;
/// A news draft is stale after two days.
const DRAFT_SHELF_LIFE: chrono::TimeDelta = chrono::TimeDelta::hours(48);
/// A failed source is tried again soon rather than after its full interval.
const RETRY_AFTER: Duration = Duration::from_mins(5);

/// Fetches each source when it falls due, one at a time.
pub async fn ingest_loop(
    store: Store,
    http: reqwest::Client,
    bridge: BridgeClient,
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
            match ingest(&store, &http, &bridge, source).await {
                Ok(new) => tracing::info!(source = source.label(), new, "ingested news"),
                Err(error) => {
                    tracing::warn!(source = source.label(), %error, "ingest failed");
                    *due = Instant::now() + RETRY_AFTER.min(source.every);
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
    source: &Source,
) -> Result<usize, IngestError> {
    let items = news::fetch(http, bridge, source).await?;
    Ok(store.record_news(items).await?)
}

/// Drafts one story per interval. One at a time on purpose: back-to-back local generation
/// overheats the laptop's GPU, and a draft an hour is more than the user can review anyway.
pub async fn engine_loop(
    model: std::sync::Arc<dyn ModelClient>,
    store: Store,
    http: reqwest::Client,
    every: Duration,
) {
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
        match pipeline::draft_next(&*model, &http, &store).await {
            Ok(report) => tracing::info!(
                story = report.story_id,
                drafts = report.drafts.len(),
                skipped = report.skipped.as_deref().unwrap_or(""),
                "engine drafted a story"
            ),
            Err(PipelineError::NothingToDo) => tracing::debug!("engine: no new story"),
            Err(error) => tracing::warn!(%error, "engine run failed"),
        }
    }
}

/// Re-reads the user's profile on an interval so every post gets views at several ages.
pub async fn own_posts_loop(bridge: BridgeClient, store: Store, handle: String, every: Duration) {
    let mut ticker = tokio::time::interval(every);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        match xlab::refresh_profile(&bridge, &store, &handle).await {
            Ok(refreshed) => tracing::info!(
                seen = refreshed.seen,
                new = refreshed.new,
                "read own profile"
            ),
            Err(error) => tracing::warn!(%error, "reading own profile failed"),
        }
    }
}

/// Every interval, if enough new decisions have built up, asks the model what they teach and
/// lets the store decide which rules go live.
pub async fn learning_loop(
    model: std::sync::Arc<dyn ModelClient>,
    store: Store,
    handle: String,
    every: Duration,
) {
    let mut ticker = tokio::time::interval(every);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        match store.refresh_stat_lessons(handle.clone()).await {
            Ok(active) => tracing::debug!(active, "statistics lessons refreshed"),
            Err(error) => tracing::warn!(%error, "statistics lessons failed"),
        }
        if let Err(error) = learn_once(&*model, &store).await {
            tracing::warn!(%error, "learning review failed");
        }
    }
}

#[derive(Debug, thiserror::Error)]
enum LearnError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Model(#[from] WriteError),
}

async fn learn_once(model: &dyn ModelClient, store: &Store) -> Result<(), LearnError> {
    let events = store.unreviewed_events().await?;
    let Some(last) = events.last().map(|event| event.id) else {
        return Ok(());
    };
    if events.len() < learn::MIN_EVENTS {
        return Ok(());
    }
    let rules = store.rules().await?;
    let changes = match learn::review(model, &events, &rules).await {
        Ok(changes) => changes,
        // Unusable output would come back the same next time: mark the batch reviewed.
        Err(
            error @ (WriteError::NoJson
            | WriteError::Shape(_)
            | WriteError::Model(CompleteError::Truncated(_))),
        ) => {
            tracing::warn!(%error, "learning review output unusable; skipping this batch");
            Vec::new()
        }
        Err(error) => return Err(error.into()),
    };
    let proposed = changes.len();
    let promoted = store.apply_review(changes, last).await?;
    tracing::info!(
        reviewed = events.len(),
        proposed,
        promoted = promoted.len(),
        "learning review"
    );
    Ok(())
}
