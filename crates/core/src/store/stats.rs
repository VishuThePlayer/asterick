//! Lessons from real outcomes, computed in code: medians of the user's own posts and replies by
//! a few plain features. A lesson needs enough examples and a clear difference to be written.

use chrono::{Duration, Utc};
use rusqlite::params;

use super::{Store, StoreError};

/// Fewer examples than this in a group say nothing.
const MIN_GROUP: usize = 5;
/// A group must beat (or trail) the overall median by this factor to become a lesson.
const MIN_EFFECT: f64 = 1.5;
/// Views settle after about a day; younger posts would drag every median down.
const SETTLED_HOURS: i64 = 24;

struct Outcome {
    views: f64,
    chars: usize,
    has_link: bool,
    media: bool,
    is_reply: bool,
    parent_views: Option<f64>,
}

impl Store {
    /// Rewrites the statistics lessons from current data. Lessons whose numbers change are
    /// replaced; the user sees new ones in the stream. Returns how many are active.
    pub async fn refresh_stat_lessons(&self, handle: String) -> Result<usize, StoreError> {
        let (lessons, added) = self
            .call(move |conn| {
                let settled = Utc::now() - Duration::hours(SETTLED_HOURS);
                let outcomes = {
                let mut statement = conn.prepare_cached(
                    "SELECT m.views, p.text, p.has_link, p.media_type, p.is_reply,
                            (SELECT views FROM metric_snapshots WHERE post_id = p.reply_to_id
                             ORDER BY captured_at DESC LIMIT 1)
                     FROM posts p
                     JOIN metric_snapshots m ON m.rowid = (
                         SELECT rowid FROM metric_snapshots WHERE post_id = p.id
                         ORDER BY captured_at DESC LIMIT 1)
                     WHERE p.handle = ?1 AND p.is_repost = 0 AND m.views IS NOT NULL
                       AND p.created_at < ?2",
                )?;
                statement
                    .query_map(params![handle, settled], |row| {
                        let text: String = row.get(1)?;
                        let media: Option<String> = row.get(3)?;
                        Ok(Outcome {
                            views: row.get(0)?,
                            chars: text.chars().count(),
                            has_link: row.get(2)?,
                            media: media.is_some_and(|kind| kind != "none"),
                            is_reply: row.get(4)?,
                            parent_views: row.get(5)?,
                        })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?
                };
                let lessons = lessons(&outcomes);

                let tx = conn.transaction()?;
                let now = Utc::now();
                tx.execute(
                    "UPDATE rules SET status = 'retired', updated_at = ?1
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

    let groups: [Group<'_>; 5] = [
        ("posts under 80 characters", &posts, |outcome| {
            outcome.chars < 80
        }),
        ("posts over 180 characters", &posts, |outcome| {
            outcome.chars > 180
        }),
        ("posts with a link", &posts, |outcome| outcome.has_link),
        ("posts with media", &posts, |outcome| outcome.media),
        ("replies under posts with 10K+ views", &replies, |outcome| {
            outcome.parent_views.is_some_and(|views| views >= 10_000.0)
        }),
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
    lessons
}

fn median(values: impl Iterator<Item = f64>) -> Option<f64> {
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

    fn reply(views: f64, parent_views: f64) -> Outcome {
        Outcome {
            views,
            chars: 60,
            has_link: false,
            media: false,
            is_reply: true,
            parent_views: Some(parent_views),
        }
    }

    #[test]
    fn a_clear_difference_with_enough_examples_becomes_a_lesson() {
        let mut outcomes: Vec<Outcome> = (0..6).map(|_| reply(900.0, 20_000.0)).collect();
        outcomes.extend((0..10).map(|_| reply(30.0, 200.0)));
        assert_eq!(
            lessons(&outcomes),
            ["replies under posts with 10K+ views: median 900 views (n=6) vs 30 overall"]
        );
        // Four examples are not enough, however big the gap.
        assert_eq!(lessons(&outcomes[2..]), Vec::<String>::new());
    }
}
