//! Durable tasks: the rows behind long actions. A task outlives the page that asked for it and
//! the process that ran it; the runner in `crate::tasks` claims rows from here.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;
use serde_json::Value;

use super::{Store, StoreError};
use crate::model::Lane;

/// A background task waits this long after a restart, so starting Asterick does not start
/// generating.
const RESTART_DELAY: TimeDelta = TimeDelta::minutes(2);
const DONE_KEPT: TimeDelta = TimeDelta::days(14);
const FAILED_KEPT: TimeDelta = TimeDelta::days(30);
/// Results that are also stored in the tables they wrote to are not kept twice for long.
const DUPLICATE_RESULT_KEPT: TimeDelta = TimeDelta::days(2);
pub const STOPPED: &str = "Asterick stopped during this. Press it again.";

macro_rules! text_enum {
    ($name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        impl $name {
            pub(crate) fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $text),+ }
            }
        }

        impl FromSql for $name {
            fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
                match value.as_str()? {
                    $($text => Ok(Self::$variant),)+
                    other => Err(FromSqlError::Other(
                        format!("unknown {} {other:?}", stringify!($name)).into(),
                    )),
                }
            }
        }
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskState {
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

text_enum!(TaskState {
    Queued => "queued",
    Running => "running",
    Done => "done",
    Failed => "failed",
    Cancelled => "cancelled",
});

impl std::fmt::Display for TaskState {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Which worker takes a task. `User` and `Background` are the lanes of model work; `Io` is
/// everything that never calls the model, so a slow read cannot hold up a generation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Pool {
    User,
    Background,
    Io,
}

text_enum!(Pool {
    User => "user",
    Background => "background",
    Io => "io",
});

impl Pool {
    /// The pool that runs model work in `lane`.
    #[must_use]
    pub fn of(lane: Lane) -> Self {
        match lane {
            Lane::Background => Self::Background,
            Lane::User | Lane::Interactive => Self::User,
        }
    }
}

fn lane_name(lane: Lane) -> &'static str {
    match lane {
        Lane::Background => "background",
        Lane::User | Lane::Interactive => "user",
    }
}

fn parse_lane(name: &str) -> Lane {
    if name == "user" {
        Lane::User
    } else {
        Lane::Background
    }
}

/// What a caller asks for. The runner and the store fill in the rest.
#[derive(Debug, Clone)]
pub struct NewTask {
    pub kind: &'static str,
    /// The line the UI shows: "Suggesting replies to @handle".
    pub title: String,
    pub payload: Value,
    /// How a screen finds its work again: `candidate:<post id>`, `story:<id>`, `draft:<id>`.
    pub owner: Option<String>,
    /// While a task with this key is queued or running, asking again returns that task.
    pub dedupe_key: Option<String>,
    pub lane: Lane,
    pub pool: Pool,
    pub max_attempts: u32,
    /// How long it waits before a worker may take it.
    pub delay: chrono::TimeDelta,
}

impl NewTask {
    /// A task that runs once, with no input, owner or key.
    #[must_use]
    pub fn new(kind: &'static str, title: impl Into<String>, lane: Lane, pool: Pool) -> Self {
        Self {
            kind,
            title: title.into(),
            payload: Value::Null,
            owner: None,
            dedupe_key: None,
            lane,
            pool,
            max_attempts: 1,
            delay: chrono::TimeDelta::zero(),
        }
    }

    /// A worker takes it this long from now, so a burst of the same work becomes one task.
    #[must_use]
    pub fn delayed(self, delay: chrono::TimeDelta) -> Self {
        Self { delay, ..self }
    }

    #[must_use]
    pub fn payload(self, payload: Value) -> Self {
        Self { payload, ..self }
    }

    /// Names who the work is for, and makes asking again before it ends one task.
    #[must_use]
    pub fn owned_by(self, owner: String) -> Self {
        Self {
            dedupe_key: Some(owner.clone()),
            owner: Some(owner),
            ..self
        }
    }

    /// A key of its own, when the work is not what its owner has one of.
    #[must_use]
    pub fn deduped_on(self, key: impl Into<String>) -> Self {
        Self {
            dedupe_key: Some(key.into()),
            ..self
        }
    }

    #[must_use]
    pub fn tries(self, max_attempts: u32) -> Self {
        Self {
            max_attempts,
            ..self
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Task {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub owner: Option<String>,
    pub lane: Lane,
    pub pool: Pool,
    pub state: TaskState,
    pub progress: Option<String>,
    /// What the request that started the task used to answer with.
    pub result: Option<Value>,
    pub error: Option<String>,
    pub attempts: u32,
    pub max_attempts: u32,
    pub run_after: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
    #[serde(skip)]
    pub payload: Value,
}

/// What a screen needs to know of a change; the result is fetched, not pushed.
#[derive(Debug, Clone, Serialize)]
pub struct TaskEvent {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub owner: Option<String>,
    pub state: TaskState,
    pub progress: Option<String>,
}

/// The domain write a task finishes with, committed together with its result so a crash cannot
/// leave the rows saved and the task queued again.
#[derive(Debug)]
pub enum Write {
    /// The options kept for a post, and the candidate marked as suggested.
    ReplySuggestions {
        parent_id: String,
        kept: Vec<(String, String)>,
        /// The writer step that wrote them, when one was recorded.
        step_id: Option<i64>,
    },
}

#[derive(Debug, Default)]
pub struct TaskFilter {
    pub kind: Option<String>,
    /// `active` means queued or running.
    pub state: Option<String>,
    pub owner: Option<String>,
    pub limit: Option<usize>,
}

/// How a kind behaves when the process stops while it runs.
#[derive(Debug, Clone, Copy)]
pub struct RestartPolicy {
    pub kind: &'static str,
    pub requeue: bool,
}

const COLUMNS: &str = "id, kind, title, owner, lane, pool, state, progress, result, error,
    attempts, max_attempts, run_after, created_at, started_at, finished_at, payload";

fn json(value: ValueRef<'_>) -> FromSqlResult<Value> {
    serde_json::from_str(value.as_str()?).map_err(|e| FromSqlError::Other(Box::new(e)))
}

fn task_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    let lane: String = row.get(4)?;
    let result = match row.get_ref(8)? {
        ValueRef::Null => None,
        text => Some(json(text)?),
    };
    Ok(Task {
        id: row.get(0)?,
        kind: row.get(1)?,
        title: row.get(2)?,
        owner: row.get(3)?,
        lane: parse_lane(&lane),
        pool: row.get(5)?,
        state: row.get(6)?,
        progress: row.get(7)?,
        result,
        error: row.get(9)?,
        attempts: row.get(10)?,
        max_attempts: row.get(11)?,
        run_after: row.get(12)?,
        created_at: row.get(13)?,
        started_at: row.get(14)?,
        finished_at: row.get(15)?,
        payload: json(row.get_ref(16)?)?,
    })
}

fn task_in(conn: &Connection, id: i64) -> rusqlite::Result<Option<Task>> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM tasks WHERE id = ?1"),
        [id],
        task_from_row,
    )
    .optional()
}

/// The newest task of `kind` for `owner`, which is how a candidate row finds its work.
pub(super) fn latest_task(
    conn: &Connection,
    owner: &str,
    kind: &str,
) -> rusqlite::Result<Option<Task>> {
    conn.query_row(
        &format!(
            "SELECT {COLUMNS} FROM tasks WHERE owner = ?1 AND kind = ?2 ORDER BY id DESC LIMIT 1"
        ),
        params![owner, kind],
        task_from_row,
    )
    .optional()
}

impl Store {
    /// Notified on every change to a task.
    #[must_use]
    pub fn subscribe_tasks(&self) -> tokio::sync::broadcast::Receiver<TaskEvent> {
        self.tasks.subscribe()
    }

    fn announce(&self, task: &Task) {
        // No listener is fine: screens fetch the active tasks when they connect.
        let _ = self.tasks.send(TaskEvent {
            id: task.id,
            kind: task.kind.clone(),
            title: task.title.clone(),
            owner: task.owner.clone(),
            state: task.state,
            progress: task.progress.clone(),
        });
    }

    async fn changed(&self, id: i64) -> Result<Option<Task>, StoreError> {
        let task = self.task(id).await?;
        if let Some(task) = &task {
            self.announce(task);
        }
        Ok(task)
    }

    /// Queues a task. Returns the open task with the same key instead when there is one, and
    /// whether that happened. A user asking for work the schedule queued moves it to the user's
    /// lane: they get the scheduled one sooner, not a second one.
    pub async fn enqueue(&self, new: NewTask) -> Result<(Task, bool), StoreError> {
        let (task, deduped) = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let now = Utc::now();
                let inserted = tx.execute(
                    "INSERT INTO tasks (kind, title, payload, owner, dedupe_key, lane, pool, state,
                                        max_attempts, run_after, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'queued', ?8, ?10, ?9)
                     ON CONFLICT DO NOTHING",
                    params![
                        new.kind,
                        new.title,
                        new.payload.to_string(),
                        new.owner,
                        new.dedupe_key,
                        lane_name(new.lane),
                        new.pool.as_str(),
                        new.max_attempts,
                        now,
                        now + new.delay,
                    ],
                )?;
                let (id, deduped) = if inserted == 1 {
                    (tx.last_insert_rowid(), false)
                } else {
                    let id: i64 = tx.query_row(
                        "SELECT id FROM tasks
                         WHERE dedupe_key = ?1 AND state IN ('queued', 'running')",
                        [&new.dedupe_key],
                        |row| row.get(0),
                    )?;
                    if lane_name(new.lane) == "user" {
                        tx.execute(
                            "UPDATE tasks SET lane = 'user', pool = 'user'
                             WHERE id = ?1 AND state = 'queued' AND pool = 'background'",
                            [id],
                        )?;
                    }
                    (id, true)
                };
                let task = task_in(&tx, id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
                tx.commit()?;
                Ok((task, deduped))
            })
            .await?;
        self.announce(&task);
        Ok((task, deduped))
    }

    /// Takes the oldest task of `pool` that is due, in one statement so two workers cannot take
    /// the same one.
    pub async fn claim_task(
        &self,
        pool: Pool,
        now: DateTime<Utc>,
    ) -> Result<Option<Task>, StoreError> {
        let task = self
            .call(move |conn| {
                Ok(conn
                    .query_row(
                        &format!(
                            "UPDATE tasks SET state = 'running', started_at = ?2,
                                 attempts = attempts + 1, progress = NULL
                             WHERE id = (SELECT id FROM tasks
                                         WHERE pool = ?1 AND state = 'queued' AND run_after <= ?2
                                         ORDER BY id LIMIT 1)
                             RETURNING {COLUMNS}"
                        ),
                        params![pool.as_str(), now],
                        task_from_row,
                    )
                    .optional()?)
            })
            .await?;
        if let Some(task) = &task {
            self.announce(task);
        }
        Ok(task)
    }

    pub async fn set_task_progress(&self, id: i64, line: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE tasks SET progress = ?2 WHERE id = ?1 AND state = 'running'",
                params![id, line],
            )?;
            Ok(())
        })
        .await?;
        self.changed(id).await?;
        Ok(())
    }

    /// Stores the result and the domain write together. Returns false, writing nothing, when the
    /// task is no longer running: it was cancelled while its last step finished.
    pub async fn finish_task(
        &self,
        id: i64,
        result: Value,
        write: Option<Write>,
    ) -> Result<bool, StoreError> {
        let finished = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let running: bool = tx.query_row(
                    "SELECT state = 'running' FROM tasks WHERE id = ?1",
                    [id],
                    |row| row.get(0),
                )?;
                if !running {
                    return Ok(false);
                }
                if let Some(write) = write {
                    apply(&tx, write)?;
                }
                tx.execute(
                    "UPDATE tasks SET state = 'done', result = ?2, progress = NULL, error = NULL,
                         finished_at = ?3
                     WHERE id = ?1",
                    params![id, result.to_string(), Utc::now()],
                )?;
                tx.commit()?;
                Ok(true)
            })
            .await?;
        self.changed(id).await?;
        Ok(finished)
    }

    pub async fn fail_task(&self, id: i64, error: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE tasks SET state = 'failed', error = ?2, progress = NULL, finished_at = ?3
                 WHERE id = ?1 AND state IN ('queued', 'running')",
                params![id, error, Utc::now()],
            )?;
            Ok(())
        })
        .await?;
        self.changed(id).await?;
        Ok(())
    }

    /// Puts a running task back in the queue to be tried again at `run_after`.
    pub async fn retry_task(
        &self,
        id: i64,
        error: String,
        run_after: DateTime<Utc>,
        progress: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE tasks SET state = 'queued', error = ?2, run_after = ?3, progress = ?4
                 WHERE id = ?1 AND state = 'running'",
                params![id, error, run_after, progress],
            )?;
            Ok(())
        })
        .await?;
        self.changed(id).await?;
        Ok(())
    }

    /// Cancels a task nobody has claimed. Returns false when it is already running or over.
    pub async fn cancel_queued_task(&self, id: i64) -> Result<bool, StoreError> {
        let cancelled = self
            .call(move |conn| {
                Ok(conn.execute(
                    "UPDATE tasks SET state = 'cancelled', progress = NULL, finished_at = ?2
                     WHERE id = ?1 AND state = 'queued'",
                    params![id, Utc::now()],
                )? == 1)
            })
            .await?;
        self.changed(id).await?;
        Ok(cancelled)
    }

    /// Ends a running task whose work was dropped.
    pub async fn cancel_running_task(&self, id: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE tasks SET state = 'cancelled', progress = NULL, finished_at = ?2
                 WHERE id = ?1 AND state = 'running'",
                params![id, Utc::now()],
            )?;
            Ok(())
        })
        .await?;
        self.changed(id).await?;
        Ok(())
    }

    /// Removes a finished pasted-link reply task, so its card goes. Returns false when it is not
    /// one, or still working.
    pub async fn dismiss_link_task(&self, id: i64) -> Result<bool, StoreError> {
        self.call(move |conn| {
            Ok(conn.execute(
                "DELETE FROM tasks WHERE id = ?1 AND kind = 'reply.suggest_url'
                   AND state IN ('done', 'failed', 'cancelled')",
                params![id],
            )? == 1)
        })
        .await
    }

    pub async fn task(&self, id: i64) -> Result<Option<Task>, StoreError> {
        self.call(move |conn| Ok(task_in(conn, id)?)).await
    }

    /// Newest first.
    pub async fn tasks(&self, filter: TaskFilter) -> Result<Vec<Task>, StoreError> {
        self.call(move |conn| {
            let active = filter.state.as_deref() == Some("active");
            let mut statement = conn.prepare_cached(&format!(
                "SELECT {COLUMNS} FROM tasks
                 WHERE (?1 IS NULL OR kind = ?1)
                   AND (?2 IS NULL OR state = ?2)
                   AND (?3 = 0 OR state IN ('queued', 'running'))
                   AND (?4 IS NULL OR owner = ?4)
                 ORDER BY id DESC LIMIT ?5"
            ))?;
            let state = filter.state.filter(|_| !active);
            let limit = i64::try_from(filter.limit.unwrap_or(100)).unwrap_or(i64::MAX);
            let rows = statement.query_map(
                params![filter.kind, state, active, filter.owner, limit],
                task_from_row,
            )?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Run once at start-up, before the workers: settles what the last process left running.
    /// A kind that is safe to repeat goes back in the queue while it has tries left; the others
    /// fail, and so does anything whose kind has no handler now.
    pub async fn recover_tasks(
        &self,
        policies: Vec<RestartPolicy>,
        now: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let open: Vec<(i64, String, String, String, bool, u32, u32)> = tx
                .prepare(
                    "SELECT id, kind, lane, pool, state = 'running', attempts, max_attempts
                     FROM tasks WHERE state IN ('queued', 'running')",
                )?
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ))
                })?
                .collect::<rusqlite::Result<_>>()?;
            for (id, kind, lane, pool, running, attempts, max_attempts) in open {
                let Some(policy) = policies.iter().find(|policy| policy.kind == kind) else {
                    fail_in(&tx, id, &format!("nothing handles {kind} tasks now"), now)?;
                    continue;
                };
                if !running {
                    continue;
                }
                if policy.requeue && attempts < max_attempts {
                    let wait = if pool == "io" || lane == "user" {
                        TimeDelta::zero()
                    } else {
                        RESTART_DELAY
                    };
                    tx.execute(
                        "UPDATE tasks SET state = 'queued', progress = NULL, run_after = ?2
                         WHERE id = ?1",
                        params![id, now + wait],
                    )?;
                } else {
                    fail_in(&tx, id, STOPPED, now)?;
                }
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }
}

fn fail_in(
    tx: &Transaction<'_>,
    id: i64,
    error: &str,
    now: DateTime<Utc>,
) -> rusqlite::Result<usize> {
    tx.execute(
        "UPDATE tasks SET state = 'failed', error = ?2, progress = NULL, finished_at = ?3
         WHERE id = ?1",
        params![id, error, now],
    )
}

fn apply(tx: &Transaction<'_>, write: Write) -> rusqlite::Result<()> {
    match write {
        Write::ReplySuggestions {
            parent_id,
            kept,
            step_id,
        } => save_suggestions(tx, &parent_id, &kept, step_id),
    }
}

/// Keeps reply options for a post and marks the candidate as suggested.
pub(super) fn save_suggestions(
    conn: &rusqlite::Connection,
    parent_id: &str,
    kept: &[(String, String)],
    step_id: Option<i64>,
) -> rusqlite::Result<()> {
    let now = Utc::now();
    for (kind, text) in kept {
        conn.execute(
            "INSERT INTO reply_suggestions (parent_id, kind, text, created_at, step_id)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![parent_id, kind, text, now, step_id],
        )?;
    }
    conn.execute(
        "UPDATE reply_candidates SET state = 'suggested'
         WHERE post_id = ?1 AND state IN ('open', 'suggested')",
        [parent_id],
    )?;
    Ok(())
}

impl Store {
    /// Keeps the options one write round of the autopilot wrote, with that round's writer step.
    pub async fn save_reply_options(
        &self,
        parent_id: String,
        kept: Vec<(String, String)>,
        step_id: Option<i64>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| Ok(save_suggestions(conn, &parent_id, &kept, step_id)?))
            .await
    }
}

/// Retention, inside the daily prune. Returns how many tasks were removed.
pub(super) fn prune(tx: &Transaction<'_>, now: DateTime<Utc>) -> rusqlite::Result<usize> {
    let removed = tx.execute(
        "DELETE FROM tasks WHERE (state IN ('done', 'cancelled') AND finished_at < ?1)
                              OR (state = 'failed' AND finished_at < ?2)",
        params![now - DONE_KEPT, now - FAILED_KEPT],
    )?;
    tx.execute(
        "UPDATE tasks SET result = NULL
         WHERE kind LIKE 'engine.%' AND result IS NOT NULL AND finished_at < ?1",
        [now - DUPLICATE_RESULT_KEPT],
    )?;
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new(kind: &'static str, key: Option<&str>, lane: Lane) -> NewTask {
        NewTask {
            kind,
            title: "Doing a thing".into(),
            payload: serde_json::json!({ "n": 1 }),
            owner: Some("candidate:1".into()),
            dedupe_key: key.map(str::to_owned),
            lane,
            pool: Pool::of(lane),
            max_attempts: 1,
            delay: TimeDelta::zero(),
        }
    }

    async fn state(store: &Store, id: i64) -> TaskState {
        store.task(id).await.unwrap().unwrap().state
    }

    #[tokio::test]
    async fn only_a_finished_pasted_link_task_can_be_dismissed() {
        let store = Store::open_in_memory().unwrap();
        let (link, _) = store
            .enqueue(new("reply.suggest_url", None, Lane::User))
            .await
            .unwrap();
        let (other, _) = store.enqueue(new("a", None, Lane::User)).await.unwrap();
        // Still queued: not yet.
        assert!(!store.dismiss_link_task(link.id).await.unwrap());
        store.cancel_queued_task(link.id).await.unwrap();
        store.cancel_queued_task(other.id).await.unwrap();
        assert!(!store.dismiss_link_task(other.id).await.unwrap());
        assert!(store.dismiss_link_task(link.id).await.unwrap());
        assert!(store.task(link.id).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn one_key_runs_once_and_a_finished_task_frees_it() {
        let store = Store::open_in_memory().unwrap();
        let (first, deduped) = store
            .enqueue(new("a", Some("k"), Lane::Background))
            .await
            .unwrap();
        assert!(!deduped);
        let (second, deduped) = store
            .enqueue(new("a", Some("k"), Lane::Background))
            .await
            .unwrap();
        assert!(deduped);
        assert_eq!(second.id, first.id);

        let claimed = store
            .claim_task(Pool::Background, Utc::now())
            .await
            .unwrap()
            .unwrap();
        // A running task still holds its key.
        let (again, deduped) = store
            .enqueue(new("a", Some("k"), Lane::Background))
            .await
            .unwrap();
        assert_eq!((deduped, again.id), (true, claimed.id));

        assert!(
            store
                .finish_task(claimed.id, serde_json::json!({}), None)
                .await
                .unwrap()
        );
        let (next, deduped) = store
            .enqueue(new("a", Some("k"), Lane::Background))
            .await
            .unwrap();
        assert!(!deduped);
        assert_ne!(next.id, first.id);
    }

    #[tokio::test]
    async fn the_user_asking_for_queued_scheduled_work_moves_it_to_their_lane() {
        let store = Store::open_in_memory().unwrap();
        let (queued, _) = store
            .enqueue(new("a", Some("k"), Lane::Background))
            .await
            .unwrap();
        assert_eq!(queued.pool, Pool::Background);
        let (moved, deduped) = store
            .enqueue(new("a", Some("k"), Lane::User))
            .await
            .unwrap();
        assert!(deduped);
        assert_eq!(
            (moved.id, moved.pool, moved.lane),
            (queued.id, Pool::User, Lane::User)
        );
        assert!(
            store
                .claim_task(Pool::Background, Utc::now())
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            store
                .claim_task(Pool::User, Utc::now())
                .await
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn claims_go_in_id_order_per_pool_and_skip_the_future() {
        let store = Store::open_in_memory().unwrap();
        let (first, _) = store.enqueue(new("a", None, Lane::User)).await.unwrap();
        let (second, _) = store.enqueue(new("a", None, Lane::User)).await.unwrap();
        store
            .enqueue(new("a", None, Lane::Background))
            .await
            .unwrap();
        let now = Utc::now();

        let claimed = store.claim_task(Pool::User, now).await.unwrap().unwrap();
        assert_eq!((claimed.id, claimed.attempts), (first.id, 1));
        store
            .retry_task(
                first.id,
                "later".into(),
                now + TimeDelta::minutes(5),
                "Trying again".into(),
            )
            .await
            .unwrap();
        let next = store.claim_task(Pool::User, now).await.unwrap().unwrap();
        assert_eq!(next.id, second.id);
        assert!(store.claim_task(Pool::User, now).await.unwrap().is_none());
        let later = store
            .claim_task(Pool::User, now + TimeDelta::minutes(5))
            .await
            .unwrap()
            .unwrap();
        assert_eq!((later.id, later.attempts), (first.id, 2));
    }

    #[tokio::test]
    async fn cancelling_a_queued_task_wins_against_a_later_claim() {
        let store = Store::open_in_memory().unwrap();
        let (task, _) = store.enqueue(new("a", None, Lane::User)).await.unwrap();
        assert!(store.cancel_queued_task(task.id).await.unwrap());
        assert!(
            store
                .claim_task(Pool::User, Utc::now())
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(state(&store, task.id).await, TaskState::Cancelled);
        assert!(!store.cancel_queued_task(task.id).await.unwrap());
    }

    #[tokio::test]
    async fn restarts_requeue_what_is_safe_and_fail_the_rest() {
        let store = Store::open_in_memory().unwrap();
        let (safe, _) = store
            .enqueue(NewTask {
                max_attempts: 3,
                ..new("safe", None, Lane::Background)
            })
            .await
            .unwrap();
        let (unsafe_kind, _) = store
            .enqueue(new("unsafe", None, Lane::User))
            .await
            .unwrap();
        let (orphan, _) = store.enqueue(new("gone", None, Lane::User)).await.unwrap();
        let now = Utc::now();
        store.claim_task(Pool::Background, now).await.unwrap();
        store.claim_task(Pool::User, now).await.unwrap();

        let policies = vec![
            RestartPolicy {
                kind: "safe",
                requeue: true,
            },
            RestartPolicy {
                kind: "unsafe",
                requeue: false,
            },
        ];
        store.recover_tasks(policies, now).await.unwrap();

        let safe = store.task(safe.id).await.unwrap().unwrap();
        assert_eq!(
            (safe.state, safe.attempts, safe.progress),
            (TaskState::Queued, 1, None)
        );
        assert_eq!(safe.run_after, now + RESTART_DELAY);
        let stopped = store.task(unsafe_kind.id).await.unwrap().unwrap();
        assert_eq!(
            (stopped.state, stopped.error.as_deref()),
            (TaskState::Failed, Some(STOPPED))
        );
        assert_eq!(state(&store, orphan.id).await, TaskState::Failed);
    }

    #[tokio::test]
    async fn old_tasks_are_pruned_and_engine_results_are_cleared_early() {
        let store = Store::open_in_memory().unwrap();
        for kind in ["engine.story", "reply.suggest"] {
            let (task, _) = store.enqueue(new(kind, None, Lane::User)).await.unwrap();
            store.claim_task(Pool::User, Utc::now()).await.unwrap();
            store
                .finish_task(task.id, serde_json::json!({ "ok": 1 }), None)
                .await
                .unwrap();
        }
        let old = Utc::now() - TimeDelta::days(3);
        let removed = store
            .call(move |conn| {
                conn.execute("UPDATE tasks SET finished_at = ?1", [old])?;
                let tx = conn.transaction()?;
                let removed = prune(&tx, Utc::now())?;
                tx.commit()?;
                Ok(removed)
            })
            .await
            .unwrap();
        assert_eq!(removed, 0);
        let kept = store.tasks(TaskFilter::default()).await.unwrap();
        let result_of = |kind: &str| {
            kept.iter()
                .find(|task| task.kind == kind)
                .unwrap()
                .result
                .is_some()
        };
        assert!(!result_of("engine.story"));
        assert!(result_of("reply.suggest"));
    }
}
