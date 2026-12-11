use chrono::{DateTime, Duration, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::{Store, StoreError};
use crate::engine::news::{NewsItem, same_story};

/// Hacker News stories above this many points are worth a line in the X Manager stream.
const NOTABLE_POINTS: i64 = 150;

/// Whether a new story belongs in the X Manager stream: posts from watched X accounts and
/// stories the Hacker News crowd already pushed up. The rest stays in the story list.
fn is_notable(item: &NewsItem) -> bool {
    item.url.starts_with("https://x.com/")
        || item.points.is_some_and(|points| points >= NOTABLE_POINTS)
}

/// Items are grouped with stories first seen within this window.
const STORY_WINDOW_HOURS: i64 = 48;
/// Many feeds return their whole archive; anything published before this is not news.
const MAX_ITEM_AGE_HOURS: i64 = 72;

impl Store {
    /// The story a stored news item belongs to.
    pub async fn story_for_url(&self, url: String) -> Result<Option<i64>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT story_id FROM news_items WHERE url = ?1",
                    [url],
                    |row| row.get(0),
                )
                .optional()?)
        })
        .await
    }

    /// Replaces what a stored item says, for a post whose pictures have been described since it
    /// was first stored.
    pub async fn set_news_summary(&self, url: String, summary: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE news_items SET summary = ?2 WHERE url = ?1",
                params![url, summary],
            )?;
            Ok(())
        })
        .await
    }

    /// Stores unseen items, attaching each to a recent story with a matching headline or
    /// starting a new one. Returns the number of new items.
    pub async fn record_news(&self, items: Vec<NewsItem>) -> Result<usize, StoreError> {
        let (new_items, notable) = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let since = Utc::now() - Duration::hours(STORY_WINDOW_HOURS);
                let mut stories: Vec<(i64, String)> = tx
                    .prepare("SELECT id, title FROM stories WHERE first_seen_at >= ?1")?
                    .query_map([since], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()?;

                let oldest = Utc::now() - Duration::hours(MAX_ITEM_AGE_HOURS);
                let mut new_items = 0;
                let mut notable = Vec::new();
                for item in items
                    .iter()
                    .filter(|item| item.published_at.is_none_or(|at| at >= oldest))
                {
                    let known = tx
                        .query_row(
                            "SELECT 1 FROM news_items WHERE url = ?1",
                            [&item.url],
                            |_| Ok(()),
                        )
                        .optional()?
                        .is_some();
                    if known {
                        continue;
                    }
                    let matching = stories
                        .iter()
                        .find(|(_, title)| same_story(title, &item.title));
                    let story_id = if let Some((id, _)) = matching {
                        *id
                    } else {
                        tx.execute(
                            "INSERT INTO stories (title, first_seen_at) VALUES (?1, ?2)",
                            params![item.title, item.fetched_at],
                        )?;
                        let id = tx.last_insert_rowid();
                        stories.push((id, item.title.clone()));
                        if is_notable(item) {
                            notable.push(id);
                        }
                        id
                    };
                    tx.execute(
                        "INSERT INTO news_items (story_id, source, url, title, summary, points)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![
                            story_id,
                            item.source,
                            item.url,
                            item.title,
                            item.summary,
                            item.points,
                        ],
                    )?;
                    new_items += 1;
                }
                tx.commit()?;
                Ok((new_items, notable))
            })
            .await?;
        for story in notable {
            self.add_feed(super::FeedKind::News, story.to_string())
                .await?;
        }
        Ok(new_items)
    }
}

/// A story summary query filtered by `condition` (on `s`), then ordered or limited by `tail`.
pub(super) fn story_query(condition: &str, tail: &str) -> String {
    format!(
        "SELECT s.id, s.title, s.first_seen_at, COUNT(i.id), MAX(i.points),
                (SELECT url FROM news_items WHERE story_id = s.id ORDER BY id LIMIT 1),
                s.processed_at, s.engine_note
         FROM stories s JOIN news_items i ON i.story_id = s.id
         WHERE {condition}
         GROUP BY s.id
         {tail}"
    )
}

pub(super) fn story_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StorySummary> {
    Ok(StorySummary {
        id: row.get(0)?,
        title: row.get(1)?,
        first_seen_at: row.get(2)?,
        coverage: row.get(3)?,
        top_points: row.get(4)?,
        url: row.get(5)?,
        processed_at: row.get(6)?,
        engine_note: row.get(7)?,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct StorySummary {
    pub id: i64,
    pub title: String,
    pub first_seen_at: DateTime<Utc>,
    /// Number of sources covering the story.
    pub coverage: i64,
    pub top_points: Option<i64>,
    pub url: String,
    pub processed_at: Option<DateTime<Utc>>,
    /// Why the engine wrote nothing, when it skipped the story.
    pub engine_note: Option<String>,
}

impl Store {
    /// Stories first seen within the window, most covered and most upvoted first. Build-in-public
    /// episodes are not news and are left out.
    pub async fn recent_stories(&self, limit: usize) -> Result<Vec<StorySummary>, StoreError> {
        self.call(move |conn| {
            let since = Utc::now() - Duration::hours(STORY_WINDOW_HOURS);
            let mut statement = conn.prepare_cached(&story_query(
                "s.first_seen_at >= ?1 AND i.source <> 'build-in-public'",
                "ORDER BY COUNT(i.id) DESC, MAX(i.points) DESC NULLS LAST, s.first_seen_at DESC LIMIT ?2",
            ))?;
            let rows = statement.query_map(params![since, limit], story_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(source: &str, url: &str, title: &str) -> NewsItem {
        NewsItem {
            source: source.into(),
            url: url.into(),
            title: title.into(),
            summary: String::new(),
            points: None,
            published_at: None,
            fetched_at: Utc::now(),
        }
    }

    #[tokio::test]
    async fn dedupes_by_url_and_groups_rewordings_into_one_story() {
        let store = Store::open_in_memory().unwrap();
        let batch = vec![
            item(
                "blog",
                "https://a.com/1",
                "Anthropic releases Claude Opus 5.5",
            ),
            item(
                "hacker_news",
                "https://b.com/2",
                "Claude Opus 5.5 released by Anthropic",
            ),
            item("blog", "https://a.com/3", "Rust 2027 edition announced"),
        ];
        assert_eq!(store.record_news(batch.clone()).await.unwrap(), 3);
        assert_eq!(store.record_news(batch).await.unwrap(), 0);

        let stories: i64 = store
            .call(|conn| Ok(conn.query_row("SELECT COUNT(*) FROM stories", [], |row| row.get(0))?))
            .await
            .unwrap();
        assert_eq!(stories, 2);
    }

    #[tokio::test]
    async fn skips_archive_items_from_feeds() {
        let store = Store::open_in_memory().unwrap();
        let mut old = item("blog", "https://a.com/old", "Launch from last year");
        old.published_at = Some(Utc::now() - Duration::days(30));
        let fresh = item("blog", "https://a.com/new", "Launch from today");
        assert_eq!(store.record_news(vec![old, fresh]).await.unwrap(), 1);
    }
}
