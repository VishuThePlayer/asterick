use std::fmt;

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::attempts::{PublishInfo, attach_publish};
use super::reflect::credit_rules;
use super::{Standing, Store, StoreError};
use crate::engine::review::Scores;
use crate::xlab::publish::ApprovedDraft;

/// A proposed draft nobody decided on is stale news after this long.
pub const DRAFT_SHELF_LIFE: TimeDelta = TimeDelta::hours(48);
/// How long a post stays in the Queue to be acknowledged, and its siblings can be restored.
pub(super) const POSTED_SHOWN_FOR: TimeDelta = TimeDelta::hours(24);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct DraftId(pub(crate) i64);

impl fmt::Display for DraftId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DraftStatus {
    Proposed,
    Approved,
    Rejected,
    Posted,
}

impl DraftStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Proposed => "proposed",
            Self::Approved => "approved",
            Self::Rejected => "rejected",
            Self::Posted => "posted",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        [Self::Proposed, Self::Approved, Self::Rejected, Self::Posted]
            .into_iter()
            .find(|status| status.as_str() == value)
    }
}

impl fmt::Display for DraftStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

pub(super) const DRAFT_SELECT: &str =
    "SELECT d.id, d.text, d.hook_type, d.status, d.created_at, d.score,
            d.review_note, d.media_kind, d.media_query, s.title,
            (SELECT url FROM news_items WHERE story_id = s.id ORDER BY id LIMIT 1), d.scores,
            d.reviewer
     FROM drafts d LEFT JOIN stories s ON s.id = d.story_id";

pub(super) fn draft_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Draft> {
    let status: DraftStatus = row.get(3)?;
    let created_at: DateTime<Utc> = row.get(4)?;
    Ok(Draft {
        id: DraftId(row.get(0)?),
        text: row.get(1)?,
        hook_type: row.get(2)?,
        status,
        stage: Stage::of(status),
        created_at,
        expires_at: (status == DraftStatus::Proposed).then(|| created_at + DRAFT_SHELF_LIFE),
        publish: None,
        score: row.get(5)?,
        review_note: row.get(6)?,
        media_kind: row.get(7)?,
        media_query: row.get(8)?,
        story_title: row.get(9)?,
        story_url: row.get(10)?,
        scores: row
            .get::<_, Option<String>>(11)?
            .and_then(|json| serde_json::from_str(&json).ok()),
        reviewer: row
            .get::<_, Option<String>>(12)?
            .and_then(|json| serde_json::from_str(&json).ok()),
    })
}

impl rusqlite::types::FromSql for DraftStatus {
    fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        let text = value.as_str()?;
        Self::parse(text).ok_or_else(|| {
            rusqlite::types::FromSqlError::Other(format!("unknown draft status {text:?}").into())
        })
    }
}

/// What the user sees of a draft: the decision, and for a sent post, what X has shown so far.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Proposed,
    Approved,
    /// Sent to the composer; Asterick is looking for it on X.
    Posting,
    /// The checks ran out without finding it.
    Unseen,
    Posted,
    Rejected,
}

impl Stage {
    fn of(status: DraftStatus) -> Self {
        match status {
            DraftStatus::Proposed => Self::Proposed,
            DraftStatus::Approved => Self::Approved,
            DraftStatus::Rejected => Self::Rejected,
            DraftStatus::Posted => Self::Posted,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Draft {
    pub id: DraftId,
    pub text: String,
    pub hook_type: Option<String>,
    pub status: DraftStatus,
    pub stage: Stage,
    pub created_at: DateTime<Utc>,
    /// When a proposed draft will be dropped as stale.
    pub expires_at: Option<DateTime<Utc>>,
    /// Set for approved drafts that were sent to X and for posted ones.
    pub publish: Option<PublishInfo>,
    /// Engine drafts only: reviewer score 0–10, the reviewer's note, the suggested media and
    /// the story the draft reacts to.
    pub score: Option<f64>,
    pub review_note: Option<String>,
    pub media_kind: Option<String>,
    pub media_query: Option<String>,
    pub story_title: Option<String>,
    pub story_url: Option<String>,
    /// Every score the editor gave, for drafts written since they were kept.
    pub scores: Option<Scores>,
    /// How the draft stood against known posts when the reviewer compared them; none until it
    /// has been compared.
    pub reviewer: Option<Standing>,
}

impl Store {
    pub async fn create_draft(
        &self,
        text: String,
        hook_type: Option<String>,
    ) -> Result<DraftId, StoreError> {
        let id = self
            .call(move |conn| {
                conn.execute(
                    "INSERT INTO drafts (text, hook_type, status, created_at) VALUES (?1, ?2, ?3, ?4)",
                    params![text, hook_type, DraftStatus::Proposed.as_str(), Utc::now()],
                )?;
                Ok(DraftId(conn.last_insert_rowid()))
            })
            .await?;
        self.add_feed(super::FeedKind::Draft, id.to_string())
            .await?;
        Ok(id)
    }

    /// Newest first: drafts still to decide or send, and posts confirmed in the last day.
    pub async fn open_drafts(&self) -> Result<Vec<Draft>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{DRAFT_SELECT} WHERE d.expired_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM autopilot_log l WHERE l.draft_id = d.id
                                   AND l.status IN ('scheduling', 'scheduled', 'sent'))
                   AND (d.status IN ('proposed', 'approved')
                        OR (d.status = 'posted' AND EXISTS (
                            SELECT 1 FROM post_attempts a
                            WHERE a.draft_id = d.id AND a.state IN ('matched', 'manual')
                              AND a.finished_at >= ?1)))
                 ORDER BY d.id DESC"
            ))?;
            let mut drafts = statement
                .query_map([Utc::now() - POSTED_SHOWN_FOR], draft_from_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            attach_publish(conn, &mut drafts)?;
            Ok(drafts)
        })
        .await
    }

    pub async fn draft(&self, id: DraftId) -> Result<Draft, StoreError> {
        self.call(move |conn| {
            let mut draft = conn
                .query_row(
                    &format!("{DRAFT_SELECT} WHERE d.id = ?1"),
                    [id.0],
                    draft_from_row,
                )
                .optional()?
                .ok_or(StoreError::UnknownDraft(id))?;
            attach_publish(conn, std::slice::from_mut(&mut draft))?;
            Ok(draft)
        })
        .await
    }

    /// Expires proposed drafts older than `max_age` and returns how many are still waiting.
    pub async fn expire_and_count_waiting(
        &self,
        max_age: chrono::Duration,
    ) -> Result<usize, StoreError> {
        self.call(move |conn| {
            let now = Utc::now();
            conn.execute(
                // A draft planned for a later day (the week plan, the thread) keeps until then.
                "UPDATE drafts SET expired_at = ?1, closed_reason = 'stale'
                 WHERE status = 'proposed' AND expired_at IS NULL AND created_at < ?2
                   AND NOT EXISTS (SELECT 1 FROM made_stories m WHERE m.story_id = drafts.story_id
                                   AND m.not_before > ?2)",
                params![now, now - max_age],
            )?;
            // Drafts planned for later are not waiting for him yet, so they do not hold up the news.
            let waiting: i64 = conn.query_row(
                "SELECT COUNT(*) FROM drafts d WHERE d.status = 'proposed' AND d.expired_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM made_stories m WHERE m.story_id = d.story_id
                                   AND m.not_before > ?1)",
                [now],
                |row| row.get(0),
            )?;
            Ok(usize::try_from(waiting).unwrap_or(0))
        })
        .await
    }

    /// Records the user's approval of `text` (their possibly edited version of the draft).
    /// The decision is logged for the learning loop: an edit records both versions. An approved
    /// draft can still be edited; sending it unchanged records nothing new.
    pub async fn approve_draft(&self, id: DraftId, text: String) -> Result<(), StoreError> {
        let edited = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let status = require_open(&tx, id)?;
                let original: String =
                    tx.query_row("SELECT text FROM drafts WHERE id = ?1", [id.0], |row| {
                        row.get(0)
                    })?;
                if status == DraftStatus::Approved && text.trim() == original.trim() {
                    return Ok(false);
                }
                tx.execute(
                    "UPDATE drafts SET text = ?2, status = 'approved',
                     approved_at = COALESCE(approved_at, ?3)
                 WHERE id = ?1",
                    params![id.0, text, Utc::now()],
                )?;
                let kind = if text.trim() == original.trim() {
                    "approved"
                } else {
                    "edited"
                };
                log_event(&tx, id, kind, &original, Some(&text), None)?;
                if kind == "approved" {
                    credit_rules(&tx, id)?;
                }
                tx.commit()?;
                Ok(kind == "edited")
            })
            .await?;
        self.notify_drafts();
        if edited {
            self.queue_reflection().await?;
        }
        Ok(())
    }

    /// `reason` is the user's one-tap reason ("not my voice", "wrong fact", …), if given. An
    /// approved draft can be discarded too, unless Asterick is still looking for it on X.
    pub async fn reject_draft(
        &self,
        id: DraftId,
        reason: Option<String>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            require_open(&tx, id)?;
            let watching: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM post_attempts WHERE draft_id = ?1 AND state = 'watching')",
                [id.0],
                |row| row.get(0),
            )?;
            if watching {
                return Err(StoreError::Posting(id));
            }
            tx.execute(
                "UPDATE post_attempts SET state = 'cancelled', finished_at = ?2
                 WHERE draft_id = ?1 AND state = 'unseen'",
                params![id.0, Utc::now()],
            )?;
            let original: String =
                tx.query_row("SELECT text FROM drafts WHERE id = ?1", [id.0], |row| {
                    row.get(0)
                })?;
            tx.execute(
                "UPDATE drafts SET status = 'rejected' WHERE id = ?1",
                [id.0],
            )?;
            log_event(&tx, id, "rejected", &original, None, reason.as_deref())?;
            tx.commit()?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        self.queue_reflection().await?;
        Ok(())
    }

    /// The only constructor of [`ApprovedDraft`].
    pub async fn approved_draft(&self, id: DraftId) -> Result<ApprovedDraft, StoreError> {
        self.call(move |conn| {
            require_status(conn, id, DraftStatus::Approved)?;
            let (text, source_url, gif_query) = conn.query_row(
                "SELECT d.text,
                        (SELECT url FROM news_items WHERE story_id = d.story_id ORDER BY id LIMIT 1),
                        CASE WHEN d.media_kind = 'gif' THEN NULLIF(TRIM(d.media_query), '') END
                 FROM drafts d WHERE d.id = ?1",
                [id.0],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;
            Ok(ApprovedDraft {
                id,
                text,
                source_url,
                gif_query,
            })
        })
        .await
    }
}

pub(super) fn log_event(
    conn: &Connection,
    draft: DraftId,
    kind: &str,
    original: &str,
    final_text: Option<&str>,
    reason: Option<&str>,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO draft_events (draft_id, kind, original_text, final_text, reason, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![draft.0, kind, original, final_text, reason, Utc::now()],
    )?;
    Ok(())
}

/// The status of a draft that can still be decided on: proposed or approved.
fn require_open(conn: &Connection, id: DraftId) -> Result<DraftStatus, StoreError> {
    match status_of(conn, id)? {
        status @ (DraftStatus::Proposed | DraftStatus::Approved) => Ok(status),
        status => Err(StoreError::DraftState { id, status }),
    }
}

fn status_of(conn: &Connection, id: DraftId) -> Result<DraftStatus, StoreError> {
    let status: String = conn
        .query_row("SELECT status FROM drafts WHERE id = ?1", [id.0], |row| {
            row.get(0)
        })
        .optional()?
        .ok_or(StoreError::UnknownDraft(id))?;
    DraftStatus::parse(&status).ok_or(StoreError::BadStatus(status))
}

pub(super) fn require_status(
    conn: &Connection,
    id: DraftId,
    wanted: DraftStatus,
) -> Result<(), StoreError> {
    let status = status_of(conn, id)?;
    if status == wanted {
        Ok(())
    } else {
        Err(StoreError::DraftState { id, status })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_approved_drafts_can_be_published() {
        let store = Store::open_in_memory().unwrap();
        let id = store
            .create_draft("first".into(), Some("question".into()))
            .await
            .unwrap();
        assert!(matches!(
            store.approved_draft(id).await,
            Err(StoreError::DraftState {
                status: DraftStatus::Proposed,
                ..
            })
        ));

        store
            .approve_draft(id, "first, edited".into())
            .await
            .unwrap();
        let approved = store.approved_draft(id).await.unwrap();
        assert_eq!(approved.text(), "first, edited");
        store.reject_draft(id, None).await.unwrap();
        assert!(store.approve_draft(id, "again".into()).await.is_err());
    }

    #[tokio::test]
    async fn rejected_drafts_leave_the_open_list() {
        let store = Store::open_in_memory().unwrap();
        let kept = store.create_draft("keep".into(), None).await.unwrap();
        let dropped = store.create_draft("drop".into(), None).await.unwrap();
        store.reject_draft(dropped, None).await.unwrap();
        let open = store.open_drafts().await.unwrap();
        assert_eq!(
            open.iter().map(|draft| draft.id).collect::<Vec<_>>(),
            vec![kept]
        );
        assert!(matches!(
            store.reject_draft(DraftId(99), None).await,
            Err(StoreError::UnknownDraft(_))
        ));
    }
}
