//! The history of learning runs and the settings that steer them.

use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{Store, StoreError};

/// Runs kept; older ones are deleted when a run finishes.
const KEPT_RUNS: i64 = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncTrigger {
    Auto,
    Manual,
}

impl SyncTrigger {
    fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Manual => "manual",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncOutcome {
    Learned,
    NoChanges,
    /// Too few new decisions to review.
    Waiting,
    Failed,
}

impl SyncOutcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Learned => "learned",
            Self::NoChanges => "no_changes",
            Self::Waiting => "waiting",
            Self::Failed => "failed",
        }
    }
}

/// How a run ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncFinish {
    pub outcome: SyncOutcome,
    /// Decisions the model saw.
    pub reviewed: usize,
    /// Unreviewed decisions left afterwards.
    pub pending: usize,
    pub rules_added: usize,
    pub rules_promoted: usize,
    pub rules_retired: usize,
    pub stats_active: usize,
    pub error: Option<String>,
}

/// A finished run, as the UI shows it.
#[derive(Debug, Clone, Serialize)]
pub struct SyncRun {
    pub trigger: String,
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
    pub outcome: String,
    pub reviewed: i64,
    pub pending: i64,
    pub rules_added: i64,
    pub rules_promoted: i64,
    pub rules_retired: i64,
    pub stats_active: i64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct SyncHistory {
    pub last: Option<SyncRun>,
    pub last_learned_at: Option<DateTime<Utc>>,
}

impl Store {
    pub async fn setting(&self, key: &'static str) -> Result<Option<String>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                    row.get(0)
                })
                .optional()?)
        })
        .await
    }

    pub async fn set_setting(&self, key: &'static str, value: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3",
                params![key, value, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }

    /// Closes runs a stopped process left open. Called once at startup.
    pub async fn close_open_syncs(&self) -> Result<(), StoreError> {
        self.call(|conn| {
            conn.execute(
                "UPDATE learning_syncs
                 SET finished_at = ?1, outcome = 'failed', error = 'Asterick stopped during the run'
                 WHERE finished_at IS NULL",
                [Utc::now()],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn begin_sync(&self, trigger: SyncTrigger) -> Result<i64, StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO learning_syncs (trigger, started_at) VALUES (?1, ?2)",
                params![trigger.as_str(), Utc::now()],
            )?;
            Ok(conn.last_insert_rowid())
        })
        .await
    }

    pub async fn finish_sync(&self, id: i64, finish: SyncFinish) -> Result<(), StoreError> {
        self.call(move |conn| {
            let count = |value: usize| i64::try_from(value).unwrap_or(i64::MAX);
            conn.execute(
                "UPDATE learning_syncs
                 SET finished_at = ?2, outcome = ?3, reviewed = ?4, pending = ?5, rules_added = ?6,
                     rules_promoted = ?7, rules_retired = ?8, stats_active = ?9, error = ?10
                 WHERE id = ?1",
                params![
                    id,
                    Utc::now(),
                    finish.outcome.as_str(),
                    count(finish.reviewed),
                    count(finish.pending),
                    count(finish.rules_added),
                    count(finish.rules_promoted),
                    count(finish.rules_retired),
                    count(finish.stats_active),
                    finish.error,
                ],
            )?;
            conn.execute(
                "DELETE FROM learning_syncs WHERE id <= ?1 - ?2",
                params![id, KEPT_RUNS],
            )?;
            Ok(())
        })
        .await
    }

    /// The latest finished run, and when the model last changed the rules.
    pub async fn sync_history(&self) -> Result<SyncHistory, StoreError> {
        self.call(|conn| {
            let last = conn
                .query_row(
                    "SELECT trigger, started_at, finished_at, outcome, reviewed, pending,
                            rules_added, rules_promoted, rules_retired, stats_active, error
                     FROM learning_syncs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1",
                    [],
                    |row| {
                        Ok(SyncRun {
                            trigger: row.get(0)?,
                            started_at: row.get(1)?,
                            finished_at: row.get(2)?,
                            outcome: row.get(3)?,
                            reviewed: row.get(4)?,
                            pending: row.get(5)?,
                            rules_added: row.get(6)?,
                            rules_promoted: row.get(7)?,
                            rules_retired: row.get(8)?,
                            stats_active: row.get(9)?,
                            error: row.get(10)?,
                        })
                    },
                )
                .optional()?;
            let last_learned_at = conn
                .query_row(
                    "SELECT MAX(finished_at) FROM learning_syncs WHERE outcome = 'learned'",
                    [],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            Ok(SyncHistory {
                last,
                last_learned_at,
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn finish(outcome: SyncOutcome) -> SyncFinish {
        SyncFinish {
            outcome,
            reviewed: 14,
            pending: 0,
            rules_added: 2,
            rules_promoted: 1,
            rules_retired: 0,
            stats_active: 5,
            error: None,
        }
    }

    #[tokio::test]
    async fn settings_are_kept_and_overwritten() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.setting("learning.auto").await.unwrap(), None);
        store
            .set_setting("learning.auto", "false".into())
            .await
            .unwrap();
        store
            .set_setting("learning.auto", "true".into())
            .await
            .unwrap();
        assert_eq!(
            store.setting("learning.auto").await.unwrap().as_deref(),
            Some("true")
        );
    }

    #[tokio::test]
    async fn a_run_left_open_is_closed_as_failed_at_startup() {
        let store = Store::open_in_memory().unwrap();
        store.begin_sync(SyncTrigger::Auto).await.unwrap();
        store.close_open_syncs().await.unwrap();
        let second = store.begin_sync(SyncTrigger::Manual).await.unwrap();
        let last = store.sync_history().await.unwrap().last.unwrap();
        assert_eq!(last.outcome, "failed");
        assert_eq!(
            last.error.as_deref(),
            Some("Asterick stopped during the run")
        );

        store
            .finish_sync(second, finish(SyncOutcome::Learned))
            .await
            .unwrap();
        let history = store.sync_history().await.unwrap();
        assert_eq!(history.last.unwrap().rules_added, 2);
        assert!(history.last_learned_at.is_some());
    }

    #[tokio::test]
    async fn only_the_newest_runs_are_kept() {
        let store = Store::open_in_memory().unwrap();
        let mut id = 0;
        for _ in 0..KEPT_RUNS + 5 {
            id = store.begin_sync(SyncTrigger::Auto).await.unwrap();
            store
                .finish_sync(id, finish(SyncOutcome::Waiting))
                .await
                .unwrap();
        }
        let kept: i64 = store
            .call(|conn| {
                Ok(conn.query_row("SELECT COUNT(*) FROM learning_syncs", [], |r| r.get(0))?)
            })
            .await
            .unwrap();
        assert_eq!(kept, KEPT_RUNS);
        assert_eq!(id, KEPT_RUNS + 5);
    }
}
