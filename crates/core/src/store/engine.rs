use chrono::Utc;
use rusqlite::{OptionalExtension, params};

use super::{DraftId, Store, StoreError};
use crate::engine::material::SourceItem;
use crate::engine::review::Scores;
use crate::engine::write::{Media, MediaKind};

/// A reviewed draft ready to be stored as `proposed`.
#[derive(Debug, Clone)]
pub struct EngineDraft {
    pub story_id: i64,
    pub text: String,
    pub format: String,
    pub score: f64,
    pub scores: Scores,
    pub review_note: String,
    pub media: Media,
}

impl Store {
    pub async fn story_items(&self, story_id: i64) -> Result<Vec<SourceItem>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT title, url, summary FROM news_items WHERE story_id = ?1 ORDER BY id",
            )?;
            let rows = statement.query_map([story_id], |row| {
                Ok(SourceItem {
                    title: row.get(0)?,
                    url: row.get(1)?,
                    summary: row.get(2)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Records that the engine handled the story, with the reason when it wrote nothing.
    pub async fn mark_story_processed(
        &self,
        story_id: i64,
        note: Option<String>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE stories SET processed_at = ?2, engine_note = ?3 WHERE id = ?1",
                params![story_id, Utc::now(), note],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn save_engine_draft(&self, draft: EngineDraft) -> Result<DraftId, StoreError> {
        let id = self
            .call(move |conn| {
                let (media_kind, media_query) = match draft.media.kind {
                    MediaKind::None => (None, None),
                    MediaKind::Gif => (Some("gif"), Some(draft.media.query)),
                    MediaKind::Image => (Some("image"), Some(draft.media.query)),
                    MediaKind::Video => (Some("video"), Some(draft.media.query)),
                };
                let scores = serde_json::to_string(&draft.scores)?;
                let made_key: Option<String> = conn
                    .query_row(
                        "SELECT key FROM made_stories WHERE story_id = ?1",
                        [draft.story_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let episode: bool = conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM news_items WHERE story_id = ?1
                                    AND url LIKE 'backlog://build-in-public/%')",
                    [draft.story_id],
                    |row| row.get(0),
                )?;
                let bucket =
                    crate::engine::mix::bucket(&draft.format, made_key.as_deref(), episode);
                conn.execute(
                    "INSERT INTO drafts (text, hook_type, status, created_at, story_id, score,
                                     review_note, media_kind, media_query, scores, mix_bucket)
                 VALUES (?1, ?2, 'proposed', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        draft.text,
                        draft.format,
                        Utc::now(),
                        draft.story_id,
                        draft.score,
                        draft.review_note,
                        media_kind,
                        media_query,
                        scores,
                        bucket,
                    ],
                )?;
                Ok(DraftId(conn.last_insert_rowid()))
            })
            .await?;
        self.add_feed(super::FeedKind::Draft, id.to_string())
            .await?;
        Ok(id)
    }
}
