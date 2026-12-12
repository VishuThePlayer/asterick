//! What the user's posts and drafts earned, as plain counts and medians: no trend, no
//! correlation. At this account's size those would look like findings and not be.

use std::collections::HashMap;

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::lessons::median;
use super::{OwnHandle, Store, StoreError};

/// How far back the report looks.
const DAYS: i64 = 28;

/// A post's views "at" an age are the reading nearest to it, if one falls inside the window.
struct Reading {
    target: TimeDelta,
    earliest: TimeDelta,
    latest: TimeDelta,
}

const AT_2H: Reading = Reading {
    target: TimeDelta::hours(2),
    earliest: TimeDelta::hours(1),
    latest: TimeDelta::hours(3),
};
const AT_24H: Reading = Reading {
    target: TimeDelta::hours(24),
    earliest: TimeDelta::hours(18),
    latest: TimeDelta::hours(30),
};

/// A kind of post with its count and the median of its 24-hour views. `with_views` is the n
/// behind the median.
#[derive(Debug, Serialize, PartialEq)]
pub struct KindReport {
    pub kind: &'static str,
    pub posts: usize,
    pub with_views: usize,
    pub median_views_24h: Option<f64>,
}

/// A posted draft with the scores it had and the views its post got.
#[derive(Debug, Serialize, PartialEq)]
pub struct DraftOutcome {
    pub draft_id: i64,
    pub text: String,
    pub score: f64,
    pub views_2h: Option<u64>,
    pub views_24h: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub days: i64,
    pub followers_now: Option<i64>,
    pub followers_then: Option<i64>,
    pub kinds: Vec<KindReport>,
    pub posted_drafts: Vec<DraftOutcome>,
}

type Readings = Vec<(DateTime<Utc>, u64)>;

fn views_near(readings: &Readings, posted: DateTime<Utc>, at: &Reading) -> Option<u64> {
    readings
        .iter()
        .filter(|(captured, _)| {
            let age = *captured - posted;
            age >= at.earliest && age <= at.latest
        })
        .min_by_key(|(captured, _)| ((*captured - posted) - at.target).abs())
        .map(|&(_, views)| views)
}

struct OwnPost {
    id: String,
    posted: DateTime<Utc>,
    is_reply: bool,
    is_quote: bool,
}

impl Store {
    pub async fn report(&self, handle: OwnHandle) -> Result<Report, StoreError> {
        self.call(move |conn| {
            let since = Utc::now() - TimeDelta::days(DAYS);
            let readings = readings_by_post(conn, &handle)?;
            Ok(Report {
                days: DAYS,
                followers_now: followers(conn, &handle, since, "DESC")?,
                followers_then: followers(conn, &handle, since, "ASC")?,
                kinds: kind_reports(&own_posts(conn, &handle, since)?, &readings),
                posted_drafts: posted_drafts(conn, &readings)?,
            })
        })
        .await
    }
}

fn own_posts(
    conn: &Connection,
    handle: &OwnHandle,
    since: DateTime<Utc>,
) -> rusqlite::Result<Vec<OwnPost>> {
    conn.prepare_cached(
        "SELECT id, created_at, is_reply, quoted_id IS NOT NULL FROM posts
         WHERE handle = ?1 COLLATE NOCASE AND is_repost = 0
           AND created_precision = 'exact' AND created_at >= ?2",
    )?
    .query_map(params![handle.as_str(), since], |row| {
        Ok(OwnPost {
            id: row.get(0)?,
            posted: row.get(1)?,
            is_reply: row.get(2)?,
            is_quote: row.get(3)?,
        })
    })?
    .collect()
}

fn readings_by_post(
    conn: &Connection,
    handle: &OwnHandle,
) -> rusqlite::Result<HashMap<String, Readings>> {
    let mut readings: HashMap<String, Readings> = HashMap::new();
    let mut statement = conn.prepare_cached(
        "SELECT m.post_id, m.captured_at, m.views FROM metric_snapshots m
         JOIN posts p ON p.id = m.post_id
         WHERE p.handle = ?1 COLLATE NOCASE AND m.views IS NOT NULL",
    )?;
    for row in statement.query_map([handle.as_str()], |row| {
        Ok((row.get::<_, String>(0)?, row.get(1)?, row.get::<_, u64>(2)?))
    })? {
        let (post, captured, views) = row?;
        readings.entry(post).or_default().push((captured, views));
    }
    Ok(readings)
}

/// A kind of post and the test for belonging to it.
type Kind = (&'static str, fn(&OwnPost) -> bool);

fn kind_reports(posts: &[OwnPost], readings: &HashMap<String, Readings>) -> Vec<KindReport> {
    let kinds: [Kind; 3] = [
        ("Replies", |post| post.is_reply),
        ("Quotes", |post| post.is_quote && !post.is_reply),
        ("Original posts", |post| !post.is_quote && !post.is_reply),
    ];
    kinds
        .into_iter()
        .map(|(kind, member)| {
            let group: Vec<&OwnPost> = posts.iter().filter(|post| member(post)).collect();
            #[allow(clippy::cast_precision_loss, reason = "view counts are far below 2^52")]
            let views: Vec<f64> = group
                .iter()
                .filter_map(|post| views_near(readings.get(&post.id)?, post.posted, &AT_24H))
                .map(|views| views as f64)
                .collect();
            KindReport {
                kind,
                posts: group.len(),
                with_views: views.len(),
                median_views_24h: median(views.into_iter()),
            }
        })
        .collect()
}

/// The follower count in the newest (`DESC`) or oldest (`ASC`) reading of the window.
fn followers(
    conn: &Connection,
    handle: &OwnHandle,
    since: DateTime<Utc>,
    order: &str,
) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        &format!(
            "SELECT m.followers_at FROM metric_snapshots m JOIN posts p ON p.id = m.post_id
             WHERE p.handle = ?1 COLLATE NOCASE AND m.followers_at IS NOT NULL
               AND m.captured_at >= ?2 ORDER BY m.captured_at {order} LIMIT 1"
        ),
        params![handle.as_str(), since],
        |row| row.get(0),
    )
    .optional()
}

fn posted_drafts(
    conn: &Connection,
    readings: &HashMap<String, Readings>,
) -> rusqlite::Result<Vec<DraftOutcome>> {
    conn.prepare_cached(
        "SELECT d.id, d.text, d.score, d.post_id, p.created_at FROM drafts d
         JOIN posts p ON p.id = d.post_id
         WHERE d.status = 'posted' AND d.score IS NOT NULL AND p.created_at IS NOT NULL
         ORDER BY p.created_at DESC",
    )?
    .query_map([], |row| {
        let post: String = row.get(3)?;
        let posted: DateTime<Utc> = row.get(4)?;
        let readings = readings.get(&post);
        Ok(DraftOutcome {
            draft_id: row.get(0)?,
            text: row.get(1)?,
            score: row.get(2)?,
            views_2h: readings.and_then(|readings| views_near(readings, posted, &AT_2H)),
            views_24h: readings.and_then(|readings| views_near(readings, posted, &AT_24H)),
        })
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(hours: i64) -> DateTime<Utc> {
        DateTime::<Utc>::UNIX_EPOCH + TimeDelta::hours(hours)
    }

    #[test]
    fn views_come_from_the_reading_nearest_the_age_inside_its_window() {
        let readings: Readings = vec![
            (at(1), 10),
            (at(3), 30),
            (at(20), 200),
            (at(26), 260),
            (at(49), 900),
        ];
        let posted = at(0);
        assert_eq!(views_near(&readings, posted, &AT_2H), Some(10));
        assert_eq!(views_near(&readings, posted, &AT_24H), Some(260));
        assert_eq!(views_near(&readings[4..].to_vec(), posted, &AT_24H), None);
        assert_eq!(views_near(&Vec::new(), posted, &AT_2H), None);
    }

    fn read(
        captured: DateTime<Utc>,
        posts: &[(&str, &str, DateTime<Utc>, bool, u64)],
    ) -> crate::xlab::Timeline {
        let posts: Vec<_> = posts
            .iter()
            .map(|(id, handle, created, is_reply, views)| {
                serde_json::json!({
                    "id": id, "handle": handle, "created_at": created, "text": "text",
                    "replies": 0, "reposts": 0, "likes": 0, "bookmarks": null, "views": views,
                    "media_type": "none", "has_link": false, "is_repost": false,
                    "is_reply": is_reply, "quoted_id": null, "is_ad": false
                })
            })
            .collect();
        serde_json::from_value(serde_json::json!({
            "captured_at": captured, "profile_followers": 30, "stopped_by_wall": false, "posts": posts
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn the_report_counts_own_posts_and_pairs_drafts_with_their_views() {
        let store = Store::open_in_memory().unwrap();
        let posted = Utc::now() - TimeDelta::hours(40);
        let post = |id, handle, reply, views| (id, handle, posted, reply, views);
        for (hours, views) in [(2, 500), (25, 900)] {
            let seen = posted + TimeDelta::hours(hours);
            store
                .record_timeline(read(
                    seen,
                    &[
                        post("1", "me", false, views),
                        post("2", "me", true, views / 5),
                        post("3", "other", false, 7),
                    ],
                ))
                .await
                .unwrap();
        }
        store
            .call(move |conn| {
                conn.execute(
                    "INSERT INTO drafts (text, status, created_at, score, post_id)
                     VALUES ('a take', 'posted', ?1, 8.1, '1')",
                    [Utc::now()],
                )?;
                Ok(())
            })
            .await
            .unwrap();

        let report = store.report("ME".into()).await.unwrap();
        let kind = |name| report.kinds.iter().find(|kind| kind.kind == name).unwrap();
        assert_eq!(kind("Original posts").posts, 1);
        assert_eq!(kind("Original posts").median_views_24h, Some(900.0));
        assert_eq!(kind("Replies").median_views_24h, Some(180.0));
        assert_eq!(kind("Quotes").posts, 0);
        assert_eq!(kind("Quotes").median_views_24h, None);
        assert_eq!(report.followers_now, Some(30));
        assert_eq!(
            report.posted_drafts,
            [DraftOutcome {
                draft_id: 1,
                text: "a take".into(),
                score: 8.1,
                views_2h: Some(500),
                views_24h: Some(900)
            }]
        );
    }
}
