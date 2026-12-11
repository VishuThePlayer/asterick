//! Every change to a rule, and every refused one with its reason: the snapshot and the undo.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, params};
use serde::Serialize;

use super::{Store, StoreError};

/// One line of the ledger as it is written.
pub(super) struct Entry<'a> {
    pub actor: &'a str,
    pub model: Option<&'a str>,
    pub op: &'a str,
    /// Set when the change was refused: which gate refused it.
    pub refused: Option<&'a str>,
    pub rule_id: Option<i64>,
    pub before: Option<&'a str>,
    pub after: Option<&'a str>,
    /// The decisions or posts that caused it, as JSON.
    pub cause: Option<String>,
}

impl<'a> Entry<'a> {
    pub fn new(actor: &'a str, op: &'a str) -> Self {
        Self {
            actor,
            model: None,
            op,
            refused: None,
            rule_id: None,
            before: None,
            after: None,
            cause: None,
        }
    }
}

pub(super) fn record(conn: &Connection, entry: &Entry<'_>) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO rule_ledger (at, actor, model, op, outcome, reason, rule_id, before, after, cause)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            Utc::now(),
            entry.actor,
            entry.model,
            entry.op,
            if entry.refused.is_some() { "refused" } else { "applied" },
            entry.refused,
            entry.rule_id,
            entry.before,
            entry.after,
            entry.cause,
        ],
    )?;
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct LedgerRow {
    pub id: i64,
    pub at: DateTime<Utc>,
    pub actor: String,
    pub model: Option<String>,
    pub op: String,
    /// `applied`, or `refused` with the reason below.
    pub outcome: String,
    pub reason: Option<String>,
    pub rule_id: Option<i64>,
    pub before: Option<String>,
    pub after: Option<String>,
    pub cause: Option<String>,
}

impl Store {
    /// The newest changes first.
    pub async fn ledger(&self, limit: usize) -> Result<Vec<LedgerRow>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, at, actor, model, op, outcome, reason, rule_id, before, after, cause
                 FROM rule_ledger ORDER BY id DESC LIMIT ?1",
            )?;
            let rows = statement.query_map([limit], |row| {
                Ok(LedgerRow {
                    id: row.get(0)?,
                    at: row.get(1)?,
                    actor: row.get(2)?,
                    model: row.get(3)?,
                    op: row.get(4)?,
                    outcome: row.get(5)?,
                    reason: row.get(6)?,
                    rule_id: row.get(7)?,
                    before: row.get(8)?,
                    after: row.get(9)?,
                    cause: row.get(10)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }
}
