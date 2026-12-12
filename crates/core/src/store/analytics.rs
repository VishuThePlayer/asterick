//! How his posts are doing, for the top of Your posts: impressions (X's view count, the latest read
//! of each post), medians per kind, engagement, followers, the autopilot's reply share, his best
//! hours, and the top posts. Only what is already stored.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Datelike, NaiveDate, TimeDelta, Timelike, Utc};
use rusqlite::{Connection, params};
use serde::Serialize;

use super::follows;
use super::lessons::median;
use super::{OwnHandle, Store, StoreError};
use crate::engine::mix;

/// The hour-by-day map needs this many settled posts before it says anything.
const HEATMAP_FROM: usize = 30;
const TOP_POSTS: usize = 5;
const DAILY_DAYS: i64 = 28;

/// One of his posts with the counts of its latest read.
struct Own {
    id: String,
    text: String,
    posted: DateTime<Utc>,
    kind: &'static str,
    views: Option<i64>,
    /// Likes, replies and reposts, when the read showed any of them. Bookmarks are not stored.
    engaged: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct KindTotal {
    /// `original`, `reply_autopilot`, `reply_manual` or `quote`.
    pub kind: &'static str,
    pub total: i64,
    pub previous: i64,
}

/// Impressions over the last `days` and the `days` before.
#[derive(Debug, Serialize)]
pub struct Impressions {
    pub days: i64,
    pub total: i64,
    pub previous: i64,
    pub by_kind: Vec<KindTotal>,
}

#[derive(Debug, Serialize)]
pub struct DayViews {
    pub date: NaiveDate,
    pub views: i64,
    pub posts: usize,
}

/// Median views of one kind over 7 and 28 days, against the period before; `n` behind each.
#[derive(Debug, Serialize)]
pub struct KindMedians {
    /// `original`, `reply` or `quote`.
    pub kind: &'static str,
    pub median_7d: Option<f64>,
    pub n_7d: usize,
    pub previous_7d: Option<f64>,
    pub median_28d: Option<f64>,
    pub n_28d: usize,
    pub previous_28d: Option<f64>,
}

/// (likes + replies + reposts) / views, over the posts whose counts were read. Bookmarks are not
/// stored (migration 0020 dropped them), so they are not in it.
#[derive(Debug, Serialize)]
pub struct Engagement {
    pub rate_7d: Option<f64>,
    pub previous_7d: Option<f64>,
    pub rate_28d: Option<f64>,
    pub previous_28d: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct WeekFollowers {
    pub week_start: NaiveDate,
    /// The highest count read that week.
    pub followers: i64,
    /// Against the week before it; `None` for the first week read.
    pub change: Option<i64>,
}

/// One bucket of the week's content mix of originals: how many went out against its share.
#[derive(Debug, Serialize)]
pub struct MixShare {
    pub bucket: &'static str,
    pub target_pct: u32,
    pub count: i64,
    pub pct: u32,
}

/// Followers gained around one of his recent posts or replies, where the stored reads show it.
#[derive(Debug, Serialize)]
pub struct PostFollows {
    pub id: String,
    pub text: String,
    pub kind: &'static str,
    pub posted_at: DateTime<Utc>,
    pub gained: i64,
}

/// What follows and profile visits can be measured from, said plainly.
const FOLLOWS_NOTE: &str = "Follows gained = followers on the read just before the post against the first read 2 to 8 hours after it. Reads come every few hours, so it is rough, and posts with no read in that window are left out. Profile visits are not shown: X gives analytics only from 50 followers.";

/// Whether his reach has fallen sharply: the median views of his posts of the last week (a day
/// old or more, so their views have mostly come in) against the four weeks before.
#[derive(Debug, Clone, Serialize)]
pub struct Reach {
    pub median_7d: Option<f64>,
    pub n_7d: usize,
    pub baseline: Option<f64>,
    pub n_baseline: usize,
    /// Under half the baseline, with 5 posts or more on each side.
    pub fell: bool,
    pub detail: String,
}

/// Posts each side needs before a fall is called.
const REACH_MIN_POSTS: usize = 5;
/// The week's median under this share of the baseline is a sharp fall.
const REACH_FALL: f64 = 0.5;

#[must_use]
fn reach_of(posts: &[(DateTime<Utc>, i64)], now: DateTime<Utc>) -> Reach {
    let views = |from: TimeDelta, to: TimeDelta| -> Vec<f64> {
        posts
            .iter()
            .filter(|(at, _)| *at >= now - from && *at < now - to)
            .map(|(_, views)| as_f64(*views))
            .collect()
    };
    let week = views(TimeDelta::days(8), TimeDelta::days(1));
    let before = views(TimeDelta::days(36), TimeDelta::days(8));
    let median_7d = median(week.iter().copied());
    let baseline = median(before.iter().copied());
    let enough = week.len() >= REACH_MIN_POSTS && before.len() >= REACH_MIN_POSTS;
    let fell = enough
        && matches!((median_7d, baseline), (Some(now), Some(base)) if base > 0.0 && now < REACH_FALL * base);
    let detail = match (median_7d, baseline) {
        (Some(now), Some(base)) if enough => format!(
            "your posts of the last week have a median of {now:.0} views against {base:.0} in the four weeks before (n={}, {})",
            week.len(),
            before.len()
        ),
        _ => format!(
            "not enough posts to tell yet ({} last week, {} before; {REACH_MIN_POSTS} each needed)",
            week.len(),
            before.len()
        ),
    };
    Reach {
        median_7d,
        n_7d: week.len(),
        baseline,
        n_baseline: before.len(),
        fell,
        detail,
    }
}

#[derive(Debug, Serialize)]
pub struct ReplyShare {
    /// Median of the reply's views over its parent's.
    pub median: f64,
    pub n: usize,
}

#[derive(Debug, Serialize)]
pub struct HourCell {
    /// 0 is Monday.
    pub day: u32,
    pub hour: u32,
    pub posts: usize,
    pub median_views: f64,
}

#[derive(Debug, Serialize)]
pub struct TopPost {
    pub id: String,
    pub text: String,
    pub kind: &'static str,
    pub views: i64,
    pub posted_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct Analytics {
    pub impressions: Vec<Impressions>,
    /// The last 28 days, oldest first, by the day each post went out in his own clock.
    pub daily: Vec<DayViews>,
    pub kinds: Vec<KindMedians>,
    pub engagement: Engagement,
    /// The last 8 weeks that have a reading, oldest first.
    pub followers: Vec<WeekFollowers>,
    pub reply_share: Option<ReplyShare>,
    /// `None` until enough posts have settled views.
    pub heatmap: Option<Vec<HourCell>>,
    /// The most viewed of the last 28 days.
    pub top: Vec<TopPost>,
    /// A sharp fall in his views, which pauses the posts autopilot.
    pub reach: Reach,
    /// The autopilot's originals of the last 7 days by content-mix bucket, against the target.
    pub mix: Vec<MixShare>,
    /// Follows gained around his latest posts and replies, newest first, where measurable.
    pub follows: Vec<PostFollows>,
    pub follows_note: &'static str,
}

/// How many of the last 7 days' originals the autopilot sent went to each bucket.
fn mix_week(conn: &Connection, now: DateTime<Utc>) -> rusqlite::Result<Vec<MixShare>> {
    let mut statement = conn.prepare_cached(
        "SELECT d.mix_bucket, COUNT(*) FROM autopilot_log l
         JOIN drafts d ON d.id = l.draft_id
         WHERE l.channel = 'posts' AND l.status IN ('scheduling', 'scheduled', 'sent', 'posted')
           AND l.acted_at >= ?1 AND d.mix_bucket IS NOT NULL
         GROUP BY d.mix_bucket",
    )?;
    let counts: Vec<(String, i64)> = statement
        .query_map([now - TimeDelta::days(7)], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let total: i64 = counts.iter().map(|(_, count)| *count).sum();
    Ok(mix::TARGET
        .iter()
        .map(|(bucket, share)| {
            let count = counts
                .iter()
                .find(|(name, _)| name == bucket)
                .map_or(0, |(_, count)| *count);
            MixShare {
                bucket,
                target_pct: percent(*share),
                count,
                pct: if total > 0 {
                    percent(as_f64(count) / as_f64(total))
                } else {
                    0
                },
            }
        })
        .collect())
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a share between 0 and 1"
)]
fn percent(share: f64) -> u32 {
    (share * 100.0).round().clamp(0.0, 100.0) as u32
}

/// Follows gained around each of the last 28 days' posts that has a read before and after.
fn post_follows(
    conn: &Connection,
    handle: &OwnHandle,
    posts: &[Own],
    now: DateTime<Utc>,
) -> rusqlite::Result<Vec<PostFollows>> {
    let readings = follows::readings(conn, handle)?;
    let mut list: Vec<PostFollows> = posts
        .iter()
        .filter(|post| post.posted >= now - TimeDelta::days(28))
        .filter_map(|post| {
            Some(PostFollows {
                id: post.id.clone(),
                text: post.text.clone(),
                kind: post.kind,
                posted_at: post.posted,
                gained: follows::gained(&readings, post.posted)?,
            })
        })
        .collect();
    list.sort_by_key(|post| std::cmp::Reverse(post.posted_at));
    list.truncate(12);
    Ok(list)
}

fn own_posts(
    conn: &Connection,
    handle: &OwnHandle,
    since: DateTime<Utc>,
) -> rusqlite::Result<Vec<Own>> {
    let autopilot: HashSet<String> = conn
        .prepare_cached(
            "SELECT post_id FROM autopilot_log
             WHERE channel = 'replies' AND actor = 'autopilot' AND post_id IS NOT NULL",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut statement = conn.prepare_cached(
        "SELECT p.id, p.text, p.created_at, p.is_reply, p.quoted_id IS NOT NULL,
                s.views, s.likes, s.replies, s.reposts
         FROM posts p
         LEFT JOIN metric_snapshots s ON s.rowid = (SELECT rowid FROM metric_snapshots
                                                    WHERE post_id = p.id AND views IS NOT NULL
                                                    ORDER BY captured_at DESC LIMIT 1)
         WHERE p.handle = ?1 COLLATE NOCASE AND p.is_repost = 0
           AND p.created_precision = 'exact' AND p.created_at >= ?2",
    )?;
    statement
        .query_map(params![handle.as_str(), since], |row| {
            let id: String = row.get(0)?;
            let kind = match (row.get::<_, bool>(3)?, row.get::<_, bool>(4)?) {
                (true, _) if autopilot.contains(&id) => "reply_autopilot",
                (true, _) => "reply_manual",
                (false, true) => "quote",
                (false, false) => "original",
            };
            let counts: [Option<i64>; 3] = [row.get(6)?, row.get(7)?, row.get(8)?];
            let engaged = counts
                .iter()
                .any(Option::is_some)
                .then(|| counts.iter().flatten().sum());
            Ok(Own {
                id,
                text: row.get(1)?,
                posted: row.get(2)?,
                kind,
                views: row.get(5)?,
                engaged,
            })
        })?
        .collect()
}

/// The kind a median is kept under: replies are one kind there, whoever sent them.
fn broad(kind: &str) -> &'static str {
    match kind {
        "original" => "original",
        "quote" => "quote",
        _ => "reply",
    }
}

fn within(post: &Own, from: DateTime<Utc>, to: DateTime<Utc>) -> bool {
    post.posted >= from && post.posted < to
}

#[allow(clippy::cast_precision_loss, reason = "view counts are far below 2^52")]
fn as_f64(value: i64) -> f64 {
    value as f64
}

fn impressions(posts: &[Own], now: DateTime<Utc>, days: i64) -> Impressions {
    let period = TimeDelta::days(days);
    let sum = |kind: Option<&str>, from: DateTime<Utc>, to: DateTime<Utc>| -> i64 {
        posts
            .iter()
            .filter(|post| within(post, from, to) && kind.is_none_or(|kind| post.kind == kind))
            .filter_map(|post| post.views)
            .sum()
    };
    let (start, before) = (now - period, now - period - period);
    Impressions {
        days,
        total: sum(None, start, now),
        previous: sum(None, before, start),
        by_kind: ["original", "reply_autopilot", "reply_manual", "quote"]
            .into_iter()
            .map(|kind| KindTotal {
                kind,
                total: sum(Some(kind), start, now),
                previous: sum(Some(kind), before, start),
            })
            .collect(),
    }
}

fn daily(posts: &[Own], now: DateTime<Utc>, offset: TimeDelta) -> Vec<DayViews> {
    let today = (now + offset).date_naive();
    (0..DAILY_DAYS)
        .rev()
        .map(|back| {
            let date = today - TimeDelta::days(back);
            let on_day: Vec<&Own> = posts
                .iter()
                .filter(|post| (post.posted + offset).date_naive() == date)
                .collect();
            DayViews {
                date,
                views: on_day.iter().filter_map(|post| post.views).sum(),
                posts: on_day.len(),
            }
        })
        .collect()
}

fn medians(posts: &[Own], now: DateTime<Utc>) -> Vec<KindMedians> {
    let of = |kind: &str, from: DateTime<Utc>, to: DateTime<Utc>| -> Vec<f64> {
        posts
            .iter()
            .filter(|post| broad(post.kind) == kind && within(post, from, to))
            .filter_map(|post| post.views.map(as_f64))
            .collect()
    };
    let (week, month) = (TimeDelta::days(7), TimeDelta::days(28));
    ["original", "reply", "quote"]
        .into_iter()
        .map(|kind| {
            let last_week = of(kind, now - week, now);
            let last_month = of(kind, now - month, now);
            KindMedians {
                kind,
                median_7d: median(last_week.iter().copied()),
                n_7d: last_week.len(),
                previous_7d: median(of(kind, now - week - week, now - week).into_iter()),
                median_28d: median(last_month.iter().copied()),
                n_28d: last_month.len(),
                previous_28d: median(of(kind, now - month - month, now - month).into_iter()),
            }
        })
        .collect()
}

fn rate(posts: &[Own], from: DateTime<Utc>, to: DateTime<Utc>) -> Option<f64> {
    let (engaged, views) = posts
        .iter()
        .filter(|post| within(post, from, to))
        .filter_map(|post| Some((post.engaged?, post.views.filter(|views| *views > 0)?)))
        .fold((0, 0), |(engaged, views), (more, seen)| {
            (engaged + more, views + seen)
        });
    (views > 0).then(|| as_f64(engaged) / as_f64(views))
}

fn engagement(posts: &[Own], now: DateTime<Utc>) -> Engagement {
    let (week, month) = (TimeDelta::days(7), TimeDelta::days(28));
    Engagement {
        rate_7d: rate(posts, now - week, now),
        previous_7d: rate(posts, now - week - week, now - week),
        rate_28d: rate(posts, now - month, now),
        previous_28d: rate(posts, now - month - month, now - month),
    }
}

/// The highest follower count read in each of the last 8 weeks.
fn followers(
    conn: &Connection,
    handle: &OwnHandle,
    now: DateTime<Utc>,
) -> rusqlite::Result<Vec<WeekFollowers>> {
    let mut statement = conn.prepare_cached(
        "SELECT m.captured_at, m.followers_at FROM metric_snapshots m
         JOIN posts p ON p.id = m.post_id
         WHERE p.handle = ?1 COLLATE NOCASE AND m.followers_at IS NOT NULL
           AND m.captured_at >= ?2",
    )?;
    let mut weeks: HashMap<NaiveDate, i64> = HashMap::new();
    for row in statement.query_map(params![handle.as_str(), now - TimeDelta::weeks(8)], |row| {
        Ok((row.get::<_, DateTime<Utc>>(0)?, row.get::<_, i64>(1)?))
    })? {
        let (at, count) = row?;
        let day = at.date_naive();
        let start = day - TimeDelta::days(i64::from(day.weekday().num_days_from_monday()));
        let best = weeks.entry(start).or_insert(count);
        *best = (*best).max(count);
    }
    let mut list: Vec<WeekFollowers> = weeks
        .into_iter()
        .map(|(week_start, followers)| WeekFollowers {
            week_start,
            followers,
            change: None,
        })
        .collect();
    list.sort_by_key(|week| week.week_start);
    for index in 1..list.len() {
        list[index].change = Some(list[index].followers - list[index - 1].followers);
    }
    Ok(list)
}

/// The autopilot's replies against their parents: the reply's views over the parent's.
fn reply_share(conn: &Connection) -> rusqlite::Result<Option<ReplyShare>> {
    let mut statement = conn.prepare_cached(
        "SELECT COALESCE(l.views_24h, l.views_2h,
                         (SELECT views FROM metric_snapshots WHERE post_id = l.post_id
                          AND views IS NOT NULL ORDER BY captured_at DESC LIMIT 1)),
                (SELECT views FROM metric_snapshots WHERE post_id = l.parent_id
                 AND views IS NOT NULL ORDER BY captured_at DESC LIMIT 1)
         FROM autopilot_log l
         WHERE l.channel = 'replies' AND l.status = 'posted' AND l.actor = 'autopilot'",
    )?;
    let shares: Vec<f64> = statement
        .query_map([], |row| {
            Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, Option<i64>>(1)?))
        })?
        .filter_map(Result::ok)
        .filter_map(|(own, parent)| Some(as_f64(own?) / as_f64(parent.filter(|views| *views > 0)?)))
        .collect();
    Ok(median(shares.iter().copied()).map(|median| ReplyShare {
        median,
        n: shares.len(),
    }))
}

/// Median settled views by weekday and hour in his own clock, once enough posts have settled.
fn heatmap(
    conn: &Connection,
    handle: &OwnHandle,
    offset: TimeDelta,
) -> rusqlite::Result<Option<Vec<HourCell>>> {
    let mut statement = conn.prepare_cached(
        "SELECT p.created_at, f.settled_views FROM post_outcomes f
         JOIN posts p ON p.id = f.post_id
         WHERE p.handle = ?1 COLLATE NOCASE AND f.settled_views IS NOT NULL
           AND p.created_at IS NOT NULL",
    )?;
    let settled: Vec<(DateTime<Utc>, i64)> = statement
        .query_map([handle.as_str()], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    if settled.len() < HEATMAP_FROM {
        return Ok(None);
    }
    let mut cells: HashMap<(u32, u32), Vec<f64>> = HashMap::new();
    for (at, views) in settled {
        let local = at + offset;
        cells
            .entry((local.weekday().num_days_from_monday(), local.hour()))
            .or_default()
            .push(as_f64(views));
    }
    let mut list: Vec<HourCell> = cells
        .into_iter()
        .filter_map(|((day, hour), views)| {
            Some(HourCell {
                day,
                hour,
                posts: views.len(),
                median_views: median(views.iter().copied())?,
            })
        })
        .collect();
    list.sort_by_key(|cell| (cell.day, cell.hour));
    Ok(Some(list))
}

impl Store {
    /// His numbers for Your posts. `offset_minutes` is his clock against UTC.
    pub async fn own_analytics(
        &self,
        handle: OwnHandle,
        offset_minutes: i32,
    ) -> Result<Analytics, StoreError> {
        self.call(move |conn| {
            let now = Utc::now();
            let offset = TimeDelta::minutes(i64::from(offset_minutes));
            let posts = own_posts(conn, &handle, now - TimeDelta::days(56))?;
            let viewed: Vec<(DateTime<Utc>, i64)> = posts
                .iter()
                .filter_map(|post| Some((post.posted, post.views?)))
                .collect();
            let mut top: Vec<&Own> = posts
                .iter()
                .filter(|post| post.posted >= now - TimeDelta::days(28) && post.views.is_some())
                .collect();
            top.sort_by_key(|post| std::cmp::Reverse(post.views));
            Ok(Analytics {
                impressions: vec![impressions(&posts, now, 7), impressions(&posts, now, 28)],
                daily: daily(&posts, now, offset),
                kinds: medians(&posts, now),
                engagement: engagement(&posts, now),
                followers: followers(conn, &handle, now)?,
                reply_share: reply_share(conn)?,
                heatmap: heatmap(conn, &handle, offset)?,
                top: top
                    .into_iter()
                    .take(TOP_POSTS)
                    .map(|post| TopPost {
                        id: post.id.clone(),
                        text: post.text.clone(),
                        kind: post.kind,
                        views: post.views.unwrap_or(0),
                        posted_at: post.posted,
                    })
                    .collect(),
                reach: reach_of(&viewed, now),
                mix: mix_week(conn, now)?,
                follows: post_follows(conn, &handle, &posts, now)?,
                follows_note: FOLLOWS_NOTE,
            })
        })
        .await
    }

    /// The reach check alone, for the autopilot.
    pub async fn reach(&self, handle: OwnHandle) -> Result<Reach, StoreError> {
        self.call(move |conn| {
            let now = Utc::now();
            let posts = own_posts(conn, &handle, now - TimeDelta::days(40))?;
            let viewed: Vec<(DateTime<Utc>, i64)> = posts
                .iter()
                .filter_map(|post| Some((post.posted, post.views?)))
                .collect();
            Ok(reach_of(&viewed, now))
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn impressions_are_the_latest_read_of_each_post_split_by_kind() {
        let store = Store::open_in_memory().unwrap();
        let now = Utc::now();
        store
            .call(move |conn| {
                for (id, days, reply, views) in [("1", 1, 0, 100), ("2", 2, 1, 50), ("3", 10, 0, 30)] {
                    conn.execute(
                        "INSERT INTO posts (id, handle, created_at, created_precision, text, has_link,
                                            is_reply, is_repost, first_seen_at)
                         VALUES (?1, 'me', ?2, 'exact', 'hi', 0, ?3, 0, ?2)",
                        params![id, now - TimeDelta::days(days), reply],
                    )?;
                    // An earlier, lower read, then the latest.
                    conn.execute(
                        "INSERT INTO metric_snapshots (post_id, captured_at, views, likes)
                         VALUES (?1, ?2, 1, 0), (?1, ?3, ?4, 5)",
                        params![id, now - TimeDelta::days(days), now - TimeDelta::hours(1), views],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        let numbers = store
            .own_analytics(OwnHandle::from("me"), 330)
            .await
            .unwrap();
        let week = &numbers.impressions[0];
        assert_eq!((week.total, week.previous), (150, 30));
        let manual = week
            .by_kind
            .iter()
            .find(|kind| kind.kind == "reply_manual")
            .unwrap();
        assert_eq!(manual.total, 50);
        assert_eq!(numbers.daily.len(), 28);
        assert_eq!(numbers.daily.iter().map(|day| day.views).sum::<i64>(), 180);
        assert_eq!(numbers.top[0].id, "1");
        assert!(numbers.heatmap.is_none(), "too few settled posts");
        let rate = numbers.engagement.rate_7d.unwrap();
        assert!((rate - 10.0 / 150.0).abs() < 1e-9);
    }

    #[test]
    fn a_sharp_fall_in_the_weeks_median_is_called_and_a_small_one_is_not() {
        let now = Utc::now();
        let posts = |recent: i64, earlier: i64| -> Vec<(DateTime<Utc>, i64)> {
            (0..6)
                .map(|day| {
                    (
                        now - TimeDelta::days(2 + day % 5) - TimeDelta::hours(day),
                        recent,
                    )
                })
                .chain((0..6).map(|day| (now - TimeDelta::days(10 + day * 3), earlier)))
                .collect()
        };
        let fell = reach_of(&posts(10, 60), now);
        assert!(fell.fell);
        assert!(fell.detail.contains("median of 10 views against 60"));
        assert!(!reach_of(&posts(40, 60), now).fell);
        assert!(!reach_of(&posts(10, 60)[..3], now).fell, "too few posts");
    }
}
