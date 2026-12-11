//! Lessons from real outcomes, computed in code: medians of the user's own posts and replies by
//! a few plain features. A lesson needs enough examples and a clear difference to be written.

use chrono::{DateTime, Duration, Utc};
use rusqlite::params;

use super::{OwnHandle, Store, StoreError};

/// Fewer examples than this in a group say nothing.
const MIN_GROUP: usize = 5;
/// A group must beat (or trail) the overall median by this factor to become a lesson.
const MIN_EFFECT: f64 = 1.5;
/// A reply this soon after the post it answers sits near the top of the thread.
const EARLY_MINUTES: f64 = 120.0;
/// A post with this many views is a big one to reply under.
const BIG_POST_VIEWS: f64 = 10_000.0;
/// Views settle after about a day; younger posts would drag every median down.
const SETTLED_HOURS: i64 = 24;

struct Outcome {
    views: f64,
    chars: usize,
    has_link: bool,
    media: bool,
    is_reply: bool,
    parent_views: Option<f64>,
    /// Minutes between the post a reply answered and the reply.
    reply_delay: Option<f64>,
}

impl Store {
    /// Rewrites the statistics lessons from current data. Lessons whose numbers change are
    /// replaced; the user sees new ones in the stream. Returns how many are active.
    pub async fn refresh_stat_lessons(&self, handle: OwnHandle) -> Result<usize, StoreError> {
        let (lessons, added) = self
            .call(move |conn| {
                let settled = Utc::now() - Duration::hours(SETTLED_HOURS);
                let outcomes = {
                let mut statement = conn.prepare_cached(
                    "SELECT m.views, p.text, p.has_link, p.media_type, p.is_reply,
                            (SELECT views FROM metric_snapshots WHERE post_id = p.reply_to_id
                             ORDER BY captured_at DESC LIMIT 1),
                            p.created_at, (SELECT created_at FROM posts WHERE id = p.reply_to_id)
                     FROM posts p
                     JOIN metric_snapshots m ON m.rowid = (
                         SELECT rowid FROM metric_snapshots WHERE post_id = p.id
                         ORDER BY captured_at DESC LIMIT 1)
                     WHERE p.handle = ?1 COLLATE NOCASE AND p.is_repost = 0 AND m.views IS NOT NULL
                       AND p.created_at < ?2",
                )?;
                statement
                    .query_map(params![handle.as_str(), settled], |row| {
                        let text: String = row.get(1)?;
                        let media: Option<String> = row.get(3)?;
                        Ok(Outcome {
                            views: row.get(0)?,
                            chars: text.chars().count(),
                            has_link: row.get(2)?,
                            media: media.is_some_and(|kind| kind != "none"),
                            is_reply: row.get(4)?,
                            parent_views: row.get(5)?,
                            reply_delay: reply_delay(row.get(6)?, row.get(7)?),
                        })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?
                };
                let lessons = lessons(&outcomes);

                let tx = conn.transaction()?;
                let now = Utc::now();
                tx.execute(
                    "UPDATE rules SET status = 'archived', updated_at = ?1
                     WHERE origin = 'stats' AND status = 'active'",
                    [now],
                )?;
                let mut added = Vec::new();
                for lesson in &lessons {
                    let revived = tx.execute(
                        "UPDATE rules SET status = 'active', updated_at = ?2
                         WHERE origin = 'stats' AND text = ?1",
                        params![lesson, now],
                    )?;
                    if revived == 0 {
                        tx.execute(
                            "INSERT INTO rules (file, text, status, origin, activated_at, updated_at)
                             VALUES ('lessons', ?1, 'active', 'stats', ?2, ?2)",
                            params![lesson, now],
                        )?;
                        added.push(tx.last_insert_rowid());
                    }
                }
                tx.commit()?;
                Ok((lessons.len(), added))
            })
            .await?;
        for rule in added {
            self.add_feed(super::FeedKind::Learned, rule.to_string())
                .await?;
        }
        Ok(lessons)
    }
}

/// A labelled population and the test for membership of the group compared against it.
type Group<'a> = (&'static str, &'a [&'a Outcome], fn(&Outcome) -> bool);

fn lessons(outcomes: &[Outcome]) -> Vec<String> {
    let mut lessons = Vec::new();
    let posts: Vec<&Outcome> = outcomes
        .iter()
        .filter(|outcome| !outcome.is_reply)
        .collect();
    let replies: Vec<&Outcome> = outcomes.iter().filter(|outcome| outcome.is_reply).collect();

    let groups: [Group<'_>; 4] = [
        ("posts under 80 characters", &posts, |outcome| {
            outcome.chars < 80
        }),
        ("posts over 180 characters", &posts, |outcome| {
            outcome.chars > 180
        }),
        ("posts with a link", &posts, |outcome| outcome.has_link),
        ("posts with media", &posts, |outcome| outcome.media),
    ];
    for (label, population, member) in groups {
        let Some(overall) = median(population.iter().map(|outcome| outcome.views)) else {
            continue;
        };
        let group: Vec<f64> = population
            .iter()
            .filter(|outcome| member(outcome))
            .map(|outcome| outcome.views)
            .collect();
        let Some(group_median) = median(group.iter().copied()) else {
            continue;
        };
        if group.len() < MIN_GROUP || overall <= 0.0 {
            continue;
        }
        let ratio = group_median / overall;
        if ratio >= MIN_EFFECT || ratio <= 1.0 / MIN_EFFECT {
            lessons.push(format!(
                "{label}: median {group_median:.0} views (n={}) vs {overall:.0} overall",
                group.len()
            ));
        }
    }
    lessons.extend(reply_lessons(&posts, &replies));
    lessons
}

fn reply_delay(replied: Option<DateTime<Utc>>, parent: Option<DateTime<Utc>>) -> Option<f64> {
    let minutes = (replied? - parent?).num_seconds();
    #[allow(clippy::cast_precision_loss, reason = "a few thousand minutes at most")]
    (minutes >= 0).then(|| minutes as f64 / 60.0)
}

/// What the user's replies show against their original posts, against each other by the size of
/// the post answered, and by how soon after it they were sent.
fn reply_lessons(posts: &[&Outcome], replies: &[&Outcome]) -> Vec<String> {
    let views = |outcomes: &[&Outcome], keep: fn(&Outcome) -> bool| -> Vec<f64> {
        outcomes
            .iter()
            .filter(|outcome| keep(outcome))
            .map(|outcome| outcome.views)
            .collect()
    };
    let big = |outcome: &Outcome| {
        outcome
            .parent_views
            .is_some_and(|views| views >= BIG_POST_VIEWS)
    };
    let small = |outcome: &Outcome| {
        outcome
            .parent_views
            .is_some_and(|views| views < BIG_POST_VIEWS)
    };
    let early = |outcome: &Outcome| {
        outcome
            .reply_delay
            .is_some_and(|delay| delay <= EARLY_MINUTES)
    };
    let late = |outcome: &Outcome| {
        outcome
            .reply_delay
            .is_some_and(|delay| delay > EARLY_MINUTES)
    };
    [
        (
            "replies",
            &views(replies, |_| true),
            "original posts",
            &views(posts, |_| true),
        ),
        (
            "replies under posts with 10K+ views",
            &views(replies, big),
            "replies under smaller posts",
            &views(replies, small),
        ),
        (
            "replies sent within 2 hours of the post",
            &views(replies, early),
            "replies sent later",
            &views(replies, late),
        ),
    ]
    .into_iter()
    .filter_map(|(label, group, other_label, other)| versus(label, group, other_label, other))
    .collect()
}

/// A lesson when two groups, each large enough, differ in median views by [`MIN_EFFECT`] or more.
fn versus(label: &str, group: &[f64], other_label: &str, other: &[f64]) -> Option<String> {
    if group.len() < MIN_GROUP || other.len() < MIN_GROUP {
        return None;
    }
    let group_median = median(group.iter().copied())?;
    let other_median = median(other.iter().copied())?;
    if other_median <= 0.0 {
        return None;
    }
    let ratio = group_median / other_median;
    (ratio >= MIN_EFFECT || ratio <= 1.0 / MIN_EFFECT).then(|| {
        format!(
            "{label}: median {group_median:.0} views (n={}) vs {other_median:.0} for {other_label} (n={})",
            group.len(),
            other.len()
        )
    })
}

pub(super) fn median(values: impl Iterator<Item = f64>) -> Option<f64> {
    let mut values: Vec<f64> = values.collect();
    if values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    Some(if values.len().is_multiple_of(2) {
        f64::midpoint(values[middle - 1], values[middle])
    } else {
        values[middle]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(views: f64, parent_views: f64, delay: f64) -> Outcome {
        Outcome {
            views,
            chars: 60,
            has_link: false,
            media: false,
            is_reply: true,
            parent_views: Some(parent_views),
            reply_delay: Some(delay),
        }
    }

    fn post(views: f64) -> Outcome {
        Outcome {
            is_reply: false,
            parent_views: None,
            reply_delay: None,
            ..reply(views, 0.0, 0.0)
        }
    }

    #[test]
    fn early_replies_under_big_posts_become_lessons_against_the_rest() {
        let mut outcomes: Vec<Outcome> = (0..6).map(|_| reply(900.0, 20_000.0, 30.0)).collect();
        outcomes.extend((0..6).map(|_| reply(30.0, 200.0, 600.0)));
        outcomes.extend((0..6).map(|_| post(100.0)));
        assert_eq!(
            lessons(&outcomes),
            [
                "replies: median 465 views (n=12) vs 100 for original posts (n=6)",
                "replies under posts with 10K+ views: median 900 views (n=6) vs 30 for replies under smaller posts (n=6)",
                "replies sent within 2 hours of the post: median 900 views (n=6) vs 30 for replies sent later (n=6)",
            ]
        );
    }

    #[test]
    fn four_examples_are_not_enough_however_big_the_gap() {
        let mut outcomes: Vec<Outcome> = (0..4).map(|_| reply(900.0, 20_000.0, 30.0)).collect();
        outcomes.extend((0..10).map(|_| reply(30.0, 200.0, 600.0)));
        let lessons = lessons(&outcomes);
        assert!(
            lessons.iter().all(|lesson| !lesson.contains("10K+")),
            "{lessons:?}"
        );
    }

    #[tokio::test]
    async fn other_accounts_posts_do_not_count_as_the_users() {
        let store = Store::open_in_memory().unwrap();
        let rows: Vec<serde_json::Value> = (0..12)
            .map(|n| {
                serde_json::json!({
                    "id": format!("o{n}"), "handle": "someone_else",
                    "created_at": "2026-12-01T10:00:00Z", "text": "not mine",
                    "replies": 0, "reposts": 0, "likes": 0, "bookmarks": null, "views": 90_000,
                    "media_type": "none", "has_link": true, "is_repost": false, "is_reply": false,
                    "quoted_id": null, "is_ad": false
                })
            })
            .chain((0..12).map(|n| {
                serde_json::json!({
                    "id": format!("m{n}"), "handle": "me",
                    "created_at": "2026-12-01T10:00:00Z", "text": "mine",
                    "replies": 0, "reposts": 0, "likes": 0, "bookmarks": null, "views": 100,
                    "media_type": "none", "has_link": false, "is_repost": false, "is_reply": false,
                    "quoted_id": null, "is_ad": false
                })
            }))
            .collect();
        let page = serde_json::from_value(serde_json::json!({
            "captured_at": "2026-12-09T10:00:00Z", "profile_followers": 28,
            "stopped_by_wall": false, "posts": rows,
        }))
        .unwrap();
        store.record_timeline(page).await.unwrap();
        // Twelve of the user's posts all alike give no lesson; the other account's links, at
        // 900 times the views, would have made "posts with a link" one.
        assert_eq!(store.refresh_stat_lessons("me".into()).await.unwrap(), 0);
    }
}
