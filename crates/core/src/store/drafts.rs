use std::fmt;

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{Store, StoreError};
use crate::xlab::publish::ApprovedDraft;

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
            (SELECT url FROM news_items WHERE story_id = s.id ORDER BY id LIMIT 1)
     FROM drafts d LEFT JOIN stories s ON s.id = d.story_id";

pub(super) fn draft_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Draft> {
    Ok(Draft {
        id: DraftId(row.get(0)?),
        text: row.get(1)?,
        hook_type: row.get(2)?,
        status: row.get(3)?,
        created_at: row.get(4)?,
        score: row.get(5)?,
        review_note: row.get(6)?,
        media_kind: row.get(7)?,
        media_query: row.get(8)?,
        story_title: row.get(9)?,
        story_url: row.get(10)?,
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

#[derive(Debug, Clone, Serialize)]
pub struct Draft {
    pub id: DraftId,
    pub text: String,
    pub hook_type: Option<String>,
    pub status: DraftStatus,
    pub created_at: DateTime<Utc>,
    /// Engine drafts only: reviewer score 0–10, the reviewer's note, the suggested media and
    /// the story the draft reacts to.
    pub score: Option<f64>,
    pub review_note: Option<String>,
    pub media_kind: Option<String>,
    pub media_query: Option<String>,
    pub story_title: Option<String>,
    pub story_url: Option<String>,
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

    /// Newest first, excluding rejected drafts.
    pub async fn open_drafts(&self) -> Result<Vec<Draft>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{DRAFT_SELECT} WHERE d.status != 'rejected' AND d.expired_at IS NULL ORDER BY d.id DESC"
            ))?;
            let rows = statement.query_map([], draft_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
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
                "UPDATE drafts SET expired_at = ?1
                 WHERE status = 'proposed' AND expired_at IS NULL AND created_at < ?2",
                params![now, now - max_age],
            )?;
            let waiting: i64 = conn.query_row(
                "SELECT COUNT(*) FROM drafts WHERE status = 'proposed' AND expired_at IS NULL",
                [],
                |row| row.get(0),
            )?;
            Ok(usize::try_from(waiting).unwrap_or(0))
        })
        .await
    }

    /// Records the user's approval of `text` (their possibly edited version of the draft).
    /// The decision is logged for the learning loop: an edit records both versions.
    pub async fn approve_draft(&self, id: DraftId, text: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            require_status(&tx, id, DraftStatus::Proposed)?;
            let original: String =
                tx.query_row("SELECT text FROM drafts WHERE id = ?1", [id.0], |row| {
                    row.get(0)
                })?;
            tx.execute(
                "UPDATE drafts SET text = ?2, status = 'approved', approved_at = ?3 WHERE id = ?1",
                params![id.0, text, Utc::now()],
            )?;
            let kind = if text.trim() == original.trim() {
                "approved"
            } else {
                "edited"
            };
            log_event(&tx, id, kind, &original, Some(&text), None)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// `reason` is the user's one-tap reason ("not my voice", "wrong fact", …), if given.
    pub async fn reject_draft(
        &self,
        id: DraftId,
        reason: Option<String>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            require_status(&tx, id, DraftStatus::Proposed)?;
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
        .await
    }

    /// The only constructor of [`ApprovedDraft`].
    pub async fn approved_draft(&self, id: DraftId) -> Result<ApprovedDraft, StoreError> {
        self.call(move |conn| {
            require_status(conn, id, DraftStatus::Approved)?;
            let (text, source_url) = conn.query_row(
                "SELECT d.text,
                        (SELECT url FROM news_items WHERE story_id = d.story_id ORDER BY id LIMIT 1)
                 FROM drafts d WHERE d.id = ?1",
                [id.0],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            Ok(ApprovedDraft {
                id,
                text,
                source_url,
            })
        })
        .await
    }
}

fn log_event(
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

fn require_status(conn: &Connection, id: DraftId, wanted: DraftStatus) -> Result<(), StoreError> {
    let status: String = conn
        .query_row("SELECT status FROM drafts WHERE id = ?1", [id.0], |row| {
            row.get(0)
        })
        .optional()?
        .ok_or(StoreError::UnknownDraft(id))?;
    let status = DraftStatus::parse(&status).ok_or(StoreError::BadStatus(status))?;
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
