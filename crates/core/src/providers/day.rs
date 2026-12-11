//! The provider's day. Gemini's free daily limits reset at midnight US Pacific time, which is
//! 13:30 IST in winter and 12:30 IST in summer.

use chrono::{DateTime, Datelike, NaiveDate, TimeDelta, Utc, Weekday};

/// The nth `weekday` of a month.
fn nth_weekday(year: i32, month: u32, weekday: Weekday, nth: u8) -> Option<NaiveDate> {
    NaiveDate::from_weekday_of_month_opt(year, month, weekday, nth)
}

/// Hours east of UTC in Pacific time at `at`: daylight time runs from the second Sunday of March
/// 02:00 to the first Sunday of November 02:00.
fn offset_hours(at: DateTime<Utc>) -> i64 {
    let year = at.year();
    let starts = nth_weekday(year, 3, Weekday::Sun, 2)
        .and_then(|date| date.and_hms_opt(10, 0, 0))
        .map(|time| time.and_utc());
    let ends = nth_weekday(year, 11, Weekday::Sun, 1)
        .and_then(|date| date.and_hms_opt(9, 0, 0))
        .map(|time| time.and_utc());
    match starts.zip(ends) {
        Some((starts, ends)) if at >= starts && at < ends => -7,
        _ => -8,
    }
}

/// The last midnight in Pacific time at or before `now`.
#[must_use]
pub fn day_start(now: DateTime<Utc>) -> DateTime<Utc> {
    let local = now + TimeDelta::hours(offset_hours(now));
    let midnight = local
        .date_naive()
        .and_time(chrono::NaiveTime::MIN)
        .and_utc();
    // The clocks change at 02:00, so midnight of that day is on the old offset.
    let guess = midnight - TimeDelta::hours(offset_hours(now));
    midnight - TimeDelta::hours(offset_hours(guess))
}

/// The next midnight in Pacific time, when the daily limits reset.
#[must_use]
pub fn next_reset(now: DateTime<Utc>) -> DateTime<Utc> {
    // A day is 23 to 25 hours, so 25 hours after its start is always inside the next day.
    day_start(day_start(now) + TimeDelta::hours(25))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    #[test]
    fn winter_midnight_is_13_30_ist() {
        let now = at("2026-12-12T20:00:00Z");
        assert_eq!(day_start(now), at("2026-12-12T08:00:00Z"));
        assert_eq!(next_reset(now), at("2026-12-13T08:00:00Z"));
        // Just before the reset it is still the old day.
        assert_eq!(
            day_start(at("2026-12-13T07:59:00Z")),
            at("2026-12-12T08:00:00Z")
        );
    }

    #[test]
    fn summer_midnight_is_one_hour_earlier() {
        let now = at("2026-07-01T12:00:00Z");
        assert_eq!(day_start(now), at("2026-07-01T07:00:00Z"));
        assert_eq!(next_reset(now), at("2026-07-02T07:00:00Z"));
    }

    #[test]
    fn the_days_the_clocks_change_are_23_and_25_hours_long() {
        // Spring forward on 2026-03-08: midnight is still PST, the next midnight is PDT.
        let spring = at("2026-03-08T20:00:00Z");
        assert_eq!(day_start(spring), at("2026-03-08T08:00:00Z"));
        assert_eq!(next_reset(spring), at("2026-03-09T07:00:00Z"));
        // Fall back on 2026-11-01.
        let fall = at("2026-11-01T20:00:00Z");
        assert_eq!(day_start(fall), at("2026-11-01T07:00:00Z"));
        assert_eq!(next_reset(fall), at("2026-11-02T08:00:00Z"));
    }
}
