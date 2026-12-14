//! The safety layer of the autopilot (`docs/design/x-pipeline-plan-fable-review.md`, a.2): a mode
//! per channel, the limits the user may tighten below the ceilings in `asterick.toml`, and the
//! guards that drop a channel from Auto to Draft by themselves.
//!
//! The toml holds the ceilings. The UI stores values at or below them in the `settings` table;
//! [`effective`] applies them to the toml's settings and never loosens one.

use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};

use super::{Channel, Settings, minutes_of_day};
use crate::store::{Store, StoreError};

/// Reply drafts or post drafts that may wait for him at once; the autopilot stops writing more.
pub const MAX_WAITING: usize = 5;
/// Without him opening X Manager for this long, a channel on Auto falls back to Draft.
pub const UNSEEN_FALLBACK: TimeDelta = TimeDelta::hours(18);
/// The latest replies whose reach is read for the early sign of replies nobody sees.
pub const REACH_WINDOW: usize = 5;
/// This many of them under five views an hour in drop the replies channel to Draft.
pub const REACH_LOW: usize = 3;

/// What a channel does with an item that cleared every check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelMode {
    /// Does nothing.
    Off,
    /// Runs the whole pipeline and stops before the press: the item waits for his Send.
    #[default]
    Draft,
    /// Presses it, inside the limits.
    Auto,
}

impl ChannelMode {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Draft => "draft",
            Self::Auto => "auto",
        }
    }

    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        [Self::Off, Self::Draft, Self::Auto]
            .into_iter()
            .find(|mode| mode.as_str() == value)
    }
}

/// The mode a channel works in now: `Off` when `asterick.toml` disables it or his off switch is
/// on, otherwise the mode he chose (Draft until he chooses). A pause is not part of it.
///
/// # Errors
/// The database failed.
pub async fn mode_of(
    store: &Store,
    settings: &Settings,
    channel: Channel,
) -> Result<ChannelMode, StoreError> {
    let configured = match channel {
        Channel::Posts => settings.posts.enabled,
        Channel::Replies => settings.replies.enabled,
    };
    if !configured || store.autopilot_state(channel).await?.off {
        return Ok(ChannelMode::Off);
    }
    store.autopilot_mode(channel).await
}

/// Limits on replies sent on their own. Every value is one the UI may set; none may be looser than
/// the ceiling in `asterick.toml`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplyLimits {
    pub per_hour: u32,
    pub per_day: u32,
    pub per_author_per_day: u32,
    pub min_gap_minutes: i64,
    pub max_gap_minutes: i64,
    /// Sends only between these two local times ("HH:MM").
    pub send_from: String,
    pub send_until: String,
    /// The kinds that may be sent on their own.
    pub kinds: Vec<String>,
    /// How old the post may be when a reply goes out on its own.
    pub max_age_minutes: i64,
    /// Reach: a post needs this many views, or an author this many followers.
    pub min_views: i64,
    pub min_followers: i64,
    /// His switch for sending any reply that passes every check, listed account or not. `None`
    /// until he sets it, and then `asterick.toml` decides. Unlike the rest it may be looser than
    /// the file: it is his own switch, and every other gate still applies.
    #[serde(default)]
    pub auto_reply_any: Option<bool>,
}

/// Limits on posts sent on their own: his own project posts that clear the bar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PostLimits {
    pub per_day: u32,
    pub gap_minutes: i64,
    /// The editor's mark out of ten a draft needs to go out on its own.
    pub min_score: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Limits {
    pub replies: ReplyLimits,
    pub posts: PostLimits,
}

impl Settings {
    /// The limits these settings hold.
    #[must_use]
    pub fn limits(&self) -> Limits {
        let replies = &self.replies;
        Limits {
            replies: ReplyLimits {
                per_hour: replies.per_hour,
                per_day: replies.per_day,
                per_author_per_day: replies.per_author_per_day,
                min_gap_minutes: replies.min_gap_minutes,
                max_gap_minutes: replies.max_gap_minutes,
                send_from: replies.window_start.clone(),
                send_until: replies.window_end.clone(),
                kinds: replies.auto_kinds.clone(),
                max_age_minutes: replies.max_age_minutes,
                min_views: replies.min_views,
                min_followers: replies.min_followers,
                auto_reply_any: Some(replies.auto_reply_any),
            },
            posts: PostLimits {
                per_day: self.posts.project_per_day,
                gap_minutes: self.posts.project_gap_minutes,
                min_score: self.posts.auto_min_score,
            },
        }
    }

    /// These settings with `limits` in place of their own.
    fn with_limits(&self, limits: &Limits) -> Self {
        let mut settings = self.clone();
        let replies = &mut settings.replies;
        replies.per_hour = limits.replies.per_hour;
        replies.per_day = limits.replies.per_day;
        replies.per_author_per_day = limits.replies.per_author_per_day;
        replies.min_gap_minutes = limits.replies.min_gap_minutes;
        replies.max_gap_minutes = limits.replies.max_gap_minutes;
        replies.window_start.clone_from(&limits.replies.send_from);
        replies.window_end.clone_from(&limits.replies.send_until);
        replies.auto_kinds.clone_from(&limits.replies.kinds);
        replies.max_age_minutes = limits.replies.max_age_minutes;
        replies.min_views = limits.replies.min_views;
        replies.min_followers = limits.replies.min_followers;
        if let Some(any) = limits.replies.auto_reply_any {
            replies.auto_reply_any = any;
        }
        settings.posts.project_per_day = limits.posts.per_day;
        settings.posts.project_gap_minutes = limits.posts.gap_minutes;
        settings.posts.auto_min_score = limits.posts.min_score;
        settings
    }
}

impl Limits {
    /// Whether these limits are no looser than the `ceilings`: no more sends, a longer gap, a
    /// narrower window, fewer kinds, a younger post, more reach.
    ///
    /// # Errors
    /// The first limit that is looser, in words.
    pub fn within(&self, ceilings: &Self) -> Result<(), String> {
        let (r, c) = (&self.replies, &ceilings.replies);
        let above = |name: &str, value: u32, ceiling: u32| {
            if value == 0 || value > ceiling {
                Err(format!("{name} must be from 1 to {ceiling}, not {value}"))
            } else {
                Ok(())
            }
        };
        above("replies per_hour", r.per_hour, c.per_hour)?;
        above("replies per_day", r.per_day, c.per_day)?;
        above(
            "replies per_author_per_day",
            r.per_author_per_day,
            c.per_author_per_day,
        )?;
        if r.min_gap_minutes < c.min_gap_minutes {
            return Err(format!(
                "replies min_gap_minutes must be at least {}",
                c.min_gap_minutes
            ));
        }
        if r.max_gap_minutes < r.min_gap_minutes {
            return Err("replies max_gap_minutes is below min_gap_minutes".to_owned());
        }
        let (from, until) = (minutes_of_day(&r.send_from), minutes_of_day(&r.send_until));
        let (ceiling_from, ceiling_until) =
            (minutes_of_day(&c.send_from), minutes_of_day(&c.send_until));
        match (from, until, ceiling_from, ceiling_until) {
            (Some(from), Some(until), Some(open), Some(close))
                if from >= open && until <= close && from < until => {}
            _ => {
                return Err(format!(
                    "replies send_from and send_until must be HH:MM, inside {} to {}",
                    c.send_from, c.send_until
                ));
            }
        }
        if let Some(kind) = r.kinds.iter().find(|kind| !c.kinds.contains(kind)) {
            return Err(format!(
                "replies kind {kind:?} may not be sent on its own; the ceiling allows {}",
                c.kinds.join(", ")
            ));
        }
        if r.max_age_minutes < 1 || r.max_age_minutes > c.max_age_minutes {
            return Err(format!(
                "replies max_age_minutes must be from 1 to {}",
                c.max_age_minutes
            ));
        }
        if r.min_views < c.min_views || r.min_followers < c.min_followers {
            return Err(format!(
                "replies reach must be at least {} views or {} followers",
                c.min_views, c.min_followers
            ));
        }
        let (p, c) = (&self.posts, &ceilings.posts);
        above("posts per_day", p.per_day, c.per_day)?;
        if p.gap_minutes < c.gap_minutes {
            return Err(format!(
                "posts gap_minutes must be at least {}",
                c.gap_minutes
            ));
        }
        if !(p.min_score >= c.min_score && p.min_score <= 10.0) {
            return Err(format!(
                "posts min_score must be from {} to 10",
                c.min_score
            ));
        }
        Ok(())
    }
}

/// The settings the autopilot works with now: the file's, with the limits he stored applied when
/// they are no looser than the file's own.
///
/// # Errors
/// The database failed.
pub async fn effective(store: &Store, base: &Settings) -> Result<Settings, StoreError> {
    Ok(match store.autopilot_limits().await? {
        Some(limits) if limits.within(&base.limits()).is_ok() => base.with_limits(&limits),
        _ => base.clone(),
    })
}

/// The start of his day, as the moment it began.
#[must_use]
pub fn day_start(now: DateTime<Utc>, offset_minutes: i32) -> DateTime<Utc> {
    let local = now + TimeDelta::minutes(i64::from(offset_minutes));
    let midnight = local
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .map_or(local, |naive| naive.and_utc());
    midnight - TimeDelta::minutes(i64::from(offset_minutes))
}

/// One pass of the guards: drops a channel on Auto to Draft when the replies it sent were not
/// seen, or when he has not opened X Manager in 18 hours. Returns what it did, in words.
///
/// # Errors
/// The database failed.
pub async fn guards(store: &Store, now: DateTime<Utc>) -> Result<Vec<String>, StoreError> {
    let mut did = Vec::new();
    // A first start counts as seen, so a restart never drops a channel at once.
    let seen = if let Some(at) = store.autopilot_seen().await? {
        at
    } else {
        store.autopilot_mark_seen(now).await?;
        now
    };
    for channel in Channel::ALL {
        if store.autopilot_mode(channel).await? != ChannelMode::Auto {
            continue;
        }
        if now - seen > UNSEEN_FALLBACK {
            let why = "X Manager was not opened for 18 hours".to_owned();
            store.autopilot_fall_back(channel, why.clone()).await?;
            did.push(format!("{}: {why}", channel.as_str()));
        }
    }
    if store.autopilot_mode(Channel::Replies).await? == ChannelMode::Auto {
        let since = store.autopilot_auto_since(Channel::Replies).await?;
        let reach = store.recent_reply_reach(REACH_WINDOW, since).await?;
        if reach.low >= REACH_LOW {
            let why = format!(
                "{} of the last {} replies had under 5 views an hour in",
                reach.low, reach.read
            );
            store
                .autopilot_fall_back(Channel::Replies, why.clone())
                .await?;
            did.push(format!("replies: {why}"));
        }
    }
    Ok(did)
}

#[cfg(test)]
mod tests {
    use super::*;

    type Loosen = fn(&mut Limits);

    fn tighter(settings: &Settings) -> Limits {
        let mut limits = settings.limits();
        limits.replies.per_hour = 1;
        limits.replies.per_day = 4;
        limits.replies.min_gap_minutes = 30;
        limits.replies.max_gap_minutes = 60;
        limits.replies.send_from = "10:00".to_owned();
        limits.replies.kinds = vec!["take".to_owned()];
        limits.replies.min_views = 2_000;
        limits.posts.per_day = 1;
        limits.posts.min_score = 9.0;
        limits
    }

    #[test]
    fn the_file_holds_the_ceilings_and_a_limit_may_only_go_below_them() {
        let settings = Settings::default();
        let ceilings = settings.limits();
        assert_eq!(ceilings.replies.per_hour, 2);
        assert_eq!(ceilings.replies.per_day, 8);
        assert_eq!(ceilings.replies.per_author_per_day, 1);
        assert_eq!(ceilings.replies.kinds, ["add", "take", "question"]);
        assert!(ceilings.within(&ceilings).is_ok());
        assert!(tighter(&settings).within(&ceilings).is_ok());
        let looser: [(&str, Loosen); 10] = [
            ("per_hour", |l| l.replies.per_hour = 3),
            ("per_day", |l| l.replies.per_day = 9),
            ("per_author", |l| l.replies.per_author_per_day = 2),
            ("gap", |l| l.replies.min_gap_minutes = 10),
            ("window", |l| l.replies.send_from = "09:00".to_owned()),
            ("kinds", |l| l.replies.kinds.push("reaction".to_owned())),
            ("age", |l| l.replies.max_age_minutes = 60),
            ("reach", |l| l.replies.min_followers = 1_000),
            ("posts per_day", |l| l.posts.per_day = 6),
            ("bar", |l| l.posts.min_score = 8.0),
        ];
        for (name, loosen) in looser {
            let mut limits = ceilings.clone();
            loosen(&mut limits);
            assert!(limits.within(&ceilings).is_err(), "{name}");
        }
    }

    #[tokio::test]
    async fn stored_limits_apply_and_a_looser_value_in_the_database_is_ignored() {
        let store = Store::open_in_memory().unwrap();
        let settings = Settings::default();
        assert_eq!(
            effective(&store, &settings).await.unwrap().replies.per_hour,
            2
        );
        store
            .set_autopilot_limits(&tighter(&settings))
            .await
            .unwrap();
        let applied = effective(&store, &settings).await.unwrap();
        assert_eq!(applied.replies.per_hour, 1);
        assert_eq!(applied.replies.window_start, "10:00");
        assert_eq!(applied.replies.auto_kinds, ["take"]);
        assert!((applied.posts.auto_min_score - 9.0).abs() < f64::EPSILON);
        // Raising a ceiling is a file edit: a stored value over today's file is not used.
        let mut loose = settings.limits();
        loose.replies.per_hour = 12;
        store.set_autopilot_limits(&loose).await.unwrap();
        assert_eq!(
            effective(&store, &settings).await.unwrap().replies.per_hour,
            2
        );
    }

    #[tokio::test]
    async fn a_stored_auto_reply_any_wins_over_the_file_either_way() {
        let store = Store::open_in_memory().unwrap();
        let mut settings = Settings::default();
        assert!(
            !effective(&store, &settings)
                .await
                .unwrap()
                .replies
                .auto_reply_any
        );
        let mut limits = settings.limits();
        limits.replies.auto_reply_any = Some(true);
        store.set_autopilot_limits(&limits).await.unwrap();
        assert!(
            effective(&store, &settings)
                .await
                .unwrap()
                .replies
                .auto_reply_any
        );
        settings.replies.auto_reply_any = true;
        limits.replies.auto_reply_any = Some(false);
        store.set_autopilot_limits(&limits).await.unwrap();
        assert!(
            !effective(&store, &settings)
                .await
                .unwrap()
                .replies
                .auto_reply_any
        );
        limits.replies.auto_reply_any = None;
        store.set_autopilot_limits(&limits).await.unwrap();
        assert!(
            effective(&store, &settings)
                .await
                .unwrap()
                .replies
                .auto_reply_any
        );
    }

    #[tokio::test]
    async fn the_off_switch_wins_over_the_mode_and_draft_is_the_default() {
        let store = Store::open_in_memory().unwrap();
        let settings = Settings::default();
        let mode = |channel| mode_of(&store, &settings, channel);
        assert_eq!(mode(Channel::Replies).await.unwrap(), ChannelMode::Draft);
        store
            .set_autopilot_mode(Channel::Replies, ChannelMode::Auto)
            .await
            .unwrap();
        assert_eq!(mode(Channel::Replies).await.unwrap(), ChannelMode::Auto);
        store
            .set_autopilot_off(Channel::Replies, true)
            .await
            .unwrap();
        assert_eq!(mode(Channel::Replies).await.unwrap(), ChannelMode::Off);
        // Choosing a mode switches the channel back on; choosing Off is the switch.
        store
            .set_autopilot_mode(Channel::Replies, ChannelMode::Draft)
            .await
            .unwrap();
        assert_eq!(mode(Channel::Replies).await.unwrap(), ChannelMode::Draft);
        store
            .set_autopilot_mode(Channel::Replies, ChannelMode::Off)
            .await
            .unwrap();
        assert_eq!(mode(Channel::Replies).await.unwrap(), ChannelMode::Off);
        assert_eq!(mode(Channel::Posts).await.unwrap(), ChannelMode::Draft);
    }

    #[tokio::test]
    async fn eighteen_hours_without_him_drops_auto_to_draft() {
        let store = Store::open_in_memory().unwrap();
        let now = Utc::now();
        // The first pass counts as seen.
        assert_eq!(guards(&store, now).await.unwrap(), Vec::<String>::new());
        for channel in Channel::ALL {
            store
                .set_autopilot_mode(channel, ChannelMode::Auto)
                .await
                .unwrap();
        }
        store
            .autopilot_mark_seen(now - TimeDelta::hours(17))
            .await
            .unwrap();
        assert_eq!(guards(&store, now).await.unwrap(), Vec::<String>::new());
        store
            .autopilot_mark_seen(now - TimeDelta::hours(19))
            .await
            .unwrap();
        assert_eq!(guards(&store, now).await.unwrap().len(), 2);
        for channel in Channel::ALL {
            assert_eq!(
                store.autopilot_mode(channel).await.unwrap(),
                ChannelMode::Draft
            );
            assert!(
                store
                    .autopilot_fell_back(channel)
                    .await
                    .unwrap()
                    .is_some_and(|why| why.contains("18 hours"))
            );
        }
        // Choosing Auto again clears the note.
        store
            .set_autopilot_mode(Channel::Replies, ChannelMode::Auto)
            .await
            .unwrap();
        assert!(
            store
                .autopilot_fell_back(Channel::Replies)
                .await
                .unwrap()
                .is_none()
        );
    }

    #[tokio::test]
    async fn three_of_the_last_five_replies_unseen_drop_replies_to_draft() {
        let store = Store::open_in_memory().unwrap();
        let now = Utc::now();
        store
            .call(|conn| {
                let created = Utc::now() - TimeDelta::hours(5);
                for (id, views) in [("r1", 2), ("r2", 40), ("r3", 3), ("r4", 90), ("r5", 1)] {
                    conn.execute(
                        "INSERT INTO posts (id, handle, created_at, created_precision, text,
                             has_link, is_reply, is_repost, first_seen_at)
                         VALUES (?1, 'me', ?2, 'exact', ?1, 0, 1, 0, ?2)",
                        rusqlite::params![id, created],
                    )?;
                    conn.execute(
                        "INSERT INTO autopilot_log (channel, text, mode, checks, status, acted_at,
                             post_id, actor)
                         VALUES ('replies', ?1, 'reply', '[]', 'posted', ?2, ?1, 'autopilot')",
                        rusqlite::params![id, created],
                    )?;
                    conn.execute(
                        "INSERT INTO metric_snapshots (post_id, captured_at, views)
                         VALUES (?1, ?2, ?3)",
                        rusqlite::params![id, created + TimeDelta::minutes(60), views],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        store
            .set_autopilot_mode(Channel::Replies, ChannelMode::Auto)
            .await
            .unwrap();
        // Auto was switched on after those replies went out: they say nothing about it.
        assert_eq!(guards(&store, now).await.unwrap(), Vec::<String>::new());
        store
            .set_setting(
                Channel::Replies.auto_since_key(),
                (now - TimeDelta::days(1)).to_rfc3339(),
            )
            .await
            .unwrap();
        let did = guards(&store, now).await.unwrap();
        assert_eq!(did.len(), 1, "{did:?}");
        assert!(did[0].contains("3 of the last 5"));
        assert_eq!(
            store.autopilot_mode(Channel::Replies).await.unwrap(),
            ChannelMode::Draft
        );
    }
}
