//! Learned rules and the examples the writer sees. Rules are rows, so each keeps its evidence,
//! can be switched off, and stays within a cap; the prompt block is rendered from active rows.

use std::fmt::Write as _;

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::{OwnHandle, Store, StoreError};

/// Rule text longer than this is not a rule any more but an essay.
pub const MAX_RULE_CHARS: usize = 140;
/// Decisions per review: more would not fit a 16K context with the prompt and rules.
const REVIEW_BATCH: usize = 40;
const APPROVED_EXAMPLES: usize = 3;
const REJECTED_EXAMPLES: usize = 2;
const BEST_REPLIES: usize = 3;

const RULE_SELECT: &str = "SELECT r.id, r.file, r.text, r.status, r.origin,
            (SELECT COUNT(*) FROM rule_evidence WHERE rule_id = r.id), r.updated_at
     FROM rules r";

#[derive(Debug, Clone, Serialize)]
pub struct Rule {
    pub id: i64,
    /// `style` (voice) or `lessons` (what performs).
    pub file: String,
    pub text: String,
    /// `candidate`, `active` or `retired`.
    pub status: String,
    /// `user`, `review` or `stats`.
    pub origin: String,
    pub evidence: i64,
    pub updated_at: DateTime<Utc>,
}

pub(super) fn rule_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Rule> {
    Ok(Rule {
        id: row.get(0)?,
        file: row.get(1)?,
        text: row.get(2)?,
        status: row.get(3)?,
        origin: row.get(4)?,
        evidence: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

impl Store {
    pub async fn rules(&self) -> Result<Vec<Rule>, StoreError> {
        self.call(|conn| {
            let mut statement =
                conn.prepare_cached(&format!("{RULE_SELECT} ORDER BY r.file, r.updated_at DESC"))?;
            let rows = statement.query_map([], rule_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// A rule the user states is active at once; learned rules have to earn it.
    pub async fn add_user_rule(&self, file: String, text: String) -> Result<i64, StoreError> {
        let id = self
            .call(move |conn| {
                validate_file(&file)?;
                let text = validate_text(&text)?;
                let now = Utc::now();
                conn.execute(
                    "INSERT INTO rules (file, text, status, origin, activated_at, updated_at)
                     VALUES (?1, ?2, 'active', 'user', ?3, ?3)",
                    params![file, text, now],
                )?;
                Ok(conn.last_insert_rowid())
            })
            .await?;
        self.add_feed(super::FeedKind::Learned, id.to_string())
            .await?;
        Ok(id)
    }

    pub async fn update_rule(
        &self,
        id: i64,
        text: Option<String>,
        status: Option<String>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            require_rule(conn, id)?;
            let now = Utc::now();
            if let Some(text) = text {
                let text = validate_text(&text)?;
                conn.execute(
                    "UPDATE rules SET text = ?2, updated_at = ?3 WHERE id = ?1",
                    params![id, text, now],
                )?;
            }
            if let Some(status) = status {
                if !matches!(status.as_str(), "candidate" | "active" | "retired") {
                    return Err(StoreError::Invalid(format!(
                        "unknown rule status {status:?}"
                    )));
                }
                conn.execute(
                    "UPDATE rules SET status = ?2, updated_at = ?3,
                         activated_at = CASE WHEN ?2 = 'active' THEN ?3 ELSE activated_at END
                     WHERE id = ?1",
                    params![id, status, now],
                )?;
            }
            Ok(())
        })
        .await
    }

    /// The learned context for the writer: active rules and a few real decisions as examples.
    /// Empty until the user has taught it something.
    pub async fn learned_prompt(&self) -> Result<String, StoreError> {
        self.call(|conn| {
            let mut block = String::new();
            for (file, heading) in [
                (
                    "style",
                    "Learned from his edits and rejections (follow these):",
                ),
                ("lessons", "Learned from how his posts performed:"),
            ] {
                let mut statement = conn.prepare_cached(
                    "SELECT text FROM rules WHERE file = ?1 AND status = 'active' ORDER BY id",
                )?;
                let rules = statement
                    .query_map([file], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                if !rules.is_empty() {
                    block.push_str(heading);
                    block.push('\n');
                    for rule in rules {
                        block.push_str(&["- ", &rule, "\n"].concat());
                    }
                    block.push('\n');
                }
            }
            let approved = examples(
                conn,
                "SELECT COALESCE(final_text, original_text), NULL FROM draft_events e
                 WHERE kind IN ('approved', 'edited', 'posted')
                   AND id = (SELECT MAX(id) FROM draft_events
                             WHERE draft_id = e.draft_id
                               AND kind IN ('approved', 'edited', 'posted'))
                 ORDER BY id DESC LIMIT ?1",
                APPROVED_EXAMPLES,
            )?;
            let rejected = examples(
                conn,
                "SELECT original_text, reason FROM draft_events
                 WHERE kind = 'rejected' ORDER BY id DESC LIMIT ?1",
                REJECTED_EXAMPLES,
            )?;
            if !approved.is_empty() {
                block.push_str("Drafts he approved (match this):\n");
                for (text, _) in approved {
                    block.push_str(&["- ", &text.replace('\n', " / "), "\n"].concat());
                }
                block.push('\n');
            }
            if !rejected.is_empty() {
                block.push_str("Drafts he rejected (avoid this):\n");
                for (text, reason) in rejected {
                    let why = reason
                        .map(|reason| [" (", &reason, ")"].concat())
                        .unwrap_or_default();
                    block.push_str(&["- ", &text.replace('\n', " / "), &why, "\n"].concat());
                }
            }
            Ok(block)
        })
        .await
    }
}

/// One decision for the review job to read.
#[derive(Debug, Clone, Serialize)]
pub struct DraftEvent {
    pub id: i64,
    pub kind: String,
    pub original_text: String,
    pub final_text: Option<String>,
    pub reason: Option<String>,
}

/// What the review job wants done, already checked against its input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleChange {
    Add { text: String, events: Vec<i64> },
    Support { rule: i64, events: Vec<i64> },
    Retire { rule: i64 },
}

/// A candidate becomes active once this many distinct decisions support it.
pub const PROMOTE_AT: i64 = 3;
/// Most active style rules kept; past it the one supported longest ago is retired.
pub const MAX_ACTIVE_STYLE: i64 = 12;

/// What a review changed, for the learning run's report.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReviewApplied {
    pub added: usize,
    pub promoted: usize,
    pub retired: usize,
}

impl Store {
    /// How many decisions the review job has not seen yet.
    pub async fn count_unreviewed_events(&self) -> Result<usize, StoreError> {
        self.call(|conn| {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM draft_events
                 WHERE id > COALESCE((SELECT MAX(last_event_id) FROM learning_runs), 0)",
                [],
                |row| row.get(0),
            )?;
            Ok(usize::try_from(count).unwrap_or_default())
        })
        .await
    }

    /// Decisions the review job has not seen yet, oldest first.
    pub async fn unreviewed_events(&self) -> Result<Vec<DraftEvent>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, kind, original_text, final_text, reason FROM draft_events
                 WHERE id > COALESCE((SELECT MAX(last_event_id) FROM learning_runs), 0)
                 ORDER BY id LIMIT ?1",
            )?;
            let rows = statement.query_map([REVIEW_BATCH], |row| {
                Ok(DraftEvent {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    original_text: row.get(2)?,
                    final_text: row.get(3)?,
                    reason: row.get(4)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// The latest `limit` decisions whatever their review state, oldest first, for trying models
    /// on the review job without touching what it has reviewed.
    pub async fn recent_events(&self, limit: usize) -> Result<Vec<DraftEvent>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, kind, original_text, final_text, reason FROM (
                     SELECT * FROM draft_events ORDER BY id DESC LIMIT ?1
                 ) ORDER BY id",
            )?;
            let rows = statement.query_map([limit], |row| {
                Ok(DraftEvent {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    original_text: row.get(2)?,
                    final_text: row.get(3)?,
                    reason: row.get(4)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Applies a review in one transaction and marks its events reviewed. The rules that became
    /// active are announced in the stream.
    pub async fn apply_review(
        &self,
        changes: Vec<RuleChange>,
        last_event_id: i64,
    ) -> Result<ReviewApplied, StoreError> {
        let (applied, promoted) = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let now = Utc::now();
                let mut applied = ReviewApplied::default();
                let mut touched = Vec::new();
                for change in changes {
                    match change {
                        RuleChange::Add { text, events } => {
                            let text = validate_text(&text)?;
                            tx.execute(
                                "INSERT INTO rules (file, text, status, origin, updated_at)
                                 VALUES ('style', ?1, 'candidate', 'review', ?2)",
                                params![text, now],
                            )?;
                            let rule = tx.last_insert_rowid();
                            link_evidence(&tx, rule, &events)?;
                            touched.push(rule);
                            applied.added += 1;
                        }
                        RuleChange::Support { rule, events } => {
                            link_evidence(&tx, rule, &events)?;
                            tx.execute(
                                "UPDATE rules SET updated_at = ?2 WHERE id = ?1",
                                params![rule, now],
                            )?;
                            touched.push(rule);
                        }
                        RuleChange::Retire { rule } => {
                            applied.retired += tx.execute(
                                "UPDATE rules SET status = 'retired', updated_at = ?2
                                 WHERE id = ?1 AND origin != 'user'",
                                params![rule, now],
                            )?;
                        }
                    }
                }
                let mut promoted = Vec::new();
                for rule in touched {
                    let went_live = tx.execute(
                        "UPDATE rules SET status = 'active', activated_at = ?2
                         WHERE id = ?1 AND status = 'candidate'
                           AND (SELECT COUNT(*) FROM rule_evidence WHERE rule_id = ?1) >= ?3",
                        params![rule, now, PROMOTE_AT],
                    )?;
                    if went_live > 0 {
                        promoted.push(rule);
                    }
                }
                // Over the cap, retire the learned rule whose support is oldest; user rules stay.
                applied.retired += tx.execute(
                    "UPDATE rules SET status = 'retired', updated_at = ?1
                     WHERE id IN (SELECT id FROM rules
                                  WHERE file = 'style' AND status = 'active' AND origin != 'user'
                                  ORDER BY updated_at
                                  LIMIT MAX(0, (SELECT COUNT(*) FROM rules
                                                WHERE file = 'style' AND status = 'active') - ?2))",
                    params![now, MAX_ACTIVE_STYLE],
                )?;
                tx.execute(
                    "INSERT INTO learning_runs (last_event_id) VALUES (?1)",
                    params![last_event_id],
                )?;
                tx.commit()?;
                applied.promoted = promoted.len();
                Ok((applied, promoted))
            })
            .await?;
        for rule in &promoted {
            self.add_feed(super::FeedKind::Learned, rule.to_string())
                .await?;
        }
        Ok(applied)
    }
}

fn link_evidence(conn: &Connection, rule: i64, events: &[i64]) -> rusqlite::Result<()> {
    for event in events {
        conn.execute(
            "INSERT OR IGNORE INTO rule_evidence (rule_id, event_id) VALUES (?1, ?2)",
            params![rule, event],
        )?;
    }
    Ok(())
}

impl Store {
    /// For the reply writer: `handle`'s best real replies by views, and the reply lessons in force.
    pub async fn reply_examples(&self, handle: OwnHandle) -> Result<String, StoreError> {
        self.call(move |conn| {
            let mut block = String::new();
            let mut statement = conn.prepare_cached(
                "SELECT p.text, m.views, p.reply_to_handle
                 FROM posts p
                 JOIN metric_snapshots m ON m.rowid = (
                     SELECT rowid FROM metric_snapshots WHERE post_id = p.id
                     ORDER BY captured_at DESC LIMIT 1)
                 WHERE p.handle = ?1 COLLATE NOCASE AND p.is_reply = 1 AND p.reply_to_handle IS NOT NULL
                   AND m.views IS NOT NULL
                 ORDER BY m.views DESC LIMIT ?2",
            )?;
            let best = statement
                .query_map(params![handle.as_str(), BEST_REPLIES], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if !best.is_empty() {
                block.push_str("His best replies so far (views, under whom):\n");
                for (text, views, parent) in best {
                    let _ = writeln!(
                        block,
                        "- {views} views under @{parent}: {}",
                        text.replace('\n', " / ")
                    );
                }
            }
            let mut statement = conn.prepare_cached(
                "SELECT text FROM rules WHERE status = 'active' AND origin = 'stats'
                   AND text LIKE 'replies%'",
            )?;
            for lesson in statement.query_map([], |row| row.get::<_, String>(0))? {
                block.push_str(&["- ", &lesson?, "\n"].concat());
            }
            Ok(block)
        })
        .await
    }
}

fn examples(
    conn: &Connection,
    sql: &str,
    limit: usize,
) -> rusqlite::Result<Vec<(String, Option<String>)>> {
    let mut statement = conn.prepare_cached(sql)?;
    let rows = statement.query_map([limit], |row| Ok((row.get(0)?, row.get(1)?)))?;
    rows.collect()
}

fn validate_file(file: &str) -> Result<(), StoreError> {
    if matches!(file, "style" | "lessons") {
        Ok(())
    } else {
        Err(StoreError::Invalid(format!("unknown rule file {file:?}")))
    }
}

fn validate_text(text: &str) -> Result<String, StoreError> {
    let text = text.trim();
    let length = text.chars().count();
    if length == 0 || length > MAX_RULE_CHARS {
        return Err(StoreError::Invalid(format!(
            "a rule needs 1-{MAX_RULE_CHARS} characters"
        )));
    }
    Ok(text.to_owned())
}

fn require_rule(conn: &Connection, id: i64) -> Result<(), StoreError> {
    conn.query_row("SELECT 1 FROM rules WHERE id = ?1", [id], |_| Ok(()))
        .optional()?
        .ok_or(StoreError::UnknownRule(id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn decisions_and_rules_shape_the_writer_prompt() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.learned_prompt().await.unwrap(), "");

        let kept = store
            .create_draft("claude 6 writes rust".into(), None)
            .await
            .unwrap();
        store
            .approve_draft(kept, "claude 6 writes rust now".into())
            .await
            .unwrap();
        let dropped = store
            .create_draft("here is a thread".into(), None)
            .await
            .unwrap();
        store
            .reject_draft(dropped, Some("generic".into()))
            .await
            .unwrap();
        let rule = store
            .add_user_rule("style".into(), "never use the word delve".into())
            .await
            .unwrap();

        let prompt = store.learned_prompt().await.unwrap();
        assert!(prompt.contains("- never use the word delve"));
        assert!(prompt.contains("- claude 6 writes rust now"));
        assert!(prompt.contains("- here is a thread (generic)"));

        store
            .update_rule(rule, None, Some("retired".into()))
            .await
            .unwrap();
        assert!(!store.learned_prompt().await.unwrap().contains("delve"));
        assert!(
            store
                .add_user_rule("style".into(), "x".repeat(141))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_review_reports_what_it_changed() {
        let store = Store::open_in_memory().unwrap();
        for text in ["one", "two", "three"] {
            let draft = store.create_draft(text.into(), None).await.unwrap();
            store.reject_draft(draft, None).await.unwrap();
        }
        assert_eq!(store.count_unreviewed_events().await.unwrap(), 3);
        let events = store.unreviewed_events().await.unwrap();
        let ids: Vec<i64> = events.iter().map(|event| event.id).collect();

        let applied = store
            .apply_review(
                vec![RuleChange::Add {
                    text: "no threads".into(),
                    events: ids,
                }],
                events.last().unwrap().id,
            )
            .await
            .unwrap();
        assert_eq!(
            applied,
            ReviewApplied {
                added: 1,
                promoted: 1,
                retired: 0
            }
        );
        assert_eq!(store.count_unreviewed_events().await.unwrap(), 0);
    }

    #[tokio::test]
    async fn a_posted_draft_is_one_example_with_the_text_that_went_out() {
        let store = Store::open_in_memory().unwrap();
        let id = store
            .create_draft("claude 6 writes rust".into(), None)
            .await
            .unwrap();
        store
            .approve_draft(id, "claude 6 writes rust now".into())
            .await
            .unwrap();
        store
            .call(move |conn| {
                super::super::drafts::log_event(
                    conn,
                    id,
                    "posted",
                    "claude 6 writes rust now",
                    Some("claude 6 writes rust now, finally"),
                    None,
                )?;
                Ok(())
            })
            .await
            .unwrap();

        let prompt = store.learned_prompt().await.unwrap();
        assert_eq!(prompt.matches("claude 6 writes rust").count(), 1);
        assert!(prompt.contains("- claude 6 writes rust now, finally"));
    }
}
