//! Stories Asterick makes from his own work: the day's ship log, the weekly post, the Sunday
//! week plan, the monthly encore and the remix beta (`docs/design/todo-x-growth-voice.md`).
//!
//! Each is a story with one item, like a build-in-public episode: its facts are all its drafts may
//! use, so the fact checks apply. The item's URL is `made://<key>`, never a page.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{OwnHandle, Store, StoreError};
use crate::xlab::Post;

/// Where a made story's item points.
pub const MADE_URL_PREFIX: &str = "made://";

/// A file of his own a post may show: a screenshot of his app, a Vider GIF or contact sheet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaFile {
    pub project: String,
    /// The file on this laptop. Never sent to a model.
    pub path: String,
    /// `screenshot`, `gif`, `image` or `video`.
    pub kind: String,
    /// What it shows, in a few words.
    pub why: String,
}

impl MediaFile {
    /// The MIME type X is given, from the file's extension; `None` for a file X does not take.
    #[must_use]
    pub fn mime(&self) -> Option<&'static str> {
        let lower = self.path.to_lowercase();
        let extension = lower.rsplit('.').next()?;
        match extension {
            "png" => Some("image/png"),
            "jpg" | "jpeg" => Some("image/jpeg"),
            "gif" => Some("image/gif"),
            "webp" => Some("image/webp"),
            "mp4" => Some("video/mp4"),
            _ => None,
        }
    }
}

/// One made story as stored.
#[derive(Debug, Clone, Serialize)]
pub struct Made {
    pub kind: String,
    pub key: String,
    pub story_id: Option<i64>,
    pub skipped: Option<String>,
    pub not_before: Option<DateTime<Utc>>,
    pub source_post_id: Option<String>,
    pub media: Vec<MediaFile>,
    pub created_at: DateTime<Utc>,
    /// The project it is about, when it is about one.
    pub project: Option<String>,
    /// Why this story was picked and what it left out, in plain words.
    pub thinking: String,
}

/// What a new made story is.
#[derive(Debug, Clone)]
pub struct NewMade {
    pub kind: &'static str,
    pub key: String,
    pub title: String,
    /// How to write it: instructions to the writer, not facts.
    pub brief: String,
    /// Everything its drafts may say.
    pub facts: Vec<String>,
    pub not_before: Option<DateTime<Utc>>,
    pub source_post_id: Option<String>,
    pub media: Vec<MediaFile>,
    pub project: Option<String>,
    pub thinking: String,
}

/// An outlier post and the median views of its author's other posts.
#[derive(Debug, Clone)]
pub struct Outlier {
    pub post: Post,
    pub author_median: f64,
}

/// One of his posts with the most views it has been read at.
#[derive(Debug, Clone, Serialize)]
pub struct TopOwnPost {
    pub id: String,
    pub text: String,
    pub posted_at: DateTime<Utc>,
    pub views: i64,
}

const MADE_SELECT: &str = "SELECT kind, key, story_id, skipped, not_before, source_post_id, media,
        created_at, project, thinking FROM made_stories";

fn made_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Made> {
    let media: String = row.get(6)?;
    Ok(Made {
        kind: row.get(0)?,
        key: row.get(1)?,
        story_id: row.get(2)?,
        skipped: row.get(3)?,
        not_before: row.get(4)?,
        source_post_id: row.get(5)?,
        media: serde_json::from_str(&media).unwrap_or_default(),
        created_at: row.get(7)?,
        project: row.get(8)?,
        thinking: row.get(9)?,
    })
}

/// The item's summary: the brief on its first line, then one fact per line.
fn summary_of(brief: &str, facts: &[String]) -> String {
    let mut lines = Vec::new();
    if !brief.trim().is_empty() {
        lines.push(format!("BRIEF: {}", brief.trim()));
    }
    lines.extend(facts.iter().map(|fact| fact.trim().to_owned()));
    lines.join("\n")
}

impl Store {
    /// Whether something was already made (or skipped) under `key`.
    pub async fn made_exists(&self, key: String) -> Result<bool, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row("SELECT 1 FROM made_stories WHERE key = ?1", [key], |_| {
                    Ok(())
                })
                .optional()?
                .is_some())
        })
        .await
    }

    /// Stores a made story and its one item, and returns the story. The story is stored as
    /// handled, so the news engine never picks it up on its own.
    pub async fn record_made(&self, made: NewMade) -> Result<i64, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let now = Utc::now();
            tx.execute(
                "INSERT INTO stories (title, first_seen_at, processed_at, engine_note)
                 VALUES (?1, ?2, ?2, ?3)",
                params![made.title, now, format!("made: {}", made.kind)],
            )?;
            let story_id = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO news_items (story_id, source, url, title, summary)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    story_id,
                    made.kind,
                    format!("{MADE_URL_PREFIX}{}", made.key),
                    made.title,
                    summary_of(&made.brief, &made.facts),
                ],
            )?;
            tx.execute(
                "INSERT INTO made_stories (kind, key, story_id, not_before, source_post_id, media,
                                           created_at, project, thinking)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    made.kind,
                    made.key,
                    story_id,
                    made.not_before,
                    made.source_post_id,
                    serde_json::to_string(&made.media)?,
                    now,
                    made.project,
                    made.thinking,
                ],
            )?;
            tx.commit()?;
            Ok(story_id)
        })
        .await
    }

    /// Records that nothing was made under `key`, and why, so it is not looked at again.
    pub async fn record_made_skip(
        &self,
        kind: &'static str,
        key: String,
        why: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT OR IGNORE INTO made_stories (kind, key, skipped, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![kind, key, why, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn made_for_story(&self, story_id: i64) -> Result<Option<Made>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    &format!("{MADE_SELECT} WHERE story_id = ?1"),
                    [story_id],
                    made_from_row,
                )
                .optional()?)
        })
        .await
    }

    /// Made stories by key, for the drafts that point at them.
    pub async fn made_by_keys(
        &self,
        keys: Vec<String>,
    ) -> Result<HashMap<String, Made>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(&format!("{MADE_SELECT} WHERE key = ?1"))?;
            let mut found = HashMap::new();
            for key in keys {
                if let Some(made) = statement.query_row([&key], made_from_row).optional()? {
                    found.insert(key, made);
                }
            }
            Ok(found)
        })
        .await
    }

    /// The newest made stories and skips, newest first.
    pub async fn recent_made(&self, limit: usize) -> Result<Vec<Made>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{MADE_SELECT} ORDER BY created_at DESC, id DESC LIMIT ?1"
            ))?;
            let rows = statement.query_map([limit], made_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Puts a file of his on a draft, or takes it off with `None`.
    pub async fn set_draft_file(
        &self,
        draft: super::DraftId,
        path: Option<String>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE drafts SET media_kind = CASE WHEN ?2 IS NULL THEN NULL ELSE 'file' END,
                                   media_query = ?2
                 WHERE id = ?1 AND status IN ('proposed', 'approved')",
                params![draft.0, path],
            )?;
            if changed == 0 {
                return Err(StoreError::UnknownDraft(draft));
            }
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// His own posts (originals, not replies or reposts) posted between `from` and `to`, most
    /// viewed first.
    pub async fn top_own_posts(
        &self,
        handle: OwnHandle,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        limit: usize,
    ) -> Result<Vec<TopOwnPost>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT p.id, p.text, p.created_at,
                        (SELECT MAX(views) FROM metric_snapshots WHERE post_id = p.id) AS views
                 FROM posts p
                 WHERE p.handle = ?1 COLLATE NOCASE AND p.is_reply = 0 AND p.is_repost = 0
                   AND p.created_precision = 'exact' AND p.created_at >= ?2 AND p.created_at < ?3
                   AND length(p.text) >= 20
                 ORDER BY views DESC LIMIT ?4",
            )?;
            let rows = statement.query_map(params![handle.as_str(), from, to, limit], |row| {
                Ok(TopOwnPost {
                    id: row.get(0)?,
                    text: row.get(1)?,
                    posted_at: row.get(2)?,
                    views: row.get::<_, Option<i64>>(3)?.unwrap_or(0),
                })
            })?;
            Ok(rows
                .collect::<rusqlite::Result<Vec<_>>>()?
                .into_iter()
                .filter(|post| post.views > 0)
                .collect())
        })
        .await
    }

    /// What a model said about an outlier's format, when it was broken down.
    pub async fn remix_format(
        &self,
        post_id: String,
    ) -> Result<Option<serde_json::Value>, StoreError> {
        self.call(move |conn| {
            let text: Option<String> = conn
                .query_row(
                    "SELECT breakdown FROM remix_formats WHERE post_id = ?1",
                    [post_id],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(text.and_then(|text| serde_json::from_str(&text).ok()))
        })
        .await
    }

    /// A stored post by id, as the reply loop read it, with its most viewed reading.
    pub async fn stored_post(&self, id: String) -> Result<Option<Post>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT p.id, p.handle, p.text, p.created_at, p.media_type, p.has_link,
                            (SELECT MAX(views) FROM metric_snapshots WHERE post_id = p.id),
                            (SELECT replies FROM metric_snapshots WHERE post_id = p.id
                             ORDER BY captured_at DESC LIMIT 1),
                            (SELECT likes FROM metric_snapshots WHERE post_id = p.id
                             ORDER BY captured_at DESC LIMIT 1),
                            p.quoted_id, p.images, p.quoted_handle, p.quoted_text, p.quoted_images
                     FROM posts p WHERE p.id = ?1",
                    [id],
                    super::authors::stored_post,
                )
                .optional()?)
        })
        .await
    }

    /// His posts with the hour they went out and what they earned, for learning his best hours:
    /// originals and quotes he wrote or edited, with views read a day after or later.
    pub async fn posting_samples(
        &self,
        handle: OwnHandle,
    ) -> Result<Vec<(DateTime<Utc>, i64)>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT p.created_at, COALESCE(f.settled_views, f.views_24h) FROM post_outcomes f
                 JOIN posts p ON p.id = f.post_id
                 WHERE p.handle = ?1 COLLATE NOCASE AND f.kind IN ('original', 'quote')
                   AND f.writer IN ('him', 'edited') AND p.created_precision = 'exact'
                   AND COALESCE(f.settled_views, f.views_24h) IS NOT NULL",
            )?;
            let rows =
                statement.query_map([handle.as_str()], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new(key: &str) -> NewMade {
        NewMade {
            kind: "shiplog",
            key: key.to_owned(),
            title: "Vider renders a chalk film".to_owned(),
            brief: "Write it as him.".to_owned(),
            facts: vec!["Rendered 4 s of animation in 0.93 s.".to_owned()],
            not_before: None,
            source_post_id: None,
            project: None,
            thinking: String::new(),
            media: vec![MediaFile {
                project: "Vider".to_owned(),
                path: "C:\\coding\\vider\\samples\\flow.gif".to_owned(),
                kind: "gif".to_owned(),
                why: "the flow template".to_owned(),
            }],
        }
    }

    #[tokio::test]
    async fn a_made_story_is_one_handled_item_with_its_brief_and_facts() {
        let store = Store::open_in_memory().unwrap();
        let story_id = store.record_made(new("shiplog:2026-12-12")).await.unwrap();
        let rows = store.story_items(story_id).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].url, "made://shiplog:2026-12-12");
        assert_eq!(
            rows[0].summary,
            "BRIEF: Write it as him.\nRendered 4 s of animation in 0.93 s."
        );
        let made = store.made_for_story(story_id).await.unwrap().unwrap();
        assert_eq!(made.media[0].mime(), Some("image/gif"));
        assert!(
            store
                .made_exists("shiplog:2026-12-12".into())
                .await
                .unwrap()
        );
        store
            .record_made_skip(
                "shiplog",
                "shiplog:2026-12-11".into(),
                "nothing real".into(),
            )
            .await
            .unwrap();
        assert!(
            store
                .made_exists("shiplog:2026-12-11".into())
                .await
                .unwrap()
        );
        assert!(store.recent_made(5).await.unwrap()[0].story_id.is_none());
    }
}
