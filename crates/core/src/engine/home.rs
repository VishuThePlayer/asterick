//! The feed reader: his home timeline, read every few minutes through Comma's read-only
//! `x_read_timeline`, so the format library sees what is working for accounts like his.
//!
//! It is the first reader to give way. It waits while a watched account is due for the reply loop
//! or his profile is being read, and when the day's reads run tight. On a wall, a 429 or "rate
//! limit" it backs off with growing gaps (10, 20, 40, 80 minutes) and reads shallower, and after a
//! quiet hour it goes back to its normal pace. A feed wall never stops the reply loop.

use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};

use crate::bridge::{BridgeClient, BridgeError, SCHEDULED_READS_PER_DAY, XRead};
use crate::store::{ReadPurpose, Store, StoreError};

pub const HOME_URL: &str = "https://x.com/home";
const STATE_KEY: &str = "home_feed_state";
const BASE_GAP_MINUTES: i64 = 10;
const MAX_LEVEL: u32 = 3;
/// Scheduled reads past this share of the day's allowance leave the rest to the other readers.
const TIGHT_SHARE: u32 = 4;
const QUIET: TimeDelta = TimeDelta::hours(1);
/// Scrolls in a pass at the normal pace: varied, for coverage.
const DEPTHS: [u8; 5] = [8, 12, 16, 20, 24];

/// Where the feed reader stands, kept in `settings` between passes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FeedState {
    /// 0 is the normal pace; each level doubles the gap.
    pub level: u32,
    pub last_read: Option<DateTime<Utc>>,
    /// Walls and rate limits of the last 24 hours, oldest first.
    pub walls: Vec<DateTime<Utc>>,
    pub last_posts: usize,
    pub passes: u32,
}

impl FeedState {
    #[must_use]
    pub fn gap(&self) -> TimeDelta {
        TimeDelta::minutes(BASE_GAP_MINUTES << self.level.min(MAX_LEVEL))
    }

    /// Scrolls for the next pass: varied at the normal pace, shallower while backing off.
    #[must_use]
    pub fn depth(&self) -> u8 {
        let index = usize::try_from(self.passes).unwrap_or(0) % DEPTHS.len();
        (DEPTHS[index] >> self.level.min(MAX_LEVEL)).max(2)
    }

    /// The state after a pass that ended at `now`, walled or not.
    #[must_use]
    pub fn after(mut self, now: DateTime<Utc>, walled: bool, posts: usize) -> Self {
        self.walls.retain(|at| now - *at < TimeDelta::hours(24));
        if walled {
            self.walls.push(now);
            self.level = (self.level + 1).min(MAX_LEVEL);
        } else if self.walls.last().is_none_or(|last| now - *last >= QUIET) {
            self.level = 0;
        }
        self.last_read = Some(now);
        self.last_posts = posts;
        self.passes = self.passes.wrapping_add(1);
        self
    }

    /// Whether a pass is due at `now`.
    #[must_use]
    pub fn due(&self, now: DateTime<Utc>) -> bool {
        self.last_read.is_none_or(|last| now - last >= self.gap())
    }

    /// For the Automation page's reading chip: "Feed: every 10 min" or "Feed: slowed to 40 min
    /// after a wall at 14:05".
    #[must_use]
    pub fn describe(&self, offset_minutes: i32) -> String {
        let gap = self.gap().num_minutes();
        match self.walls.last() {
            Some(at) if self.level > 0 => {
                let local = *at + TimeDelta::minutes(i64::from(offset_minutes));
                format!(
                    "Feed: slowed to {gap} min after a wall at {}",
                    local.format("%H:%M")
                )
            }
            _ => format!("Feed: every {gap} min, {} posts last pass", self.last_posts),
        }
    }
}

/// What one tick did.
#[derive(Debug, PartialEq, Eq)]
pub enum Pass {
    Read {
        posts: usize,
        new: usize,
    },
    Walled,
    /// Not now, and why.
    Waiting(&'static str),
    Failed(String),
}

pub async fn state(store: &Store) -> Result<FeedState, StoreError> {
    Ok(store
        .setting(STATE_KEY)
        .await?
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default())
}

async fn save(store: &Store, state: &FeedState) -> Result<(), StoreError> {
    store
        .set_setting(STATE_KEY, serde_json::to_string(state)?)
        .await
}

fn rate_limited(error: &BridgeError) -> bool {
    let text = error.to_string().to_lowercase();
    error.is_wall() || text.contains("429") || text.contains("rate limit")
}

/// One tick: reads the home timeline when it is due and nothing ahead of it wants X.
pub async fn tick(
    bridge: &BridgeClient,
    store: &Store,
    profile_busy: bool,
    now: DateTime<Utc>,
) -> Result<Pass, StoreError> {
    let current = state(store).await?;
    if !current.due(now) {
        return Ok(Pass::Waiting("not due"));
    }
    if store.due_author(now).await?.is_some() {
        return Ok(Pass::Waiting("a watched account is due for the reply loop"));
    }
    if profile_busy {
        return Ok(Pass::Waiting("his profile is being read"));
    }
    let meter = store.x_read_meter().await?;
    if meter.scheduled >= SCHEDULED_READS_PER_DAY / TIGHT_SHARE * 3 {
        return Ok(Pass::Waiting(
            "reads are tight today; the other readers go first",
        ));
    }
    // Walls on the reply loop this hour count as a reason to go slower too.
    let mut current = current;
    let reply_walls = store.reply_walls().await?;
    if reply_walls.iter().any(|at| now - *at < QUIET) && current.level == 0 {
        current.level = 1;
    }
    let read = bridge
        .read_timeline(
            XRead::scheduled(ReadPurpose::Home),
            HOME_URL,
            current.depth(),
            false,
        )
        .await;
    match read {
        Ok(timeline) if timeline.stopped_by_wall => {
            let posts = timeline.posts.len();
            store.record_timeline(timeline).await?;
            save(store, &current.after(now, true, posts)).await?;
            Ok(Pass::Walled)
        }
        Ok(timeline) => {
            let posts = timeline.posts.len();
            let new = store.record_timeline(timeline).await?.len();
            save(store, &current.after(now, false, posts)).await?;
            Ok(Pass::Read { posts, new })
        }
        Err(error) if rate_limited(&error) => {
            save(store, &current.after(now, true, 0)).await?;
            Ok(Pass::Walled)
        }
        Err(error) => {
            // A busy extension or a closed bridge says nothing about X: try at the next gap.
            save(store, &current.after(now, false, 0)).await?;
            Ok(Pass::Failed(error.to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minutes: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000, 0).unwrap() + TimeDelta::minutes(minutes)
    }

    #[test]
    fn walls_double_the_gap_up_to_80_minutes_and_a_quiet_hour_resets_it() {
        let mut state = FeedState::default();
        assert_eq!(state.gap(), TimeDelta::minutes(10));
        for (minute, gap) in [(0, 20), (20, 40), (60, 80), (140, 80)] {
            state = state.after(at(minute), true, 0);
            assert_eq!(state.gap(), TimeDelta::minutes(gap));
        }
        assert!(
            state
                .describe(330)
                .starts_with("Feed: slowed to 80 min after a wall at ")
        );
        // A clean pass within the hour keeps the slow pace; after a quiet hour it is back to 10.
        state = state.after(at(170), false, 40);
        assert_eq!(state.gap(), TimeDelta::minutes(80));
        state = state.after(at(220), false, 40);
        assert_eq!(state.gap(), TimeDelta::minutes(10));
        assert_eq!(
            state.describe(330),
            "Feed: every 10 min, 40 posts last pass"
        );
    }

    #[test]
    fn passes_vary_in_depth_and_go_shallower_while_backing_off() {
        let mut state = FeedState::default();
        let depths: Vec<u8> = (0..5)
            .map(|minute| {
                let depth = state.depth();
                state = state.clone().after(at(minute * 10), false, 0);
                depth
            })
            .collect();
        assert_eq!(depths, DEPTHS);
        state.level = 2;
        assert!(state.depth() <= DEPTHS.iter().max().copied().unwrap_or(0) / 4);
        assert!(state.due(at(1000)));
    }
}
