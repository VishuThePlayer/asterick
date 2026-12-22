//! The accounts the reply loop watches, the fresh posts it finds on them, and how long that
//! data is kept. Everything here about the user's own replies is scoped by [`OwnHandle`].

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::attempts::{self, ReplyAttempt};
use super::lessons::median;
use super::tasks::{Task, latest_task};
use super::xcard::XPost;
use super::xlab::write_timeline;
use super::{OwnHandle, Store, StoreError};
use crate::xlab::{Post, Timeline};

/// Accounts read on the schedule at one time. Raised from 5, then 20, then 30, then 50 and 60, when the user lifted the daily read
/// budget (2026-12-12), and to 50 then 60 on 2026-12-22 (growth first; 60 also fits his entertainment accounts like xQc: more fresh posts to answer, still inside the
/// 1,500 reads a day): more watched accounts means more fresh posts for replies. Busy accounts
/// are read more often and quiet ones less (see `engine::authors::cadence_for_rate`).
pub const ACTIVE_SLOTS: usize = 60;
/// Below this many followers a reply is seen by too few people to be worth the read.
pub const MIN_FOLLOWERS: i64 = 500;
/// A reply to a post older than this is buried under the others.
pub(super) const REPLY_WINDOW: TimeDelta = TimeDelta::hours(2);
/// Open posts kept per account, so one chatty account does not fill the list.
const OPEN_PER_AUTHOR: i64 = 2;
/// Reads in a row that found nothing before an account is given up on.
const MAX_ERRORS: i64 = 3;
/// How many fresh posts the list shows.
const FRESH_LIMIT: usize = 5;
/// Suggestions from the user's own reply results.
const SUGGESTED_LIMIT: usize = 8;
/// Accounts offered because his single best replies landed under them.
const TOP_REPLY_LIMIT: usize = 8;

/// The posts an account's rate is counted over, and the least time a rate is believed over.
const RATE_WINDOW: TimeDelta = TimeDelta::hours(48);
const MIN_RATE_HOURS: i64 = 6;
const SUPPLY_WINDOW: TimeDelta = TimeDelta::hours(6);

const SEEDED_KEY: &str = "authors_seeded";

const SNAPSHOTS_FULL_FOR: TimeDelta = TimeDelta::days(14);
const OTHER_POSTS_KEPT: TimeDelta = TimeDelta::days(90);
const CANDIDATES_KEPT: TimeDelta = TimeDelta::days(14);
const SUGGESTIONS_KEPT: TimeDelta = TimeDelta::days(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthorStatus {
    Active,
    Candidate,
    Suggested,
    OutOfBand,
    Unreadable,
}

impl AuthorStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Candidate => "candidate",
            Self::Suggested => "suggested",
            Self::OutOfBand => "out_of_band",
            Self::Unreadable => "unreadable",
        }
    }
}

impl FromSql for AuthorStatus {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "active" => Ok(Self::Active),
            "candidate" => Ok(Self::Candidate),
            "suggested" => Ok(Self::Suggested),
            "out_of_band" => Ok(Self::OutOfBand),
            "unreadable" => Ok(Self::Unreadable),
            other => Err(FromSqlError::Other(
                format!("unknown author status {other:?}").into(),
            )),
        }
    }
}

/// How the user's own replies to one author did.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ReplyResults {
    pub count: i64,
    pub median_views: Option<f64>,
    pub max_views: Option<i64>,
}

#[allow(
    clippy::struct_excessive_bools,
    reason = "each flag is a separate fact the Setup table shows"
)]
#[derive(Debug, Clone, Serialize)]
pub struct Author {
    pub handle: String,
    pub status: AuthorStatus,
    pub pinned: bool,
    pub followers: Option<i64>,
    /// Why the account is out of band or unreadable.
    pub note: Option<String>,
    pub last_read_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub replies_sent: i64,
    pub median_views: Option<f64>,
    pub max_views: Option<i64>,
    /// The autopilot may send a reply under this account's posts on its own; off, it only drafts.
    pub auto_reply: bool,
    /// The account follows him back, as he set it in Setup or a read saw it.
    pub follows_me: bool,
    /// The last read failed for a temporary reason (the bridge was down) and is being retried.
    pub retrying: bool,
}

/// Fresh posts per hour by where they were first seen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct FreshBySource {
    pub watched: f64,
    pub search: f64,
    pub feed: f64,
}

/// An account the user can add with one click, and why it is offered.
#[derive(Debug, Clone, Serialize)]
pub struct SuggestedAuthor {
    pub handle: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct AuthorsPanel {
    pub authors: Vec<Author>,
    pub suggested: Vec<SuggestedAuthor>,
}

/// What one read of an author's page led to.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct AuthorRead {
    pub posts: usize,
    pub new_candidates: usize,
    /// The account turned out to be under [`MIN_FOLLOWERS`].
    pub out_of_band: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CandidateState {
    Quoted,
    Dismissed,
}

impl CandidateState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Quoted => "quoted",
            Self::Dismissed => "dismissed",
        }
    }
}

/// A stored post from a row of the columns `candidate_post` selects, in that order.
pub(super) fn stored_post(row: &rusqlite::Row<'_>) -> rusqlite::Result<Post> {
    let handle: String = row.get(1)?;
    Ok(Post {
        id: row.get(0)?,
        author: handle.clone(),
        handle,
        text: row.get(2)?,
        created_at: row.get(3)?,
        media_type: row
            .get::<_, Option<String>>(4)?
            .unwrap_or_else(|| "none".into()),
        has_link: row.get(5)?,
        views: row.get(6)?,
        replies: row.get(7)?,
        likes: row.get(8)?,
        reposts: None,
        is_repost: false,
        is_reply: false,
        quoted_id: row.get(9)?,
        is_ad: false,
        images: super::xlab::urls(&row.get::<_, String>(10)?),
        quoted_handle: row.get(11)?,
        quoted_text: row.get(12)?,
        quoted_images: super::xlab::urls(&row.get::<_, String>(13)?),
        avatar: None,
        verified: None,
        author_followers: None,
    })
}

/// A post that is still young enough to answer.
#[derive(Debug, Clone, Serialize)]
pub struct FreshPost {
    pub id: String,
    pub handle: String,
    pub text: String,
    pub posted_at: DateTime<Utc>,
    /// When the post turns 2 hours old.
    pub expires_at: DateTime<Utc>,
    pub views: Option<i64>,
    pub replies: Option<i64>,
    pub followers: Option<i64>,
    pub suggested: bool,
    /// The user's own replies to this author.
    pub replies_sent: i64,
    pub median_views: Option<f64>,
    pub max_views: Option<i64>,
    /// The newest request for reply options, with its result once it has one.
    pub suggest: Option<Task>,
    /// The newest request for quote drafts.
    pub quote: Option<Task>,
    /// The reply sent from here that Asterick is looking for on X, while it is open.
    pub reply: Option<ReplyAttempt>,
    /// How many pictures the post has, which the reply writer cannot see until they are described.
    pub images: usize,
    /// The post it quotes, when it quotes one; `quoted_text` is empty when the page did not show it.
    pub quoted_id: Option<String>,
    pub quoted_handle: Option<String>,
    pub quoted_text: Option<String>,
    /// The post as the card draws it.
    pub card: Option<XPost>,
    /// The newest options written for it that nobody sent yet.
    pub options: Vec<ReplyOption>,
    /// Why the autopilot did not send a reply, when it looked and held back.
    pub held: Option<Held>,
    /// The post's pictures with what the vision model read in each, when it has.
    pub pictures: Vec<Picture>,
    /// The newest request to have its pictures read, so a post is only queued once.
    pub describe: Option<Task>,
    /// Its account or the search that found it has the auto-reply flag: only then may the
    /// autopilot send under it on its own. Without it the post can only become a draft.
    pub auto_ok: bool,
    /// Its author follows him back: a reply between mutuals counts 5 + 15 on X.
    pub follows_me: bool,
}

/// One picture of a post and what the vision model said it shows.
#[derive(Debug, Clone, Serialize)]
pub struct Picture {
    pub url: String,
    /// A video's or GIF's first frame rather than a photo.
    pub frame: bool,
    pub description: Option<String>,
    /// Which model read it: "Gemini · gemini-3.5-flash-lite", or "vision" for older notes.
    pub by: Option<String>,
}

/// The post's own pictures and its quote's, matched to their notes by the address without its size
/// options (how `image_notes` keys them).
fn pictures(
    conn: &Connection,
    images: &str,
    quoted: &str,
    media_type: Option<&str>,
) -> rusqlite::Result<Vec<Picture>> {
    let frame = matches!(media_type, Some("video" | "gif"));
    // As many as the vision step reads: three of the post's own, one of its quote's.
    let own = super::xlab::urls(images)
        .into_iter()
        .take(3)
        .map(|url| (url, frame));
    let quote = super::xlab::urls(quoted)
        .into_iter()
        .take(1)
        .map(|url| (url, false));
    let mut statement =
        conn.prepare_cached("SELECT description, model FROM image_notes WHERE url = ?1")?;
    let mut found = Vec::new();
    for (url, frame) in own.chain(quote) {
        let key = url.split('?').next().unwrap_or(&url).to_owned();
        let note: Option<(String, String)> = statement
            .query_row([key], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        let (description, by) = note.unzip();
        found.push(Picture {
            url,
            frame,
            description,
            by,
        });
    }
    Ok(found)
}

/// One reply option kept for a post.
#[derive(Debug, Clone, Serialize)]
pub struct ReplyOption {
    pub id: i64,
    pub kind: String,
    pub text: String,
}

/// The check that kept the autopilot from replying, and its reason in plain words.
#[derive(Debug, Clone, Serialize)]
pub struct Held {
    pub fail: Option<String>,
    pub why: String,
}

/// The options of the newest writer step for a post, or of the newest batch written before
/// steps were recorded, minus any already sent.
fn newest_options(conn: &Connection, post: &str) -> rusqlite::Result<Vec<ReplyOption>> {
    let mut statement = conn.prepare_cached(
        "SELECT s.id, s.kind, s.text FROM reply_suggestions s
         WHERE s.parent_id = ?1
           AND (CASE WHEN EXISTS (SELECT 1 FROM reply_suggestions WHERE parent_id = ?1
                                  AND step_id IS NOT NULL)
                     THEN s.step_id = (SELECT MAX(step_id) FROM reply_suggestions WHERE parent_id = ?1)
                     ELSE s.created_at = (SELECT MAX(created_at) FROM reply_suggestions
                                          WHERE parent_id = ?1)
                END)
           AND NOT EXISTS (SELECT 1 FROM post_attempts a WHERE a.suggestion_id = s.id)
         ORDER BY s.id",
    )?;
    let rows = statement.query_map([post], |row| {
        Ok(ReplyOption {
            id: row.get(0)?,
            kind: row.get(1)?,
            text: row.get(2)?,
        })
    })?;
    rows.collect()
}

/// The newest time the autopilot looked at the post and held back.
fn held_back(conn: &Connection, post: &str) -> rusqlite::Result<Option<Held>> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT checks, detail FROM autopilot_log
             WHERE channel = 'replies' AND parent_id = ?1 AND status = 'skipped'
             ORDER BY id DESC LIMIT 1",
            [post],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(checks, detail)| {
        let checks: Vec<crate::autopilot::Check> =
            serde_json::from_str(&checks).unwrap_or_default();
        match crate::autopilot::first_failed(&checks) {
            Some(check) => Held {
                fail: Some(check.name.clone()),
                why: check.detail.clone(),
            },
            None => Held {
                fail: None,
                why: detail.unwrap_or_else(|| "it failed a check".to_owned()),
            },
        }
    }))
}

/// What a retention pass removed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Pruned {
    pub snapshots: usize,
    pub posts: usize,
    pub candidates: usize,
    pub tasks: usize,
}

/// The user's replies grouped by the author they answered.
struct OwnReplies {
    by_author: HashMap<String, ReplyResults>,
    /// Views of every reply that has any, for the overall median.
    all_views: Vec<f64>,
}

fn own_replies(conn: &Connection, own: &OwnHandle) -> rusqlite::Result<OwnReplies> {
    let mut statement = conn.prepare_cached(
        "SELECT lower(p.reply_to_handle), m.views
         FROM posts p
         LEFT JOIN metric_snapshots m ON m.rowid = (
             SELECT rowid FROM metric_snapshots WHERE post_id = p.id
             ORDER BY captured_at DESC LIMIT 1)
         WHERE p.handle = ?1 COLLATE NOCASE AND p.is_reply = 1 AND p.is_repost = 0
           AND p.reply_to_handle IS NOT NULL",
    )?;
    let rows = statement
        .query_map([own.as_str()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut views: HashMap<String, Vec<i64>> = HashMap::new();
    let mut counts: HashMap<String, i64> = HashMap::new();
    let mut all_views = Vec::new();
    for (author, seen) in rows {
        *counts.entry(author.clone()).or_default() += 1;
        if let Some(seen) = seen {
            views.entry(author).or_default().push(seen);
            #[allow(clippy::cast_precision_loss, reason = "view counts are far below 2^52")]
            all_views.push(seen as f64);
        }
    }
    let by_author = counts
        .into_iter()
        .map(|(author, count)| {
            let seen = views.remove(&author).unwrap_or_default();
            #[allow(clippy::cast_precision_loss, reason = "view counts are far below 2^52")]
            let results = ReplyResults {
                count,
                median_views: median(seen.iter().map(|&views| views as f64)),
                max_views: seen.iter().copied().max(),
            };
            (author, results)
        })
        .collect();
    Ok(OwnReplies {
        by_author,
        all_views,
    })
}

/// Fills the active slots: accounts the user pinned first, then the ones whose replies from the
/// user got the most views, then the biggest. Accounts under the band or unreadable are not in it.
fn rebalance(conn: &Connection, own: &OwnHandle) -> rusqlite::Result<()> {
    let replies = own_replies(conn, own)?;
    let mut ranked: Vec<(String, bool, f64, i64)> = conn
        .prepare_cached(
            "SELECT handle, pinned, profile_followers FROM niche_authors
             WHERE status IN ('active', 'candidate') ORDER BY rowid",
        )?
        .query_map([], |row| {
            let handle: String = row.get(0)?;
            let median = replies
                .by_author
                .get(&handle.to_lowercase())
                .and_then(|results| results.median_views)
                .unwrap_or(f64::NEG_INFINITY);
            Ok((
                handle,
                row.get(1)?,
                median,
                row.get::<_, Option<i64>>(2)?.unwrap_or(-1),
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    // The sort is stable, so accounts that tie keep the order they were added in.
    ranked.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.total_cmp(&a.2))
            .then_with(|| b.3.cmp(&a.3))
    });
    for (place, (handle, ..)) in ranked.iter().enumerate() {
        let status = if place < ACTIVE_SLOTS {
            AuthorStatus::Active
        } else {
            AuthorStatus::Candidate
        };
        conn.execute(
            "UPDATE niche_authors SET status = ?2 WHERE handle = ?1 AND status <> ?2",
            params![handle, status.as_str()],
        )?;
    }
    Ok(())
}

/// Whether replies to this author are never made.
pub(super) fn is_skipped(conn: &Connection, handle: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM skipped_authors WHERE handle = ?1)",
        [handle],
        |row| row.get(0),
    )
}

/// A handle from the text a user pastes: `@name`, `name` or a profile link.
pub(super) fn clean_handle(raw: &str) -> Result<String, StoreError> {
    let last = raw
        .trim()
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or_default();
    let handle = last
        .split('?')
        .next()
        .unwrap_or_default()
        .trim_start_matches('@');
    if handle.is_empty()
        || handle.len() > 15
        || !handle
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(StoreError::Invalid(format!("{raw:?} is not an X handle")));
    }
    Ok(handle.to_owned())
}

impl Store {
    /// Lists the first accounts to watch, once. Later removals are not undone by a restart.
    pub async fn seed_authors(
        &self,
        seeds: Vec<(&'static str, bool)>,
        own: OwnHandle,
    ) -> Result<bool, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let seeded = tx
                .query_row(
                    "SELECT 1 FROM settings WHERE key = ?1",
                    [SEEDED_KEY],
                    |_| Ok(()),
                )
                .optional()?
                .is_some();
            if seeded {
                // Every start refills the slots, so a change to ACTIVE_SLOTS applies at once.
                rebalance(&tx, &own)?;
                tx.commit()?;
                return Ok(false);
            }
            let now = Utc::now();
            for (handle, pinned) in seeds {
                tx.execute(
                    "INSERT OR IGNORE INTO niche_authors (handle, status, pinned, added_at)
                     VALUES (?1, 'candidate', ?2, ?3)",
                    params![handle, pinned, now],
                )?;
            }
            tx.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, 'true', ?2)",
                params![SEEDED_KEY, now],
            )?;
            rebalance(&tx, &own)?;
            tx.commit()?;
            Ok(true)
        })
        .await
    }

    /// The watched accounts with the user's reply results, and accounts worth adding.
    pub async fn authors_panel(&self, own: OwnHandle) -> Result<AuthorsPanel, StoreError> {
        self.call(move |conn| {
            let replies = own_replies(conn, &own)?;
            let authors = conn
                .prepare_cached(
                    "SELECT handle, status, pinned, profile_followers, note, last_read_at, last_error,
                            auto_reply,
                            EXISTS (SELECT 1 FROM x_relations r
                                    WHERE r.handle = niche_authors.handle AND r.follows_me = 1)
                     FROM niche_authors WHERE status <> 'suggested'
                     ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'candidate' THEN 1 ELSE 2 END,
                              pinned DESC, rowid",
                )?
                .query_map([], |row| {
                    let handle: String = row.get(0)?;
                    let last_error: Option<String> = row.get(6)?;
                    let results = replies
                        .by_author
                        .get(&handle.to_lowercase())
                        .copied()
                        .unwrap_or_default();
                    Ok(Author {
                        handle,
                        status: row.get(1)?,
                        pinned: row.get(2)?,
                        followers: row.get(3)?,
                        note: row.get(4)?,
                        last_read_at: row.get(5)?,
                        retrying: last_error.as_deref().is_some_and(crate::bridge::looks_temporary),
                        last_error,
                        replies_sent: results.count,
                        median_views: results.median_views,
                        max_views: results.max_views,
                        auto_reply: row.get(7)?,
                        follows_me: row.get(8)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let suggested = suggested_authors(conn, &own, &replies, &authors)?;
            Ok(AuthorsPanel { authors, suggested })
        })
        .await
    }

    /// Adds an account the user typed, or admits one Asterick suggested. A new account is pinned,
    /// since the user chose it. Returns the handle as stored.
    pub async fn add_author(&self, raw: String, own: OwnHandle) -> Result<String, StoreError> {
        let handle = clean_handle(&raw)?;
        if handle.eq_ignore_ascii_case(own.as_str()) {
            return Err(StoreError::Invalid("that is your own account".into()));
        }
        self.call(move |conn| {
            let tx = conn.transaction()?;
            if is_skipped(&tx, &handle)? {
                return Err(StoreError::Invalid(format!(
                    "@{handle} is on the never-reply list"
                )));
            }
            let status: Option<AuthorStatus> = tx
                .query_row(
                    "SELECT status FROM niche_authors WHERE handle = ?1",
                    [&handle],
                    |row| row.get(0),
                )
                .optional()?;
            match status {
                None => {
                    tx.execute(
                        "INSERT INTO niche_authors (handle, status, pinned, added_at)
                         VALUES (?1, 'candidate', 1, ?2)",
                        params![handle, Utc::now()],
                    )?;
                }
                Some(AuthorStatus::Suggested) => {
                    tx.execute(
                        "UPDATE niche_authors SET status = 'candidate', pinned = 1, note = NULL
                         WHERE handle = ?1",
                        [&handle],
                    )?;
                }
                Some(_) => {
                    return Err(StoreError::Invalid(format!("@{handle} is already listed")));
                }
            }
            rebalance(&tx, &own)?;
            let stored = tx.query_row(
                "SELECT handle FROM niche_authors WHERE handle = ?1",
                [&handle],
                |row| row.get(0),
            )?;
            tx.commit()?;
            Ok(stored)
        })
        .await
    }

    pub async fn remove_author(&self, handle: String, own: OwnHandle) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            tx.execute("DELETE FROM niche_authors WHERE handle = ?1", [&handle])?;
            rebalance(&tx, &own)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Pinned accounts take the slots first; an unpinned one keeps its slot only while it ranks.
    pub async fn set_author_pinned(
        &self,
        handle: String,
        pinned: bool,
        own: OwnHandle,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let changed = tx.execute(
                "UPDATE niche_authors SET pinned = ?2
                 WHERE handle = ?1 AND status IN ('active', 'candidate')",
                params![handle, pinned],
            )?;
            if changed == 0 {
                return Err(StoreError::Invalid(format!("@{handle} is not being read")));
            }
            rebalance(&tx, &own)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Lets the autopilot send under this account's posts on its own, or only draft them.
    pub async fn set_author_auto(&self, handle: String, on: bool) -> Result<(), StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE niche_authors SET auto_reply = ?2 WHERE handle = ?1",
                params![handle, on],
            )?;
            if changed == 0 {
                return Err(StoreError::Invalid(format!(
                    "@{handle} is not a watched account"
                )));
            }
            Ok(())
        })
        .await
    }

    /// Marks by hand whether `handle` follows him back. A read never overwrites it.
    pub async fn set_follows_me(&self, raw: String, on: bool) -> Result<(), StoreError> {
        let handle = clean_handle(&raw)?;
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO x_relations (handle, follows_me, source, seen_at)
                 VALUES (?1, ?2, 'you', ?3)
                 ON CONFLICT (handle) DO UPDATE SET follows_me = excluded.follows_me,
                     source = 'you', seen_at = excluded.seen_at",
                params![handle, on, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }

    /// Records what a read of X said about whether `handle` follows him back, unless he set it
    /// by hand. `source` names the read (`search`, `profile`).
    pub async fn note_follows_me(
        &self,
        raw: String,
        on: bool,
        source: &'static str,
    ) -> Result<(), StoreError> {
        let handle = clean_handle(&raw)?;
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO x_relations (handle, follows_me, source, seen_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (handle) DO UPDATE SET follows_me = excluded.follows_me,
                     source = excluded.source, seen_at = excluded.seen_at
                 WHERE x_relations.source <> 'you'",
                params![handle, on, source, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }

    /// Whether the post's account or the search that found it has the auto-reply flag, read fresh
    /// from the database: the autopilot asks again right before it presses Reply. A watched
    /// account switched off always blocks, even when the search that found its post is on.
    pub async fn auto_reply_allowed(&self, post_id: String) -> Result<bool, StoreError> {
        self.call(move |conn| {
            Ok(conn.query_row(
                "SELECT EXISTS (
                     SELECT 1 FROM reply_candidates c JOIN posts p ON p.id = c.post_id
                     WHERE c.post_id = ?1
                       AND (EXISTS (SELECT 1 FROM niche_authors n
                                    WHERE n.handle = p.handle AND n.auto_reply = 1)
                            OR (NOT EXISTS (SELECT 1 FROM niche_authors n
                                            WHERE n.handle = p.handle AND n.auto_reply = 0)
                                AND EXISTS (SELECT 1 FROM x_searches s
                                            WHERE s.id = c.via_search AND s.auto_reply = 1))))",
                [post_id],
                |row| row.get(0),
            )?)
        })
        .await
    }

    /// The active account whose turn it is, and how many accounts are active.
    pub async fn due_author(
        &self,
        now: DateTime<Utc>,
    ) -> Result<Option<(String, usize)>, StoreError> {
        self.call(move |conn| {
            let due = conn
                .query_row(
                    "SELECT handle FROM niche_authors
                     WHERE status = 'active' AND (next_read_at IS NULL OR next_read_at <= ?1)
                     ORDER BY next_read_at IS NOT NULL, next_read_at, rowid LIMIT 1",
                    [now],
                    |row| row.get::<_, String>(0),
                )
                .optional()?;
            let Some(handle) = due else { return Ok(None) };
            let active = conn.query_row(
                "SELECT COUNT(*) FROM niche_authors WHERE status = 'active'",
                [],
                |row| row.get(0),
            )?;
            Ok(Some((handle, active)))
        })
        .await
    }

    /// Stores what a read of `handle`'s page found: the account's own posts, its follower count
    /// and the posts still young enough to reply to. An account under [`MIN_FOLLOWERS`] leaves
    /// the active list and the next candidate takes its place.
    pub async fn record_author_page(
        &self,
        handle: String,
        timeline: Timeline,
        own: OwnHandle,
        next_read: TimeDelta,
    ) -> Result<AuthorRead, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let now = timeline.captured_at;
            // `followers_at` is the page owner's count, so only the owner's posts are kept.
            let owned: Vec<Post> = timeline
                .posts
                .iter()
                .filter(|post| {
                    post.handle.eq_ignore_ascii_case(&handle) && !post.is_repost && !post.is_ad
                })
                .cloned()
                .collect();
            let followers = timeline
                .profile_followers
                .and_then(|followers| i64::try_from(followers).ok());
            if followers.is_none() && owned.is_empty() {
                fail(
                    &tx,
                    &handle,
                    "nothing readable on the page",
                    true,
                    next_read,
                    now,
                )?;
                rebalance(&tx, &own)?;
                tx.commit()?;
                return Ok(AuthorRead::default());
            }
            let page = Timeline {
                posts: owned.clone(),
                ..timeline
            };
            write_timeline(&tx, &page)?;
            let out_of_band = followers.is_some_and(|followers| followers < MIN_FOLLOWERS);
            tx.execute(
                "UPDATE niche_authors
                 SET profile_followers = COALESCE(?2, profile_followers), last_read_at = ?3,
                     next_read_at = ?4, errors = 0, last_error = NULL,
                     status = CASE WHEN ?5 THEN 'out_of_band' ELSE status END,
                     note = CASE WHEN ?5 THEN ?6 ELSE note END
                 WHERE handle = ?1",
                params![
                    handle,
                    followers,
                    now,
                    now + next_read,
                    out_of_band,
                    format!(
                        "{} followers, under the {MIN_FOLLOWERS} a reply needs to be seen",
                        followers.unwrap_or_default()
                    ),
                ],
            )?;
            let mut new_candidates = 0;
            if !out_of_band {
                let how = if page.via.as_deref() == Some("html") {
                    "'s profile, without opening a tab"
                } else {
                    "'s profile, in a background tab"
                };
                new_candidates = find_candidates(&tx, &handle, &owned, followers, how, now)?;
            }
            rebalance(&tx, &own)?;
            tx.commit()?;
            Ok(AuthorRead {
                posts: owned.len(),
                new_candidates,
                out_of_band,
            })
        })
        .await
    }

    /// Puts back accounts that were marked unreadable only for failures that were temporary (the
    /// bridge was down). Returns how many.
    pub async fn revive_temporary_unreadable(&self, own: OwnHandle) -> Result<usize, StoreError> {
        let marked = crate::bridge::TEMPORARY_MARKERS
            .iter()
            .map(|marker| format!("lower(last_error) LIKE '%{marker}%'"))
            .collect::<Vec<_>>()
            .join(" OR ");
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let revived = tx.execute(
                &format!(
                    "UPDATE niche_authors SET status = 'candidate', errors = 0, note = NULL,
                            next_read_at = NULL
                     WHERE status = 'unreadable' AND last_error IS NOT NULL AND ({marked})"
                ),
                [],
            )?;
            if revived > 0 {
                rebalance(&tx, &own)?;
            }
            tx.commit()?;
            Ok(revived)
        })
        .await
    }

    /// A read of `handle` failed. It is tried again after `retry_after`; a `strike` counts toward
    /// giving the account up.
    pub async fn author_failed(
        &self,
        handle: String,
        message: String,
        strike: bool,
        retry_after: TimeDelta,
        own: OwnHandle,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            fail(&tx, &handle, &message, strike, retry_after, Utc::now())?;
            rebalance(&tx, &own)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// How many posts an hour `handle` makes, from the posts stored for it over the last two
    /// days (or since it was first seen, when that is less, but never over under six hours).
    /// `None` when nothing is stored for it yet.
    pub async fn author_post_rate(
        &self,
        handle: String,
        now: DateTime<Utc>,
    ) -> Result<Option<f64>, StoreError> {
        self.call(move |conn| {
            let (count, first): (i64, Option<DateTime<Utc>>) = conn.query_row(
                "SELECT COUNT(*), MIN(first_seen_at) FROM posts
                 WHERE handle = ?1 COLLATE NOCASE AND is_repost = 0 AND created_at > ?2",
                params![handle, now - RATE_WINDOW],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let Some(first) = first else { return Ok(None) };
            let hours = (now - first)
                .num_minutes()
                .clamp(MIN_RATE_HOURS * 60, RATE_WINDOW.num_minutes());
            #[allow(clippy::cast_precision_loss, reason = "a few hundred posts at most")]
            Ok(Some(count as f64 * 60.0 / hours as f64))
        })
        .await
    }

    /// Posts found in the last six hours that were young enough to reply to, per hour: how much
    /// the reading is supplying.
    pub async fn fresh_per_hour(&self, now: DateTime<Utc>) -> Result<f64, StoreError> {
        self.call(move |conn| {
            let found: i64 = conn.query_row(
                "SELECT COUNT(*) FROM reply_candidates WHERE found_at > ?1",
                [now - SUPPLY_WINDOW],
                |row| row.get(0),
            )?;
            #[allow(clippy::cast_precision_loss, reason = "a few hundred posts at most")]
            Ok(found as f64 / SUPPLY_WINDOW.num_hours() as f64)
        })
        .await
    }

    /// Original posts first seen in the last six hours inside the autopilot's 30-minute age, per
    /// hour, by where they were seen: watched accounts, searches and his home timeline.
    pub async fn fresh_by_source(&self, now: DateTime<Utc>) -> Result<FreshBySource, StoreError> {
        self.call(move |conn| {
            let per_hour = |via: &str| -> rusqlite::Result<f64> {
                let found: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM posts
                     WHERE seen_via = ?1 AND first_seen_at > ?2 AND is_reply = 0 AND is_repost = 0
                       AND created_at IS NOT NULL
                       AND (julianday(first_seen_at) - julianday(created_at)) * 1440 BETWEEN 0 AND 30",
                    params![via, now - SUPPLY_WINDOW],
                    |row| row.get(0),
                )?;
                #[allow(clippy::cast_precision_loss, reason = "a few hundred posts at most")]
                Ok(found as f64 / SUPPLY_WINDOW.num_hours() as f64)
            };
            Ok(FreshBySource {
                watched: per_hour("profile")?,
                search: per_hour("search")?,
                feed: per_hour("feed")?,
            })
        })
        .await
    }

    /// Offers accounts that news sources repost, for the user to add or ignore.
    pub async fn suggest_authors(
        &self,
        handles: Vec<String>,
        reason: String,
        own: OwnHandle,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            for handle in handles
                .iter()
                .filter(|handle| !handle.eq_ignore_ascii_case(own.as_str()))
                .filter_map(|handle| clean_handle(handle).ok())
                .filter(|handle| !is_skipped(&tx, handle).unwrap_or(true))
            {
                tx.execute(
                    "INSERT OR IGNORE INTO niche_authors (handle, status, note, added_at)
                     VALUES (?1, 'suggested', ?2, ?3)",
                    params![handle, reason, Utc::now()],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Posts under 2 hours old worth replying to now: accounts the user's replies did best on
    /// first, then the freshest. Posts the user already answered or quoted are left out.
    pub async fn fresh_posts(&self, own: OwnHandle) -> Result<Vec<FreshPost>, StoreError> {
        self.fresh_posts_up_to(own, Some(FRESH_LIMIT)).await
    }

    /// Every open post worth replying to, in the same order as [`Store::fresh_posts`] but not
    /// cut to its first few: autopilot checks age itself, so a cut here could hide a new post
    /// behind older ones.
    pub async fn fresh_posts_all(&self, own: OwnHandle) -> Result<Vec<FreshPost>, StoreError> {
        self.fresh_posts_up_to(own, None).await
    }

    async fn fresh_posts_up_to(
        &self,
        own: OwnHandle,
        limit: Option<usize>,
    ) -> Result<Vec<FreshPost>, StoreError> {
        self.call(move |conn| {
            let replies = own_replies(conn, &own)?;
            let mut posts = conn
                .prepare_cached(
                    "SELECT p.id, p.handle, p.text, p.created_at, c.expires_at, c.views,
                            c.replies, c.followers, c.state = 'suggested',
                            p.images, p.quoted_id, p.quoted_handle, p.quoted_text,
                            p.quoted_images, p.media_type,
                            (EXISTS (SELECT 1 FROM niche_authors n
                                     WHERE n.handle = p.handle AND n.auto_reply = 1)
                             OR (NOT EXISTS (SELECT 1 FROM niche_authors n
                                             WHERE n.handle = p.handle AND n.auto_reply = 0)
                                 AND EXISTS (SELECT 1 FROM x_searches s
                                             WHERE s.id = c.via_search AND s.auto_reply = 1))),
                            EXISTS (SELECT 1 FROM x_relations r
                                    WHERE r.handle = p.handle AND r.follows_me = 1)
                     FROM reply_candidates c JOIN posts p ON p.id = c.post_id
                     WHERE c.state IN ('open', 'suggested')
                       AND NOT EXISTS (SELECT 1 FROM skipped_authors s WHERE s.handle = p.handle)
                       AND (c.expires_at > ?1 OR EXISTS (SELECT 1 FROM post_attempts a
                                                         WHERE a.draft_id IS NULL AND a.target_id = p.id
                                                           AND a.state IN ('watching', 'unseen')))
                       AND (NOT EXISTS (SELECT 1 FROM posts r
                                        WHERE r.handle = ?2 COLLATE NOCASE AND r.reply_to_id = p.id)
                            OR EXISTS (SELECT 1 FROM post_attempts a
                                       WHERE a.draft_id IS NULL AND a.target_id = p.id
                                         AND a.state IN ('watching', 'unseen')))
                       AND NOT EXISTS (SELECT 1 FROM posts q
                                       WHERE q.handle = ?2 COLLATE NOCASE AND q.quoted_id = p.id)",
                )?
                .query_map(params![Utc::now(), own.as_str()], |row| {
                    let handle: String = row.get(1)?;
                    let results = replies
                        .by_author
                        .get(&handle.to_lowercase())
                        .copied()
                        .unwrap_or_default();
                    let id: String = row.get(0)?;
                    let owner = format!("candidate:{id}");
                    Ok(FreshPost {
                        describe: latest_task(conn, &owner, "x.describe")?,
                        pictures: pictures(
                            conn,
                            &row.get::<_, String>(9)?,
                            &row.get::<_, String>(13)?,
                            row.get::<_, Option<String>>(14)?.as_deref(),
                        )?,
                        suggest: latest_task(conn, &owner, "reply.suggest")?,
                        quote: latest_task(conn, &owner, "reply.quote")?,
                        reply: attempts::reply_attempt(conn, &id)?,
                        id,
                        handle,
                        text: row.get(2)?,
                        posted_at: row.get(3)?,
                        expires_at: row.get(4)?,
                        views: row.get(5)?,
                        replies: row.get(6)?,
                        followers: row.get(7)?,
                        suggested: row.get(8)?,
                        replies_sent: results.count,
                        median_views: results.median_views,
                        max_views: results.max_views,
                        images: super::xlab::urls(&row.get::<_, String>(9)?).len(),
                        quoted_id: row.get(10)?,
                        quoted_handle: row.get(11)?,
                        quoted_text: row.get(12)?,
                        card: super::xcard::card(conn, &row.get::<_, String>(0)?)?,
                        options: newest_options(conn, &row.get::<_, String>(0)?)?,
                        held: held_back(conn, &row.get::<_, String>(0)?)?,
                        auto_ok: row.get(15)?,
                        follows_me: row.get(16)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            // A reply being looked for on X stays on the list, whatever else arrives. Then the
            // mutuals, whose replies count most.
            posts.sort_by(|a, b| {
                let best = |post: &FreshPost| post.median_views.unwrap_or(f64::NEG_INFINITY);
                b.reply
                    .is_some()
                    .cmp(&a.reply.is_some())
                    .then_with(|| b.follows_me.cmp(&a.follows_me))
                    .then_with(|| best(b).total_cmp(&best(a)))
                    .then_with(|| b.posted_at.cmp(&a.posted_at))
            });
            if let Some(limit) = limit {
                posts.truncate(limit);
            }
            Ok(posts)
        })
        .await
    }

    /// A stored candidate as the post it is, with the counts from the read that found it.
    pub async fn candidate_post(&self, id: String) -> Result<Option<Post>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT p.id, p.handle, p.text, p.created_at, p.media_type, p.has_link,
                            c.views, c.replies,
                            (SELECT likes FROM metric_snapshots WHERE post_id = p.id
                             ORDER BY captured_at DESC LIMIT 1),
                            p.quoted_id, p.images, p.quoted_handle, p.quoted_text, p.quoted_images
                     FROM reply_candidates c JOIN posts p ON p.id = c.post_id
                     WHERE c.post_id = ?1 AND c.state <> 'dismissed'
                       AND NOT EXISTS (SELECT 1 FROM skipped_authors s WHERE s.handle = p.handle)",
                    [id],
                    stored_post,
                )
                .optional()?)
        })
        .await
    }

    /// Stored posts by other people, for trying the reply writer on real ones: the posts the
    /// reply loop found first, then the newest.
    pub async fn sample_posts(
        &self,
        own: OwnHandle,
        limit: usize,
    ) -> Result<Vec<Post>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT p.id, p.handle, p.text, p.created_at, p.media_type, p.has_link,
                        (SELECT views FROM metric_snapshots WHERE post_id = p.id
                         ORDER BY captured_at DESC LIMIT 1),
                        (SELECT replies FROM metric_snapshots WHERE post_id = p.id
                         ORDER BY captured_at DESC LIMIT 1),
                        (SELECT likes FROM metric_snapshots WHERE post_id = p.id
                         ORDER BY captured_at DESC LIMIT 1),
                        p.quoted_id, p.images, p.quoted_handle, p.quoted_text, p.quoted_images
                 FROM posts p
                 WHERE p.handle <> ?1 COLLATE NOCASE AND p.is_reply = 0 AND p.is_repost = 0
                   AND length(p.text) >= 40
                 ORDER BY EXISTS (SELECT 1 FROM reply_candidates c WHERE c.post_id = p.id) DESC,
                          p.created_at DESC
                 LIMIT ?2",
            )?;
            let rows = statement.query_map(params![own.as_str(), limit], stored_post)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Marks what the user did with a candidate. A post already quoted or dismissed stays so.
    pub async fn set_candidate_state(
        &self,
        id: String,
        state: CandidateState,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE reply_candidates SET state = ?2
                 WHERE post_id = ?1 AND (?2 = 'dismissed' OR state IN ('open', 'suggested'))",
                params![id, state.as_str()],
            )?;
            Ok(())
        })
        .await
    }

    /// Dismisses a candidate. A reason may come with it or in a second call; the second call only
    /// sets the reason, for the learner.
    pub async fn dismiss_candidate(
        &self,
        id: String,
        reason: Option<String>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE reply_candidates SET state = 'dismissed',
                     dismissed_why = COALESCE(?2, dismissed_why)
                 WHERE post_id = ?1",
                params![id, reason],
            )?;
            if changed == 0 {
                return Err(StoreError::Missing(
                    "that post is not in the reply list".into(),
                ));
            }
            Ok(())
        })
        .await
    }

    /// Candidates the user has replied to, whatever the words: any stored reply of theirs under
    /// the post is a fact about X. A reply Asterick is still matching is left to that attempt.
    pub async fn mark_replied(&self, own: OwnHandle) -> Result<usize, StoreError> {
        self.call(move |conn| {
            Ok(conn.execute(
                "UPDATE reply_candidates SET state = 'replied'
                 WHERE state IN ('open', 'suggested', 'quoted')
                   AND EXISTS (SELECT 1 FROM posts r
                               WHERE r.handle = ?1 COLLATE NOCASE
                                 AND r.reply_to_id = reply_candidates.post_id)
                   AND NOT EXISTS (SELECT 1 FROM post_attempts a
                                   WHERE a.draft_id IS NULL AND a.target_id = reply_candidates.post_id
                                     AND a.state IN ('watching', 'unseen'))",
                [own.as_str()],
            )?)
        })
        .await
    }

    /// Removes what is no longer needed. Never touches the user's own posts, or the posts their
    /// replies answered. Run once a day.
    pub async fn prune(&self, own: OwnHandle) -> Result<Pruned, StoreError> {
        self.call(move |conn| {
            let now = Utc::now();
            let tx = conn.transaction()?;
            let other_posts = "SELECT id FROM posts
                WHERE handle <> ?1 COLLATE NOCASE
                  AND id NOT IN (SELECT reply_to_id FROM posts WHERE reply_to_id IS NOT NULL)";
            let candidates = tx.execute(
                "DELETE FROM reply_candidates WHERE found_at < ?1",
                [now - CANDIDATES_KEPT],
            )?;
            let tasks = super::tasks::prune(&tx, now)?;
            tx.execute(
                "DELETE FROM niche_authors WHERE status = 'suggested' AND added_at < ?1",
                [now - SUGGESTIONS_KEPT],
            )?;
            let snapshots = tx.execute(
                &format!(
                    "DELETE FROM metric_snapshots
                     WHERE post_id IN ({other_posts} AND first_seen_at < ?2)
                       AND rowid NOT IN (SELECT MAX(rowid) FROM metric_snapshots GROUP BY post_id)"
                ),
                params![own.as_str(), now - SNAPSHOTS_FULL_FOR],
            )?;
            let posts = tx.execute(
                &format!("DELETE FROM posts WHERE id IN ({other_posts} AND first_seen_at < ?2)"),
                params![own.as_str(), now - OTHER_POSTS_KEPT],
            )?;
            tx.commit()?;
            Ok(Pruned {
                snapshots,
                posts,
                candidates,
                tasks,
            })
        })
        .await
    }
}

fn fail(
    conn: &Connection,
    handle: &str,
    message: &str,
    strike: bool,
    retry_after: TimeDelta,
    now: DateTime<Utc>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE niche_authors
         SET last_error = ?2, next_read_at = ?3, errors = errors + ?4,
             status = CASE WHEN errors + ?4 >= ?5 THEN 'unreadable' ELSE status END,
             note = CASE WHEN errors + ?4 >= ?5 THEN ?2 ELSE note END
         WHERE handle = ?1",
        params![
            handle,
            message,
            now + retry_after,
            i64::from(strike),
            MAX_ERRORS
        ],
    )?;
    Ok(())
}

/// Records the young original posts of `author` as candidates. Returns how many are new.
pub(super) fn find_candidates(
    conn: &Connection,
    author: &str,
    posts: &[Post],
    followers: Option<i64>,
    found_by: &str,
    now: DateTime<Utc>,
) -> rusqlite::Result<usize> {
    let mut fresh: Vec<(&Post, DateTime<Utc>)> = posts
        .iter()
        .filter(|post| !post.is_reply)
        .filter_map(|post| Some((post, post.created_at?)))
        .filter(|(_, posted)| *posted <= now && now - *posted < REPLY_WINDOW)
        .collect();
    fresh.sort_by_key(|(_, posted)| std::cmp::Reverse(*posted));
    if is_skipped(conn, author)? {
        return Ok(0);
    }
    let mut open: i64 = conn.query_row(
        "SELECT COUNT(*) FROM reply_candidates c JOIN posts p ON p.id = c.post_id
         WHERE p.handle = ?1 COLLATE NOCASE AND c.state IN ('open', 'suggested')
           AND c.expires_at > ?2",
        params![author, now],
        |row| row.get(0),
    )?;
    let mut new = 0;
    for (post, posted) in fresh {
        let updated = conn.execute(
            "UPDATE reply_candidates SET views = ?2, replies = ?3, followers = ?4
             WHERE post_id = ?1",
            params![post.id, post.views, post.replies, followers],
        )?;
        if updated > 0 || open >= OPEN_PER_AUTHOR {
            continue;
        }
        conn.execute(
            "INSERT INTO reply_candidates
                 (post_id, found_at, followers, views, replies, state, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'open', ?6)",
            params![
                post.id,
                now,
                followers,
                post.views,
                post.replies,
                posted + REPLY_WINDOW
            ],
        )?;
        super::steps::finished_step(
            conn,
            &format!("reply:{}", post.id),
            "read",
            &format!("@{author}{found_by}"),
            now,
        )?;
        open += 1;
        new += 1;
    }
    Ok(new)
}

/// Accounts under which his best single replies landed, then the ones he keeps answering.
fn more_from_replies(
    conn: &Connection,
    replies: &OwnReplies,
    overall: Option<f64>,
    known: &mut HashSet<String>,
    suggested: &mut Vec<SuggestedAuthor>,
) -> rusqlite::Result<()> {
    // Accounts under which his best single replies landed, even when the median was lower.
    let mut best: Vec<(&String, &ReplyResults)> = replies
        .by_author
        .iter()
        .filter(|(author, results)| {
            !known.contains(*author)
                && results
                    .max_views
                    .zip(overall)
                    .is_some_and(|(best, overall)| {
                        #[allow(
                            clippy::cast_precision_loss,
                            reason = "view counts are far below 2^52"
                        )]
                        let best = best as f64;
                        best >= overall
                    })
        })
        .collect();
    best.sort_by(|a, b| b.1.max_views.cmp(&a.1.max_views).then_with(|| a.0.cmp(b.0)));
    for (author, results) in best.into_iter().take(TOP_REPLY_LIMIT) {
        known.insert(author.clone());
        suggested.push(SuggestedAuthor {
            handle: original_case(conn, author)?,
            reason: format!(
                "your best reply there got {} views",
                results.max_views.unwrap_or_default()
            ),
        });
    }

    // Everyone else he has replied to more than once.
    let mut repeated: Vec<(&String, &ReplyResults)> = replies
        .by_author
        .iter()
        .filter(|(author, results)| !known.contains(*author) && results.count >= 2)
        .collect();
    repeated.sort_by(|a, b| b.1.count.cmp(&a.1.count).then_with(|| a.0.cmp(b.0)));
    for (author, results) in repeated.into_iter().take(SUGGESTED_LIMIT) {
        known.insert(author.clone());
        suggested.push(SuggestedAuthor {
            handle: original_case(conn, author)?,
            reason: format!("you have replied to them {} times", results.count),
        });
    }
    Ok(())
}

/// Accounts the user's replies did well under, accounts that answered the user, and accounts the
/// news sources repost, minus everyone already listed.
fn suggested_authors(
    conn: &Connection,
    own: &OwnHandle,
    replies: &OwnReplies,
    listed: &[Author],
) -> rusqlite::Result<Vec<SuggestedAuthor>> {
    let mut known: HashSet<String> = listed
        .iter()
        .map(|author| author.handle.to_lowercase())
        .collect();
    known.insert(own.as_str().to_lowercase());
    let mut suggested = Vec::new();

    let overall = median(replies.all_views.iter().copied());
    let mut did_well: Vec<(&String, &ReplyResults)> = replies
        .by_author
        .iter()
        .filter(|(author, results)| {
            !known.contains(*author)
                && results
                    .median_views
                    .zip(overall)
                    .is_some_and(|(author, overall)| author >= overall)
        })
        .collect();
    did_well.sort_by(|a, b| {
        b.1.median_views
            .unwrap_or_default()
            .total_cmp(&a.1.median_views.unwrap_or_default())
    });
    for (author, results) in did_well.into_iter().take(SUGGESTED_LIMIT) {
        known.insert(author.clone());
        suggested.push(SuggestedAuthor {
            handle: original_case(conn, author)?,
            reason: format!(
                "your replies there got a median of {:.0} views (n={})",
                results.median_views.unwrap_or_default(),
                results.count
            ),
        });
    }

    more_from_replies(conn, replies, overall, &mut known, &mut suggested)?;

    let mut answered = conn.prepare_cached(
        "SELECT handle, COUNT(*) FROM posts
         WHERE reply_to_handle = ?1 COLLATE NOCASE AND is_reply = 1
           AND handle <> ?1 COLLATE NOCASE
         GROUP BY handle ORDER BY COUNT(*) DESC",
    )?;
    for row in answered.query_map([own.as_str()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })? {
        let (handle, count) = row?;
        if known.insert(handle.to_lowercase()) {
            suggested.push(SuggestedAuthor {
                handle,
                reason: format!("replied to your posts ({count})"),
            });
        }
    }

    let mut found = conn.prepare_cached(
        "SELECT handle, note FROM niche_authors WHERE status = 'suggested' ORDER BY added_at DESC",
    )?;
    for row in found.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
    })? {
        let (handle, note) = row?;
        if known.insert(handle.to_lowercase()) {
            suggested.push(SuggestedAuthor {
                handle,
                reason: note.unwrap_or_default(),
            });
        }
    }
    Ok(suggested)
}

/// `handle` as X spells it, from a stored post, since the stats are keyed in lower case.
fn original_case(conn: &Connection, handle: &str) -> rusqlite::Result<String> {
    Ok(conn
        .query_row(
            "SELECT reply_to_handle FROM posts WHERE reply_to_handle = ?1 COLLATE NOCASE LIMIT 1",
            [handle],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_else(|| handle.to_owned()))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn me() -> OwnHandle {
        "me".into()
    }

    fn article(id: &str, handle: &str, minutes_old: i64, views: u64, replies: u64) -> Value {
        json!({
            "id": id, "handle": handle, "author": handle,
            "created_at": Utc::now() - TimeDelta::minutes(minutes_old),
            "text": format!("post {id} by {handle}"), "replies": replies, "reposts": 0, "likes": 1,
            "bookmarks": null, "views": views, "media_type": "none", "has_link": false,
            "is_repost": false, "is_reply": false, "quoted_id": null, "is_ad": false
        })
    }

    fn page(url: &str, followers: Option<u64>, posts: impl IntoIterator<Item = Value>) -> Timeline {
        serde_json::from_value(json!({
            "page": url, "captured_at": Utc::now(), "profile_followers": followers,
            "stopped_by_wall": false, "posts": posts.into_iter().collect::<Vec<_>>(),
        }))
        .unwrap()
    }

    /// The user's replies under `author`, one per view count, as a replies page shows them.
    async fn replied(store: &Store, author: &str, views: &[u64]) {
        let mut posts = Vec::new();
        for (n, views) in views.iter().enumerate() {
            posts.push(article(&format!("{author}-p{n}"), author, 600, 50_000, 10));
            posts.push(article(&format!("{author}-r{n}"), "me", 590, *views, 0));
        }
        store
            .record_timeline(page("https://x.com/me/with_replies", Some(28), posts))
            .await
            .unwrap();
    }

    /// Accounts with no replies, added after the named ones so exactly one account is left out of
    /// the active slots: the last filler.
    const FILLERS: [&str; ACTIVE_SLOTS - 5] = [
        "f01", "f02", "f03", "f04", "f05", "f06", "f07", "f08", "f09", "f10", "f11", "f12", "f13",
        "f14", "f15", "f16", "f17", "f18", "f19", "f20", "f21", "f22", "f23", "f24", "f25", "f26",
        "f27", "f28", "f29", "f30", "f31", "f32", "f33", "f34", "f35", "f36", "f37", "f38", "f39",
        "f40", "f41", "f42", "f43", "f44", "f45", "f46", "f47", "f48", "f49", "f50", "f51", "f52",
        "f53", "f54", "f55",
    ];
    const LAST_FILLER: &str = FILLERS[FILLERS.len() - 1];

    async fn seeded(store: &Store) {
        let mut seeds = vec![
            ("xenovacom", true),
            ("Prince_Canuma", true),
            ("xQc_dailyy", false),
            ("WatcherGuru", false),
            ("cocktailpeanut", false),
            ("jmorganca", false),
        ];
        seeds.extend(FILLERS.iter().map(|handle| (*handle, false)));
        store.seed_authors(seeds, me()).await.unwrap();
    }

    async fn status_of(store: &Store, handle: &str) -> AuthorStatus {
        let handle = handle.to_owned();
        store
            .call(move |conn| {
                Ok(conn.query_row(
                    "SELECT status FROM niche_authors WHERE handle = ?1",
                    [handle],
                    |row| row.get(0),
                )?)
            })
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn the_active_slots_go_to_pinned_accounts_then_to_the_best_reply_results() {
        let store = Store::open_in_memory().unwrap();
        replied(&store, "WatcherGuru", &[358, 200]).await;
        replied(&store, "xQc_dailyy", &[12_166]).await;
        replied(&store, "jmorganca", &[40]).await;
        seeded(&store).await;

        let active: Vec<String> = store
            .authors_panel(me())
            .await
            .unwrap()
            .authors
            .into_iter()
            .filter(|author| author.status == AuthorStatus::Active)
            .map(|author| author.handle)
            .collect();
        // Pinned and replied-to accounts are in; with no replies, the one added last is left out.
        for handle in [
            "xenovacom",
            "Prince_Canuma",
            "xQc_dailyy",
            "WatcherGuru",
            "jmorganca",
        ] {
            assert!(active.iter().any(|active| active == handle), "{handle}");
        }
        assert_eq!(active.len(), ACTIVE_SLOTS);
        assert_eq!(
            status_of(&store, LAST_FILLER).await,
            AuthorStatus::Candidate
        );
        // A second start does not list them again.
        assert!(
            !store
                .seed_authors(vec![("extra", false)], me())
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn the_panel_shows_the_users_reply_count_median_and_best() {
        let store = Store::open_in_memory().unwrap();
        replied(&store, "WatcherGuru", &[100, 358, 900]).await;
        seeded(&store).await;
        let panel = store.authors_panel(me()).await.unwrap();
        let guru = panel
            .authors
            .iter()
            .find(|author| author.handle == "WatcherGuru")
            .unwrap();
        assert_eq!(
            (guru.replies_sent, guru.median_views, guru.max_views),
            (3, Some(358.0), Some(900))
        );
    }

    #[tokio::test]
    async fn an_account_under_500_followers_is_replaced_by_the_next_candidate() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        assert_eq!(
            status_of(&store, LAST_FILLER).await,
            AuthorStatus::Candidate
        );

        let read = store
            .record_author_page(
                "cocktailpeanut".into(),
                page("https://x.com/cocktailpeanut", Some(320), vec![]),
                me(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();
        assert!(read.out_of_band);
        assert_eq!(
            status_of(&store, "cocktailpeanut").await,
            AuthorStatus::OutOfBand
        );
        assert_eq!(status_of(&store, LAST_FILLER).await, AuthorStatus::Active);
        let panel = store.authors_panel(me()).await.unwrap();
        let note = panel
            .authors
            .iter()
            .find(|author| author.handle == "cocktailpeanut")
            .and_then(|author| author.note.clone())
            .unwrap();
        assert!(note.starts_with("320 followers"), "{note}");
    }

    #[tokio::test]
    async fn a_huge_account_is_in_band() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        let read = store
            .record_author_page(
                "xQc_dailyy".into(),
                page(
                    "https://x.com/xQc_dailyy",
                    Some(9_000_000),
                    vec![article("1", "xQc_dailyy", 20, 40_000, 3)],
                ),
                me(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();
        assert!(!read.out_of_band);
        assert_eq!(read.new_candidates, 1);
        assert_eq!(status_of(&store, "xQc_dailyy").await, AuthorStatus::Active);
    }

    #[tokio::test]
    async fn only_young_original_posts_by_the_page_owner_become_candidates() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        let mut reply = article("reply", "xenovacom", 10, 100, 0);
        reply["is_reply"] = true.into();
        let mut repost = article("repost", "someone", 10, 100, 0);
        repost["is_repost"] = true.into();
        let posts = vec![
            article("young", "xenovacom", 30, 900, 2),
            article("old", "xenovacom", 130, 9_000, 2),
            reply,
            repost,
            article("future", "xenovacom", -5, 1, 0),
        ];
        let read = store
            .record_author_page(
                "xenovacom".into(),
                page("https://x.com/xenovacom", Some(4_000), posts),
                me(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();
        assert_eq!(read.new_candidates, 1);
        let fresh = store.fresh_posts(me()).await.unwrap();
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].id, "young");
        assert!(fresh[0].expires_at > Utc::now() + TimeDelta::minutes(85));
        // The repost's author was not stored as if the page were theirs.
        let stored: i64 = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM posts WHERE handle = 'someone'",
                    [],
                    |row| row.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(stored, 0);
    }

    #[tokio::test]
    async fn a_hand_set_relation_survives_a_read_and_mutuals_sort_first() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        for (handle, id, minutes) in [
            ("xenovacom", "stranger", 5),
            ("Prince_Canuma", "mutual", 60),
        ] {
            store
                .record_author_page(
                    handle.into(),
                    page(
                        &format!("https://x.com/{handle}"),
                        Some(4_000),
                        vec![article(id, handle, minutes, 900, 2)],
                    ),
                    me(),
                    TimeDelta::minutes(90),
                )
                .await
                .unwrap();
        }
        let order = |fresh: Vec<FreshPost>| -> Vec<String> {
            fresh.into_iter().map(|post| post.id).collect()
        };
        assert_eq!(
            order(store.fresh_posts(me()).await.unwrap()),
            ["stranger", "mutual"]
        );

        store
            .set_follows_me("@prince_canuma".into(), true)
            .await
            .unwrap();
        // A read that says otherwise does not undo what he set by hand.
        store
            .note_follows_me("Prince_Canuma".into(), false, "search")
            .await
            .unwrap();
        let fresh = store.fresh_posts(me()).await.unwrap();
        assert!(fresh[0].follows_me && !fresh[1].follows_me);
        assert_eq!(order(fresh), ["mutual", "stranger"]);
        let panel = store.authors_panel(me()).await.unwrap();
        let prince = panel
            .authors
            .iter()
            .find(|a| a.handle == "Prince_Canuma")
            .unwrap();
        assert!(prince.follows_me);

        // A read is kept until he sets one, and then his word holds.
        store
            .note_follows_me("xenovacom".into(), true, "search")
            .await
            .unwrap();
        assert!(
            store
                .fresh_posts(me())
                .await
                .unwrap()
                .iter()
                .all(|post| post.follows_me)
        );
        store
            .set_follows_me("xenovacom".into(), false)
            .await
            .unwrap();
        store
            .note_follows_me("xenovacom".into(), true, "search")
            .await
            .unwrap();
        assert_eq!(
            order(store.fresh_posts(me()).await.unwrap()),
            ["mutual", "stranger"]
        );
    }

    #[tokio::test]
    async fn at_most_two_posts_per_account_are_open_and_dismissing_removes_one_for_good() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        let posts = || {
            vec![
                article("a", "xenovacom", 10, 100, 0),
                article("b", "xenovacom", 20, 100, 0),
                article("c", "xenovacom", 30, 100, 0),
            ]
        };
        let read = |posts| {
            store.record_author_page(
                "xenovacom".into(),
                page("https://x.com/xenovacom", Some(4_000), posts),
                me(),
                TimeDelta::minutes(90),
            )
        };
        assert_eq!(read(posts()).await.unwrap().new_candidates, 2);
        store
            .set_candidate_state("a".into(), CandidateState::Dismissed)
            .await
            .unwrap();
        read(posts()).await.unwrap();
        let ids: Vec<String> = store
            .fresh_posts(me())
            .await
            .unwrap()
            .into_iter()
            .map(|post| post.id)
            .collect();
        assert!(!ids.contains(&"a".to_owned()), "{ids:?}");
        assert!(store.candidate_post("a".into()).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn autopilot_sees_every_open_post_while_the_list_shows_the_first_few() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        // Each account keeps two open posts, so seven come from four accounts.
        let handles = ["xenovacom", "Prince_Canuma", "cocktailpeanut", "jmorganca"];
        let mut minutes = 10;
        for (n, handle) in handles.into_iter().enumerate() {
            let posts: Vec<_> = (0..if n == 3 { 1 } else { 2 })
                .map(|i| {
                    minutes += 5;
                    article(&format!("{handle}{i}"), handle, minutes, 100, 0)
                })
                .collect();
            store
                .record_author_page(
                    handle.into(),
                    page(&format!("https://x.com/{handle}"), Some(4_000), posts),
                    me(),
                    TimeDelta::minutes(90),
                )
                .await
                .unwrap();
        }
        assert_eq!(store.fresh_posts(me()).await.unwrap().len(), FRESH_LIMIT);
        assert_eq!(store.fresh_posts_all(me()).await.unwrap().len(), 7);
    }

    #[tokio::test]
    async fn a_post_the_user_already_answered_leaves_the_list() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        store
            .record_author_page(
                "xenovacom".into(),
                page(
                    "https://x.com/xenovacom",
                    Some(4_000),
                    vec![article("young", "xenovacom", 30, 900, 2)],
                ),
                me(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();
        assert_eq!(store.fresh_posts(me()).await.unwrap().len(), 1);
        let mut mine = article("mine", "me", 5, 3, 0);
        mine["is_reply"] = true.into();
        store
            .record_timeline(page(
                "https://x.com/me/with_replies",
                Some(28),
                vec![article("young", "xenovacom", 30, 900, 2), mine],
            ))
            .await
            .unwrap();
        assert!(store.fresh_posts(me()).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_fresh_post_carries_its_card_its_pictures_notes_and_the_read_that_found_it() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        let mut post = article("x1", "xenovacom", 5, 10, 0);
        post["images"] = serde_json::json!([
            "https://pbs.twimg.com/media/A?format=jpg&name=large",
            "https://pbs.twimg.com/media/B?format=jpg&name=large",
        ]);
        post["author"] = "Xenova".into();
        store
            .record_author_page(
                "xenovacom".into(),
                page("https://x.com/xenovacom", Some(5_000), vec![post]),
                me(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();
        // Notes are kept under the address without its size options.
        store
            .save_image_note(
                "https://pbs.twimg.com/media/A".into(),
                "A chart.".into(),
                "Gemini · gemini-3.5-flash-lite".into(),
            )
            .await
            .unwrap();
        let fresh = store.fresh_posts(me()).await.unwrap();
        let found = &fresh[0];
        assert_eq!(found.pictures.len(), 2);
        assert_eq!(found.pictures[0].description.as_deref(), Some("A chart."));
        assert_eq!(
            found.pictures[0].by.as_deref(),
            Some("Gemini · gemini-3.5-flash-lite")
        );
        assert!(found.pictures[1].description.is_none());
        let card = found.card.as_ref().unwrap();
        assert_eq!(card.author.name.as_deref(), Some("Xenova"));
        assert_eq!(card.media.len(), 2);
        assert_eq!(
            card.media[0].url,
            "https://pbs.twimg.com/media/A?format=jpg&name=large"
        );
        let steps = store.steps_of(vec!["reply:x1".into()]).await.unwrap();
        assert_eq!(steps[0].kind, "read");
        assert!(steps[0].summary.starts_with("@xenovacom's profile"));
    }

    #[tokio::test]
    async fn fresh_posts_list_accounts_the_users_replies_did_best_on_first_then_the_newest() {
        let store = Store::open_in_memory().unwrap();
        replied(&store, "WatcherGuru", &[358]).await;
        replied(&store, "xQc_dailyy", &[12_166]).await;
        seeded(&store).await;
        for (account, id, minutes) in [
            ("xenovacom", "x1", 5),
            ("WatcherGuru", "w1", 60),
            ("xQc_dailyy", "q1", 100),
            ("Prince_Canuma", "p1", 20),
        ] {
            store
                .record_author_page(
                    account.into(),
                    page(
                        &format!("https://x.com/{account}"),
                        Some(5_000),
                        vec![article(id, account, minutes, 10, 0)],
                    ),
                    me(),
                    TimeDelta::minutes(90),
                )
                .await
                .unwrap();
        }
        let ids: Vec<String> = store
            .fresh_posts(me())
            .await
            .unwrap()
            .into_iter()
            .map(|post| post.id)
            .collect();
        assert_eq!(ids, ["q1", "w1", "x1", "p1"]);
    }

    #[tokio::test]
    async fn three_empty_reads_give_an_account_up_and_the_next_one_takes_its_slot() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        for _ in 0..3 {
            store
                .author_failed(
                    "xQc_dailyy".into(),
                    "no such account".into(),
                    true,
                    TimeDelta::minutes(10),
                    me(),
                )
                .await
                .unwrap();
        }
        assert_eq!(
            status_of(&store, "xQc_dailyy").await,
            AuthorStatus::Unreadable
        );
        assert_eq!(status_of(&store, LAST_FILLER).await, AuthorStatus::Active);
    }

    #[tokio::test]
    async fn an_account_given_up_for_a_temporary_failure_is_put_back() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        for (handle, why) in [
            (
                "xQc_dailyy",
                "browser tool failed: fast path unavailable: Failed to fetch",
            ),
            ("WatcherGuru", "no such account"),
        ] {
            for _ in 0..3 {
                store
                    .author_failed(
                        handle.into(),
                        why.into(),
                        true,
                        TimeDelta::minutes(10),
                        me(),
                    )
                    .await
                    .unwrap();
            }
        }
        assert_eq!(store.revive_temporary_unreadable(me()).await.unwrap(), 1);
        assert_ne!(
            status_of(&store, "xQc_dailyy").await,
            AuthorStatus::Unreadable
        );
        assert_eq!(
            status_of(&store, "WatcherGuru").await,
            AuthorStatus::Unreadable
        );
    }

    #[tokio::test]
    async fn handles_are_added_removed_and_pinned_by_the_user() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        let added = store
            .add_author("https://x.com/@newperson/".into(), me())
            .await
            .unwrap();
        assert_eq!(added, "newperson");
        // Pinned by the click, so it took a slot from an unpinned account.
        assert_eq!(status_of(&store, "newperson").await, AuthorStatus::Active);
        assert!(store.add_author("newperson".into(), me()).await.is_err());
        assert!(store.add_author("not a handle".into(), me()).await.is_err());
        assert!(store.add_author("@ME".into(), me()).await.is_err());

        store
            .set_author_pinned("newperson".into(), false, me())
            .await
            .unwrap();
        store.remove_author("newperson".into(), me()).await.unwrap();
        let panel = store.authors_panel(me()).await.unwrap();
        assert!(
            panel
                .authors
                .iter()
                .all(|author| author.handle != "newperson")
        );
    }

    #[tokio::test]
    async fn suggested_authors_are_read_only_after_the_user_adds_them() {
        let store = Store::open_in_memory().unwrap();
        replied(&store, "WatcherGuru", &[900]).await;
        replied(&store, "tinyaccount", &[5]).await;
        let mut answer = article("their-reply", "friendly", 30, 10, 0);
        answer["is_reply"] = true.into();
        store
            .record_timeline(page(
                "https://x.com/me",
                Some(28),
                vec![article("mine", "me", 60, 100, 1), answer],
            ))
            .await
            .unwrap();
        store
            .suggest_authors(
                vec!["reposted_one".into(), "ME".into()],
                "reposted by @AnthropicAI".into(),
                me(),
            )
            .await
            .unwrap();

        let panel = store.authors_panel(me()).await.unwrap();
        let offered: Vec<(&str, &str)> = panel
            .suggested
            .iter()
            .map(|suggested| (suggested.handle.as_str(), suggested.reason.as_str()))
            .collect();
        assert_eq!(offered.len(), 3, "{offered:?}");
        assert_eq!(offered[0].0, "WatcherGuru");
        assert!(offered[0].1.contains("median of 900 views"), "{offered:?}");
        assert_eq!(offered[1], ("friendly", "replied to your posts (1)"));
        assert_eq!(offered[2], ("reposted_one", "reposted by @AnthropicAI"));
        // Nothing is read until the click.
        assert!(panel.authors.is_empty());
        assert!(store.due_author(Utc::now()).await.unwrap().is_none());

        store.add_author("reposted_one".into(), me()).await.unwrap();
        assert_eq!(
            store.due_author(Utc::now()).await.unwrap(),
            Some(("reposted_one".to_owned(), 1))
        );
    }

    #[tokio::test]
    async fn an_accounts_post_rate_and_the_fresh_supply_are_counted_from_stored_posts() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(
            store
                .author_post_rate("busy".into(), Utc::now())
                .await
                .unwrap(),
            None
        );
        let posts: Vec<Value> = (0..24)
            .map(|n| article(&format!("b{n}"), "busy", 60 + n * 30, 1_000, 1))
            .collect();
        store
            .record_timeline(page("https://x.com/busy", Some(4_000), posts))
            .await
            .unwrap();
        let rate = store
            .author_post_rate("busy".into(), Utc::now())
            .await
            .unwrap()
            .unwrap();
        assert!(rate > 0.5, "{rate}");
        assert!(store.fresh_per_hour(Utc::now()).await.unwrap() >= 0.0);
    }

    #[tokio::test]
    async fn accounts_his_best_replies_landed_under_and_ones_he_keeps_answering_are_offered() {
        let store = Store::open_in_memory().unwrap();
        replied(&store, "huge", &[3_000, 3_000, 3_000, 3_000, 3_000, 3_000]).await;
        replied(&store, "bigone", &[4_000, 10]).await;
        replied(&store, "regular", &[1, 1, 1]).await;
        let panel = store.authors_panel(me()).await.unwrap();
        let offered: Vec<(&str, &str)> = panel
            .suggested
            .iter()
            .map(|s| (s.handle.as_str(), s.reason.as_str()))
            .collect();
        assert!(
            offered
                .iter()
                .any(|(h, r)| *h == "bigone" && r.contains("best reply there got 4000")),
            "{offered:?}"
        );
        assert!(
            offered
                .iter()
                .any(|(h, r)| *h == "regular" && r.contains("3 times")),
            "{offered:?}"
        );
    }

    #[tokio::test]
    async fn other_accounts_rows_never_count_as_the_users_own() {
        let store = Store::open_in_memory().unwrap();
        seeded(&store).await;
        let posts: Vec<Value> = (0..500)
            .map(|n| article(&format!("c{n}"), "xenovacom", 600 + n, 80_000, 4))
            .collect();
        store
            .record_author_page(
                "xenovacom".into(),
                page("https://x.com/xenovacom", Some(4_000), posts),
                me(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();

        assert!(store.own_posts(me(), 100).await.unwrap().is_empty());
        assert_eq!(store.measure_posts(me()).await.unwrap().posts, 0);
        assert!(store.outcomes().await.unwrap().is_empty());
        let report = store.report(me()).await.unwrap();
        assert_eq!(report.followers_now, None);
        assert!(report.kinds.iter().all(|kind| kind.posts == 0));
        let claims = store
            .own_candidates(me(), Utc::now() - TimeDelta::days(30), true)
            .await
            .unwrap();
        assert!(claims.is_empty());
    }

    #[tokio::test]
    async fn retention_keeps_the_users_posts_the_parents_of_their_replies_and_young_data() {
        let store = Store::open_in_memory().unwrap();
        let old = |id: &str, handle: &str, days: i64| {
            let mut post = article(id, handle, 60, 10, 0);
            post["created_at"] = json!(Utc::now() - TimeDelta::days(days));
            post
        };
        store
            .record_timeline(page(
                "https://x.com/xenovacom",
                Some(4_000),
                vec![
                    old("other-old", "xenovacom", 100),
                    old("other-new", "xenovacom", 1),
                    old("parent", "xenovacom", 100),
                ],
            ))
            .await
            .unwrap();
        let mut mine = old("mine-old", "me", 100);
        mine["is_reply"] = true.into();
        store
            .record_timeline(page(
                "https://x.com/me/with_replies",
                Some(28),
                vec![
                    old("parent", "xenovacom", 100),
                    mine,
                    old("mine-plain", "me", 100),
                ],
            ))
            .await
            .unwrap();
        store
            .call(|conn| {
                // Everything was first seen 100 days ago, and the "new" post twice.
                let long_ago = Utc::now() - TimeDelta::days(100);
                conn.execute("UPDATE posts SET first_seen_at = ?1", [long_ago])?;
                conn.execute(
                    "UPDATE posts SET first_seen_at = ?1 WHERE id = 'other-new'",
                    [Utc::now() - TimeDelta::days(20)],
                )?;
                conn.execute(
                    "INSERT INTO metric_snapshots (post_id, captured_at, views)
                     VALUES ('other-new', ?1, 5), ('other-new', ?2, 9),
                            ('mine-plain', ?1, 5), ('mine-plain', ?2, 9)",
                    params![
                        Utc::now() - TimeDelta::days(19),
                        Utc::now() - TimeDelta::days(18)
                    ],
                )?;
                Ok(())
            })
            .await
            .unwrap();

        let pruned = store.prune(me()).await.unwrap();
        assert_eq!(pruned.posts, 1);
        let left: Vec<String> = store
            .call(|conn| {
                Ok(conn
                    .prepare("SELECT id FROM posts ORDER BY id")?
                    .query_map([], |row| row.get(0))?
                    .collect::<rusqlite::Result<_>>()?)
            })
            .await
            .unwrap();
        assert_eq!(left, ["mine-old", "mine-plain", "other-new", "parent"]);
        // Past 14 days only the newest snapshot of another account's post is kept.
        let snapshots: i64 = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM metric_snapshots WHERE post_id = 'other-new'",
                    [],
                    |row| row.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(snapshots, 1);
        let own_snapshots: i64 = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM metric_snapshots WHERE post_id = 'mine-plain'",
                    [],
                    |row| row.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(own_snapshots, 3);
    }
}
