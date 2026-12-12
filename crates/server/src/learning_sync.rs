//! Learning runs. A run is a task, so two "Sync now" presses can never run two at once; there is
//! no timer any more. The work itself is `asterick_core::engine::learn::run`; this service queues it, keeps the
//! status the screen shows and the history of past runs, and has the reviewer measured again
//! when it is due.

use std::sync::{Arc, Mutex, PoisonError};

use asterick_core::engine::learn;
use asterick_core::model::{Lane, ModelClient};
use asterick_core::store::{
    NewTask, OwnHandle, Pool, Store, StoreError, SyncFinish, SyncOutcome, SyncRun, SyncTrigger,
};
use asterick_core::tasks::{Done, Handler, Spec, TaskCtx, TaskError};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::calibrate;

const KIND: &str = "learning.sync";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncState {
    Idle,
    Running,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActiveRun {
    pub trigger: SyncTrigger,
    pub started_at: DateTime<Utc>,
    /// What the run is doing now, in plain words.
    pub step: &'static str,
}

#[derive(Debug, Serialize)]
pub struct SyncStatus {
    pub state: SyncState,
    pub run: Option<ActiveRun>,
    pub last: Option<SyncRun>,
    pub last_learned_at: Option<DateTime<Utc>>,
    pub already_running: bool,
}

struct Live {
    run: Option<ActiveRun>,
}

struct Inner {
    store: Store,
    /// The router: each step of a run asks under its own purpose.
    model: Arc<dyn ModelClient>,
    handle: OwnHandle,
    live: Mutex<Live>,
    /// Fires on every change a screen or the timer should look at again.
    changed: watch::Sender<()>,
}

#[derive(Clone)]
pub struct LearningSync(Arc<Inner>);

impl LearningSync {
    pub async fn new(
        store: Store,
        model: Arc<dyn ModelClient>,
        handle: OwnHandle,
    ) -> Result<Self, StoreError> {
        store.close_open_syncs().await?;
        Ok(Self(Arc::new(Inner {
            store,
            model,
            handle,
            live: Mutex::new(Live { run: None }),
            changed: watch::channel(()).0,
        })))
    }

    /// Wakes whenever the status changed.
    #[must_use]
    pub fn changes(&self) -> watch::Receiver<()> {
        self.0.changed.subscribe()
    }

    fn live(&self) -> std::sync::MutexGuard<'_, Live> {
        self.0.live.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn notify(&self) {
        self.0.changed.send_replace(());
    }

    pub async fn status(&self) -> Result<SyncStatus, StoreError> {
        let history = self.0.store.sync_history().await?;
        let live = self.live();
        Ok(SyncStatus {
            state: if live.run.is_some() {
                SyncState::Running
            } else {
                SyncState::Idle
            },
            run: live.run.clone(),
            last: history.last,
            last_learned_at: history.last_learned_at,
            already_running: false,
        })
    }

    /// Queues a run unless one is queued or running. Returns whether it queued one.
    pub async fn start(&self, trigger: SyncTrigger) -> Result<bool, StoreError> {
        let lane = lane_of(trigger);
        let task = NewTask::new(KIND, "Learning from your posts", lane, Pool::of(lane))
            .payload(serde_json::json!({ "trigger": trigger }))
            .deduped_on(KIND);
        let (_, deduped) = self.0.store.enqueue(task).await?;
        self.notify();
        Ok(!deduped)
    }

    /// The task kind that does the work.
    #[must_use]
    pub fn handler(&self) -> Arc<dyn Handler> {
        Arc::new(self.clone())
    }

    async fn record_run(&self, trigger: SyncTrigger) {
        let id = match self.0.store.begin_sync(trigger).await {
            Ok(id) => id,
            Err(error) => {
                tracing::warn!(%error, "could not record a learning run");
                return;
            }
        };
        let mut unfinished = Unfinished {
            store: self.0.store.clone(),
            id,
            ended: false,
        };
        let finish = match self.learn(trigger).await {
            Ok(finish) => finish,
            Err(error) => {
                tracing::warn!(%error, "learning run failed");
                failed(error.to_string().lines().next().unwrap_or_default())
            }
        };
        tracing::info!(outcome = ?finish.outcome, summary = finish.summary, "learning run");
        unfinished.ended = true;
        if let Err(error) = self.0.store.finish_sync(id, finish).await {
            tracing::warn!(%error, "could not record the end of a learning run");
        }
    }

    fn begin_run(&self, trigger: SyncTrigger) -> LiveRun {
        self.live().run = Some(ActiveRun {
            trigger,
            started_at: Utc::now(),
            step: "Starting",
        });
        self.notify();
        LiveRun(self.clone())
    }

    fn end_run(&self) {
        self.live().run = None;
        self.notify();
    }

    /// One learning pass, and the reviewer's measurement queued behind it when that is due.
    async fn learn(&self, trigger: SyncTrigger) -> Result<SyncFinish, StoreError> {
        let store = &self.0.store;
        let lane = lane_of(trigger);
        let ctx = learn::Ctx {
            model: &*self.0.model,
            store,
            handle: &self.0.handle,
            lane,
            asked: trigger == SyncTrigger::Manual,
        };
        let report = learn::run(&ctx, &|step| {
            if let Some(run) = &mut self.live().run {
                run.step = step;
            }
            self.notify();
        })
        .await?;
        if store.reviewer_due().await? {
            store.enqueue(calibrate::task(lane)).await?;
        }
        Ok(SyncFinish {
            outcome: if report.changed() {
                SyncOutcome::Learned
            } else {
                SyncOutcome::NoChanges
            },
            reviewed: 0,
            rules_added: report.defaults,
            rules_promoted: report.rules_promoted,
            rules_retired: report.rules_retired,
            summary: report.summary(),
            error: None,
        })
    }
}

fn lane_of(trigger: SyncTrigger) -> Lane {
    match trigger {
        SyncTrigger::Manual => Lane::User,
        SyncTrigger::Auto => Lane::Background,
    }
}

fn failed(error: &str) -> SyncFinish {
    SyncFinish {
        outcome: SyncOutcome::Failed,
        reviewed: 0,
        rules_added: 0,
        rules_promoted: 0,
        rules_retired: 0,
        summary: format!("The run failed: {error}"),
        error: Some(error.to_owned()),
    }
}

/// The screen's "running" state, for as long as the task's work is alive, however it ends.
struct LiveRun(LearningSync);

impl Drop for LiveRun {
    fn drop(&mut self) {
        self.0.end_run();
    }
}

/// A run whose task was cancelled never reaches the end of its work; this closes its history row.
struct Unfinished {
    store: Store,
    id: i64,
    ended: bool,
}

impl Drop for Unfinished {
    fn drop(&mut self) {
        if self.ended {
            return;
        }
        let (store, id) = (self.store.clone(), self.id);
        tokio::spawn(async move {
            if let Err(error) = store
                .finish_sync(id, failed("Stopped before it finished"))
                .await
            {
                tracing::warn!(%error, "could not close a stopped learning run");
            }
        });
    }
}

#[derive(Deserialize)]
struct Payload {
    trigger: SyncTrigger,
}

#[async_trait]
impl Handler for LearningSync {
    fn spec(&self) -> Spec {
        Spec {
            kind: KIND,
            requeue: false,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let Payload { trigger } = ctx.payload()?;
        let _live = self.begin_run(trigger);
        self.record_run(trigger).await;
        Done::of(&())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use asterick_core::model::{ChatRequest, ChatStream, ModelError};
    use asterick_core::store::TaskFilter;
    use asterick_core::tasks::Runner;

    use super::*;

    /// Counts the requests and answers none: a run with nothing to study must not ask.
    struct Silent(AtomicUsize);

    #[async_trait]
    impl ModelClient for Silent {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Err(ModelError::Unavailable("no model in this test".to_owned()))
        }
    }

    async fn service(store: &Store, model: Arc<Silent>) -> LearningSync {
        let sync = LearningSync::new(store.clone(), model, "me".into())
            .await
            .unwrap();
        Runner::new(store.clone(), vec![sync.handler()])
            .start()
            .await
            .unwrap();
        sync
    }

    /// The status once no learning run is queued or running.
    async fn settled(store: &Store, sync: &LearningSync) -> SyncStatus {
        let mut changes = store.subscribe_tasks();
        let active = || TaskFilter {
            kind: Some(KIND.to_owned()),
            state: Some("active".into()),
            ..TaskFilter::default()
        };
        while !store.tasks(active()).await.unwrap().is_empty() {
            let _ = changes.recv().await;
        }
        sync.status().await.unwrap()
    }

    #[tokio::test]
    async fn a_second_start_while_a_run_is_active_starts_nothing() {
        let store = Store::open_in_memory().unwrap();
        let sync = service(&store, Arc::new(Silent(AtomicUsize::new(0)))).await;
        let started = [
            sync.start(SyncTrigger::Manual).await.unwrap(),
            sync.start(SyncTrigger::Manual).await.unwrap(),
            sync.start(SyncTrigger::Auto).await.unwrap(),
        ];
        assert_eq!(started, [true, false, false]);
        let status = settled(&store, &sync).await;
        assert_eq!(status.last.unwrap().trigger, "manual");
    }

    #[tokio::test]
    async fn a_run_with_nothing_new_says_so_and_never_waits() {
        let store = Store::open_in_memory().unwrap();
        let model = Arc::new(Silent(AtomicUsize::new(0)));
        let sync = service(&store, model.clone()).await;
        sync.start(SyncTrigger::Auto).await.unwrap();
        let status = settled(&store, &sync).await;
        let last = status.last.unwrap();
        assert_eq!(last.outcome, "no_changes");
        assert_eq!(
            last.summary.as_deref(),
            Some("Measured 0 posts. Nothing new since the last run.")
        );
        assert_eq!(model.0.load(Ordering::SeqCst), 0);
    }
}
