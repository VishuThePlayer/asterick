//! The work steps under a post (see `crate::trace`), and the model calls that served each one.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, params};
use serde::Serialize;

use super::{Store, StoreError};
use crate::trace::Line;

/// One stored step, with the model calls stamped with it.
#[derive(Debug, Clone, Serialize)]
pub struct StoredStep {
    pub id: i64,
    pub trace_id: String,
    pub run: i64,
    pub round: Option<u32>,
    pub kind: String,
    /// `running`, `ok`, `failed` or `skipped`.
    pub state: String,
    pub summary: String,
    pub fail: Option<String>,
    pub lines: Vec<StoredLine>,
    pub fallbacks: Vec<String>,
    pub started_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    pub calls: Vec<StepCall>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct StoredLine {
    pub ok: Option<bool>,
    pub label: String,
    pub text: String,
}

/// One attempt at a model for a step, from the ledger.
#[derive(Debug, Clone, Serialize)]
pub struct StepCall {
    pub provider: String,
    pub model: String,
    pub served_by: Option<String>,
    /// The environment variable of the key; empty for the local model and Relay.
    pub key_env: String,
    pub outcome: String,
    pub ms: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
}

fn lines_json(lines: &[Line]) -> Result<String, StoreError> {
    Ok(serde_json::to_string(lines)?)
}

/// A finished step written in the caller's transaction: the read that found a fresh post.
pub(super) fn finished_step(
    conn: &Connection,
    trace_id: &str,
    kind: &str,
    summary: &str,
    at: DateTime<Utc>,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO work_steps (trace_id, run, kind, state, summary, started_at, finished_at)
         VALUES (?1, ?2, ?3, 'ok', ?4, ?5, ?5)",
        params![trace_id, at.timestamp_millis(), kind, summary, at],
    )?;
    Ok(())
}

impl Store {
    pub async fn begin_step(
        &self,
        trace_id: String,
        run: i64,
        round: Option<u32>,
        kind: &'static str,
    ) -> Result<i64, StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO work_steps (trace_id, run, round, kind, started_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![trace_id, run, round, kind, Utc::now()],
            )?;
            Ok(conn.last_insert_rowid())
        })
        .await
    }

    pub async fn end_step(
        &self,
        id: i64,
        state: &'static str,
        summary: String,
        fail: Option<String>,
        lines: Vec<Line>,
    ) -> Result<(), StoreError> {
        let lines = lines_json(&lines)?;
        self.call(move |conn| {
            conn.execute(
                "UPDATE work_steps SET state = ?2, summary = ?3, fail = ?4, lines = ?5,
                     finished_at = ?6
                 WHERE id = ?1",
                params![id, state, summary, fail, lines, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn add_event_step(
        &self,
        trace_id: String,
        run: i64,
        kind: &'static str,
        state: &'static str,
        summary: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let now = Utc::now();
            conn.execute(
                "INSERT INTO work_steps (trace_id, run, kind, state, summary, started_at, finished_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                params![trace_id, run, kind, state, summary, now],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn add_step_fallback(&self, id: i64, text: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE work_steps SET fallbacks = json_insert(fallbacks, '$[#]', ?2) WHERE id = ?1",
                params![id, text],
            )?;
            Ok(())
        })
        .await
    }

    /// The provider and model that answered for `step` last, for a picture's description:
    /// "gemini" and "gemini-3.5-flash-lite", or what Relay says served it.
    pub async fn served_on_step(&self, step: i64) -> Result<Option<(String, String)>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT provider, COALESCE(served_by, model) FROM provider_calls
                 WHERE step_id = ?1 AND outcome = 'ok' ORDER BY id DESC LIMIT 1",
            )?;
            let mut rows = statement.query_map([step], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.next().transpose()?)
        })
        .await
    }

    /// The model that answered on a step, as "provider:model", the way the router names it.
    pub async fn model_on_step(&self, step: i64) -> Result<Option<String>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT provider || ':' || model FROM provider_calls
                 WHERE step_id = ?1 AND outcome = 'ok' ORDER BY id DESC LIMIT 1",
            )?;
            let mut rows = statement.query_map([step], |row| row.get(0))?;
            Ok(rows.next().transpose()?)
        })
        .await
    }

    /// How many model calls these steps made, failed attempts included.
    pub async fn calls_on_steps(&self, steps: Vec<i64>) -> Result<usize, StoreError> {
        self.call(move |conn| {
            let mut statement =
                conn.prepare_cached("SELECT COUNT(*) FROM provider_calls WHERE step_id = ?1")?;
            let mut total = 0;
            for step in steps {
                let count: i64 = statement.query_row([step], |row| row.get(0))?;
                total += usize::try_from(count).unwrap_or(0);
            }
            Ok(total)
        })
        .await
    }

    /// Every step of these items, oldest first, with their model calls.
    pub async fn steps_of(&self, traces: Vec<String>) -> Result<Vec<StoredStep>, StoreError> {
        self.call(move |conn| {
            let mut steps = Vec::new();
            let mut statement = conn.prepare_cached(
                "SELECT id, trace_id, run, round, kind, state, summary, fail, lines, fallbacks,
                        started_at, finished_at
                 FROM work_steps WHERE trace_id = ?1 ORDER BY id",
            )?;
            for trace in &traces {
                let rows = statement.query_map([trace], |row| {
                    let lines: String = row.get(8)?;
                    let fallbacks: String = row.get(9)?;
                    Ok(StoredStep {
                        id: row.get(0)?,
                        trace_id: row.get(1)?,
                        run: row.get(2)?,
                        round: row.get(3)?,
                        kind: row.get(4)?,
                        state: row.get(5)?,
                        summary: row.get(6)?,
                        fail: row.get(7)?,
                        lines: serde_json::from_str(&lines).unwrap_or_default(),
                        fallbacks: serde_json::from_str(&fallbacks).unwrap_or_default(),
                        started_at: row.get(10)?,
                        finished_at: row.get(11)?,
                        calls: Vec::new(),
                    })
                })?;
                steps.extend(rows.collect::<rusqlite::Result<Vec<_>>>()?);
            }
            steps.sort_by_key(|step| step.id);
            let mut calls = conn.prepare_cached(
                "SELECT provider, model, served_by, key_env, outcome, latency_ms, tokens_in,
                        tokens_out
                 FROM provider_calls WHERE step_id = ?1 ORDER BY id",
            )?;
            for step in &mut steps {
                step.calls = calls
                    .query_map([step.id], |row| {
                        Ok(StepCall {
                            provider: row.get(0)?,
                            model: row.get(1)?,
                            served_by: row.get(2)?,
                            key_env: row.get(3)?,
                            outcome: row.get(4)?,
                            ms: row.get(5)?,
                            tokens_in: row.get(6)?,
                            tokens_out: row.get(7)?,
                        })
                    })?
                    .collect::<rusqlite::Result<_>>()?;
            }
            Ok(steps)
        })
        .await
    }
}
