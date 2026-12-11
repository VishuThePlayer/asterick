//! Durable tasks. A route queues a task and answers at once; a worker runs it and keeps the
//! result in the database, so the work outlives the page and the process that asked for it.
//!
//! Three workers each run one task at a time. `user` and `background` take model work by lane and
//! leave the GPU to the gate; `io` takes everything that never calls the model, so a slow X read
//! cannot hold up a generation. The X read ledger stays the only arbiter of X.

pub mod handlers;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use chrono::{DateTime, Local, TimeDelta, Utc};
use serde_json::Value;
use tokio::sync::Notify;

use crate::store::{Pool, RestartPolicy, Store, StoreError, Task, TaskState, Write};

/// A worker looks again this often, for tasks that were waiting for their `run_after`.
const TICK: Duration = Duration::from_secs(5);
/// How long a task waits after its first, second, … failed try. The last value repeats.
const BACKOFF: [TimeDelta; 2] = [TimeDelta::seconds(30), TimeDelta::minutes(2)];

/// What a kind does when asked to stop or to start again.
#[derive(Debug, Clone, Copy)]
pub struct Spec {
    pub kind: &'static str,
    /// Safe to run again from the start after a restart.
    pub requeue: bool,
    /// Its work may be dropped while it runs.
    pub cancellable: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum TaskError {
    /// Worth another try after a wait: Comma or the model server is not there right now.
    #[error("{0}")]
    Retry(String),
    /// Trying again would only repeat it, or spend more X reads.
    #[error("{0}")]
    Fatal(String),
}

impl From<StoreError> for TaskError {
    fn from(error: StoreError) -> Self {
        Self::Fatal(error.to_string())
    }
}

impl From<serde_json::Error> for TaskError {
    fn from(error: serde_json::Error) -> Self {
        Self::Fatal(error.to_string())
    }
}

/// What a handler finishes with.
pub struct Done {
    /// What the request that started the task used to answer with.
    pub result: Value,
    /// Saved in the same transaction as the end of the task.
    pub write: Option<Write>,
}

impl Done {
    pub fn of<T: serde::Serialize>(result: &T) -> Result<Self, TaskError> {
        Ok(Self {
            result: serde_json::to_value(result)?,
            write: None,
        })
    }
}

/// What a running handler may use of its own task.
pub struct TaskCtx {
    task: Task,
    store: Store,
}

impl TaskCtx {
    #[must_use]
    pub fn task(&self) -> &Task {
        &self.task
    }

    pub fn payload<T: serde::de::DeserializeOwned>(&self) -> Result<T, TaskError> {
        Ok(serde_json::from_value(self.task.payload.clone())?)
    }

    /// One short line for the screen, set at stage boundaries only.
    pub async fn progress(&self, line: &str) {
        if let Err(error) = self
            .store
            .set_task_progress(self.task.id, line.to_owned())
            .await
        {
            tracing::warn!(task = self.task.id, %error, "could not record task progress");
        }
    }
}

#[async_trait]
pub trait Handler: Send + Sync {
    fn spec(&self) -> Spec;

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError>;
}

#[derive(Debug, thiserror::Error)]
pub enum CancelError {
    #[error("task {0} does not exist")]
    Unknown(i64),
    #[error("the task is already {0}")]
    Over(TaskState),
    #[error("this cannot be stopped: its work has already started on X")]
    NotCancellable,
    #[error(transparent)]
    Store(#[from] StoreError),
}

pub struct Runner {
    store: Store,
    handlers: HashMap<&'static str, Arc<dyn Handler>>,
    /// Signals the handler of each running task to stop.
    running: Mutex<HashMap<i64, Arc<Notify>>>,
    /// Only a test moves it, to walk through a backoff without waiting.
    clock: fn() -> DateTime<Utc>,
}

impl Runner {
    #[must_use]
    pub fn new(store: Store, handlers: Vec<Arc<dyn Handler>>) -> Arc<Self> {
        Arc::new(Self {
            store,
            handlers: handlers
                .into_iter()
                .map(|handler| (handler.spec().kind, handler))
                .collect(),
            running: Mutex::default(),
            clock: Utc::now,
        })
    }

    /// Settles what the last process left running, then starts the three workers.
    pub async fn start(self: &Arc<Self>) -> Result<(), StoreError> {
        self.recover().await?;
        for pool in [Pool::User, Pool::Background, Pool::Io] {
            tokio::spawn(Arc::clone(self).work(pool));
        }
        Ok(())
    }

    /// Tasks that were running when the process stopped go back in the queue when their kind is
    /// safe to repeat, and fail with a plain reason otherwise.
    pub async fn recover(&self) -> Result<(), StoreError> {
        let policies = self
            .handlers
            .values()
            .map(|handler| {
                let spec = handler.spec();
                RestartPolicy {
                    kind: spec.kind,
                    requeue: spec.requeue,
                }
            })
            .collect();
        self.store.recover_tasks(policies, (self.clock)()).await
    }

    async fn work(self: Arc<Self>, pool: Pool) {
        let mut changes = self.store.subscribe_tasks();
        loop {
            match self.step(pool).await {
                Ok(true) => continue,
                Ok(false) => {}
                Err(error) => tracing::warn!(?pool, %error, "task worker could not read the queue"),
            }
            tokio::select! {
                () = tokio::time::sleep(TICK) => {}
                _ = changes.recv() => {}
            }
        }
    }

    /// Runs the next due task of `pool`, if there is one. Returns whether it ran one.
    pub async fn step(&self, pool: Pool) -> Result<bool, StoreError> {
        let Some(task) = self.store.claim_task(pool, (self.clock)()).await? else {
            return Ok(false);
        };
        self.run(task).await?;
        Ok(true)
    }

    async fn run(&self, task: Task) -> Result<(), StoreError> {
        let Some(handler) = self.handlers.get(task.kind.as_str()).cloned() else {
            return self
                .store
                .fail_task(task.id, format!("nothing handles {} tasks", task.kind))
                .await;
        };
        let stop = Arc::new(Notify::new());
        self.running().insert(task.id, Arc::clone(&stop));
        let ctx = TaskCtx {
            task: task.clone(),
            store: self.store.clone(),
        };
        // Dropping the handler's future is what cancels it: a gate slot it held is released and
        // every store write it made was a single transaction.
        let outcome = tokio::select! {
            outcome = handler.run(&ctx) => Some(outcome),
            () = stop.notified() => None,
        };
        self.running().remove(&task.id);
        match outcome {
            None => self.store.cancel_running_task(task.id).await,
            Some(Ok(done)) => {
                match self
                    .store
                    .finish_task(task.id, done.result, done.write)
                    .await
                {
                    Ok(_) => Ok(()),
                    Err(error) => self.store.fail_task(task.id, error.to_string()).await,
                }
            }
            Some(Err(TaskError::Retry(error))) if task.attempts < task.max_attempts => {
                let index = usize::try_from(task.attempts)
                    .unwrap_or(0)
                    .saturating_sub(1);
                let wait = BACKOFF[index.min(BACKOFF.len() - 1)];
                let again = (self.clock)() + wait;
                let progress = format!(
                    "Trying again at {}",
                    again.with_timezone(&Local).format("%H:%M")
                );
                self.store.retry_task(task.id, error, again, progress).await
            }
            Some(Err(TaskError::Retry(error) | TaskError::Fatal(error))) => {
                tracing::warn!(task = task.id, kind = task.kind, error, "task failed");
                self.store.fail_task(task.id, error).await
            }
        }
    }

    fn running(&self) -> std::sync::MutexGuard<'_, HashMap<i64, Arc<Notify>>> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stops a task. A queued one is simply cancelled; a running one has its work dropped, when
    /// its kind allows that.
    pub async fn cancel(&self, id: i64) -> Result<Task, CancelError> {
        let task = self.store.task(id).await?.ok_or(CancelError::Unknown(id))?;
        match task.state {
            TaskState::Queued if self.store.cancel_queued_task(id).await? => {}
            TaskState::Queued | TaskState::Running => {
                let cancellable = self
                    .handlers
                    .get(task.kind.as_str())
                    .is_some_and(|handler| handler.spec().cancellable);
                if !cancellable {
                    return Err(CancelError::NotCancellable);
                }
                if let Some(stop) = self.running().get(&id) {
                    stop.notify_one();
                }
            }
            state => return Err(CancelError::Over(state)),
        }
        self.store.task(id).await?.ok_or(CancelError::Unknown(id))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};

    use serde_json::json;
    use tokio::sync::Semaphore;

    use super::*;
    use crate::model::Lane;
    use crate::store::NewTask;

    static NOW: AtomicI64 = AtomicI64::new(0);
    /// The clock is shared, so the tests that move it take turns.
    static CLOCK_USERS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn clock() -> DateTime<Utc> {
        DateTime::from_timestamp(NOW.load(Ordering::SeqCst), 0).unwrap()
    }

    impl Runner {
        fn with_clock(mut self: Arc<Self>, clock: fn() -> DateTime<Utc>) -> Arc<Self> {
            Arc::get_mut(&mut self).unwrap().clock = clock;
            self
        }
    }

    /// Answers each run from a script, then waits to be let go when it has `hold` permits to wait
    /// for. Sets `dropped` when its future is dropped mid-run.
    struct Scripted {
        kind: &'static str,
        answers: Mutex<VecDeque<Result<Value, TaskError>>>,
        hold: Arc<Semaphore>,
        holds: bool,
        running: Arc<AtomicUsize>,
        calls: AtomicUsize,
        dropped: Arc<AtomicBool>,
    }

    impl Scripted {
        fn new(kind: &'static str, answers: Vec<Result<Value, TaskError>>) -> Arc<Self> {
            Arc::new(Self {
                kind,
                answers: Mutex::new(answers.into()),
                hold: Arc::new(Semaphore::new(0)),
                holds: false,
                running: Arc::default(),
                calls: AtomicUsize::new(0),
                dropped: Arc::default(),
            })
        }

        fn holding(
            kind: &'static str,
            hold: &Arc<Semaphore>,
            running: &Arc<AtomicUsize>,
        ) -> Arc<Self> {
            Arc::new(Self {
                kind,
                answers: Mutex::default(),
                hold: Arc::clone(hold),
                holds: true,
                running: Arc::clone(running),
                calls: AtomicUsize::new(0),
                dropped: Arc::default(),
            })
        }
    }

    /// Says its future was dropped, unless it was told the work finished.
    struct Interrupted<'a> {
        flag: &'a AtomicBool,
        finished: bool,
    }

    impl Drop for Interrupted<'_> {
        fn drop(&mut self) {
            if !self.finished {
                self.flag.store(true, Ordering::SeqCst);
            }
        }
    }

    #[async_trait]
    impl Handler for Scripted {
        fn spec(&self) -> Spec {
            Spec {
                kind: self.kind,
                requeue: true,
                cancellable: true,
            }
        }

        async fn run(&self, _: &TaskCtx) -> Result<Done, TaskError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.holds {
                let mut guard = Interrupted {
                    flag: &self.dropped,
                    finished: false,
                };
                self.running.fetch_add(1, Ordering::SeqCst);
                self.hold.acquire().await.unwrap().forget();
                self.running.fetch_sub(1, Ordering::SeqCst);
                guard.finished = true;
            }
            let answer = self.answers.lock().unwrap().pop_front();
            answer
                .unwrap_or(Ok(Value::Null))
                .and_then(|result| Done::of(&result))
        }
    }

    fn model_task(kind: &'static str, lane: Lane, tries: u32) -> NewTask {
        NewTask::new(kind, "Doing a thing", lane, Pool::of(lane)).tries(tries)
    }

    async fn wait_until(mut done: impl FnMut() -> bool) {
        tokio::time::timeout(Duration::from_secs(5), async {
            while !done() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn retry_twice_then_success_waits_30_seconds_then_2_minutes() {
        let _clock = CLOCK_USERS.lock().await;
        let store = Store::open_in_memory().unwrap();
        let retry = || Err(TaskError::Retry("Comma is not reachable".into()));
        let handler = Scripted::new("k", vec![retry(), retry(), Ok(json!({ "ok": true }))]);
        let runner = Runner::new(store.clone(), vec![handler.clone()]).with_clock(clock);
        let start = Utc::now() + TimeDelta::hours(1);
        NOW.store(start.timestamp(), Ordering::SeqCst);
        let (task, _) = store.enqueue(model_task("k", Lane::User, 3)).await.unwrap();

        assert!(runner.step(Pool::User).await.unwrap());
        let first = store.task(task.id).await.unwrap().unwrap();
        assert_eq!((first.state, first.attempts), (TaskState::Queued, 1));
        assert_eq!(first.run_after.timestamp() - start.timestamp(), 30);
        assert!(first.progress.unwrap().starts_with("Trying again at"));
        assert!(!runner.step(Pool::User).await.unwrap());

        NOW.fetch_add(30, Ordering::SeqCst);
        assert!(runner.step(Pool::User).await.unwrap());
        let second = store.task(task.id).await.unwrap().unwrap();
        assert_eq!(
            second.run_after.timestamp() - NOW.load(Ordering::SeqCst),
            120
        );

        NOW.fetch_add(120, Ordering::SeqCst);
        assert!(runner.step(Pool::User).await.unwrap());
        let done = store.task(task.id).await.unwrap().unwrap();
        assert_eq!((done.state, done.attempts), (TaskState::Done, 3));
        assert_eq!(done.result, Some(json!({ "ok": true })));
    }

    #[tokio::test]
    async fn a_fatal_error_fails_at_once_and_the_last_retry_fails_too() {
        let _clock = CLOCK_USERS.lock().await;
        let store = Store::open_in_memory().unwrap();
        let handler = Scripted::new(
            "k",
            vec![
                Err(TaskError::Fatal("the post is gone".into())),
                Err(TaskError::Retry("one".into())),
                Err(TaskError::Retry("two".into())),
                Err(TaskError::Retry("three".into())),
            ],
        );
        let runner = Runner::new(store.clone(), vec![handler]).with_clock(clock);
        let start = Utc::now() + TimeDelta::hours(1);
        NOW.store(start.timestamp(), Ordering::SeqCst);

        let (fatal, _) = store.enqueue(model_task("k", Lane::User, 3)).await.unwrap();
        runner.step(Pool::User).await.unwrap();
        let fatal = store.task(fatal.id).await.unwrap().unwrap();
        assert_eq!((fatal.state, fatal.attempts), (TaskState::Failed, 1));
        assert_eq!(fatal.error.as_deref(), Some("the post is gone"));

        let (tired, _) = store.enqueue(model_task("k", Lane::User, 3)).await.unwrap();
        for _ in 0..3 {
            NOW.fetch_add(300, Ordering::SeqCst);
            runner.step(Pool::User).await.unwrap();
        }
        let tired = store.task(tired.id).await.unwrap().unwrap();
        assert_eq!((tired.state, tired.attempts), (TaskState::Failed, 3));
        assert_eq!(tired.error.as_deref(), Some("three"));
    }

    #[tokio::test]
    async fn cancelling_a_running_task_drops_its_work() {
        let store = Store::open_in_memory().unwrap();
        let hold = Arc::new(Semaphore::new(0));
        let running = Arc::new(AtomicUsize::new(0));
        let handler = Scripted::holding("k", &hold, &running);
        let dropped = Arc::clone(&handler.dropped);
        let runner = Runner::new(store.clone(), vec![handler]);
        let (task, _) = store.enqueue(model_task("k", Lane::User, 1)).await.unwrap();

        let step = tokio::spawn({
            let runner = Arc::clone(&runner);
            async move { runner.step(Pool::User).await }
        });
        wait_until(|| running.load(Ordering::SeqCst) == 1).await;
        let cancelled = runner.cancel(task.id).await.unwrap();
        assert_eq!(cancelled.id, task.id);
        assert!(step.await.unwrap().unwrap());

        assert!(dropped.load(Ordering::SeqCst));
        assert_eq!(
            store.task(task.id).await.unwrap().unwrap().state,
            TaskState::Cancelled
        );
        assert!(matches!(
            runner.cancel(task.id).await,
            Err(CancelError::Over(TaskState::Cancelled))
        ));
    }

    #[tokio::test]
    async fn a_user_task_and_a_background_task_run_together_while_a_second_user_task_waits() {
        let store = Store::open_in_memory().unwrap();
        let hold = Arc::new(Semaphore::new(0));
        let running = Arc::new(AtomicUsize::new(0));
        let handler = Scripted::holding("k", &hold, &running);
        let runner = Runner::new(store.clone(), vec![handler.clone()]);
        let (first, _) = store.enqueue(model_task("k", Lane::User, 1)).await.unwrap();
        let (second, _) = store.enqueue(model_task("k", Lane::User, 1)).await.unwrap();
        let (scheduled, _) = store
            .enqueue(model_task("k", Lane::Background, 1))
            .await
            .unwrap();
        runner.start().await.unwrap();

        wait_until(|| running.load(Ordering::SeqCst) == 2).await;
        let state = |id| {
            let store = store.clone();
            async move { store.task(id).await.unwrap().unwrap().state }
        };
        assert_eq!(state(first.id).await, TaskState::Running);
        assert_eq!(state(scheduled.id).await, TaskState::Running);
        assert_eq!(state(second.id).await, TaskState::Queued);

        hold.add_permits(3);
        wait_until(|| {
            handler.calls.load(Ordering::SeqCst) == 3 && running.load(Ordering::SeqCst) == 0
        })
        .await;
        let mut changes = store.subscribe_tasks();
        while state(second.id).await != TaskState::Done {
            let _ = changes.recv().await;
        }
    }

    #[tokio::test]
    async fn a_queued_task_is_cancelled_without_running_and_a_kind_nobody_handles_fails() {
        let store = Store::open_in_memory().unwrap();
        let handler = Scripted::new("k", vec![]);
        let runner = Runner::new(store.clone(), vec![handler.clone()]);
        let (queued, _) = store.enqueue(model_task("k", Lane::User, 1)).await.unwrap();
        assert_eq!(
            runner.cancel(queued.id).await.unwrap().state,
            TaskState::Cancelled
        );
        assert!(!runner.step(Pool::User).await.unwrap());
        assert_eq!(handler.calls.load(Ordering::SeqCst), 0);

        let (orphan, _) = store
            .enqueue(model_task("gone", Lane::User, 1))
            .await
            .unwrap();
        runner.step(Pool::User).await.unwrap();
        let orphan = store.task(orphan.id).await.unwrap().unwrap();
        assert_eq!(orphan.state, TaskState::Failed);
        assert!(matches!(
            runner.cancel(9999).await,
            Err(CancelError::Unknown(9999))
        ));
    }
}
