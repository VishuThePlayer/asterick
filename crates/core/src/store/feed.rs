//! The X Manager stream: a row per thing that happened, pointing at the story, draft, post or
//! rule it is about. Built by code, so it costs no tokens and never overflows a context window.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use super::drafts::{DRAFT_SELECT, Draft, draft_from_row};
use super::learning::{RULE_SELECT, Rule, rule_from_row};
use super::news::{StorySummary, story_from_row, story_query};
use super::xlab::{POST_SELECT, PostSummary, post_from_row};
use super::{Store, StoreError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedKind {
    News,
    Draft,
    Performance,
    Learned,
}

impl FeedKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::News => "news",
            Self::Draft => "draft",
            Self::Performance => "performance",
            Self::Learned => "learned",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FeedItem {
    pub id: i64,
    pub kind: FeedKind,
    pub created_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub story: Option<StorySummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft: Option<Draft>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post: Option<PostSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<Rule>,
}

impl Store {
    /// Notified with the kind of every new feed item; lagging receivers just miss old ones.
    #[must_use]
    pub fn subscribe_feed(&self) -> broadcast::Receiver<FeedKind> {
        self.feed.subscribe()
    }

    /// Adds an item once per thing (re-adding the same draft is a no-op) and notifies listeners.
    pub(crate) async fn add_feed(&self, kind: FeedKind, ref_id: String) -> Result<(), StoreError> {
        let added = self
            .call(move |conn| {
                Ok(conn.execute(
                    "INSERT OR IGNORE INTO feed_items (kind, ref_id, created_at) VALUES (?1, ?2, ?3)",
                    params![kind.as_str(), ref_id, Utc::now()],
                )? > 0)
            })
            .await?;
        if added {
            // No listener is fine: the UI reloads the feed when it next opens.
            let _ = self.feed.send(kind);
        }
        Ok(())
    }

    /// Newest first, older than `before` and of `kind` when given. Items whose target was deleted
    /// are skipped.
    pub async fn feed(
        &self,
        before: Option<DateTime<Utc>>,
        kind: Option<FeedKind>,
        limit: usize,
    ) -> Result<Vec<FeedItem>, StoreError> {
        let kind = kind.map(FeedKind::as_str);
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, kind, ref_id, created_at FROM feed_items
                 WHERE (?1 IS NULL OR created_at < ?1) AND (?3 IS NULL OR kind = ?3)
                 ORDER BY created_at DESC, id DESC LIMIT ?2",
            )?;
            let rows = statement
                .query_map(params![before, limit, kind], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, DateTime<Utc>>(3)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut items = Vec::with_capacity(rows.len());
            for (id, kind, ref_id, created_at) in rows {
                if let Some(item) = resolve(conn, id, &kind, &ref_id, created_at)? {
                    items.push(item);
                }
            }
            Ok(items)
        })
        .await
    }
}

fn resolve(
    conn: &Connection,
    id: i64,
    kind: &str,
    ref_id: &str,
    created_at: DateTime<Utc>,
) -> rusqlite::Result<Option<FeedItem>> {
    let empty = |kind| FeedItem {
        id,
        kind,
        created_at,
        story: None,
        draft: None,
        post: None,
        rule: None,
    };
    Ok(match kind {
        "news" => conn
            .query_row(&story_query("s.id = ?1", ""), [ref_id], story_from_row)
            .optional()?
            .map(|story| FeedItem {
                story: Some(story),
                ..empty(FeedKind::News)
            }),
        "draft" => conn
            .query_row(
                &format!("{DRAFT_SELECT} WHERE d.id = ?1"),
                [ref_id],
                draft_from_row,
            )
            .optional()?
            .map(|draft| FeedItem {
                draft: Some(draft),
                ..empty(FeedKind::Draft)
            }),
        "performance" => conn
            .query_row(
                &format!("{POST_SELECT} WHERE p.id = ?1"),
                [ref_id],
                post_from_row,
            )
            .optional()?
            .map(|post| FeedItem {
                post: Some(post),
                ..empty(FeedKind::Performance)
            }),
        "learned" => conn
            .query_row(
                &format!("{RULE_SELECT} WHERE r.id = ?1"),
                [ref_id],
                rule_from_row,
            )
            .optional()?
            .map(|rule| FeedItem {
                rule: Some(rule),
                ..empty(FeedKind::Learned)
            }),
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn drafts_and_rules_appear_in_the_feed_once_and_notify() {
        let store = Store::open_in_memory().unwrap();
        let mut events = store.subscribe_feed();
        let draft = store
            .create_draft("claude 6 writes rust".into(), None)
            .await
            .unwrap();
        store
            .add_feed(FeedKind::Draft, draft.to_string())
            .await
            .unwrap();
        store
            .add_user_rule("style".into(), "no emoji".into())
            .await
            .unwrap();

        let feed = store.feed(None, None, 10).await.unwrap();
        assert_eq!(feed.len(), 2);
        assert_eq!(feed[0].kind, FeedKind::Learned);
        assert_eq!(
            feed[1].draft.as_ref().map(|draft| draft.text.as_str()),
            Some("claude 6 writes rust")
        );
        assert_eq!(events.try_recv().unwrap(), FeedKind::Draft);

        let drafts = store.feed(None, Some(FeedKind::Draft), 10).await.unwrap();
        assert_eq!(drafts.len(), 1);
        assert_eq!(drafts[0].kind, FeedKind::Draft);
    }
}
