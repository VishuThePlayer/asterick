//! His best hours and days to post, learned from what his own posts earned. Until there is enough
//! of it, Tuesday to Thursday mornings in his clock.

use std::collections::BTreeMap;

use chrono::{DateTime, Datelike, NaiveTime, TimeDelta, TimeZone, Timelike, Utc};
use serde::Serialize;

/// Posts in an hour or a day before it counts.
const MIN_PER_BUCKET: usize = 3;
/// Posts with known views before anything is learned.
const MIN_POSTS: usize = 12;
const BEST_HOURS: usize = 4;
const BEST_DAYS: usize = 3;
/// Mornings: 09:00 to 12:59.
const FALLBACK_HOURS: [u32; 4] = [9, 10, 11, 12];
/// Tuesday, Wednesday and Thursday (0 is Monday).
const FALLBACK_DAYS: [u32; 3] = [1, 2, 3];
const DAY_NAMES: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/// When posts go out.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Timing {
    /// Hours of his day (0 to 23) when posts go out, best first.
    pub hours: Vec<u32>,
    /// Days of the week (0 is Monday) that get the full day's posts, best first. The rest get one.
    pub days: Vec<u32>,
    /// Whether the hours and the days come from his numbers rather than the fallback.
    pub hours_learned: bool,
    pub days_learned: bool,
    /// In words, for the Automation page.
    pub detail: String,
}

impl Timing {
    /// Every hour and every day: what the autopilot did before it learned.
    #[must_use]
    pub fn any() -> Self {
        Self {
            hours: (0..24).collect(),
            days: (0..7).collect(),
            hours_learned: false,
            days_learned: false,
            detail: "any hour".to_owned(),
        }
    }

    #[must_use]
    pub fn allows_hour(&self, hour: u32) -> bool {
        self.hours.is_empty() || self.hours.contains(&hour)
    }

    #[must_use]
    pub fn is_best_day(&self, day: u32) -> bool {
        self.days.is_empty() || self.days.contains(&day)
    }

    /// The first good moment at or after `from`: a best day at a best hour, on the hour.
    #[must_use]
    pub fn next_good(&self, from: DateTime<Utc>, offset_minutes: i32) -> DateTime<Utc> {
        let zone = TimeDelta::minutes(i64::from(offset_minutes));
        let mut hours = self.hours.clone();
        hours.sort_unstable();
        for day in 0..14 {
            let date = (from + zone).date_naive() + TimeDelta::days(day);
            if !self.is_best_day(date.weekday().num_days_from_monday()) {
                continue;
            }
            for &hour in &hours {
                let Some(time) = NaiveTime::from_hms_opt(hour, 0, 0) else {
                    continue;
                };
                let at = Utc.from_utc_datetime(&date.and_time(time)) - zone;
                if at >= from {
                    return at;
                }
            }
        }
        from
    }
}

#[allow(clippy::cast_precision_loss, reason = "view counts are far below 2^52")]
fn median(mut values: Vec<i64>) -> f64 {
    values.sort_unstable();
    let middle = values.len() / 2;
    if values.len().is_multiple_of(2) {
        (values[middle - 1] + values[middle]) as f64 / 2.0
    } else {
        values[middle] as f64
    }
}

/// The buckets with enough posts, best median first.
fn ranked(buckets: BTreeMap<u32, Vec<i64>>) -> Vec<(u32, f64, usize)> {
    let mut list: Vec<(u32, f64, usize)> = buckets
        .into_iter()
        .filter(|(_, views)| views.len() >= MIN_PER_BUCKET)
        .map(|(key, views)| {
            let n = views.len();
            (key, median(views), n)
        })
        .collect();
    list.sort_by(|left, right| right.1.total_cmp(&left.1).then(left.0.cmp(&right.0)));
    list
}

/// Learns the best hours and days from `(posted, views)` pairs of his own posts. Each half falls
/// back on its own when there are too few posts in enough buckets.
#[must_use]
pub fn learn(posts: &[(DateTime<Utc>, i64)], offset_minutes: i32) -> Timing {
    let zone = TimeDelta::minutes(i64::from(offset_minutes));
    let mut by_hour: BTreeMap<u32, Vec<i64>> = BTreeMap::new();
    let mut by_day: BTreeMap<u32, Vec<i64>> = BTreeMap::new();
    for (at, views) in posts {
        let local = *at + zone;
        by_hour.entry(local.hour()).or_default().push(*views);
        by_day
            .entry(local.weekday().num_days_from_monday())
            .or_default()
            .push(*views);
    }
    let enough = posts.len() >= MIN_POSTS;
    let hours = ranked(by_hour);
    let days = ranked(by_day);
    let hours_learned = enough && hours.len() >= 2;
    let days_learned = enough && days.len() >= BEST_DAYS;
    let best_hours: Vec<u32> = if hours_learned {
        hours.iter().take(BEST_HOURS).map(|(hour, ..)| *hour).collect()
    } else {
        FALLBACK_HOURS.to_vec()
    };
    let best_days: Vec<u32> = if days_learned {
        days.iter().take(BEST_DAYS).map(|(day, ..)| *day).collect()
    } else {
        FALLBACK_DAYS.to_vec()
    };
    let hours_text = if hours_learned {
        let shown: Vec<String> = hours
            .iter()
            .take(BEST_HOURS)
            .map(|(hour, views, n)| format!("{hour:02}:00 (median {views:.0}, n={n})"))
            .collect();
        format!("hours from {} of your posts: {}", posts.len(), shown.join(", "))
    } else {
        format!(
            "mornings 09:00 to 12:59 until {MIN_POSTS} posts fill at least two hours ({} so far)",
            posts.len()
        )
    };
    let days_text = if days_learned {
        let shown: Vec<&str> = best_days
            .iter()
            .filter_map(|day| DAY_NAMES.get(*day as usize).copied())
            .collect();
        format!("best days {}", shown.join(", "))
    } else {
        "Tue to Thu until three days have 3 posts each".to_owned()
    };
    Timing {
        hours: best_hours,
        days: best_days,
        hours_learned,
        days_learned,
        detail: format!("{hours_text}; {days_text}; other days get one post"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A post at an IST hour on a December 2026 day (14th is a Monday).
    fn at(day: u32, hour: u32) -> DateTime<Utc> {
        chrono::FixedOffset::east_opt(330 * 60)
            .unwrap()
            .with_ymd_and_hms(2026, 12, day, hour, 5, 0)
            .unwrap()
            .to_utc()
    }

    #[test]
    fn too_few_posts_fall_back_on_tuesday_to_thursday_mornings() {
        let timing = learn(&[(at(14, 20), 500), (at(15, 20), 400)], 330);
        assert_eq!(timing.hours, FALLBACK_HOURS);
        assert_eq!(timing.days, FALLBACK_DAYS);
        assert!(!timing.hours_learned && !timing.days_learned);
        assert!(timing.allows_hour(10) && !timing.allows_hour(20));
    }

    #[test]
    fn the_hours_and_days_that_earned_most_are_learned() {
        let mut posts = Vec::new();
        // Evenings at 20:00 do best, 08:00 worst, on Friday to Sunday.
        for (day, views) in [(18, 300), (19, 280), (20, 260), (25, 310), (26, 290), (27, 270)] {
            posts.push((at(day, 20), views));
        }
        for (day, views) in [(18, 10), (19, 12), (20, 9), (25, 8)] {
            posts.push((at(day, 8), views));
        }
        for (day, views) in [(14, 60), (15, 50), (16, 55), (21, 40)] {
            posts.push((at(day, 14), views));
        }
        let timing = learn(&posts, 330);
        assert!(timing.hours_learned);
        assert_eq!(timing.hours, [20, 14, 8]);
        assert!(timing.days_learned);
        assert_eq!(timing.days, [5, 6, 4], "Saturday, Sunday, Friday");
        assert!(timing.detail.contains("20:00 (median 285, n=6)"));
    }

    #[test]
    fn the_next_good_moment_is_a_best_day_at_a_best_hour() {
        let timing = learn(&[], 330);
        // Monday 14th at 15:00 IST: the next is Tuesday 15th at 09:00 IST.
        assert_eq!(timing.next_good(at(14, 15), 330), at(15, 9) - TimeDelta::minutes(5));
        assert!(Timing::any().allows_hour(3));
    }
}
