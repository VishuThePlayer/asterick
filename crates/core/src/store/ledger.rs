//! Every change to what the writer is taught, and every refused one with its reason: the record
//! the Learned page shows, each line in plain words.

#[cfg(test)]
use chrono::DateTime;
use chrono::Utc;
use rusqlite::{Connection, params};
#[cfg(test)]
use serde::Serialize;

#[cfg(test)]
use super::{Store, StoreError};

/// One line of the ledger as it is written.
pub(super) struct Entry<'a> {
    /// Who made the change: `user`, `reflect` (one decision), `study` (pairs of posts),
    /// `outcomes` (numbers), `derive` (his own posts), `curator` or `reviewer`.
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
    /// The change in one plain sentence. Left out, the row is described from its other fields.
    pub summary: Option<String>,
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
            summary: None,
        }
    }

    /// A change that is not about one rule: what happened, in a sentence.
    pub fn note(actor: &'a str, op: &'a str, summary: String) -> Self {
        Self {
            summary: Some(summary),
            ..Self::new(actor, op)
        }
    }
}

pub(super) fn record(conn: &Connection, entry: &Entry<'_>) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO rule_ledger (at, actor, model, op, outcome, reason, rule_id, before, after,
                                  cause, summary)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            Utc::now(),
            entry.actor,
            entry.model,
            entry.op,
            if entry.refused.is_some() {
                "refused"
            } else {
                "applied"
            },
            entry.refused,
            entry.rule_id,
            entry.before,
            entry.after,
            entry.cause,
            entry.summary,
        ],
    )?;
    Ok(())
}

/// Only the tests read the ledger now; the screen that did is gone.
#[cfg(test)]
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
    /// The change in one plain sentence, always filled.
    pub summary: String,
}

#[cfg(test)]
/// A row in words, from its fields, for rows written without a sentence of their own. `rule` is
/// the rule's text as it is now, when the rule still exists.
fn describe(row: &LedgerRow, rule: Option<&str>) -> String {
    let text = row
        .after
        .as_deref()
        .or(row.before.as_deref())
        .or(rule)
        .unwrap_or("a rule that is gone");
    let rule = rule.unwrap_or(text);
    if row.outcome == "refused" {
        let verb = if row.op == "add" { "add" } else { "change" };
        let why = row
            .reason
            .as_deref()
            .map(|reason| format!(" ({reason})"))
            .unwrap_or_default();
        return format!("Tried to {verb} \"{text}\" and was stopped{why}");
    }
    let (before, after) = (
        row.before.as_deref().unwrap_or_default(),
        row.after.as_deref().unwrap_or_default(),
    );
    match (row.actor.as_str(), row.op.as_str()) {
        ("user", "add") => format!("You added \"{text}\""),
        ("user", "update") => format!("You rewrote \"{before}\" as \"{after}\""),
        ("user", "delete") => format!("You deleted \"{text}\""),
        ("user", "status") => {
            let verb = match (after == "active", before == "candidate") {
                (true, true) => "kept",
                (true, false) => "turned on",
                (false, true) => "dismissed",
                (false, false) => "turned off",
            };
            format!("You {verb} \"{rule}\"")
        }
        ("derive", "add") => format!("Learned \"{text}\" from your own posts"),
        (_, "add") => format!("Learned \"{text}\" from your decisions on drafts"),
        (_, "update") => format!("Reworded a rule as \"{text}\", from your decisions on drafts"),
        (_, "support") => format!("Another decision backed \"{rule}\""),
        (_, "contradict") => format!("A decision went against \"{rule}\""),
        (_, "archive") => format!("Dropped \"{rule}\": nothing backed it any more"),
        (_, "voice profile") => "Measured how you write".to_owned(),
        (_, "voice profile live") => "Drafts now follow the measured voice".to_owned(),
        (_, "house rule live") => format!("Now checked on every draft: \"{rule}\""),
        (_, other) => format!("{other}: {text}"),
    }
}

#[cfg(test)]
impl Store {
    /// The newest changes first.
    pub async fn ledger(&self, limit: usize) -> Result<Vec<LedgerRow>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, at, actor, model, op, outcome, reason, rule_id, before, after, cause,
                        summary, (SELECT text FROM rules WHERE rules.id = rule_ledger.rule_id)
                 FROM rule_ledger ORDER BY id DESC LIMIT ?1",
            )?;
            let rows = statement.query_map([limit], |row| {
                let mut entry = LedgerRow {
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
                    summary: row.get::<_, Option<String>>(11)?.unwrap_or_default(),
                };
                if entry.summary.is_empty() {
                    let rule: Option<String> = row.get(12)?;
                    entry.summary = describe(&entry, rule.as_deref());
                }
                Ok(entry)
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Writes one line that is not about a rule, such as a new measurement of the reviewer.
    pub async fn note_in_ledger(
        &self,
        actor: &'static str,
        op: &'static str,
        summary: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| Ok(record(conn, &Entry::note(actor, op, summary))?))
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn every_row_has_a_plain_sentence() {
        let store = Store::open_in_memory().unwrap();
        store
            .add_user_rule("style".into(), "no emoji".into())
            .await
            .unwrap();
        store
            .note_in_ledger(
                "reviewer",
                "measured",
                "Reviewer right on 17 of 24 pairs".into(),
            )
            .await
            .unwrap();
        let rows = store.ledger(10).await.unwrap();
        assert_eq!(rows[0].summary, "Reviewer right on 17 of 24 pairs");
        assert_eq!(rows[1].summary, "You added \"no emoji\"");
    }
}
