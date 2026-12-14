//! The ledger of model calls: what the usage tracker shows and what the rate limits count.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::{Store, StoreError};

/// The ledger keeps this long, for the tracker's history and for tracing a bad day.
const KEPT: TimeDelta = TimeDelta::days(14);

/// How a call to a provider ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Ok,
    /// The provider answered 429.
    RateLimited,
    ServerError,
    Timeout,
    /// The connection was refused or dropped: for the local model, it is not running.
    Down,
    /// Any other refusal: a bad key, an unknown model, a request the provider would not take.
    Error,
}

impl Outcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::RateLimited => "rate_limited",
            Self::ServerError => "server_error",
            Self::Timeout => "timeout",
            Self::Down => "down",
            Self::Error => "error",
        }
    }
}

/// One call to a provider.
pub struct NewCall {
    pub provider: &'static str,
    pub model: String,
    pub task: &'static str,
    /// The environment variable that names the key used; empty for the local model and Relay.
    pub key: String,
    pub outcome: Outcome,
    pub latency_ms: u64,
    /// The work step the call served (see `crate::trace`), when one was open.
    pub step: Option<i64>,
}

/// What one model has been asked lately, for deciding whether to ask it again.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Window {
    pub requests_minute: i64,
    pub tokens_minute: i64,
    pub requests_day: i64,
    pub last_rate_limit: Option<DateTime<Utc>>,
    /// The oldest call of the last minute, which is the first to leave the minute's counts.
    pub oldest_in_minute: Option<DateTime<Utc>>,
}

/// One model's day, for the usage table.
#[derive(Debug, Clone, Serialize)]
pub struct ModelTotals {
    pub provider: String,
    pub model: String,
    pub requests: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub errors: i64,
    pub last_rate_limit: Option<DateTime<Utc>>,
    /// Mean time to the answer of the calls that succeeded.
    pub avg_latency_ms: Option<i64>,
}

/// One key's day, by the name of its environment variable.
#[derive(Debug, Clone, Serialize)]
pub struct KeyTotals {
    pub provider: String,
    pub key: String,
    pub requests: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub errors: i64,
}

/// How many calls of one kind a model served.
#[derive(Debug, Clone, Serialize)]
pub struct TaskTotals {
    pub task: String,
    pub provider: String,
    pub model: String,
    pub requests: i64,
}

/// What the ledger says about one route step, for the routing page.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StepLedger {
    /// The last call it answered, for any work.
    pub last_ok: Option<DateTime<Utc>>,
    /// The last call it failed, for any work, and how (`rate_limited`, `timeout`, `down`, ...).
    pub last_error: Option<(DateTime<Utc>, String)>,
    /// Calls for this work since `since`, and how many of them failed.
    pub calls: i64,
    pub failures: i64,
    /// The median time to an answer over its last 20 answered calls; `None` under 3.
    pub latency_ms: Option<i64>,
    /// The days of the last five on which it was turned away for being full (a 429 or a day's
    /// cap), for the "runs dry" suggestion.
    pub dry_days: i64,
}

/// The median of the last answered calls is only shown over this many.
const LATENCY_MIN: usize = 3;

impl Store {
    /// One step's record: last answer, last failure, this work's calls and failures since
    /// `since`, and its recent median latency. `task` empty counts every kind of work.
    pub async fn step_ledger(
        &self,
        provider: String,
        model: String,
        task: String,
        since: DateTime<Utc>,
    ) -> Result<StepLedger, StoreError> {
        self.call(move |conn| {
            let last_ok = conn.query_row(
                "SELECT MAX(at) FROM provider_calls
                 WHERE provider = ?1 AND model = ?2 AND outcome = 'ok'",
                params![provider, model],
                |row| row.get(0),
            )?;
            let last_error = conn
                .query_row(
                    "SELECT at, outcome FROM provider_calls
                     WHERE provider = ?1 AND model = ?2 AND outcome <> 'ok'
                     ORDER BY at DESC, id DESC LIMIT 1",
                    params![provider, model],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let (calls, failures) = conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(outcome <> 'ok'), 0) FROM provider_calls
                 WHERE provider = ?1 AND model = ?2 AND at >= ?3 AND (?4 = '' OR task = ?4)",
                params![provider, model, since, task],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let mut statement = conn.prepare_cached(
                "SELECT latency_ms FROM provider_calls
                 WHERE provider = ?1 AND model = ?2 AND outcome = 'ok'
                 ORDER BY at DESC, id DESC LIMIT 20",
            )?;
            let mut latencies = statement
                .query_map(params![provider, model], |row| row.get::<_, i64>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            latencies.sort_unstable();
            let latency_ms = (latencies.len() >= LATENCY_MIN)
                .then(|| latencies.get(latencies.len() / 2).copied())
                .flatten();
            let dry_days = conn.query_row(
                "SELECT COUNT(DISTINCT substr(at, 1, 10)) FROM provider_calls
                 WHERE provider = ?1 AND model = ?2 AND outcome = 'rate_limited' AND at >= ?3",
                params![provider, model, Utc::now() - TimeDelta::days(5)],
                |row| row.get(0),
            )?;
            Ok(StepLedger {
                last_ok,
                last_error,
                calls,
                failures,
                latency_ms,
                dry_days,
            })
        })
        .await
    }

    /// Calls to one provider and model since `since` that reached it, for the given kinds of work
    /// (every kind when `tasks` is empty). A Relay row whose model names who served it
    /// ("claude:sonnet > claude:sonnet") counts as its step.
    pub async fn step_calls(
        &self,
        provider: String,
        model: String,
        tasks: Vec<String>,
        since: DateTime<Utc>,
    ) -> Result<u64, StoreError> {
        self.call(move |conn| {
            let tasks = serde_json::to_string(&tasks).unwrap_or_else(|_| "[]".to_owned());
            let calls: i64 = conn.query_row(
                "SELECT COUNT(*) FROM provider_calls
                 WHERE provider = ?1 AND at >= ?3 AND outcome <> 'down'
                   AND (model = ?2 OR substr(model, 1, length(?2) + 3) = ?2 || ' > ')
                   AND (json_array_length(?4) = 0 OR task IN (SELECT value FROM json_each(?4)))",
                params![provider, model, since, tasks],
                |row| row.get(0),
            )?;
            Ok(u64::try_from(calls).unwrap_or(0))
        })
        .await
    }

    /// Notes a call and returns its row, so the tokens can be added when the answer ends.
    pub async fn record_call(&self, call: NewCall) -> Result<i64, StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO provider_calls (at, provider, model, task, outcome, latency_ms, key_env,
                                             step_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    Utc::now(),
                    call.provider,
                    call.model,
                    call.task,
                    call.outcome.as_str(),
                    i64::try_from(call.latency_ms).unwrap_or(i64::MAX),
                    call.key,
                    call.step,
                ],
            )?;
            Ok(conn.last_insert_rowid())
        })
        .await
    }

    pub async fn add_call_tokens(
        &self,
        id: i64,
        tokens_in: u32,
        tokens_out: u32,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE provider_calls SET tokens_in = ?2, tokens_out = ?3 WHERE id = ?1",
                params![id, tokens_in, tokens_out],
            )?;
            Ok(())
        })
        .await
    }

    /// Notes which target Relay says answered the call.
    pub async fn set_call_served_by(&self, id: i64, served_by: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE provider_calls SET served_by = ?2 WHERE id = ?1",
                params![id, served_by],
            )?;
            Ok(())
        })
        .await
    }

    /// Requests and tokens in the last minute and since `day_start`, and the last 429, for one
    /// key (the name of its environment variable) or, when `key` is empty, for all of them.
    pub async fn provider_window(
        &self,
        provider: String,
        model: String,
        key: String,
        day_start: DateTime<Utc>,
    ) -> Result<Window, StoreError> {
        self.call(move |conn| {
            let minute_start = Utc::now() - TimeDelta::minutes(1);
            let (requests_minute, tokens_minute, requests_day, oldest_in_minute) = conn.query_row(
                "SELECT COALESCE(SUM(at >= ?4), 0),
                        COALESCE(SUM(CASE WHEN at >= ?4 THEN tokens_in + tokens_out END), 0),
                        COUNT(*),
                        MIN(CASE WHEN at >= ?4 THEN at END)
                 FROM provider_calls
                 WHERE provider = ?1 AND model = ?2 AND at >= ?3 AND outcome <> 'down'
                   AND (?5 = '' OR key_env = ?5)",
                params![provider, model, day_start, minute_start, key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )?;
            let last_rate_limit = conn.query_row(
                "SELECT MAX(at) FROM provider_calls
                 WHERE provider = ?1 AND model = ?2 AND outcome = 'rate_limited'
                   AND (?3 = '' OR key_env = ?3)",
                params![provider, model, key],
                |row| row.get(0),
            )?;
            Ok(Window {
                requests_minute,
                tokens_minute,
                requests_day,
                last_rate_limit,
                oldest_in_minute,
            })
        })
        .await
    }

    /// Every model that has been called since `day_start`, busiest first.
    pub async fn model_totals(
        &self,
        day_start: DateTime<Utc>,
    ) -> Result<Vec<ModelTotals>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT provider, model,
                        SUM(outcome <> 'down'), SUM(tokens_in), SUM(tokens_out),
                        SUM(outcome <> 'ok'),
                        (SELECT MAX(at) FROM provider_calls r
                         WHERE r.provider = c.provider AND r.model = c.model
                           AND r.outcome = 'rate_limited'),
                        CAST(AVG(CASE WHEN outcome = 'ok' THEN latency_ms END) AS INTEGER)
                 FROM provider_calls c WHERE at >= ?1
                 GROUP BY provider, model ORDER BY SUM(outcome <> 'down') DESC",
            )?;
            let rows = statement.query_map([day_start], |row| {
                Ok(ModelTotals {
                    provider: row.get(0)?,
                    model: row.get(1)?,
                    requests: row.get(2)?,
                    tokens_in: row.get(3)?,
                    tokens_out: row.get(4)?,
                    errors: row.get(5)?,
                    last_rate_limit: row.get(6)?,
                    avg_latency_ms: row.get(7)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// What each API key has done since `day_start`.
    pub async fn key_totals(&self, day_start: DateTime<Utc>) -> Result<Vec<KeyTotals>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT provider, key_env, SUM(outcome <> 'down'), SUM(tokens_in), SUM(tokens_out),
                        SUM(outcome <> 'ok')
                 FROM provider_calls WHERE at >= ?1 AND key_env <> ''
                 GROUP BY provider, key_env",
            )?;
            let rows = statement.query_map([day_start], |row| {
                Ok(KeyTotals {
                    provider: row.get(0)?,
                    key: row.get(1)?,
                    requests: row.get(2)?,
                    tokens_in: row.get(3)?,
                    tokens_out: row.get(4)?,
                    errors: row.get(5)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Who served what since `day_start`: successful calls by kind of work, provider and model.
    pub async fn task_totals(
        &self,
        day_start: DateTime<Utc>,
    ) -> Result<Vec<TaskTotals>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT task, provider,
                        CASE WHEN served_by IS NULL THEN model ELSE model || ' > ' || served_by END,
                        COUNT(*)
                 FROM provider_calls
                 WHERE at >= ?1 AND outcome = 'ok'
                 GROUP BY 1, 2, 3 ORDER BY task, COUNT(*) DESC",
            )?;
            let rows = statement.query_map([day_start], |row| {
                Ok(TaskTotals {
                    task: row.get(0)?,
                    provider: row.get(1)?,
                    model: row.get(2)?,
                    requests: row.get(3)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Forgets calls older than the ledger keeps, and the work steps they served.
    pub async fn prune_provider_calls(&self) -> Result<usize, StoreError> {
        self.call(move |conn| {
            let before = Utc::now() - KEPT;
            conn.execute("DELETE FROM work_steps WHERE started_at < ?1", [before])?;
            Ok(conn.execute("DELETE FROM provider_calls WHERE at < ?1", [before])?)
        })
        .await
    }

    /// What was said about a picture the last time it was described.
    pub async fn image_note(&self, url: String) -> Result<Option<String>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT description FROM image_notes WHERE url = ?1",
                    [url],
                    |row| row.get(0),
                )
                .optional()?)
        })
        .await
    }

    /// The description of a picture with the model that wrote it and when.
    pub async fn image_note_with_source(
        &self,
        url: String,
    ) -> Result<Option<(String, String, DateTime<Utc>)>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT description, model, described_at FROM image_notes WHERE url = ?1",
                    [url],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?)
        })
        .await
    }

    pub async fn save_image_note(
        &self,
        url: String,
        description: String,
        model: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT OR REPLACE INTO image_notes (url, description, model, described_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![url, description, model, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(model: &str, task: &'static str, outcome: Outcome) -> NewCall {
        keyed(model, task, outcome, "")
    }

    fn keyed(model: &str, task: &'static str, outcome: Outcome, key: &str) -> NewCall {
        NewCall {
            provider: "gemini",
            model: model.to_owned(),
            task,
            key: key.to_owned(),
            outcome,
            latency_ms: 100,
            step: None,
        }
    }

    #[tokio::test]
    async fn the_window_counts_calls_tokens_and_the_last_429() {
        let store = Store::open_in_memory().unwrap();
        let id = store
            .record_call(call("flash", "reply", Outcome::Ok))
            .await
            .unwrap();
        store.add_call_tokens(id, 120, 30).await.unwrap();
        store
            .record_call(call("flash", "reply", Outcome::RateLimited))
            .await
            .unwrap();
        store
            .record_call(call("flash", "reply", Outcome::Down))
            .await
            .unwrap();
        store
            .record_call(call("lite", "vision", Outcome::Ok))
            .await
            .unwrap();

        let day = Utc::now() - TimeDelta::hours(1);
        let window = store
            .provider_window("gemini".into(), "flash".into(), String::new(), day)
            .await
            .unwrap();
        // A refused connection never reached the provider, so it uses no quota.
        assert_eq!(
            (
                window.requests_minute,
                window.tokens_minute,
                window.requests_day
            ),
            (2, 150, 2)
        );
        assert!(window.last_rate_limit.is_some());

        let totals = store.model_totals(day).await.unwrap();
        let flash = totals.iter().find(|row| row.model == "flash").unwrap();
        assert_eq!((flash.requests, flash.errors), (2, 2));
        assert_eq!((flash.tokens_in, flash.tokens_out), (120, 30));
        let by_task = store.task_totals(day).await.unwrap();
        assert_eq!(by_task.len(), 2);
        assert_eq!(by_task[0].task, "reply");
    }

    #[tokio::test]
    async fn a_keys_window_and_totals_count_only_its_own_calls() {
        let store = Store::open_in_memory().unwrap();
        for key in ["K1", "K1", "K2"] {
            store
                .record_call(keyed("flash", "reply", Outcome::Ok, key))
                .await
                .unwrap();
        }
        store
            .record_call(keyed("flash", "reply", Outcome::RateLimited, "K2"))
            .await
            .unwrap();
        let day = Utc::now() - TimeDelta::hours(1);
        let window =
            |key: &str| store.provider_window("gemini".into(), "flash".into(), key.into(), day);
        let (one, two, all) = (
            window("K1").await.unwrap(),
            window("K2").await.unwrap(),
            window("").await.unwrap(),
        );
        assert_eq!(
            (one.requests_day, two.requests_day, all.requests_day),
            (2, 2, 4)
        );
        assert!(one.last_rate_limit.is_none() && two.last_rate_limit.is_some());
        let mut totals = store.key_totals(day).await.unwrap();
        totals.sort_by(|a, b| a.key.cmp(&b.key));
        assert_eq!(
            totals
                .iter()
                .map(|t| (t.key.as_str(), t.requests))
                .collect::<Vec<_>>(),
            [("K1", 2), ("K2", 2)]
        );
    }

    #[tokio::test]
    async fn yesterdays_calls_do_not_count_today() {
        let store = Store::open_in_memory().unwrap();
        store
            .record_call(call("flash", "reply", Outcome::Ok))
            .await
            .unwrap();
        let later = Utc::now() + TimeDelta::hours(1);
        let window = store
            .provider_window("gemini".into(), "flash".into(), String::new(), later)
            .await
            .unwrap();
        assert_eq!(window.requests_day, 0);
    }

    #[tokio::test]
    async fn an_image_is_described_once() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.image_note("u".into()).await.unwrap(), None);
        store
            .save_image_note("u".into(), "a cat".into(), "lite".into())
            .await
            .unwrap();
        assert_eq!(
            store.image_note("u".into()).await.unwrap().as_deref(),
            Some("a cat")
        );
    }
}
