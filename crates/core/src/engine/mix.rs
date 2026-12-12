//! The content mix of his original posts: about half progress and results (ship log, measured),
//! three tenths tips and comparisons, a fifth questions (which give his data first). Each draft
//! counts toward one bucket; the daily picker prefers the one furthest under its share.

pub const PROGRESS: &str = "progress";
pub const TIPS: &str = "tips";
pub const QUESTIONS: &str = "questions";

/// The target shares, in the order they are shown.
pub const TARGET: [(&str, f64); 3] = [(PROGRESS, 0.5), (TIPS, 0.3), (QUESTIONS, 0.2)];

/// The bucket a draft counts toward. `made_key` is the key of the made story it came from (a
/// ship log, the weekly post, a week-plan angle, an encore); `episode` is a build-in-public
/// episode. Anything else is a post about the news or a tip.
#[must_use]
pub fn bucket(format: &str, made_key: Option<&str>, episode: bool) -> &'static str {
    if format == "question" {
        return QUESTIONS;
    }
    if format == "measured" || episode {
        return PROGRESS;
    }
    let Some(key) = made_key else {
        return TIPS;
    };
    if key.starts_with("week:") {
        return match key.rsplit(':').next() {
            Some("tip" | "take") => TIPS,
            Some("question") => QUESTIONS,
            _ => PROGRESS,
        };
    }
    PROGRESS
}

/// How far under its target share each bucket stands, given what went out recently (`counts`
/// per bucket). The larger, the more it is wanted; zero for every bucket before anything went out.
#[must_use]
pub fn wanted(counts: &[(String, i64)], name: &str) -> f64 {
    let total: i64 = counts.iter().map(|(_, count)| *count).sum();
    let share = TARGET
        .iter()
        .find(|(bucket, _)| *bucket == name)
        .map_or(0.0, |(_, share)| *share);
    if total == 0 {
        return share;
    }
    let have = counts
        .iter()
        .find(|(bucket, _)| bucket == name)
        .map_or(0, |(_, count)| *count);
    #[allow(clippy::cast_precision_loss, reason = "a week of posts")]
    let actual = have as f64 / total as f64;
    share - actual
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buckets_follow_the_format_and_where_the_post_came_from() {
        assert_eq!(
            bucket("question", Some("shiplog:2026-12-12"), false),
            QUESTIONS
        );
        assert_eq!(bucket("measured", None, false), PROGRESS);
        assert_eq!(bucket("take", Some("shiplog:2026-12-12"), false), PROGRESS);
        assert_eq!(bucket("take", Some("week:2026-W51:tip"), false), TIPS);
        assert_eq!(
            bucket("take", Some("week:2026-W51:lesson"), false),
            PROGRESS
        );
        assert_eq!(bucket("contrast", None, false), TIPS);
        assert_eq!(bucket("discovery", None, true), PROGRESS);
    }

    #[test]
    fn the_bucket_furthest_under_its_share_is_wanted_most() {
        let counts = vec![(PROGRESS.to_owned(), 6), (TIPS.to_owned(), 1)];
        assert!(wanted(&counts, QUESTIONS) > wanted(&counts, TIPS));
        assert!(wanted(&counts, TIPS) > wanted(&counts, PROGRESS));
        assert!((wanted(&[], PROGRESS) - 0.5).abs() < f64::EPSILON);
    }
}
