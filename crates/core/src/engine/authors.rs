//! The reply loop's reading: which account is read next, when the loop must stay quiet, and what
//! a read leads to. Nothing here replies or posts.

use chrono::{DateTime, FixedOffset, NaiveTime, TimeDelta, Utc};
use serde::Serialize;

use crate::bridge::{BridgeClient, BridgeError, READS_PER_DAY, SCHEDULED_READS_PER_DAY, XRead};
use crate::store::{AuthorRead, OwnHandle, ReadPurpose, Store, StoreError};

/// The first accounts, in the order they are tried for a free slot. The first two are known to
/// post what the user replies to; the rest are checked on their first read. The two the user has
/// already replied to are ranked by how those replies did.
const SEEDS: [(&str, bool); 16] = [
    ("xenovacom", true),
    ("Prince_Canuma", true),
    ("xQc_dailyy", false),
    ("WatcherGuru", false),
    ("cocktailpeanut", false),
    ("jmorganca", false),
    ("alexocheema", false),
    ("Saboo_Shubham_", false),
    ("sahill_og", false),
    ("TheZachMueller", false),
    ("ivanfioravanti", false),
    ("TheAhmadOsman", false),
    ("_avichawla", false),
    ("awnihannun", false),
    ("theankurtyagi", false),
    ("tom_doerr", false),
];

/// Scheduled reads the reply loop may use in a day, out of the scheduled ceiling.
const REPLY_READS_PER_DAY: i64 = 1_000;
const SLOWER_BY: TimeDelta = TimeDelta::minutes(15);
/// A failed read is tried again after this, not on the next tick.
const RETRY_AFTER: TimeDelta = TimeDelta::minutes(10);
/// A read that failed because the bridge was briefly down (an extension reload, a job engine
/// restart) is tried again soon.
const TEMPORARY_RETRY: TimeDelta = TimeDelta::minutes(3);
const WALL_PAUSE: TimeDelta = TimeDelta::hours(6);
const OFF_KEY: &str = "reply_loop_off";

/// Lists the first accounts to watch the first time Asterick runs.
pub async fn seed(store: &Store, own: &OwnHandle) -> Result<bool, StoreError> {
    store.seed_authors(SEEDS.to_vec(), own.clone()).await
}

/// When the loop reads and how often.
#[derive(Debug, Clone, Copy)]
pub struct Schedule {
    /// Between reads of one account.
    pub cadence: TimeDelta,
    pub opens: NaiveTime,
    pub closes: NaiveTime,
    pub zone: FixedOffset,
}

impl Schedule {
    #[must_use]
    pub fn is_open(&self, now: DateTime<Utc>) -> bool {
        let local = now.with_timezone(&self.zone).time();
        self.opens <= local && local < self.closes
    }

    /// The gap between reads of one account: the configured one, stretched until `accounts` of
    /// them fit in what the scheduled read limit leaves the loop.
    #[must_use]
    pub fn cadence_for(&self, accounts: usize) -> TimeDelta {
        let window = self.closes - self.opens;
        let accounts = i64::try_from(accounts).unwrap_or(i64::MAX);
        let mut cadence = self.cadence;
        while accounts.saturating_mul(window.num_minutes() / cadence.num_minutes() + 1)
            > REPLY_READS_PER_DAY
        {
            cadence += SLOWER_BY;
        }
        cadence
    }
}

/// An account that posts this often an hour is read three times as often as the base cadence,
/// down to [`FASTEST`]: a post is only worth answering for its first 30 minutes, so a busy
/// account must be read well inside that.
const BUSY_PER_HOUR: f64 = 1.0;
const ACTIVE_PER_HOUR: f64 = 0.4;
/// Below these it is read half and a third as often.
const SLOW_PER_HOUR: f64 = 0.15;
const QUIET_PER_HOUR: f64 = 0.05;
/// Comma spaces X reads about 30 s apart, so no account is read faster than this.
const FASTEST: TimeDelta = TimeDelta::minutes(10);
/// Once this share (three fifths) of the day's scheduled reads is gone, no account is read faster
/// than [`CALM`], so his profile, the feed and the news still get their reads.
const CALM_AFTER: u32 = SCHEDULED_READS_PER_DAY / 5 * 3;
const CALM: TimeDelta = TimeDelta::minutes(20);
const SLOWEST: TimeDelta = TimeDelta::hours(6);

/// The gap before an account is read again: shorter for one that posts often, longer for a quiet
/// one, around `base` (the schedule's cadence after any stretching to the budget). An account
/// nothing is known about yet gets `base`.
#[must_use]
pub fn cadence_for_rate(base: TimeDelta, per_hour: Option<f64>) -> TimeDelta {
    let factor = match per_hour {
        Some(rate) if rate >= BUSY_PER_HOUR => 1.0 / 3.0,
        Some(rate) if rate >= ACTIVE_PER_HOUR => 2.0 / 3.0,
        Some(rate) if rate < QUIET_PER_HOUR => 3.0,
        Some(rate) if rate < SLOW_PER_HOUR => 2.0,
        Some(_) | None => 1.0,
    };
    #[allow(clippy::cast_precision_loss, reason = "minutes in a day")]
    let minutes = (base.num_minutes() as f64 * factor).round();
    #[allow(clippy::cast_possible_truncation, reason = "a few hundred minutes")]
    TimeDelta::minutes(minutes as i64).clamp(FASTEST, SLOWEST)
}

/// Whether the reply loop may read, after X's walls.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "state", content = "until", rename_all = "snake_case")]
pub enum Pause {
    Running,
    /// Quiet until this time.
    Until(DateTime<Utc>),
    /// A second wall within a day: quiet until the user presses Resume.
    UntilResumed,
}

/// `walls` are the reply loop's walls in the last 24 hours since the last Resume, oldest first.
#[must_use]
pub fn pause(walls: &[DateTime<Utc>], now: DateTime<Utc>) -> Pause {
    match walls {
        [] => Pause::Running,
        [only] if now >= *only + WALL_PAUSE => Pause::Running,
        [only] => Pause::Until(*only + WALL_PAUSE),
        _ => Pause::UntilResumed,
    }
}

pub async fn pause_now(store: &Store) -> Result<Pause, StoreError> {
    Ok(pause(&store.reply_walls().await?, Utc::now()))
}

pub async fn is_switched_off(store: &Store) -> Result<bool, StoreError> {
    Ok(store
        .setting(OFF_KEY)
        .await?
        .is_some_and(|value| value == "true"))
}

pub async fn switch(store: &Store, on: bool) -> Result<(), StoreError> {
    store.set_setting(OFF_KEY, (!on).to_string()).await
}

#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    /// Nothing was read, and why.
    Idle(Idle),
    Read {
        handle: String,
        found: AuthorRead,
    },
    /// X showed a wall; the loop is now paused.
    Walled(String),
    Failed {
        handle: String,
        reason: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Idle {
    SwitchedOff,
    Paused,
    OutsideWindow,
    OverBudget,
    NothingDue,
}

/// One tick of the loop: reads at most one account, the one whose turn it is. A read costs one
/// of the day's reads, so the loop stops short of both limits and leaves the rest to the user.
pub async fn read_next(
    bridge: &BridgeClient,
    store: &Store,
    own: &OwnHandle,
    schedule: &Schedule,
    now: DateTime<Utc>,
) -> Result<Step, StoreError> {
    if is_switched_off(store).await? {
        return Ok(Step::Idle(Idle::SwitchedOff));
    }
    if pause(&store.reply_walls().await?, now) != Pause::Running {
        return Ok(Step::Idle(Idle::Paused));
    }
    if !schedule.is_open(now) {
        return Ok(Step::Idle(Idle::OutsideWindow));
    }
    let meter = store.x_read_meter().await?;
    if meter.scheduled >= SCHEDULED_READS_PER_DAY || meter.total >= READS_PER_DAY {
        return Ok(Step::Idle(Idle::OverBudget));
    }
    // Accounts given up on only because the bridge was down for a while get another go.
    store.revive_temporary_unreadable(own.clone()).await?;
    let Some((handle, active)) = store.due_author(now).await? else {
        return Ok(Step::Idle(Idle::NothingDue));
    };

    let rate = store.author_post_rate(handle.clone(), now).await?;
    let mut cadence = cadence_for_rate(schedule.cadence_for(active), rate);
    if meter.scheduled >= CALM_AFTER {
        cadence = cadence.max(CALM);
    }
    let url = format!("https://x.com/{handle}");
    let read = bridge
        .read_timeline(XRead::scheduled(ReadPurpose::ReplyTier), &url, 0, true)
        .await;
    match read {
        Ok(timeline) if timeline.stopped_by_wall => {
            store
                .author_failed(
                    handle.clone(),
                    "X showed a wall".into(),
                    false,
                    RETRY_AFTER,
                    own.clone(),
                )
                .await?;
            Ok(Step::Walled(handle))
        }
        Ok(timeline) => {
            let found = store
                .record_author_page(handle.clone(), timeline, own.clone(), cadence)
                .await?;
            Ok(Step::Read { handle, found })
        }
        Err(error) => {
            let wall = error.is_wall();
            // A busy extension, a spent budget or a closed bridge say nothing about the account.
            let temporary = error.is_temporary();
            let strike = matches!(error, BridgeError::Tool(_) | BridgeError::Decode(_))
                && !wall
                && !temporary
                && !error.to_string().contains("Too many X reads");
            let reason = error.to_string();
            store
                .author_failed(
                    handle.clone(),
                    reason.clone(),
                    strike,
                    if temporary {
                        TEMPORARY_RETRY
                    } else {
                        RETRY_AFTER
                    },
                    own.clone(),
                )
                .await?;
            Ok(if wall {
                Step::Walled(handle)
            } else {
                Step::Failed { handle, reason }
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;
    use serde_json::json;
    use wiremock::matchers::{body_partial_json, method};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::store::{ReadLog, ReadOutcome};

    fn schedule() -> Schedule {
        Schedule {
            cadence: TimeDelta::minutes(90),
            opens: NaiveTime::from_hms_opt(11, 0, 0).unwrap(),
            closes: NaiveTime::from_hms_opt(21, 0, 0).unwrap(),
            zone: FixedOffset::east_opt(330 * 60).unwrap(),
        }
    }

    /// 15:00 IST.
    fn afternoon() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 11, 9, 30, 0).unwrap()
    }

    #[test]
    fn reads_happen_between_11_and_21_ist_only() {
        let schedule = schedule();
        let at = |hour, minute| Utc.with_ymd_and_hms(2026, 12, 11, hour, minute, 0).unwrap();
        assert!(!schedule.is_open(at(5, 29))); // 10:59 IST
        assert!(schedule.is_open(at(5, 30))); // 11:00
        assert!(schedule.is_open(at(15, 29))); // 20:59
        assert!(!schedule.is_open(at(15, 30))); // 21:00
    }

    #[test]
    fn accounts_keep_their_cadence_until_the_budget_and_past_it_stretch() {
        let schedule = schedule();
        // 7 reads each in a 10 hour window; the budget is 1,000 reads.
        assert_eq!(schedule.cadence_for(5), TimeDelta::minutes(90));
        assert_eq!(schedule.cadence_for(0), TimeDelta::minutes(90));
        assert_eq!(schedule.cadence_for(100), TimeDelta::minutes(90));
        assert!(schedule.cadence_for(200) > TimeDelta::minutes(90));
    }

    #[test]
    fn busy_accounts_are_read_often_and_quiet_ones_rarely() {
        let base = TimeDelta::minutes(90);
        assert_eq!(cadence_for_rate(base, None), base);
        assert_eq!(cadence_for_rate(base, Some(2.0)), TimeDelta::minutes(30));
        assert_eq!(cadence_for_rate(base, Some(0.5)), TimeDelta::minutes(60));
        assert_eq!(cadence_for_rate(base, Some(0.2)), base);
        assert_eq!(cadence_for_rate(base, Some(0.1)), TimeDelta::minutes(180));
        assert_eq!(cadence_for_rate(base, Some(0.0)), TimeDelta::minutes(270));
        // Never faster than every 10 minutes (Comma spaces reads about 30 s apart), never slower
        // than six hours.
        assert_eq!(
            cadence_for_rate(TimeDelta::minutes(30), Some(5.0)),
            TimeDelta::minutes(10)
        );
        // A busy account at the configured 20 minutes is read every 10, inside the 30-minute age.
        assert_eq!(
            cadence_for_rate(TimeDelta::minutes(20), Some(1.5)),
            TimeDelta::minutes(10)
        );
        assert_eq!(
            cadence_for_rate(TimeDelta::hours(5), Some(0.0)),
            TimeDelta::hours(6)
        );
    }

    #[test]
    fn a_wall_pauses_for_six_hours_and_a_second_one_until_resume() {
        let now = afternoon();
        assert_eq!(pause(&[], now), Pause::Running);
        let wall = now - TimeDelta::hours(2);
        assert_eq!(
            pause(&[wall], now),
            Pause::Until(wall + TimeDelta::hours(6))
        );
        assert_eq!(pause(&[now - TimeDelta::hours(7)], now), Pause::Running);
        assert_eq!(
            pause(&[now - TimeDelta::hours(9), now - TimeDelta::hours(1)], now),
            Pause::UntilResumed
        );
    }

    const PROFILE: &str = r#"{"captured_at":"2026-12-11T09:30:00Z","profile_followers":4000,
        "stopped_by_wall":false,"via":"html","posts":[]}"#;

    async fn extension(text: &str, is_error: bool) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({ "text": text, "isError": is_error })),
            )
            .mount(&server)
            .await;
        server
    }

    async fn setup(server: &MockServer) -> (BridgeClient, Store) {
        let store = Store::open_in_memory().unwrap();
        seed(&store, &"me".into()).await.unwrap();
        let bridge =
            BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone());
        (bridge, store)
    }

    async fn tick(bridge: &BridgeClient, store: &Store) -> Step {
        read_next(bridge, store, &"me".into(), &schedule(), afternoon())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_tick_reads_one_account_on_the_tab_free_path_and_records_it() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(body_partial_json(json!({
                "tool": "x_read_timeline",
                "args": {"url": "https://x.com/xenovacom", "fast_only": true}
            })))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"text": PROFILE, "isError": false})),
            )
            .expect(1)
            .mount(&server)
            .await;
        let (bridge, store) = setup(&server).await;

        let Step::Read { handle, found } = tick(&bridge, &store).await else {
            panic!("nothing was read");
        };
        assert_eq!(handle, "xenovacom");
        assert!(!found.out_of_band);
        let meter = store.x_read_meter().await.unwrap();
        assert_eq!((meter.total, meter.scheduled, meter.in_tab), (1, 1, 0));
        // The account's turn is over for 90 minutes.
        let due = store.due_author(afternoon()).await.unwrap();
        assert_eq!(
            due.map(|(handle, _)| handle).as_deref(),
            Some("Prince_Canuma")
        );
    }

    #[tokio::test]
    async fn nothing_is_read_outside_the_window_or_when_switched_off() {
        let server = extension(PROFILE, false).await;
        let (bridge, store) = setup(&server).await;
        let night = Utc.with_ymd_and_hms(2026, 12, 11, 20, 0, 0).unwrap();
        let step = read_next(&bridge, &store, &"me".into(), &schedule(), night)
            .await
            .unwrap();
        assert_eq!(step, Step::Idle(Idle::OutsideWindow));

        switch(&store, false).await.unwrap();
        assert_eq!(tick(&bridge, &store).await, Step::Idle(Idle::SwitchedOff));
        assert_eq!(server.received_requests().await.unwrap().len(), 0);
    }

    #[tokio::test]
    async fn at_70_scheduled_reads_the_loop_makes_none() {
        let server = extension(PROFILE, false).await;
        let (bridge, store) = setup(&server).await;
        for _ in 0..SCHEDULED_READS_PER_DAY {
            store
                .log_x_read(ReadLog {
                    purpose: ReadPurpose::News,
                    by_user: false,
                    url: "https://x.com/a".into(),
                    via: Some("html".into()),
                    posts: 1,
                    outcome: ReadOutcome::Ok,
                })
                .await
                .unwrap();
        }
        assert_eq!(tick(&bridge, &store).await, Step::Idle(Idle::OverBudget));
        assert_eq!(server.received_requests().await.unwrap().len(), 0);
    }

    #[tokio::test]
    async fn a_wall_pauses_the_loop_until_resume_after_a_second_one() {
        let server = extension("X showed a login wall", true).await;
        let (bridge, store) = setup(&server).await;
        assert!(matches!(tick(&bridge, &store).await, Step::Walled(_)));
        // Paused for 6 hours: no further request reaches X.
        assert_eq!(tick(&bridge, &store).await, Step::Idle(Idle::Paused));
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
        assert!(matches!(pause_now(&store).await.unwrap(), Pause::Until(_)));

        // A second wall inside a day, as if the 6 hours had passed.
        store
            .log_x_read(ReadLog {
                purpose: ReadPurpose::ReplyTier,
                by_user: false,
                url: "https://x.com/a".into(),
                via: None,
                posts: 0,
                outcome: ReadOutcome::Wall,
            })
            .await
            .unwrap();
        assert_eq!(pause_now(&store).await.unwrap(), Pause::UntilResumed);
        store.resume_reply_reads().await.unwrap();
        assert_eq!(pause_now(&store).await.unwrap(), Pause::Running);
    }

    #[tokio::test]
    async fn a_news_wall_does_not_pause_the_reply_loop() {
        let server = extension(PROFILE, false).await;
        let (bridge, store) = setup(&server).await;
        store
            .log_x_read(ReadLog {
                purpose: ReadPurpose::News,
                by_user: false,
                url: "https://x.com/AnthropicAI".into(),
                via: None,
                posts: 0,
                outcome: ReadOutcome::Wall,
            })
            .await
            .unwrap();
        assert_eq!(pause_now(&store).await.unwrap(), Pause::Running);
        assert!(matches!(tick(&bridge, &store).await, Step::Read { .. }));
    }
}
