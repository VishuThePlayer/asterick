//! The curator of the learned rules, and the helpers the store shares: what "he took a draft"
//! means in SQL and the median. (The lessons that code once worked out from numbers are gone;
//! rules and their ledger stay.)

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, params};

use super::ledger::{self, Entry};
use super::{Store, StoreError};

/// A scoped line seen in this many decisions becomes a standing rule.
const PROMOTE_AT: i64 = 2;
/// A line from one decision that nothing confirmed is dropped after this long.
const UNCONFIRMED_FOR: TimeDelta = TimeDelta::days(30);
/// A learned rule his later decisions went against this often, and more often than they agreed.
const CONTRADICTED_AT: i64 = 2;

/// Whether he chose the draft `d`: he approved, edited or posted it, and it is not one the
/// autopilot sent on its own, which was never his decision.
pub(super) const TOOK: &str = "(EXISTS (SELECT 1 FROM draft_events took
                                        WHERE took.draft_id = d.id
                                          AND took.kind IN ('approved', 'edited', 'posted'))
                               AND NOT EXISTS (SELECT 1 FROM autopilot_log sent
                                               WHERE sent.draft_id = d.id
                                                 AND sent.status NOT IN ('skipped', 'failed')))";

/// What tidying the learned rules changed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tidied {
    pub promoted: usize,
    pub retired: usize,
}

impl Store {
    /// The curator: a scoped line that two decisions showed becomes a standing rule, a line that
    /// nothing confirmed in a month is dropped, and so is a learned rule his later decisions
    /// went against. Rules he wrote or pinned are never touched. Code only.
    pub async fn tidy_rules(&self) -> Result<Tidied, StoreError> {
        self.call(|conn| {
            let tx = conn.transaction()?;
            let now = Utc::now();
            let mut tidied = Tidied::default();
            for (id, text) in rules_where(
                &tx,
                "file = 'style' AND status = 'candidate'
                 AND (SELECT COUNT(*) FROM rule_evidence WHERE rule_id = rules.id) >= ?1",
                params![PROMOTE_AT],
            )? {
                tx.execute(
                    "UPDATE rules SET status = 'active', activated_at = ?2, updated_at = ?2
                     WHERE id = ?1",
                    params![id, now],
                )?;
                let mut entry = Entry::note(
                    "curator",
                    "promote",
                    format!(
                        "Two of your decisions showed it, so it is a standing rule now: {text}"
                    ),
                );
                entry.rule_id = Some(id);
                ledger::record(&tx, &entry)?;
                tidied.promoted += 1;
            }
            let stale = rules_where(
                &tx,
                "file = 'style' AND status = 'candidate' AND pinned = 0 AND updated_at < ?1",
                params![now - UNCONFIRMED_FOR],
            )?;
            let contradicted = rules_where(
                &tx,
                "origin NOT IN ('user', 'stats') AND pinned = 0 AND status != 'archived'
                 AND harmful >= ?1 AND harmful > helpful",
                params![CONTRADICTED_AT],
            )?;
            for (why, rules) in [
                ("Nothing confirmed it in a month, so it is retired", stale),
                (
                    "Your later decisions went against it, so it is retired",
                    contradicted,
                ),
            ] {
                for (id, text) in rules {
                    archive(&tx, id, "curator", format!("{why}: {text}"), now)?;
                    tidied.retired += 1;
                }
            }
            tx.commit()?;
            Ok(tidied)
        })
        .await
    }
}

/// `(id, text)` of the rules a condition selects.
fn rules_where(
    conn: &Connection,
    condition: &str,
    args: &[&dyn rusqlite::ToSql],
) -> rusqlite::Result<Vec<(i64, String)>> {
    let mut statement = conn.prepare(&format!("SELECT id, text FROM rules WHERE {condition}"))?;
    let rows = statement.query_map(args, |row| Ok((row.get(0)?, row.get(1)?)))?;
    rows.collect()
}

/// Retires a rule and says why in the ledger. Nothing is deleted.
pub(super) fn archive(
    conn: &Connection,
    rule: i64,
    actor: &str,
    summary: String,
    now: DateTime<Utc>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE rules SET status = 'archived', updated_at = ?2 WHERE id = ?1",
        params![rule, now],
    )?;
    let mut entry = Entry::note(actor, "archive", summary);
    entry.rule_id = Some(rule);
    ledger::record(conn, &entry)
}

pub(super) fn median(values: impl Iterator<Item = f64>) -> Option<f64> {
    let mut values: Vec<f64> = values.collect();
    if values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    Some(if values.len().is_multiple_of(2) {
        f64::midpoint(values[middle - 1], values[middle])
    } else {
        values[middle]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_curator_promotes_what_two_decisions_showed_and_leaves_his_own_rules() {
        let store = Store::open_in_memory().unwrap();
        let mine = store
            .add_user_rule("style".into(), "never say delve".into())
            .await
            .unwrap();
        store
            .call(|conn| {
                conn.execute_batch(
                    "PRAGMA foreign_keys = OFF;
                     INSERT INTO rules (id, file, text, status, origin, scope_kind, updated_at)
                     VALUES (10, 'style', 'opens with the object', 'candidate', 'edit', 'reply',
                             '2026-12-01T00:00:00Z'),
                            (11, 'style', 'ends on the joke', 'candidate', 'edit', 'reply',
                             '2026-01-01T00:00:00Z');
                     INSERT INTO rule_evidence (rule_id, event_id) VALUES (10, 1), (10, 2);
                     UPDATE rules SET harmful = 5 WHERE text = 'never say delve';",
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let tidied = store.tidy_rules().await.unwrap();
        assert_eq!(
            tidied,
            Tidied {
                promoted: 1,
                retired: 1
            }
        );
        let status = |id: i64, rules: &[crate::store::Rule]| {
            rules
                .iter()
                .find(|rule| rule.id == id)
                .map(|rule| rule.status.clone())
        };
        let rules = store.rules().await.unwrap();
        assert_eq!(status(10, &rules).as_deref(), Some("active"));
        assert_eq!(status(11, &rules).as_deref(), Some("archived"));
        // His own rule stays, however often a reflection disagreed with it.
        assert_eq!(status(mine, &rules).as_deref(), Some("active"));
    }
}
