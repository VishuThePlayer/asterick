//! The saved searches the search watch runs, and what their results lead to. A search's posts go
//! into `reply_candidates` the way a watched account's do (see `authors::find_candidates`).

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;

use super::authors::{MIN_FOLLOWERS, REPLY_WINDOW, find_candidates};
use super::xlab::write_timeline;
use super::{OwnHandle, Store, StoreError};
use crate::xlab::{Post, Timeline};

const SEEDED_KEY: &str = "x_searches_seeded";
/// Each level after a failure doubles the gap: 20, 40, 80 minutes at the default.
const MAX_LEVEL: i64 = 2;
/// Authors a search may suggest as watched accounts in one run.
const SUGGESTED_PER_RUN: usize = 3;

#[derive(Debug, Clone, Serialize)]
pub struct Search {
    pub id: i64,
    pub query: String,
    pub every_minutes: i64,
    pub paused: bool,
    pub last_run_at: Option<DateTime<Utc>>,
    pub next_run_at: Option<DateTime<Utc>>,
    /// Minutes between runs now, after any back-off.
    pub gap_minutes: i64,
    pub last_error: Option<String>,
    pub runs: i64,
    pub posts_found: i64,
    pub candidates_made: i64,
    /// The autopilot may send under this search's posts on its own, or only draft them.
    pub auto_reply: bool,
}

/// What one run of a search led to.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct SearchRead {
    pub posts: usize,
    pub candidates: usize,
    /// Authors of new candidates, for suggesting as watched accounts.
    pub authors: Vec<String>,
}

fn search_from(row: &Row<'_>) -> rusqlite::Result<Search> {
    let every: i64 = row.get(2)?;
    let level: i64 = row.get(6)?;
    Ok(Search {
        id: row.get(0)?,
        query: row.get(1)?,
        every_minutes: every,
        paused: row.get(3)?,
        last_run_at: row.get(4)?,
        next_run_at: row.get(5)?,
        gap_minutes: every << level.clamp(0, MAX_LEVEL),
        last_error: row.get(7)?,
        runs: row.get(8)?,
        posts_found: row.get(9)?,
        candidates_made: row.get(10)?,
        auto_reply: row.get(11)?,
    })
}

const COLUMNS: &str = "id, query, every_minutes, paused, last_run_at, next_run_at, level,
                       last_error, runs, posts_found, candidates_made, auto_reply";

fn clean_query(raw: &str) -> Result<String, StoreError> {
    let query = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if query.is_empty() || query.chars().count() > 200 {
        return Err(StoreError::Invalid(
            "a search needs 1 to 200 characters".to_owned(),
        ));
    }
    Ok(query)
}

impl Store {
    /// Saves the configured queries the first time Asterick runs, their first runs spread over one
    /// gap. After that the list is the user's: a query removed from the page does not come back.
    pub async fn seed_searches(
        &self,
        queries: Vec<String>,
        every_minutes: i64,
    ) -> Result<bool, StoreError> {
        if self.setting(SEEDED_KEY).await?.is_some() {
            return Ok(false);
        }
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let now = Utc::now();
            let count = i64::try_from(queries.len()).unwrap_or(1).max(1);
            for (index, query) in queries.iter().enumerate() {
                let Ok(query) = clean_query(query) else {
                    continue;
                };
                let offset = every_minutes * i64::try_from(index).unwrap_or(0) / count;
                tx.execute(
                    "INSERT OR IGNORE INTO x_searches (query, every_minutes, added_at, next_run_at)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![query, every_minutes, now, now + TimeDelta::minutes(offset)],
                )?;
            }
            tx.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, 'true', ?2)",
                params![SEEDED_KEY, now],
            )?;
            tx.commit()?;
            Ok(true)
        })
        .await
    }

    pub async fn searches(&self) -> Result<Vec<Search>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .prepare(&format!("SELECT {COLUMNS} FROM x_searches ORDER BY id"))?
                .query_map([], search_from)?
                .collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    pub async fn add_search(&self, raw: String, every_minutes: i64) -> Result<Search, StoreError> {
        let query = clean_query(&raw)?;
        self.call(move |conn| {
            let added = conn.execute(
                "INSERT OR IGNORE INTO x_searches (query, every_minutes, added_at, next_run_at)
                 VALUES (?1, ?2, ?3, ?3)",
                params![query, every_minutes, Utc::now()],
            )?;
            if added == 0 {
                return Err(StoreError::Invalid(format!("\"{query}\" is already saved")));
            }
            Ok(conn.query_row(
                &format!("SELECT {COLUMNS} FROM x_searches WHERE query = ?1"),
                [query],
                search_from,
            )?)
        })
        .await
    }

    pub async fn remove_search(&self, id: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute("DELETE FROM x_searches WHERE id = ?1", [id])?;
            Ok(())
        })
        .await
    }

    pub async fn set_search_auto(&self, id: i64, on: bool) -> Result<(), StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE x_searches SET auto_reply = ?2 WHERE id = ?1",
                params![id, on],
            )?;
            if changed == 0 {
                return Err(StoreError::Invalid("that search is not saved".to_owned()));
            }
            Ok(())
        })
        .await
    }

    pub async fn set_search_paused(&self, id: i64, paused: bool) -> Result<(), StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE x_searches SET paused = ?2 WHERE id = ?1",
                params![id, paused],
            )?;
            if changed == 0 {
                return Err(StoreError::Invalid("that search is not saved".to_owned()));
            }
            Ok(())
        })
        .await
    }

    /// The search whose turn it is: not paused and due, the longest waiting first.
    pub async fn due_search(&self, now: DateTime<Utc>) -> Result<Option<Search>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    &format!(
                        "SELECT {COLUMNS} FROM x_searches
                         WHERE paused = 0 AND (next_run_at IS NULL OR next_run_at <= ?1)
                         ORDER BY next_run_at IS NOT NULL, next_run_at, id LIMIT 1"
                    ),
                    [now],
                    search_from,
                )
                .optional()?)
        })
        .await
    }

    /// Stores the posts a run found and the candidates among them: original posts by someone
    /// else, under two hours old, from an author not known to be under [`MIN_FOLLOWERS`].
    /// Each author keeps at most the candidates a watched account's page would.
    #[allow(
        clippy::too_many_lines,
        reason = "one transaction: filter the page, store it, make the candidates, count the run"
    )]
    pub async fn record_search_page(
        &self,
        id: i64,
        timeline: Timeline,
        own: OwnHandle,
    ) -> Result<SearchRead, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let now = timeline.captured_at;
            let (query, every): (String, i64) = tx.query_row(
                "SELECT query, every_minutes FROM x_searches WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let mut blocked = tx.prepare(
                "SELECT 1 FROM niche_authors WHERE handle = ?1 COLLATE NOCASE
                   AND status IN ('out_of_band', 'unreadable')",
            )?;
            let mut kept: Vec<Post> = Vec::new();
            for post in &timeline.posts {
                let young = post
                    .created_at
                    .is_some_and(|at| at <= now && now - at < REPLY_WINDOW);
                let small = post
                    .author_followers
                    .is_some_and(|followers| followers < MIN_FOLLOWERS.unsigned_abs());
                if post.is_repost
                    || post.is_ad
                    || post.is_reply
                    || !young
                    || small
                    || post.handle.eq_ignore_ascii_case(own.as_str())
                    || blocked.exists([&post.handle])?
                {
                    continue;
                }
                kept.push(post.clone());
            }
            drop(blocked);
            let page = Timeline {
                posts: kept.clone(),
                ..timeline
            };
            write_timeline(&tx, &page)?;
            let mut candidates = 0;
            let mut authors: Vec<String> = Vec::new();
            let known: Vec<String> = kept.iter().map(|post| post.id.clone()).collect();
            for post in &kept {
                if authors
                    .iter()
                    .any(|handle| handle.eq_ignore_ascii_case(&post.handle))
                {
                    continue;
                }
                let theirs: Vec<Post> = kept
                    .iter()
                    .filter(|other| other.handle.eq_ignore_ascii_case(&post.handle))
                    .cloned()
                    .collect();
                let followers = post
                    .author_followers
                    .and_then(|followers| i64::try_from(followers).ok());
                let made = find_candidates(
                    &tx,
                    &post.handle,
                    &theirs,
                    followers,
                    &format!(" found by the search \"{query}\""),
                    now,
                )?;
                if made > 0 {
                    candidates += made;
                    authors.push(post.handle.clone());
                }
            }
            // The candidates this run made, remembered with the search that found them.
            for id_of in &known {
                tx.execute(
                    "UPDATE reply_candidates SET via_search = ?2
                     WHERE post_id = ?1 AND via_search IS NULL AND found_at = ?3",
                    params![id_of, id, now],
                )?;
            }
            tx.execute(
                "UPDATE x_searches
                 SET last_run_at = ?2, next_run_at = ?5, level = 0,
                     last_error = NULL, runs = runs + 1, posts_found = posts_found + ?3,
                     candidates_made = candidates_made + ?4
                 WHERE id = ?1",
                params![
                    id,
                    now,
                    kept.len(),
                    candidates,
                    now + TimeDelta::minutes(every)
                ],
            )?;
            tx.commit()?;
            authors.truncate(SUGGESTED_PER_RUN);
            Ok(SearchRead {
                posts: kept.len(),
                candidates,
                authors,
            })
        })
        .await
    }

    /// A run failed: the next one waits twice as long as the last, up to four times the gap.
    pub async fn search_failed(
        &self,
        id: i64,
        message: String,
        now: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let (level, every): (i64, i64) = conn.query_row(
                "SELECT level, every_minutes FROM x_searches WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let level = (level + 1).min(MAX_LEVEL);
            conn.execute(
                "UPDATE x_searches
                 SET last_error = ?2, level = ?3, last_run_at = ?4, next_run_at = ?5
                 WHERE id = ?1",
                params![
                    id,
                    message,
                    level,
                    now,
                    now + TimeDelta::minutes(every << level)
                ],
            )?;
            Ok(())
        })
        .await
    }

    /// Posts and profiles xAI billed in the last 24 hours.
    pub async fn xai_fetched_today(&self, now: DateTime<Utc>) -> Result<(u32, u32), StoreError> {
        self.call(move |conn| {
            Ok(conn.query_row(
                "SELECT COALESCE(SUM(posts_fetched), 0), COALESCE(SUM(profiles_fetched), 0)
                 FROM provider_calls WHERE provider = 'xai' AND at > ?1",
                [now - TimeDelta::hours(24)],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        })
        .await
    }

    /// Notes what a call to xAI fetched, which is what it is billed on.
    pub async fn set_call_fetched(
        &self,
        id: i64,
        posts: u32,
        profiles: u32,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE provider_calls SET posts_fetched = ?2, profiles_fetched = ?3 WHERE id = ?1",
                params![id, posts, profiles],
            )?;
            Ok(())
        })
        .await
    }
}
