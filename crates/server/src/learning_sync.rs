//! Learning runs. A run is a task, so the timer and the "Learn now" button can never run two at
//! once: each run refreshes the statistics lessons, then asks the model to review any new
//! decisions. This service keeps the status the screen shows and the history of past runs.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use asterick_core::engine::write::WriteError;
use asterick_core::engine::{learn, profile};
use asterick_core::model::{CompleteError, GateSnapshot, Labelled, Lane, ModelClient, Purpose};
use asterick_core::providers::Router;
use asterick_core::store::{
    NewTask, OwnHandle, Pool, Store, StoreError, SyncFinish, SyncOutcome, SyncRun, SyncTrigger,
};
use asterick_core::tasks::{Done, Handler, Spec, TaskCtx, TaskError};
use async_trait::async_trait;
use chrono::{DateTime, Local, TimeDelta, Timelike, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::learning_eval;

/// Intervals the user may choose, in minutes.
/// A queue that cannot be reached is tried again after this.
const RETRY_AFTER: Duration = Duration::from_secs(30);
const INTERVALS: [u64; 5] = [15, 30, 60, 180, 360];
const DEFAULT_INTERVAL: u64 = 30;
/// The gate label the review queues under; the service finds its own entry by it.
const REVIEW_LABEL: &str = "Learning review";
/// After a restart an overdue run waits this long, so starting Asterick does not start generating.
const RESTART_DELAY: TimeDelta = TimeDelta::minutes(2);

const KIND: &str = "learning.sync";
const AUTO_KEY: &str = "learning.auto";
const EVERY_KEY: &str = "learning.every_minutes";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncState {
    Idle,
    /// Refreshing the statistics lessons.
    Stats,
    /// Waiting at the GPU gate behind other model work.
    Queued,
    /// The gate's pause before the review starts.
    Cooling,
    /// The model is generating.
    Reviewing,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActiveRun {
    pub trigger: SyncTrigger,
    pub started_at: DateTime<Utc>,
    /// Decisions the model is reviewing; unknown until the stats lessons are done.
    pub reviewing: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct SyncStatus {
    pub auto: bool,
    pub every_minutes: u64,
    pub min_events: usize,
    pub pending: usize,
    pub state: SyncState,
    /// What the review waits behind; set only while it is queued.
    pub behind: Option<String>,
    pub run: Option<ActiveRun>,
    pub last: Option<SyncRun>,
    pub last_learned_at: Option<DateTime<Utc>>,
    pub next_run_at: Option<DateTime<Utc>>,
    pub already_running: bool,
}

struct Live {
    auto: bool,
    every_minutes: u64,
    /// The next automatic run is one interval after this.
    anchor: DateTime<Utc>,
    run: Option<ActiveRun>,
}

struct Inner {
    store: Store,
    model: Arc<dyn ModelClient>,
    /// The router, when there is one: the voice profile is written through Relay's Claude.
    router: Option<Arc<Router>>,
    handle: OwnHandle,
    gate: watch::Receiver<GateSnapshot>,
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
        router: Option<Arc<Router>>,
        handle: OwnHandle,
        gate: watch::Receiver<GateSnapshot>,
    ) -> Result<Self, StoreError> {
        store.close_open_syncs().await?;
        let auto = store
            .setting(AUTO_KEY)
            .await?
            .is_none_or(|value| value != "false");
        let every_minutes = store
            .setting(EVERY_KEY)
            .await?
            .and_then(|value| value.parse().ok())
            .filter(|minutes| INTERVALS.contains(minutes))
            .unwrap_or(DEFAULT_INTERVAL);
        let now = Utc::now();
        let last_run = store.sync_history().await?.last.map(|run| run.finished_at);
        let every = interval(every_minutes);
        // Counting from the last run, but never sooner than the restart delay from now.
        let anchor = last_run.unwrap_or(now).max(now + RESTART_DELAY - every);
        Ok(Self(Arc::new(Inner {
            store,
            model,
            router,
            handle,
            gate,
            live: Mutex::new(Live {
                auto,
                every_minutes,
                anchor,
                run: None,
            }),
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
        let pending = self.0.store.count_unreviewed_events().await?;
        let history = self.0.store.sync_history().await?;
        let gate = self.0.gate.borrow().clone();
        let live = self.live();
        let (state, behind) = match &live.run {
            None => (SyncState::Idle, None),
            Some(run) if run.reviewing.is_none() => (SyncState::Stats, None),
            Some(_) => review_state(&gate),
        };
        Ok(SyncStatus {
            auto: live.auto,
            every_minutes: live.every_minutes,
            min_events: learn::MIN_EVENTS,
            pending,
            state,
            behind,
            run: live.run.clone(),
            last: history.last,
            last_learned_at: history.last_learned_at,
            next_run_at: next_run(&live),
            already_running: false,
        })
    }

    /// Saves the user's choice and moves the timer.
    pub async fn set_schedule(&self, auto: bool, every_minutes: u64) -> Result<(), StoreError> {
        if !INTERVALS.contains(&every_minutes) {
            return Err(StoreError::Invalid(format!(
                "learning can run every {INTERVALS:?} minutes, not {every_minutes}"
            )));
        }
        self.0.store.set_setting(AUTO_KEY, auto.to_string()).await?;
        self.0
            .store
            .set_setting(EVERY_KEY, every_minutes.to_string())
            .await?;
        {
            let mut live = self.live();
            live.auto = auto;
            live.every_minutes = every_minutes;
        }
        self.notify();
        Ok(())
    }

    /// Queues a run unless one is queued or running. Returns whether it queued one.
    pub async fn start(&self, trigger: SyncTrigger) -> Result<bool, StoreError> {
        let lane = match trigger {
            SyncTrigger::Manual => Lane::User,
            SyncTrigger::Auto => Lane::Background,
        };
        let task = NewTask::new(KIND, "Learning from your decisions", lane, Pool::of(lane))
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

    /// Starts a run whenever the schedule says so, until the process ends.
    pub async fn run_schedule(self) {
        let mut changes = self.changes();
        loop {
            let wait = next_run(&self.live())
                .map(|at| (at - Utc::now()).to_std().unwrap_or(Duration::ZERO));
            let due = async {
                match wait {
                    Some(wait) => tokio::time::sleep(wait).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                _ = changes.changed() => {}
                () = due => {
                    // A run that is already queued or running ends with a change that wakes
                    // this loop again.
                    match self.start(SyncTrigger::Auto).await {
                        Ok(true) => {}
                        Ok(false) => {
                            // `start` just announced a change itself; wait for the next one (the
                            // queued run ending), or this spins while that run cannot start.
                            changes.borrow_and_update();
                            let _ = changes.changed().await;
                        }
                        Err(error) => {
                            tracing::warn!(%error, "could not queue a learning run");
                            tokio::time::sleep(RETRY_AFTER).await;
                        }
                    }
                }
            }
        }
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
        let mut finish = blank(SyncOutcome::Waiting, None);
        if let Err(error) = self.learn(trigger, &mut finish).await {
            tracing::warn!(%error, "learning run failed");
            finish.outcome = SyncOutcome::Failed;
            finish.error = Some(
                error
                    .to_string()
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .to_owned(),
            );
        }
        tracing::info!(
            outcome = ?finish.outcome,
            reviewed = finish.reviewed,
            pending = finish.pending,
            "learning run"
        );
        unfinished.ended = true;
        if let Err(error) = self.0.store.finish_sync(id, finish).await {
            tracing::warn!(%error, "could not record the end of a learning run");
        }
    }

    fn begin_run(&self, trigger: SyncTrigger) -> LiveRun {
        self.live().run = Some(ActiveRun {
            trigger,
            started_at: Utc::now(),
            reviewing: None,
        });
        self.notify();
        LiveRun(self.clone())
    }

    fn end_run(&self) {
        {
            let mut live = self.live();
            live.run = None;
            live.anchor = Utc::now();
        }
        self.notify();
    }

    async fn learn(&self, trigger: SyncTrigger, finish: &mut SyncFinish) -> Result<(), LearnError> {
        let store = &self.0.store;
        finish.stats_active = store.refresh_stat_lessons(self.0.handle.clone()).await?;
        self.study_his_posts(trigger).await;
        finish.pending = store.count_unreviewed_events().await?;
        let events = store.unreviewed_events().await?;
        let Some(last) = events.last().map(|event| event.id) else {
            return Ok(());
        };
        if finish.pending < learn::MIN_EVENTS {
            return Ok(());
        }

        if let Some(run) = &mut self.live().run {
            run.reviewing = Some(events.len());
        }
        self.notify();
        let rules = store.rules().await?;
        let lane = match trigger {
            SyncTrigger::Manual => Lane::User,
            SyncTrigger::Auto => Lane::Background,
        };
        let model = Labelled::new(&*self.0.model, lane, REVIEW_LABEL).task(Purpose::Learn);
        let changes = match learn::review(&model, &events, &rules).await {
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
        let applied = store.apply_review(changes, last).await?;
        finish.reviewed = events.len();
        finish.pending = finish.pending.saturating_sub(events.len());
        finish.rules_added = applied.added;
        finish.rules_promoted = applied.promoted;
        finish.rules_retired = applied.retired;
        finish.outcome = if applied.added + applied.promoted + applied.retired > 0 {
            SyncOutcome::Learned
        } else {
            SyncOutcome::NoChanges
        };
        Ok(())
    }
}

impl LearningSync {
    /// Measures his posts, files the style defaults they support and builds a voice profile
    /// when one is due, then queues the offline test for whatever waits for it. A failure here
    /// is logged and leaves the rest of the run alone.
    async fn study_his_posts(&self, trigger: SyncTrigger) {
        let (store, lane) = (&self.0.store, lane_of(trigger));
        let study = Labelled::new(&*self.0.model, lane, "Studying his posts").task(Purpose::Study);
        let writer: Box<dyn ModelClient + '_> = match &self.0.router {
            Some(router) => learning_eval::voice_writer(router, lane),
            None => Box::new(study),
        };
        // A manual sync asks for a new profile unless one already waits for its test.
        let on_demand =
            trigger == SyncTrigger::Manual && !store.eval_waiting().await.unwrap_or(true);
        let prepared = match store.never_mention().await {
            Ok(never) => profile::prepare(&*writer, store, &self.0.handle, &never, on_demand)
                .await
                .map_err(|error| error.to_string()),
            Err(error) => Err(error.to_string()),
        };
        match prepared {
            Ok(prepared) => {
                if let Some(voice) = prepared.voice {
                    tracing::info!(voice, "built a candidate voice profile");
                }
            }
            Err(error) => tracing::warn!(%error, "could not study his posts"),
        }
        // Automatic runs test at night, when the GPU is free; a manual run tests at once.
        let night = (1..6).contains(&Local::now().hour());
        match store.eval_waiting().await {
            Ok(true) if trigger == SyncTrigger::Manual || night => {
                if let Err(error) = store.enqueue(learning_eval::task(lane)).await {
                    tracing::warn!(%error, "could not queue the offline test");
                }
            }
            Ok(_) => {}
            Err(error) => tracing::warn!(%error, "could not look for a candidate to test"),
        }
    }
}

fn lane_of(trigger: SyncTrigger) -> Lane {
    match trigger {
        SyncTrigger::Manual => Lane::User,
        SyncTrigger::Auto => Lane::Background,
    }
}

fn blank(outcome: SyncOutcome, error: Option<String>) -> SyncFinish {
    SyncFinish {
        outcome,
        reviewed: 0,
        pending: 0,
        rules_added: 0,
        rules_promoted: 0,
        rules_retired: 0,
        stats_active: 0,
        error,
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
            let finish = blank(
                SyncOutcome::Failed,
                Some("Stopped before it finished".into()),
            );
            if let Err(error) = store.finish_sync(id, finish).await {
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

#[derive(Debug, thiserror::Error)]
enum LearnError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Model(#[from] WriteError),
}

fn interval(minutes: u64) -> TimeDelta {
    TimeDelta::minutes(i64::try_from(minutes).unwrap_or(i64::MAX / 60_000))
}

/// Never while a run is active: its end moves the timer.
fn next_run(live: &Live) -> Option<DateTime<Utc>> {
    (live.auto && live.run.is_none()).then(|| live.anchor + interval(live.every_minutes))
}

/// Where the review is, read from the gate's queue.
fn review_state(gate: &GateSnapshot) -> (SyncState, Option<String>) {
    let ours = |entry: &asterick_core::model::GateEntry| entry.label == REVIEW_LABEL;
    if gate.running.as_ref().is_some_and(ours) {
        return (SyncState::Reviewing, None);
    }
    match gate.waiting.iter().position(ours) {
        None => (SyncState::Reviewing, None),
        Some(0) if gate.cooling_until.is_some() => (SyncState::Cooling, None),
        Some(_) => (
            SyncState::Queued,
            gate.running.as_ref().map(|running| running.label.clone()),
        ),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use asterick_core::model::{
        ChatEvent, ChatRequest, ChatStream, FinishReason, GatedModel, Message, ModelError,
    };
    use asterick_core::store::TaskFilter;
    use asterick_core::tasks::Runner;
    use async_trait::async_trait;
    use futures_util::stream;

    use super::*;

    /// Answers every request with an empty review, once released, and counts the requests.
    struct EmptyReview {
        calls: AtomicUsize,
        blocked: AtomicBool,
    }

    #[async_trait]
    impl ModelClient for EmptyReview {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            while self.blocked.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let events = [
                Ok(ChatEvent::TextDelta(r#"{"operations":[]}"#.into())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    fn model(blocked: bool) -> Arc<EmptyReview> {
        Arc::new(EmptyReview {
            calls: AtomicUsize::new(0),
            blocked: AtomicBool::new(blocked),
        })
    }

    async fn service(store: &Store, model: Arc<dyn ModelClient>) -> LearningSync {
        let (_, gate) = watch::channel(GateSnapshot::default());
        let sync = LearningSync::new(store.clone(), model, None, "me".into(), gate)
            .await
            .unwrap();
        Runner::new(store.clone(), vec![sync.handler()])
            .start()
            .await
            .unwrap();
        sync
    }

    async fn decide(store: &Store, count: usize) {
        for index in 0..count {
            let draft = store
                .create_draft(format!("draft {index}"), None)
                .await
                .unwrap();
            store.reject_draft(draft, None).await.unwrap();
        }
    }

    /// The status once no learning task is queued or running.
    async fn settled(store: &Store, sync: &LearningSync) -> SyncStatus {
        let mut changes = store.subscribe_tasks();
        let active = || TaskFilter {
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
        let sync = service(&store, model(false)).await;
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
    async fn too_few_decisions_wait_without_calling_the_model() {
        let store = Store::open_in_memory().unwrap();
        decide(&store, 4).await;
        let model = model(false);
        let sync = service(&store, model.clone()).await;
        sync.start(SyncTrigger::Manual).await.unwrap();
        let status = settled(&store, &sync).await;
        let last = status.last.unwrap();
        assert_eq!(last.outcome, "waiting");
        assert_eq!(status.pending, 4);
        assert_eq!(last.pending, 4);
        assert_eq!(model.calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn enough_decisions_are_reviewed_once_and_move_the_timer() {
        let store = Store::open_in_memory().unwrap();
        decide(&store, 12).await;
        let model = model(false);
        let sync = service(&store, model.clone()).await;
        let before = sync.status().await.unwrap().next_run_at.unwrap();
        sync.start(SyncTrigger::Manual).await.unwrap();
        let status = settled(&store, &sync).await;
        let last = status.last.unwrap();
        assert_eq!((last.outcome.as_str(), last.reviewed), ("no_changes", 12));
        assert_eq!(status.pending, 0);
        assert_eq!(model.calls.load(Ordering::SeqCst), 1);
        assert!(status.next_run_at.unwrap() > before);
    }

    #[tokio::test]
    async fn the_schedule_is_validated_saved_and_can_be_switched_off() {
        let store = Store::open_in_memory().unwrap();
        let sync = service(&store, model(false)).await;
        assert!(sync.set_schedule(true, 20).await.is_err());

        sync.set_schedule(false, 60).await.unwrap();
        assert!(sync.status().await.unwrap().next_run_at.is_none());

        let restarted = service(&store, model(false)).await;
        let status = restarted.status().await.unwrap();
        assert_eq!((status.auto, status.every_minutes), (false, 60));
    }

    #[tokio::test]
    async fn a_manual_run_behind_other_work_says_what_it_waits_for() {
        let store = Store::open_in_memory().unwrap();
        decide(&store, 10).await;
        let inner = model(true);
        let (_, temperature) = watch::channel(Some(70));
        let gated = Arc::new(GatedModel::new(inner.clone(), temperature));
        let sync = LearningSync::new(
            store.clone(),
            gated.clone(),
            None,
            "me".into(),
            gated.watch(),
        )
        .await
        .unwrap();
        Runner::new(store.clone(), vec![sync.handler()])
            .start()
            .await
            .unwrap();

        let drafting = tokio::spawn({
            let gated = gated.clone();
            async move {
                let model = Labelled::new(&*gated, Lane::Background, "Drafting a story");
                let messages = [Message::User {
                    content: "x".into(),
                }];
                let request = ChatRequest {
                    messages: &messages,
                    tools: &[],
                    max_tokens: 1,
                    json: false,
                    lane: Lane::Background,
                    label: "",
                    task: asterick_core::model::Purpose::Other,
                };
                model.chat(request).await.map(drop)
            }
        });
        while inner.calls.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }

        sync.start(SyncTrigger::Manual).await.unwrap();
        let mut changes = sync.changes();
        let status = loop {
            let status = sync.status().await.unwrap();
            if status.state == SyncState::Queued {
                break status;
            }
            changes.changed().await.unwrap();
        };
        assert_eq!(status.behind.as_deref(), Some("Drafting a story"));

        inner.blocked.store(false, Ordering::SeqCst);
        drafting.await.unwrap().unwrap();
        // The draft is done; the review is next, but the gate pauses before starting it.
        let status = loop {
            let status = sync.status().await.unwrap();
            if status.state == SyncState::Cooling {
                break status;
            }
            changes.changed().await.unwrap();
        };
        assert_eq!(status.behind, None);
    }
}
