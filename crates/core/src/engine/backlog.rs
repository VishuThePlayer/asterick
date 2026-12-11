//! The build-in-public backlog: true, sourced episodes about building Asterick, drafted a few a
//! day in order, oldest first. An episode's facts are the only material its drafts may use.

use std::path::Path;

use chrono::{DateTime, Duration, FixedOffset, NaiveTime, TimeDelta, TimeZone, Utc};
use serde::{Deserialize, Serialize};

use super::authors::Schedule;
use crate::store::EpisodeProgress;

/// Tries at one episode before the schedule moves on to the next.
const MAX_ATTEMPTS: i64 = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Episode {
    pub seq: i64,
    pub title: String,
    pub facts: Vec<String>,
    #[serde(default)]
    pub angle: String,
    #[serde(default)]
    pub media_hint: String,
}

#[derive(Debug, thiserror::Error)]
pub enum BacklogError {
    #[error("cannot read the backlog {0}: {1}")]
    Read(String, std::io::Error),
    #[error("the backlog is not valid: {0}")]
    Parse(#[from] serde_json::Error),
}

#[derive(Deserialize)]
struct File {
    episodes: Vec<Episode>,
}

/// The episodes in the file, in `seq` order.
pub fn load(path: &Path) -> Result<Vec<Episode>, BacklogError> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| BacklogError::Read(path.display().to_string(), error))?;
    let mut episodes = serde_json::from_str::<File>(&text)?.episodes;
    episodes.sort_by_key(|episode| episode.seq);
    Ok(episodes)
}

/// The first episode that is not drafted, not posted and not given up on.
#[must_use]
pub fn next<'a>(episodes: &'a [Episode], progress: &[EpisodeProgress]) -> Option<&'a Episode> {
    episodes.iter().find(|episode| {
        progress
            .iter()
            .find(|row| row.seq == episode.seq)
            .is_none_or(|row| !row.posted && row.drafts == 0 && row.attempts < MAX_ATTEMPTS)
    })
}

/// How many drafts start a day and when: spread over the window, never closer than the gap.
#[derive(Debug, Clone, Copy)]
pub struct Plan {
    per_day: usize,
    window: Schedule,
}

impl Plan {
    /// `min_gap` is raised to an even spread of `per_day` slots over the window.
    #[must_use]
    pub fn new(
        per_day: usize,
        min_gap: TimeDelta,
        opens: NaiveTime,
        closes: NaiveTime,
        zone: FixedOffset,
    ) -> Self {
        let spread = (closes - opens) / i32::try_from(per_day.max(1)).unwrap_or(1);
        Self {
            per_day,
            window: Schedule {
                cadence: min_gap.max(spread),
                opens,
                closes,
                zone,
            },
        }
    }

    /// The start of the plan's day (local midnight) that `now` falls in.
    #[must_use]
    pub fn day_start(&self, now: DateTime<Utc>) -> DateTime<Utc> {
        let midnight = now
            .with_timezone(&self.window.zone)
            .date_naive()
            .and_time(NaiveTime::MIN);
        self.window
            .zone
            .from_local_datetime(&midnight)
            .single()
            .map_or(now - Duration::hours(24), |at| at.to_utc())
    }

    /// Whether a draft starts now, given when today's drafts started.
    #[must_use]
    pub fn due(&self, now: DateTime<Utc>, started_today: &[DateTime<Utc>]) -> bool {
        self.window.is_open(now)
            && started_today.len() < self.per_day
            && started_today
                .last()
                .is_none_or(|last| now - *last >= self.window.cadence)
    }

    #[must_use]
    pub fn per_day(&self) -> usize {
        self.per_day
    }

    #[must_use]
    pub fn gap(&self) -> TimeDelta {
        self.window.cadence
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> Plan {
        Plan::new(
            3,
            TimeDelta::hours(3),
            NaiveTime::from_hms_opt(10, 0, 0).unwrap(),
            NaiveTime::from_hms_opt(22, 0, 0).unwrap(),
            FixedOffset::east_opt(330 * 60).unwrap(),
        )
    }

    /// An IST wall-clock time on 11 Dec 2026.
    fn ist(hour: u32, minute: u32) -> DateTime<Utc> {
        FixedOffset::east_opt(330 * 60)
            .unwrap()
            .with_ymd_and_hms(2026, 12, 11, hour, minute, 0)
            .unwrap()
            .to_utc()
    }

    #[test]
    fn three_a_day_are_spread_over_the_window() {
        let plan = plan();
        assert_eq!(plan.gap(), TimeDelta::hours(4));
        assert!(!plan.due(ist(9, 59), &[]));
        assert!(plan.due(ist(10, 0), &[]));
        let first = [ist(10, 0)];
        assert!(!plan.due(ist(13, 59), &first));
        assert!(plan.due(ist(14, 0), &first));
        let two = [ist(10, 0), ist(14, 0)];
        assert!(plan.due(ist(18, 0), &two));
        let three = [ist(10, 0), ist(14, 0), ist(18, 0)];
        assert!(!plan.due(ist(21, 0), &three));
        assert!(!plan.due(ist(22, 0), &two));
        assert_eq!(plan.day_start(ist(21, 0)), ist(0, 0));
    }

    fn episode(seq: i64) -> Episode {
        Episode {
            seq,
            title: format!("Episode {seq}"),
            facts: vec!["A fact.".into()],
            angle: String::new(),
            media_hint: String::new(),
        }
    }

    fn progress(seq: i64, posted: bool, drafts: i64, attempts: i64) -> EpisodeProgress {
        EpisodeProgress {
            seq,
            story_id: Some(seq),
            posted,
            drafts,
            attempts,
        }
    }

    #[test]
    fn the_next_episode_skips_posted_drafted_and_given_up_ones() {
        let episodes: Vec<_> = (1..=5).map(episode).collect();
        let rows = [
            progress(1, true, 0, 0),
            progress(2, false, 2, 1),
            progress(3, false, 0, 3),
            progress(4, false, 0, 1),
        ];
        assert_eq!(next(&episodes, &rows).map(|e| e.seq), Some(4));
        assert_eq!(next(&episodes, &[]).map(|e| e.seq), Some(1));
        let all: Vec<_> = (1..=5).map(|seq| progress(seq, false, 1, 1)).collect();
        assert!(next(&episodes, &all).is_none());
    }

    #[test]
    fn the_shipped_backlog_parses() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../content/build-in-public/backlog.json");
        let episodes = load(&path).unwrap();
        assert_eq!(episodes.len(), 20);
        assert!(episodes.iter().all(|e| !e.facts.is_empty()));
    }
}
