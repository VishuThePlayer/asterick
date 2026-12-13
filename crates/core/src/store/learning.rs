//! Learned rules and the examples the writer sees. Rules are rows, so each keeps its evidence,
//! can be switched off, and stays within a cap; the prompt block is rendered from active rows.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::ledger::{self, Entry};
use super::lessons::TOOK;
use super::{Store, StoreError};

/// Rule text longer than this is not a rule any more but an essay.
pub const MAX_RULE_CHARS: usize = 140;
const APPROVED_EXAMPLES: usize = 3;
const REJECTED_EXAMPLES: usize = 2;
/// Global style rules a draft is shown at most, the newest first.
const STYLE_RULES: usize = 12;
/// Lessons from numbers and from comparing posts, for the draft's kind.
const LESSONS: usize = 6;
/// Scoped lines a draft is shown at most: the newest ones for its kind and topic.
pub const SCOPED_LINES: usize = 5;

pub(super) const RULE_SELECT: &str = "SELECT r.id, r.file, r.text, r.status, r.origin,
            (SELECT COUNT(*) FROM rule_evidence WHERE rule_id = r.id), r.updated_at,
            r.about, r.scope_kind, r.scope_format, r.scope_topic, r.check_key, r.mode, r.pinned,
            r.helpful, r.harmful,
            (SELECT json_object('kind', e.kind, 'draft', e.original_text, 'final', e.final_text,
                                'reason', e.reason)
             FROM rule_evidence ev JOIN draft_events e ON e.id = ev.event_id
             WHERE ev.rule_id = r.id ORDER BY e.id DESC LIMIT 1)
     FROM rules r";

#[derive(Debug, Clone, Serialize)]
pub struct Rule {
    pub id: i64,
    /// `style` (voice), `lessons` (what performs) or `house` (a check and its mode).
    pub file: String,
    pub text: String,
    /// `candidate`, `active` or `archived`.
    pub status: String,
    /// `user`, `edit` (his decisions), `own_posts` (comparing posts) or `stats` (numbers),
    /// highest first.
    pub origin: String,
    pub evidence: i64,
    pub updated_at: DateTime<Utc>,
    /// What the rule is about: voice, opener, ending, length, format, context, topic or media.
    pub about: Option<String>,
    /// A scoped rule is shown only to drafts of this kind, format and topic.
    pub scope_kind: Option<String>,
    pub scope_format: Option<String>,
    pub scope_topic: Option<String>,
    /// A house rule's check and mode.
    pub check_key: Option<String>,
    pub mode: Option<String>,
    pub pinned: bool,
    pub helpful: i64,
    pub harmful: i64,
    /// The newest decision behind the rule: its kind, the draft, what he made of it and why.
    pub because: Option<serde_json::Value>,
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
        about: row.get(7)?,
        scope_kind: row.get(8)?,
        scope_format: row.get(9)?,
        scope_topic: row.get(10)?,
        check_key: row.get(11)?,
        mode: row.get(12)?,
        pinned: row.get(13)?,
        helpful: row.get(14)?,
        harmful: row.get(15)?,
        because: row
            .get::<_, Option<String>>(16)?
            .and_then(|json| serde_json::from_str(&json).ok()),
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
                    "INSERT INTO rules (file, text, status, origin, activated_at, updated_at,
                                        last_supported_at)
                     VALUES (?1, ?2, 'active', 'user', ?3, ?3, ?3)",
                    params![file, text, now],
                )?;
                let id = conn.last_insert_rowid();
                let mut entry = Entry::new("user", "add");
                entry.rule_id = Some(id);
                entry.after = Some(&text);
                ledger::record(conn, &entry)?;
                Ok(id)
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
                let before: String =
                    conn.query_row("SELECT text FROM rules WHERE id = ?1", [id], |row| {
                        row.get(0)
                    })?;
                conn.execute(
                    "UPDATE rules SET text = ?2, updated_at = ?3 WHERE id = ?1",
                    params![id, text, now],
                )?;
                let mut entry = Entry::new("user", "update");
                entry.rule_id = Some(id);
                entry.before = Some(&before);
                entry.after = Some(&text);
                ledger::record(conn, &entry)?;
            }
            if let Some(status) = status {
                if !matches!(status.as_str(), "candidate" | "active" | "archived") {
                    return Err(StoreError::Invalid(format!(
                        "unknown rule status {status:?}"
                    )));
                }
                let before: String =
                    conn.query_row("SELECT status FROM rules WHERE id = ?1", [id], |row| {
                        row.get(0)
                    })?;
                let mut entry = Entry::new("user", "status");
                entry.rule_id = Some(id);
                entry.before = Some(&before);
                entry.after = Some(&status);
                ledger::record(conn, &entry)?;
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

    /// Deletes a rule and its evidence. The ledger keeps the text, so the deletion stays on record.
    pub async fn delete_rule(&self, id: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            let text: String = conn
                .query_row("SELECT text FROM rules WHERE id = ?1", [id], |row| {
                    row.get(0)
                })
                .optional()?
                .ok_or(StoreError::UnknownRule(id))?;
            let tx = conn.transaction()?;
            tx.execute("DELETE FROM rule_evidence WHERE rule_id = ?1", [id])?;
            tx.execute("DELETE FROM rules WHERE id = ?1", [id])?;
            let mut entry = Entry::new("user", "delete");
            entry.rule_id = Some(id);
            entry.before = Some(&text);
            ledger::record(&tx, &entry)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// The learned context for a draft of `kind` on `topic`: the style rules, the lessons that
    /// hold for this kind, the newest scoped lines for exactly this kind and topic, and a few real
    /// decisions as examples. Empty until something has been learned.
    pub async fn learned_prompt(&self, kind: &str, topic: &str) -> Result<Learned, StoreError> {
        self.learned_prompt_for(kind, topic, false).await
    }

    /// [`Self::learned_prompt`] for a post about his own work when `own_work`: the lessons read
    /// from his news posts and their numbers ("about 20 words or fewer", "don't tack on a
    /// question") are left out; his own rules, retries and corrections stay.
    pub async fn learned_prompt_for(
        &self,
        kind: &str,
        topic: &str,
        own_work: bool,
    ) -> Result<Learned, StoreError> {
        let (kind, topic) = (kind.to_owned(), topic.to_owned());
        self.call(move |conn| {
            let mut learned = Learned::default();
            let style = lines(
                conn,
                "SELECT id, text, NULL FROM rules
                 WHERE file = 'style' AND status = 'active' AND scope_kind IS NULL
                   AND scope_format IS NULL AND scope_topic IS NULL
                 ORDER BY updated_at DESC, id DESC LIMIT ?3",
                (&kind, &topic, STYLE_RULES),
            )?;
            learned.block("Learned from his edits and rejections (follow these):", style);
            let lessons = lines_for(
                conn,
                "SELECT id, text, NULL FROM rules
                 WHERE file = 'lessons' AND status = 'active'
                   AND (scope_kind IS NULL OR scope_kind = ?1)
                   AND (scope_topic IS NULL OR scope_topic = ?2)
                   -- His record with draft formats says nothing to the reply writer.
                   AND NOT (?1 = 'reply' AND scope_kind IS NULL AND about = 'format')
                   AND NOT (?4 AND origin IN ('own_posts', 'stats'))
                 ORDER BY updated_at DESC, id DESC LIMIT ?3",
                (&kind, &topic, LESSONS),
                own_work,
            )?;
            learned.block(
                "Learned from what his posts earned and what he accepted (weak signals, small numbers):",
                lessons,
            );
            // A scoped rule is live at once, but only for the drafts it came from.
            let scoped = lines(
                conn,
                "SELECT id, text, scope_format FROM rules
                 WHERE file = 'style' AND status IN ('candidate', 'active')
                   AND (scope_kind IS NOT NULL OR scope_format IS NOT NULL
                        OR scope_topic IS NOT NULL)
                   AND (scope_kind IS NULL OR scope_kind = ?1)
                   AND (scope_topic IS NULL OR scope_topic = ?2)
                 ORDER BY updated_at DESC, id DESC LIMIT ?3",
                (&kind, &topic, SCOPED_LINES),
            )?;
            learned.block(
                "From his latest decisions on drafts like this one (follow these):",
                scoped,
            );
            // Drafts are what he approved and rejected; a reply is not shaped by them.
            if kind == "reply" {
                return Ok(learned);
            }
            let block = &mut learned.text;
            let approved = examples(
                conn,
                &format!(
                    "SELECT COALESCE(e.final_text, e.original_text), NULL
                     FROM draft_events e JOIN drafts d ON d.id = e.draft_id
                     WHERE e.id = (SELECT MAX(id) FROM draft_events
                                   WHERE draft_id = d.id
                                     AND kind IN ('approved', 'edited', 'posted'))
                       AND {TOOK}
                     ORDER BY e.id DESC LIMIT ?1"
                ),
                APPROVED_EXAMPLES,
            )?;
            let rejected = examples(
                conn,
                "SELECT original_text, reason FROM draft_events
                 WHERE kind = 'rejected' AND draft_id IS NOT NULL ORDER BY id DESC LIMIT ?1",
                REJECTED_EXAMPLES,
            )?;
            if !approved.is_empty() {
                block.push_str("Drafts he took (match this):\n");
                for (text, _) in approved {
                    block.push_str(&["- ", &text.replace('\n', " / "), "\n"].concat());
                }
                block.push('\n');
            }
            if !rejected.is_empty() {
                block.push_str("Drafts he turned down (avoid this):\n");
                for (text, reason) in rejected {
                    let why = reason
                        .map(|reason| [" (", &reason, ")"].concat())
                        .unwrap_or_default();
                    block.push_str(&["- ", &text.replace('\n', " / "), &why, "\n"].concat());
                }
            }
            Ok(learned)
        })
        .await
    }
}

/// What a draft was told it had learned, and the rules that said it.
#[derive(Debug, Clone, Default)]
pub struct Learned {
    pub text: String,
    pub rule_ids: Vec<i64>,
}

impl Learned {
    /// Adds a headed list of rules as `(id, text, the format it is for)`; nothing when empty.
    fn block(&mut self, heading: &str, rules: Vec<(i64, String, Option<String>)>) {
        if rules.is_empty() {
            return;
        }
        self.text.push_str(heading);
        self.text.push('\n');
        for (id, rule, format) in rules {
            self.rule_ids.push(id);
            let when = format
                .map(|format| format!("for {format} drafts: "))
                .unwrap_or_default();
            self.text.push_str(&["- ", &when, &rule, "\n"].concat());
        }
        self.text.push('\n');
    }
}

/// [`lines`] for a statement that also takes `?4`: whether the post is about his own work.
fn lines_for(
    conn: &Connection,
    sql: &str,
    (kind, topic, limit): (&str, &str, usize),
    own_work: bool,
) -> rusqlite::Result<Vec<(i64, String, Option<String>)>> {
    let mut statement = conn.prepare_cached(sql)?;
    let rows = statement.query_map(params![kind, topic, limit, own_work], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    })?;
    rows.collect()
}

/// Rules for a draft of `kind` on `topic`, at most `limit`, as `(id, text, format)`.
fn lines(
    conn: &Connection,
    sql: &str,
    (kind, topic, limit): (&str, &str, usize),
) -> rusqlite::Result<Vec<(i64, String, Option<String>)>> {
    let mut statement = conn.prepare_cached(sql)?;
    let rows = statement.query_map(params![kind, topic, limit], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    })?;
    rows.collect()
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

pub(super) fn validate_text(text: &str) -> Result<String, StoreError> {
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
    async fn news_lessons_stay_out_of_posts_about_his_work() {
        let store = Store::open_in_memory().unwrap();
        store
            .call(|conn| {
                for (text, origin) in [
                    (
                        "Make the point in one plain line of about 20 words or fewer",
                        "own_posts",
                    ),
                    ("posts with media: median 33 views", "stats"),
                    ("say what the project is before the number", "user"),
                ] {
                    conn.execute(
                        "INSERT INTO rules (file, text, status, origin, updated_at)
                         VALUES ('lessons', ?1, 'active', ?2, '2026-12-13T00:00:00Z')",
                        [text, origin],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        let news = store
            .learned_prompt("original", "other")
            .await
            .unwrap()
            .text;
        assert!(news.contains("about 20 words") && news.contains("median 33"));
        let own = store
            .learned_prompt_for("original", "other", true)
            .await
            .unwrap()
            .text;
        assert!(
            !own.contains("about 20 words") && !own.contains("median 33"),
            "{own}"
        );
        assert!(own.contains("say what the project is"));
    }

    #[tokio::test]
    async fn decisions_and_rules_shape_the_writer_prompt() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(
            store
                .learned_prompt("original", "other")
                .await
                .unwrap()
                .text,
            ""
        );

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

        let prompt = store
            .learned_prompt("original", "other")
            .await
            .unwrap()
            .text;
        assert!(prompt.contains("- never use the word delve"));
        assert!(prompt.contains("- claude 6 writes rust now"));
        assert!(prompt.contains("- here is a thread (generic)"));

        store
            .update_rule(rule, None, Some("archived".into()))
            .await
            .unwrap();
        assert!(
            !store
                .learned_prompt("original", "other")
                .await
                .unwrap()
                .text
                .contains("delve")
        );
        assert!(
            store
                .add_user_rule("style".into(), "x".repeat(141))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_deleted_rule_is_gone_and_the_ledger_keeps_its_text() {
        let store = Store::open_in_memory().unwrap();
        let id = store
            .add_user_rule("style".into(), "no emoji".into())
            .await
            .unwrap();
        store.delete_rule(id).await.unwrap();

        assert!(store.rules().await.unwrap().is_empty());
        let newest = store.ledger(1).await.unwrap().remove(0);
        assert_eq!(newest.op, "delete");
        assert_eq!(newest.before.as_deref(), Some("no emoji"));
        assert!(matches!(
            store.delete_rule(id).await,
            Err(StoreError::UnknownRule(_))
        ));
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

        let prompt = store
            .learned_prompt("original", "other")
            .await
            .unwrap()
            .text;
        assert_eq!(prompt.matches("claude 6 writes rust").count(), 1);
        assert!(prompt.contains("- claude 6 writes rust now, finally"));
    }
}
