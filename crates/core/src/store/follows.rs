//! Follows gained around a post or reply, from the follower counts already stored with each read
//! of his profile (`metric_snapshots.followers_at`): the count just before the post against the
//! first read two to eight hours after it. A read comes every few hours, so this is a rough
//! measure, not a count of who followed because of it, and it is `None` when no read falls in
//! the window. Profile visits are not here: X shows them only from 50 followers.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, params};

use super::OwnHandle;

/// The earliest a "2 h after" read may be, and the latest.
const AFTER_MIN: TimeDelta = TimeDelta::hours(2);
const AFTER_MAX: TimeDelta = TimeDelta::hours(8);
/// A "before" read older than this says little about the count at the time.
const BEFORE_MAX: TimeDelta = TimeDelta::hours(12);

/// One read of his follower count.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reading {
    pub at: DateTime<Utc>,
    pub followers: i64,
}

/// The follower readings of `handle`, oldest first, one per read.
pub(super) fn readings(conn: &Connection, handle: &OwnHandle) -> rusqlite::Result<Vec<Reading>> {
    let mut statement = conn.prepare_cached(
        "SELECT m.captured_at, MAX(m.followers_at) FROM metric_snapshots m
         JOIN posts p ON p.id = m.post_id
         WHERE p.handle = ?1 COLLATE NOCASE AND m.followers_at IS NOT NULL
         GROUP BY m.captured_at ORDER BY m.captured_at",
    )?;
    statement
        .query_map(params![handle.as_str()], |row| {
            Ok(Reading {
                at: row.get(0)?,
                followers: row.get(1)?,
            })
        })?
        .collect()
}

/// Followers gained between the read before `posted` and the first read 2 to 8 hours after it.
#[must_use]
pub fn gained(readings: &[Reading], posted: DateTime<Utc>) -> Option<i64> {
    let before = readings
        .iter()
        .rev()
        .find(|reading| reading.at <= posted && posted - reading.at <= BEFORE_MAX)?;
    let after = readings
        .iter()
        .find(|reading| reading.at >= posted + AFTER_MIN && reading.at <= posted + AFTER_MAX)?;
    Some(after.followers - before.followers)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(hours: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000, 0).unwrap() + TimeDelta::hours(hours)
    }

    #[test]
    fn follows_are_measured_only_with_a_read_before_and_one_two_to_eight_hours_after() {
        let readings = [
            Reading {
                at: at(0),
                followers: 36,
            },
            Reading {
                at: at(6),
                followers: 39,
            },
        ];
        assert_eq!(gained(&readings, at(1)), Some(3));
        // The next read is under 2 h after, and the one after it is missing.
        assert_eq!(gained(&readings, at(5)), None);
        // No read before it.
        assert_eq!(gained(&readings, at(-1)), None);
        // The read before is too old to say.
        assert_eq!(gained(&readings, at(20)), None);
    }
}
