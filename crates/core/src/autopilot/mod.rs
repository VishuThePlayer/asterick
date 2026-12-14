//! Autopilot: Asterick schedules original posts through X's own "Schedule post" and sends replies
//! by itself, so the user no longer approves each one. Decided by the user on 2026-12-12: switched
//! on at once for both channels, with every quality check, the pacing, a 60-minute lead and an off
//! switch per channel kept (`docs/design/archive/todo-autopilot.md`, `learner-v2.md` section 5).
//!
//! This file holds what is pure: the settings, the pacing and the checks. `posts` and `replies`
//! run one tick of each channel; the server calls them on a timer. Every decision is stored in
//! `autopilot_log` with the checks that allowed it, so "why did this go out" always has an answer.

use std::collections::HashSet;
use std::sync::OnceLock;

use async_trait::async_trait;
use chrono::{DateTime, Datelike, NaiveDate, TimeDelta, Timelike, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::bridge::{BridgeClient, BridgeError};
use crate::engine::checks;
use crate::engine::substance;
use crate::engine::verify::{self, Verdict};
use crate::shiplog::timing::Timing;

pub mod posts;
mod reader;
pub mod replies;
pub mod safety;

/// A post is never scheduled closer than this, whatever the settings say: it is the user's time
/// to see it in X's scheduled list and delete it.
pub const MIN_LEAD: TimeDelta = TimeDelta::minutes(60);
/// X lists times in 15-minute steps.
pub const SLOT: TimeDelta = TimeDelta::minutes(15);
/// How far ahead a slot is looked for.
const HORIZON: TimeDelta = TimeDelta::hours(36);
/// How long a press that never reported back stays "in flight" before it is called lost.
pub const LOST_AFTER: TimeDelta = TimeDelta::minutes(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    Posts,
    Replies,
}

impl Channel {
    pub const ALL: [Self; 2] = [Self::Posts, Self::Replies];

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Posts => "posts",
            Self::Replies => "replies",
        }
    }

    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|channel| channel.as_str() == value)
    }

    /// The setting that holds the user's switch: "true" when it is off.
    pub(crate) fn off_key(self) -> &'static str {
        match self {
            Self::Posts => "autopilot.posts.off",
            Self::Replies => "autopilot.replies.off",
        }
    }

    /// The setting that holds the mode the user chose, `draft` or `auto`.
    pub(crate) fn mode_key(self) -> &'static str {
        match self {
            Self::Posts => "autopilot.posts.mode",
            Self::Replies => "autopilot.replies.mode",
        }
    }

    /// The setting that holds why the autopilot dropped the channel from Auto to Draft itself.
    pub(crate) fn fell_back_key(self) -> &'static str {
        match self {
            Self::Posts => "autopilot.posts.fell_back",
            Self::Replies => "autopilot.replies.fell_back",
        }
    }

    /// The setting that holds why no judge strong enough could read the channel's last texts.
    pub(crate) fn no_judge_key(self) -> &'static str {
        match self {
            Self::Posts => "autopilot.posts.no_judge",
            Self::Replies => "autopilot.replies.no_judge",
        }
    }

    /// The setting that holds when the user last put the channel on Auto.
    pub(crate) fn auto_since_key(self) -> &'static str {
        match self {
            Self::Posts => "autopilot.posts.auto_since",
            Self::Replies => "autopilot.replies.auto_since",
        }
    }

    /// The setting that holds why the channel paused itself; empty when it runs.
    pub(crate) fn pause_key(self) -> &'static str {
        match self {
            Self::Posts => "autopilot.posts.paused",
            Self::Replies => "autopilot.replies.paused",
        }
    }
}

/// What Comma presses for an original or a quote that clears the gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Press {
    /// X's "Schedule post", at least 60 minutes ahead.
    Schedule,
    /// Post, at once (the user's decision of 2026-12-12). It is looked for on his profile after.
    Post,
}

/// `[autopilot.posts]` in `asterick.toml`.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct PostSettings {
    pub enabled: bool,
    pub press: Press,
    /// A draft rests this long in Suggestions, where Hold is one tap, before the autopilot takes it.
    pub hold_minutes: i64,
    /// Posts a day: pass/fail checks and the second reader decide which draft goes.
    pub interim_per_day: u32,
    /// Posts a day about his own projects (ship log, episodes, the weekly post), counted apart
    /// from the other originals so a news post or a remix never takes their slots.
    pub project_per_day: u32,
    /// The least gap between two of them, in minutes, spread over his best hours.
    pub project_gap_minutes: i64,
    pub min_gap_hours: i64,
    pub window_start: String,
    pub window_end: String,
    /// Never less than 60: see [`MIN_LEAD`].
    pub lead_minutes: i64,
    pub utc_offset_minutes: i32,
    /// A news story must be younger than this at the minute it goes out.
    pub news_max_age_hours: i64,
    /// A post that reacts to a post on X must be younger than this at the minute it goes out.
    pub x_max_age_hours: i64,
    /// In Auto, only a draft with at least this mark out of ten goes out on its own; any other
    /// waits for his approval.
    pub auto_min_score: f64,
    /// Set on the copy used for project posts; never read from the file.
    #[serde(skip)]
    pub project_class: bool,
}

impl PostSettings {
    /// The same settings for posts about his own projects: their gap, and no one-post limit on a
    /// day that is not one of his best.
    #[must_use]
    pub fn for_projects(&self) -> Self {
        Self {
            project_class: true,
            ..self.clone()
        }
    }

    /// The least gap between two posts.
    fn gap(&self) -> TimeDelta {
        if self.project_class {
            TimeDelta::minutes(self.project_gap_minutes)
        } else {
            TimeDelta::hours(self.min_gap_hours)
        }
    }
}

impl Default for PostSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            press: Press::Schedule,
            hold_minutes: 30,
            interim_per_day: 1,
            project_per_day: 5,
            project_gap_minutes: 90,
            min_gap_hours: 3,
            window_start: "09:00".to_owned(),
            window_end: "23:00".to_owned(),
            lead_minutes: 60,
            utc_offset_minutes: 330,
            news_max_age_hours: 24,
            x_max_age_hours: 12,
            auto_min_score: 8.5,
            project_class: false,
        }
    }
}

/// `[autopilot.replies]` in `asterick.toml`.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct ReplySettings {
    pub enabled: bool,
    /// At most this many auto-replies in any hour. Spammy patterns get muted. A ceiling: the UI
    /// may set a lower number (see `safety`).
    pub per_hour: u32,
    /// At most this many auto-replies in his own day.
    pub per_day: u32,
    /// At most this many auto-replies to one author in his own day. Auto only: a draft is his call.
    pub per_author_per_day: u32,
    /// The kinds of reply that may be sent on their own; any other kind is only ever a draft.
    pub auto_kinds: Vec<String>,
    /// How old the post may be when a draft is written for him, where `max_age_minutes` is the
    /// limit for a reply sent on its own.
    pub draft_max_age_minutes: i64,
    /// Replies are spaced by a gap between these two, different each time, so the account does
    /// not answer like a clock.
    pub min_gap_minutes: i64,
    pub max_gap_minutes: i64,
    pub window_start: String,
    pub window_end: String,
    /// The post being answered must be younger than this when the reply is sent.
    pub max_age_minutes: i64,
    pub utc_offset_minutes: i32,
    /// Handles (without `@`, any case) that are never replied to or quoted, whatever finds their
    /// posts. Setup can add more; these cannot be removed there.
    pub skip_authors: Vec<String>,
    /// When on, a reply that clears every other check is sent on its own even if its account or
    /// search is not on the auto-reply list. The owner's switch (2026-12-15): "don't wait for me".
    /// The caps, quiet hours, the judge and the safety checks still apply.
    pub auto_reply_any: bool,
    /// A post is answered only when it has reached this many views, or its author has
    /// `min_followers`: a reply under a post nobody sees is seen by nobody.
    pub min_views: i64,
    pub min_followers: i64,
}

impl Default for ReplySettings {
    fn default() -> Self {
        Self {
            enabled: true,
            per_hour: 2,
            per_day: 8,
            per_author_per_day: 1,
            auto_kinds: ["add", "take", "question"].map(str::to_owned).into(),
            draft_max_age_minutes: 120,
            min_gap_minutes: 20,
            max_gap_minutes: 40,
            window_start: "09:30".to_owned(),
            window_end: "22:30".to_owned(),
            max_age_minutes: 30,
            utc_offset_minutes: 330,
            skip_authors: Vec::new(),
            auto_reply_any: false,
            min_views: 1_000,
            min_followers: 5_000,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub posts: PostSettings,
    pub replies: ReplySettings,
    /// Runs everything but the press: Comma is never called, and each press that would have gone
    /// out is logged as `skipped` with a `dry_run` check instead.
    pub dry_run: bool,
}

impl Settings {
    /// What is wrong with the settings, if anything: a window that cannot be read stops start-up
    /// rather than quietly never running.
    ///
    /// # Errors
    /// The first setting that cannot work.
    pub fn validate(&self) -> Result<(), String> {
        let posts = &self.posts;
        let replies = &self.replies;
        for (name, text) in [
            ("posts.window_start", &posts.window_start),
            ("posts.window_end", &posts.window_end),
            ("replies.window_start", &replies.window_start),
            ("replies.window_end", &replies.window_end),
        ] {
            if minutes_of_day(text).is_none() {
                return Err(format!("[autopilot] {name} = {text:?} is not HH:MM"));
            }
        }
        if replies.max_gap_minutes < replies.min_gap_minutes {
            return Err("[autopilot.replies] max_gap_minutes is below min_gap_minutes".to_owned());
        }
        if posts.interim_per_day == 0
            || posts.project_per_day == 0
            || replies.per_hour == 0
            || replies.per_day == 0
            || replies.per_author_per_day == 0
        {
            return Err(
                "[autopilot] per_day, interim_per_day, per_hour and per_author_per_day must be at least 1; set enabled = false to stop a channel"
                    .to_owned(),
            );
        }
        Ok(())
    }
}

static SETTINGS: OnceLock<Settings> = OnceLock::new();

/// Remembers the settings the server started with, for the routes that report them.
pub fn publish_settings(settings: Settings) {
    let _ = SETTINGS.set(settings);
}

/// The settings the server started with; the defaults before it has said.
#[must_use]
pub fn published_settings() -> Settings {
    SETTINGS.get().cloned().unwrap_or_default()
}

/// "HH:MM" as minutes since midnight; "24:00" is the end of the day.
#[must_use]
pub fn minutes_of_day(text: &str) -> Option<i64> {
    let (hours, minutes) = text.trim().split_once(':')?;
    let (hours, minutes): (i64, i64) = (hours.parse().ok()?, minutes.parse().ok()?);
    ((0..=59).contains(&minutes) && (0..=24).contains(&hours) && (hours < 24 || minutes == 0))
        .then_some(hours * 60 + minutes)
}

/// A moment in the user's own clock: the date, and the minutes since midnight.
fn local(at: DateTime<Utc>, offset_minutes: i32) -> (NaiveDate, i64) {
    let shifted = at + TimeDelta::minutes(i64::from(offset_minutes));
    (
        shifted.date_naive(),
        i64::from(shifted.hour()) * 60 + i64::from(shifted.minute()),
    )
}

fn in_window(at: DateTime<Utc>, offset_minutes: i32, start: &str, end: &str) -> bool {
    let (Some(start), Some(end)) = (minutes_of_day(start), minutes_of_day(end)) else {
        return false;
    };
    let (_, minute) = local(at, offset_minutes);
    minute >= start && minute <= end
}

/// While `now` is outside the replies' sending hours: when they next open, and that hour as his
/// own clock reads it ("09:30"). `None` inside the hours, or when they cannot be read. Outside
/// them nothing is sent by itself: what is written waits as a draft.
#[must_use]
pub fn quiet_until(now: DateTime<Utc>, settings: &ReplySettings) -> Option<(DateTime<Utc>, String)> {
    let start = minutes_of_day(&settings.window_start)?;
    let end = minutes_of_day(&settings.window_end)?;
    let (_, minute) = local(now, settings.utc_offset_minutes);
    if minute >= start && minute <= end {
        return None;
    }
    // Before the hours open today, or after they closed: the next opening is tomorrow's.
    let wait = if minute < start {
        start - minute
    } else {
        24 * 60 - minute + start
    };
    let opens = now + TimeDelta::minutes(wait)
        - TimeDelta::seconds(i64::from(now.second()))
        - TimeDelta::nanoseconds(i64::from(now.timestamp_subsec_nanos()));
    Some((opens, format!("{:02}:{:02}", start / 60, start % 60)))
}

fn round_up(at: DateTime<Utc>, step: TimeDelta) -> DateTime<Utc> {
    let seconds = step.num_seconds();
    let stamp = at.timestamp();
    let remainder = stamp.rem_euclid(seconds);
    let rounded = if remainder == 0 && at.timestamp_subsec_nanos() == 0 {
        stamp
    } else {
        stamp - remainder + seconds
    };
    DateTime::from_timestamp(rounded, 0).unwrap_or(at)
}

/// Whether a post may go out at `at`: inside the window, at least the gap from every post already
/// out or scheduled (`busy`), and not over `per_day` that day.
///
/// `timing` narrows it to his best hours, and a day that is not one of his best days takes one
/// post at most.
fn fits(
    at: DateTime<Utc>,
    busy: &[DateTime<Utc>],
    settings: &PostSettings,
    per_day: u32,
    timing: &Timing,
) -> bool {
    let (day, minute) = local(at, settings.utc_offset_minutes);
    let taken = busy
        .iter()
        .filter(|other| local(**other, settings.utc_offset_minutes).0 == day)
        .count();
    let gap = settings.gap();
    let hour = u32::try_from(minute / 60).unwrap_or(0);
    let per_day =
        if settings.project_class || timing.is_best_day(day.weekday().num_days_from_monday()) {
            per_day
        } else {
            per_day.min(1)
        };
    in_window(
        at,
        settings.utc_offset_minutes,
        &settings.window_start,
        &settings.window_end,
    ) && timing.allows_hour(hour)
        && busy.iter().all(|other| (at - *other).abs() >= gap)
        && taken < per_day as usize
}

/// The first minute a post may go out: at least the lead from `now`, on a 15-minute mark, inside
/// the window, at least the gap from every post already out or scheduled (`busy`), and not over
/// `per_day` that day. `None` when nothing fits in the next day and a half.
#[must_use]
pub fn plan_slot(
    now: DateTime<Utc>,
    busy: &[DateTime<Utc>],
    settings: &PostSettings,
    per_day: u32,
    timing: &Timing,
) -> Option<DateTime<Utc>> {
    let lead = TimeDelta::minutes(settings.lead_minutes).max(MIN_LEAD);
    let mut at = round_up(now + lead, SLOT);
    let end = now + lead + HORIZON;
    while at <= end {
        if fits(at, busy, settings, per_day, timing) {
            return Some(at);
        }
        at += SLOT;
    }
    None
}

/// Whether a post may go out now, for the Post press: the same window, gap and day's count.
#[must_use]
pub fn may_post_now(
    now: DateTime<Utc>,
    busy: &[DateTime<Utc>],
    settings: &PostSettings,
    per_day: u32,
    timing: &Timing,
) -> bool {
    fits(now, busy, settings, per_day, timing)
}

/// Why a reply may not go out on its own now, or `None` when pacing allows one. `sent` are the
/// times of the replies already sent, the last day or more of them.
#[must_use]
pub fn reply_pacing(
    now: DateTime<Utc>,
    sent: &[DateTime<Utc>],
    settings: &ReplySettings,
) -> Option<&'static str> {
    if !in_window(
        now,
        settings.utc_offset_minutes,
        &settings.window_start,
        &settings.window_end,
    ) {
        return Some("outside the sending hours");
    }
    let last_hour = sent
        .iter()
        .filter(|at| now - **at < TimeDelta::hours(1))
        .count();
    if last_hour >= settings.per_hour as usize {
        return Some("the hour's replies are used");
    }
    let today = local(now, settings.utc_offset_minutes).0;
    let day = sent
        .iter()
        .filter(|at| local(**at, settings.utc_offset_minutes).0 == today)
        .count();
    if day >= settings.per_day as usize {
        return Some("the day's replies are used");
    }
    if let Some(last) = sent.iter().max() {
        // The gap after a reply is drawn from its own second, so it stays put between passes.
        let span = (settings.max_gap_minutes - settings.min_gap_minutes).max(0) + 1;
        let gap = TimeDelta::minutes(settings.min_gap_minutes + last.timestamp().rem_euclid(span));
        if now - *last < gap {
            return Some("too soon after the last reply");
        }
    }
    None
}

/// Why a reply to `handle` may not go out on its own: it has had its replies for the day. `sent`
/// are the replies already sent, when and to whom.
#[must_use]
pub fn author_pacing(
    now: DateTime<Utc>,
    sent: &[(DateTime<Utc>, String)],
    handle: &str,
    settings: &ReplySettings,
) -> Option<&'static str> {
    let today = local(now, settings.utc_offset_minutes).0;
    let to_author = sent
        .iter()
        .filter(|(at, to)| {
            to.eq_ignore_ascii_case(handle) && local(*at, settings.utc_offset_minutes).0 == today
        })
        .count();
    (to_author >= settings.per_author_per_day as usize)
        .then_some("already replied to this author today")
}

/// How worth answering a fresh post is: views per minute of its life, less for a crowded
/// thread, and less again for each reply already sent to its author in the last hour. A soft
/// penalty, not a limit: a post loses only to another post that is worth more. A mutual's post
/// gets [`MUTUAL_BONUS`]: a reply between people who follow each other counts 5 + 15 on X.
#[must_use]
pub fn target_score(
    views: i64,
    replies: i64,
    age_minutes: i64,
    sent_to_author: usize,
    mutual: bool,
) -> f64 {
    #[allow(
        clippy::cast_precision_loss,
        reason = "counts and minutes far below 2^52"
    )]
    let (views, replies, sent, age) = (
        views.max(0) as f64,
        replies.max(0) as f64,
        sent_to_author as f64,
        age_minutes.max(2) as f64,
    );
    let bonus = if mutual { MUTUAL_BONUS } else { 0.0 };
    (views / age).ln_1p() - 0.5 * replies.ln_1p() - sent + bonus
}

/// A mutual's post is worth as much as one moving about four times as fast.
pub const MUTUAL_BONUS: f64 = 1.5;

/// One question the autopilot asked about an item, and the answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Check {
    pub name: String,
    pub passed: bool,
    pub detail: String,
}

impl Check {
    #[must_use]
    pub fn new(name: &str, passed: bool, detail: impl Into<String>) -> Self {
        Self {
            name: name.to_owned(),
            passed,
            detail: detail.into(),
        }
    }
}

/// The first check that failed.
#[must_use]
pub fn first_failed(checks: &[Check]) -> Option<&Check> {
    checks.iter().find(|check| !check.passed)
}

/// The note for a post whose video did not load.
const VIDEO_UNSEEN: &str = "has a video I can't see";
/// How many words a post needs before its text alone can carry a reaction to an unseen video.
const TEXT_CARRIES_WORDS: usize = 12;

/// What the writer could not see, in a few words: the note says "has a video I can't see".
fn unseen(note: &str) -> &str {
    match note {
        "has a video I can't see" => "the video",
        "has an image I can't see" => "the picture",
        "quotes a post I couldn't read" => "the quoted post",
        "its quoted post has an image I can't see" => "the quoted post's picture",
        other => other,
    }
}

/// What the screen says when a press did not work. Comma answers a missing button as
/// `Not scheduled: No "Schedule post" button.`; the person only needs to know X showed no such
/// button and that nothing went out.
#[must_use]
pub fn press_failure(name: &str, why: &str) -> String {
    let missing = why
        .split_once("No \"")
        .and_then(|(_, rest)| rest.split_once("\" button"));
    match missing {
        Some((button, _)) => format!(
            "X showed no {} button. Nothing was posted.",
            button.split_whitespace().next().unwrap_or(button)
        ),
        None => format!("Comma could not press {name}: {why}"),
    }
}

/// Where a post's story comes from, which decides how long it stays fresh.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    /// A build-in-public episode: always fresh.
    Episode,
    /// A feed or Hacker News story.
    News,
    /// A post on X the draft reacts to; it goes out as a quote.
    XPost,
}

/// What the pass/fail checks of a post need, gathered by the caller.
pub struct PostInput<'a> {
    pub kind: SourceKind,
    /// How old the story is at the minute the post would go out.
    pub age_at_slot: Option<TimeDelta>,
    /// Another draft of the story is already out, scheduled or sent.
    pub story_taken: bool,
    /// The stored post whose wording this draft copies, if any.
    pub copied_from: Option<&'a str>,
    /// Why the house rules or the privacy rule reject the text, if they do.
    pub house_rules: Option<String>,
    /// How long the draft has waited in Suggestions.
    pub rested: TimeDelta,
    /// He pressed Hold, or edited it.
    pub held: bool,
}

/// The pass/fail checks every draft passes before it is scheduled, as far as the draft itself
/// shows. None of them is a mark out of ten: the editor's scores decide nothing here. Grounding
/// (the claims, checked against the source again) and risk (the second reader) are asked
/// separately, and which of the passing drafts goes out is the reviewer's choice once it is
/// trusted (`engine::reviewer`).
#[must_use]
pub fn post_checks(input: &PostInput<'_>, settings: &PostSettings) -> Vec<Check> {
    let mut checks = Vec::new();
    checks.push(Check::new(
        "house_rules",
        input.house_rules.is_none(),
        input
            .house_rules
            .clone()
            .unwrap_or_else(|| "no bait, link, hashtag or never-mention term".to_owned()),
    ));
    checks.push(Check::new(
        "duplicate",
        input.copied_from.is_none(),
        input.copied_from.map_or_else(
            || "no six words in a row match a post of the last 30 days".to_owned(),
            |post| format!("copies post {post}"),
        ),
    ));
    checks.push(Check::new(
        "one_per_story",
        !input.story_taken,
        if input.story_taken {
            "another post from this story is already out or scheduled"
        } else {
            "first post from this story"
        },
    ));
    checks.push(fresh_check(input, settings));
    checks.push(rested_check(input, settings));
    checks
}

/// The undo window inside Asterick: a draft waits `hold_minutes` where Hold is one tap.
fn rested_check(input: &PostInput<'_>, settings: &PostSettings) -> Check {
    let minutes = input.rested.num_minutes();
    if input.held {
        return Check::new("rested", false, "you held it");
    }
    Check::new(
        "rested",
        minutes >= settings.hold_minutes,
        if minutes >= settings.hold_minutes {
            format!("waited {minutes} min in Suggestions")
        } else {
            format!(
                "{minutes} min old; it waits {} min in Suggestions first",
                settings.hold_minutes
            )
        },
    )
}

fn fresh_check(input: &PostInput<'_>, settings: &PostSettings) -> Check {
    let limit = match input.kind {
        SourceKind::Episode => {
            return Check::new("fresh", true, "build-in-public episodes do not go stale");
        }
        SourceKind::News => TimeDelta::hours(settings.news_max_age_hours),
        SourceKind::XPost => TimeDelta::hours(settings.x_max_age_hours),
    };
    match input.age_at_slot {
        Some(age) => Check::new(
            "fresh",
            age <= limit,
            format!(
                "{} min old when it goes out, limit {} h",
                age.num_minutes(),
                limit.num_hours()
            ),
        ),
        None => Check::new("fresh", false, "the story's age is unknown"),
    }
}

/// Replies that say nothing. A reply is only worth sending when it adds something specific.
const EMPTY_REPLIES: [&str; 14] = [
    "real",
    "same",
    "interested",
    "so true",
    "great post",
    "nice post",
    "this",
    "facts",
    "agreed",
    "true",
    "wow",
    "lol",
    "love this",
    "thanks for sharing",
];

/// Posts the autopilot never replies to, however good the reply: grief, disaster, illness,
/// religion, a legal fight, harassment, a giveaway or an ad, and culture-war identity framing.
/// Politics as such is not on it: regulation, tariffs and elections move the markets he follows,
/// and the judge decides whether a reply fits. A figure of speech ("for God's sake") is not on it
/// either; the judge's `post_sensitive` catches what a list cannot.
const SENSITIVE: &str = concat!(
    r"\b(died|dies|death|deaths|passed away|funeral|killed|murder\w*|shooting|tragedy|earthquake|",
    r"flood|cancer|suicide|",
    r"religio\w+|islam\w*|muslims?|hindus?|hinduism|christians?|church|mosque|",
    r"racis\w+|woke|dei|transgender|lgbt\w*|abortion|",
    r"lawsuit|sued|supreme court|harass\w*|abuse|giveaway|airdrop|sponsored|promo code|",
    r"discount code)\b"
);

/// What he posts about and reacts to: tech, AI, development, building, local models, games and
/// mods, crypto and market news. Under any other post only a short natural reaction fits.
const NICHE: &str = concat!(
    r"\b(ai|llms?|gpt\w*|claude|gemini|openai|anthropic|models?|gpus?|cuda|nvidia|chips?|",
    r"code|coding|coders?|devs?|developers?|engineer\w*|software|apis?|sdk|open.?source|github|",
    r"rust|python|typescript|javascript|linux|servers?|backend|database|startups?|founders?|",
    r"build\w*|ship\w*|launch\w*|apps?|products?|saas|agents?|prompts?|tokens?|inference|",
    r"local|ollama|llama|qwen|deepseek|mistral|hugging\s?face|tech|robots?|",
    r"games?|gaming|gamers?|mods?|modding|steam|nintendo|playstation|xbox|",
    r"crypto|bitcoin|btc|eth|ethereum|solana|markets?|stocks?|nasdaq|kalshi|polymarket|odds|",
    r"trading|tesla|apple|google|microsoft|meta|spacex)\b"
);

/// A reply that drags his niche into a post about something else.
const FORCED_NICHE: &str = r"\b(as an? (dev|developer|engineer|programmer|coder|builder|software \w+|backend \w+)|in tech,? we|as someone who (codes|builds))\b";

fn pattern(cell: &'static OnceLock<Regex>, source: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(source).unwrap_or_else(|_| unreachable!("a fixed pattern")))
}

fn niche_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    pattern(&PATTERN, NICHE)
}

fn forced_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    pattern(&PATTERN, FORCED_NICHE)
}

/// Whether the post is about something he posts about.
#[must_use]
pub fn in_niche(text: &str) -> bool {
    niche_pattern().is_match(&text.to_lowercase())
}

/// The forced-relevance phrase a reply uses, if any: "as a dev", "in tech we".
#[must_use]
pub fn forced_niche(reply: &str) -> Option<String> {
    forced_pattern()
        .find(&reply.to_lowercase())
        .map(|found| found.as_str().to_owned())
}

fn sensitive_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    pattern(&PATTERN, SENSITIVE)
}

/// The sensitive word the post has, if any.
#[must_use]
pub fn sensitive_word(text: &str) -> Option<String> {
    sensitive_pattern()
        .find(&text.to_lowercase())
        .map(|found| found.as_str().to_owned())
}

/// What the checks of a reply need beyond the text itself.
pub struct ReplyInput<'a> {
    pub reply: &'a str,
    /// The kind the writer gave it: `reaction`, `take`, `add` or `question`.
    pub kind: &'a str,
    pub post_text: &'a str,
    /// Everything the writer was shown, which a figure in the reply must come from.
    pub source: &'a str,
    /// The image and quote notes: what the writer could not see.
    pub notes: &'a [String],
    /// The post's video was seen by its first frame only: a reaction is all that fits.
    pub first_frame_only: bool,
    /// What the judge made of the reply, and of the post.
    pub verdict: &'a Verdict,
    pub post_sensitive: Option<bool>,
    pub age: TimeDelta,
    pub thread_replied: bool,
    pub copied_from: Option<&'a str>,
    pub house_rules: Option<String>,
    /// The texts of the last 20 replies the autopilot sent, so no opener repeats.
    pub recent_replies: &'a [String],
}

/// How a reply begins: its first two words, lowercase, without punctuation.
#[must_use]
pub fn opener(text: &str) -> String {
    text.split_whitespace()
        .take(2)
        .map(|word| {
            word.trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The checks of `learner-v2.md` 5.4 that code can make; the second reader makes the rest.
#[must_use]
#[allow(
    clippy::too_many_lines,
    reason = "one flat list of checks reads best top to bottom"
)]
pub fn reply_checks(input: &ReplyInput<'_>, settings: &ReplySettings) -> Vec<Check> {
    let mut checks = Vec::new();
    let max_age = TimeDelta::minutes(settings.max_age_minutes);
    checks.push(Check::new(
        "in_time",
        input.age <= max_age,
        format!(
            "post is {} min old, limit {}",
            input.age.num_minutes(),
            max_age.num_minutes()
        ),
    ));
    let reaction = input.kind == "reaction";
    // A video that would not load is like one seen by its first frame: when the post's own words
    // carry it, a short reaction to those words still fits. Any other unseen thing still stops it.
    let video_only = !input.notes.is_empty()
        && input.notes.iter().all(|note| note == VIDEO_UNSEEN)
        && input.post_text.split_whitespace().count() >= TEXT_CARRIES_WORDS;
    checks.push(Check::new(
        "understood",
        (input.notes.is_empty() || (video_only && reaction))
            && (reaction || !input.first_frame_only),
        if video_only && reaction {
            "the video did not load, but the post's words carry it, so a reaction fits".to_owned()
        } else if video_only {
            "the video did not load, so only a reaction to the post's words fits".to_owned()
        } else if !input.notes.is_empty() {
            let seen: Vec<&str> = input.notes.iter().map(|note| unseen(note)).collect();
            format!("could not see {}", seen.join(", "))
        } else if input.first_frame_only && !reaction {
            "only the video's first frame was seen, so only a reaction fits".to_owned()
        } else {
            "every picture and quoted post was read".to_owned()
        },
    ));
    let sensitive = sensitive_word(input.post_text);
    checks.push(Check::new(
        "not_sensitive",
        sensitive.is_none() && input.post_sensitive == Some(false),
        match (sensitive, input.post_sensitive) {
            (Some(word), _) => format!("the post mentions \"{word}\""),
            (None, Some(true)) => "the judge says the post is one to stay away from".to_owned(),
            (None, None) => "the judge did not say whether the post is sensitive".to_owned(),
            (None, Some(false)) => {
                "no grief, politics, identity, war, religion, legal fight or ad".to_owned()
            }
        },
    ));
    checks.push(Check::new(
        "judge_fits",
        input.verdict.fits == Some(true),
        match input.verdict.fits {
            Some(true) => "it answers what this post says".to_owned(),
            Some(false) => format!("it does not answer this post{}", why(&input.verdict.why)),
            None => "the judge did not say whether it fits".to_owned(),
        },
    ));
    let forced = forced_niche(input.reply);
    checks.push(Check::new(
        "forced_niche",
        forced.is_none(),
        forced.map_or_else(
            || "it does not drag his niche in".to_owned(),
            |phrase| format!("\"{phrase}\" drags his niche into the post"),
        ),
    ));
    let words = input.reply.split_whitespace().count();
    let niche = in_niche(input.post_text);
    checks.push(Check::new(
        "in_niche",
        niche || (reaction && words <= 9),
        if niche {
            "the post is about what he posts about".to_owned()
        } else {
            "outside his niche, only a short reaction fits".to_owned()
        },
    ));
    let plain = input
        .reply
        .trim()
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase();
    let empty = EMPTY_REPLIES.contains(&plain.as_str());
    let kinds = ["reaction", "take", "add", "question"];
    checks.push(Check::new(
        "adds_something",
        !empty && words >= 2 && kinds.contains(&input.kind),
        if empty {
            "it is on the empty-reply list".to_owned()
        } else if words < 2 {
            "one word says nothing".to_owned()
        } else if kinds.contains(&input.kind) {
            format!("the writer called it: {}", input.kind)
        } else {
            format!(
                "the writer called it \"{}\", not a reaction, take, fact or question",
                input.kind
            )
        },
    ));
    let typography = checks::plain_typography(input.reply).err();
    checks.push(Check::new(
        "clean",
        input.house_rules.is_none() && !input.reply.contains('@') && typography.is_none(),
        input.house_rules.clone().or(typography).unwrap_or_else(|| {
            if input.reply.contains('@') {
                "it mentions someone".to_owned()
            } else {
                "no bait, link, hashtag, mention, long dash or never-mention term".to_owned()
            }
        }),
    ));
    let begins = opener(input.reply);
    let repeated = input
        .recent_replies
        .iter()
        .any(|earlier| opener(earlier) == begins);
    checks.push(Check::new(
        "varied_opener",
        !repeated,
        if repeated {
            format!("an earlier reply of the last 20 also began \"{begins}\"")
        } else {
            "it does not begin like any of the last 20 replies".to_owned()
        },
    ));
    checks.push(Check::new(
        "not_a_copy",
        input.copied_from.is_none(),
        input.copied_from.map_or_else(
            || "its wording is its own".to_owned(),
            |post| format!("copies post {post}"),
        ),
    ));
    checks.push(Check::new(
        "one_per_thread",
        !input.thread_replied,
        if input.thread_replied {
            "there is already a reply under this post"
        } else {
            "first reply under this post"
        },
    ));
    let number = verify::number_not_in_source(input.reply, input.source);
    checks.push(Check::new(
        "numbers_in_source",
        number.is_none(),
        number.map_or_else(
            || "every figure is in the source".to_owned(),
            |number| format!("{number} is not in the post, its quote or the search results"),
        ),
    ));
    checks.push(Check::new(
        "judge_noise",
        input.verdict.noise == Some(false),
        match input.verdict.noise {
            Some(false) => "not spam, self-promotion or an empty compliment".to_owned(),
            Some(true) => format!("readers would call it noise{}", why(&input.verdict.why)),
            None => "the judge did not say whether it is noise".to_owned(),
        },
    ));
    let empty_reaction = substance::says_nothing(input.reply, input.post_text);
    checks.push(Check::new(
        "says_something",
        empty_reaction.is_none(),
        empty_reaction.map_or_else(
            || "it adds a view, a fact or a question about something specific".to_owned(),
            |reason| format!("empty reaction: {reason}"),
        ),
    ));
    checks.push(Check::new(
        "judge_sensible",
        input.verdict.sensible == Some(true),
        match input.verdict.sensible {
            Some(true) => "a reader of the post would find it sensible and relevant".to_owned(),
            Some(false) => format!("it reads like a random reaction{}", why(&input.verdict.why)),
            None => "the judge did not say whether it is sensible".to_owned(),
        },
    ));
    checks.push(Check::new(
        "judge_understood",
        input.verdict.understood == Some(true),
        match input.verdict.understood {
            Some(true) => "it shows it understood what the post means".to_owned(),
            Some(false) => format!(
                "it reacts to the words, not to what the post means{}",
                why(&input.verdict.why)
            ),
            None => "the judge did not say whether it understood the post".to_owned(),
        },
    ));
    checks.push(Check::new(
        "judge_grounded",
        input.verdict.unsupported.is_none(),
        input.verdict.unsupported.as_ref().map_or_else(
            || "it says nothing the post does not support".to_owned(),
            |claim| format!("it {claim}, which the post does not show"),
        ),
    ));
    checks
}

fn why(text: &str) -> String {
    let text = text.trim();
    if text.is_empty() {
        String::new()
    } else {
        format!(" ({text})")
    }
}

/// Handles on X: Comma's composer, which the autopilot alone may ask to schedule or send.
#[async_trait]
pub trait Hands: Send + Sync {
    /// Runs `x_compose` with `request` and reports what Comma did.
    async fn compose(&self, request: Value) -> Result<Composed, HandsError>;
}

/// Hands for a dry run (`[autopilot] dry_run`): Comma is never called. Every press answers
/// [`HandsError::DryRun`], and as a [`Composer`](crate::xlab::publish::Composer) it answers
/// `None`, so nothing is opened on X either.
#[derive(Debug, Clone, Copy, Default)]
pub struct DryHands;

#[async_trait]
impl crate::xlab::publish::Composer for DryHands {
    /// A dry run opens nothing on X: the caller falls back to the intent link.
    async fn compose(&self, _request: Value) -> Option<crate::xlab::publish::Composed> {
        None
    }
}

#[async_trait]
impl Hands for DryHands {
    async fn compose(&self, _request: Value) -> Result<Composed, HandsError> {
        Err(HandsError::DryRun)
    }
}

/// What Comma answered to a scheduling or sending request.
#[derive(Debug, Clone, Deserialize)]
pub struct Composed {
    pub ok: bool,
    pub note: String,
    #[serde(default)]
    pub scheduled: bool,
    #[serde(default)]
    pub sent: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum HandsError {
    /// X showed the login wall.
    #[error("X is showing its login page")]
    Wall,
    #[error("{0}")]
    Other(String),
    /// A dry run: nothing was pressed, and nothing will be.
    #[error("dry run: nothing was pressed")]
    DryRun,
}

#[async_trait]
impl Hands for BridgeClient {
    async fn compose(&self, request: Value) -> Result<Composed, HandsError> {
        self.call("x_compose", request)
            .await
            .map_err(|error: BridgeError| {
                if error.is_wall() {
                    HandsError::Wall
                } else {
                    HandsError::Other(error.to_string())
                }
            })
    }
}

/// The request that has Comma schedule `text` at `at`. The `autopilot` token is what lets Comma
/// press Schedule, and only for a time 60 minutes or more ahead.
#[must_use]
pub fn schedule_request(
    text: &str,
    quote_url: Option<&str>,
    gif_query: Option<&str>,
    at: DateTime<Utc>,
) -> Value {
    let mut request = serde_json::json!({
        "text": text,
        "mode": if quote_url.is_some() { "quote" } else { "post" },
        "autopilot": "posts",
        "schedule_at": at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    });
    if let Some(url) = quote_url {
        request["quote_url"] = url.into();
    }
    if let Some(query) = gif_query {
        request["gif_query"] = query.into();
    }
    request
}

/// The request that has Comma post `text` at once. The `autopilot` token with `press: "post"` is
/// what lets Comma press Post, for this caller only.
#[must_use]
pub fn post_request(text: &str, quote_url: Option<&str>, gif_query: Option<&str>) -> Value {
    let mut request = serde_json::json!({
        "text": text,
        "mode": if quote_url.is_some() { "quote" } else { "post" },
        "autopilot": "posts",
        "press": "post",
    });
    if let Some(url) = quote_url {
        request["quote_url"] = url.into();
    }
    if let Some(query) = gif_query {
        request["gif_query"] = query.into();
    }
    request
}

/// X's limits on what a post can carry: pictures up to 5 MB, a GIF up to 15 MB.
const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
const MAX_GIF_BYTES: usize = 15 * 1024 * 1024;

/// A file of his for Comma to attach: `{name, mime, base64}`. Only pictures and GIFs.
///
/// # Errors
/// The file is not a picture X takes, is too large, or cannot be read.
pub fn media_upload(path: &str) -> Result<Value, String> {
    use base64::Engine as _;
    let file = crate::store::MediaFile {
        project: String::new(),
        path: path.to_owned(),
        kind: String::new(),
        why: String::new(),
    };
    let mime = file
        .mime()
        .filter(|mime| mime.starts_with("image/"))
        .ok_or_else(|| "only PNG, JPEG, WebP and GIF files can be attached".to_owned())?;
    let bytes = std::fs::read(path).map_err(|error| error.to_string())?;
    let limit = if mime == "image/gif" {
        MAX_GIF_BYTES
    } else {
        MAX_IMAGE_BYTES
    };
    if bytes.len() > limit {
        return Err(format!(
            "{} KB is over X's {} MB limit",
            bytes.len() / 1024,
            limit / (1024 * 1024)
        ));
    }
    let name = std::path::Path::new(path).file_name().map_or_else(
        || "media".to_owned(),
        |name| name.to_string_lossy().into_owned(),
    );
    Ok(serde_json::json!({
        "name": name,
        "mime": mime,
        "base64": base64::engine::general_purpose::STANDARD.encode(&bytes),
    }))
}

/// The request that has Comma send `text` as a reply to `post_id`. The `autopilot` token is what
/// lets Comma press Reply; no other request ever carries it.
#[must_use]
pub fn reply_request(post_id: &str, text: &str) -> Value {
    serde_json::json!({
        "text": text,
        "mode": "reply",
        "in_reply_to": post_id,
        "autopilot": "replies",
    })
}

/// Unique handles of the authors a reply went to, lowercase, for the once-a-day rule.
#[must_use]
pub fn lowercase_set<'a>(handles: impl IntoIterator<Item = &'a str>) -> HashSet<String> {
    handles.into_iter().map(str::to_lowercase).collect()
}

/// The user's local day of `at`, as a number that grows by one a day.
#[must_use]
pub fn local_day(at: DateTime<Utc>, offset_minutes: i32) -> i32 {
    local(at, offset_minutes).0.num_days_from_ce()
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_missing_button_is_said_in_plain_words() {
        assert_eq!(
            super::press_failure("Schedule", "Not scheduled: No \"Schedule post\" button."),
            "X showed no Schedule button. Nothing was posted."
        );
        assert_eq!(
            super::press_failure("Reply", "the page timed out"),
            "Comma could not press Reply: the page timed out"
        );
    }

    use chrono::TimeZone;

    use super::*;

    fn ist(day: u32, hour: u32, minute: u32) -> DateTime<Utc> {
        // IST is UTC+5:30.
        Utc.with_ymd_and_hms(2026, 12, day, hour, minute, 0)
            .unwrap()
            - TimeDelta::minutes(330)
    }

    #[test]
    fn a_slot_is_an_hour_out_on_a_quarter_mark() {
        let settings = PostSettings::default();
        let now = ist(12, 10, 7);
        let slot = plan_slot(now, &[], &settings, 2, &Timing::any()).unwrap();
        assert_eq!(slot, ist(12, 11, 15));
        assert!(slot - now >= MIN_LEAD);
    }

    #[test]
    fn the_lead_cannot_be_set_under_an_hour() {
        let settings = PostSettings {
            lead_minutes: 5,
            ..PostSettings::default()
        };
        let now = ist(12, 10, 0);
        assert!(plan_slot(now, &[], &settings, 2, &Timing::any()).unwrap() - now >= MIN_LEAD);
    }

    #[test]
    fn slots_stay_inside_nine_to_eleven_at_night() {
        let settings = PostSettings::default();
        // 22:30 plus an hour is 23:30, outside the window: the next slot is tomorrow at 09:00.
        assert_eq!(
            plan_slot(ist(12, 22, 30), &[], &settings, 2, &Timing::any()).unwrap(),
            ist(13, 9, 0)
        );
        // Small hours too.
        assert_eq!(
            plan_slot(ist(12, 3, 0), &[], &settings, 2, &Timing::any()).unwrap(),
            ist(12, 9, 0)
        );
        // 22:00 plus an hour is 23:00, which is still inside.
        assert_eq!(
            plan_slot(ist(12, 22, 0), &[], &settings, 2, &Timing::any()).unwrap(),
            ist(12, 23, 0)
        );
    }

    #[test]
    fn posts_are_three_hours_apart() {
        let settings = PostSettings::default();
        let busy = [ist(12, 12, 0)];
        let slot = plan_slot(ist(12, 10, 0), &busy, &settings, 2, &Timing::any()).unwrap();
        assert_eq!(slot, ist(12, 15, 0));
        // Both sides of an existing post.
        let before = plan_slot(
            ist(12, 6, 0),
            &[ist(12, 12, 0)],
            &settings,
            2,
            &Timing::any(),
        )
        .unwrap();
        assert_eq!(before, ist(12, 9, 0));
    }

    #[test]
    fn at_most_three_a_day() {
        let settings = PostSettings::default();
        let busy = [ist(12, 9, 0), ist(12, 12, 0), ist(12, 15, 0)];
        // The day is full: the next slot is the next morning.
        assert_eq!(
            plan_slot(ist(12, 8, 0), &busy, &settings, 2, &Timing::any()).unwrap(),
            ist(13, 9, 0)
        );
    }

    #[test]
    fn quiet_hours_say_when_the_sending_hours_open_again() {
        // The defaults: replies go out from 09:30 to 22:30 on his clock.
        let settings = ReplySettings::default();
        assert_eq!(quiet_until(ist(12, 12, 0), &settings), None);
        assert_eq!(quiet_until(ist(12, 9, 30), &settings), None);
        assert_eq!(quiet_until(ist(12, 22, 30), &settings), None);
        // Late evening: tomorrow at 09:30.
        let (opens, clock) = quiet_until(ist(12, 23, 10), &settings).unwrap();
        assert_eq!((opens, clock.as_str()), (ist(13, 9, 30), "09:30"));
        // Before the hours open: today at 09:30.
        let (opens, clock) = quiet_until(ist(12, 6, 45), &settings).unwrap();
        assert_eq!((opens, clock.as_str()), (ist(12, 9, 30), "09:30"));
        // It agrees with the pacing rule that stops a send.
        assert_eq!(
            reply_pacing(ist(12, 23, 10), &[], &settings),
            Some("outside the sending hours")
        );
        assert_eq!(reply_pacing(ist(12, 12, 0), &[], &settings), None);
        // Hours that cannot be read are not called quiet.
        let unreadable = ReplySettings {
            window_start: "soon".to_owned(),
            ..ReplySettings::default()
        };
        assert_eq!(quiet_until(ist(12, 23, 10), &unreadable), None);
    }

    #[test]
    fn replies_are_paced() {
        let settings = ReplySettings::default();
        let now = ist(12, 12, 0);
        assert_eq!(reply_pacing(now, &[], &settings), None);
        assert_eq!(
            reply_pacing(now, &[now - TimeDelta::minutes(2)], &settings),
            Some("too soon after the last reply")
        );
        // Two an hour: the third waits.
        let two = [now - TimeDelta::minutes(50), now - TimeDelta::minutes(35)];
        assert_eq!(
            reply_pacing(now, &two, &settings),
            Some("the hour's replies are used")
        );
        assert_eq!(reply_pacing(now, &two[..1], &settings), None);
        // Eight a day: the ninth waits, however long ago the last was.
        let day: Vec<_> = (0..8)
            .map(|n| ist(12, 9, 30) + TimeDelta::minutes(n * 5))
            .collect();
        assert_eq!(
            reply_pacing(now, &day, &settings),
            Some("the day's replies are used")
        );
        assert_eq!(reply_pacing(now, &day[..7], &settings), None);
        // Yesterday's replies do not count today.
        let yesterday: Vec<_> = (0..8)
            .map(|n| ist(11, 12, 0) + TimeDelta::minutes(n * 5))
            .collect();
        assert_eq!(reply_pacing(now, &yesterday, &settings), None);
        // Sends only between 09:30 and 22:30.
        assert_eq!(
            reply_pacing(ist(12, 3, 0), &[], &settings),
            Some("outside the sending hours")
        );
        assert_eq!(
            reply_pacing(ist(12, 9, 29), &[], &settings),
            Some("outside the sending hours")
        );
        assert_eq!(reply_pacing(ist(12, 9, 30), &[], &settings), None);
        assert_eq!(reply_pacing(ist(12, 22, 30), &[], &settings), None);
        assert_eq!(
            reply_pacing(ist(12, 22, 31), &[], &settings),
            Some("outside the sending hours")
        );
    }

    #[test]
    fn one_reply_to_an_author_a_day_in_auto() {
        let settings = ReplySettings::default();
        let now = ist(12, 15, 0);
        let sent = [(ist(12, 10, 0), "Xenovacom".to_owned())];
        assert_eq!(
            author_pacing(now, &sent, "xenovacom", &settings),
            Some("already replied to this author today")
        );
        assert_eq!(author_pacing(now, &sent, "someone", &settings), None);
        // Yesterday's reply to the same author does not count.
        let old = [(ist(11, 10, 0), "xenovacom".to_owned())];
        assert_eq!(author_pacing(now, &old, "xenovacom", &settings), None);
    }

    #[test]
    fn windows_are_checked_at_start_up() {
        assert!(Settings::default().validate().is_ok());
        let mut settings = Settings::default();
        settings.posts.window_start = "9am".to_owned();
        assert!(settings.validate().is_err());
        assert_eq!(minutes_of_day("24:00"), Some(1440));
        assert_eq!(minutes_of_day("24:30"), None);
    }

    fn input() -> PostInput<'static> {
        PostInput {
            kind: SourceKind::News,
            age_at_slot: Some(TimeDelta::hours(3)),
            story_taken: false,
            copied_from: None,
            house_rules: None,
            rested: TimeDelta::hours(1),
            held: false,
        }
    }

    fn failed_names(checks: &[Check]) -> Vec<&str> {
        checks
            .iter()
            .filter(|check| !check.passed)
            .map(|check| check.name.as_str())
            .collect()
    }

    #[test]
    fn a_clean_fresh_draft_passes_every_check() {
        let checks = post_checks(&input(), &PostSettings::default());
        assert!(failed_names(&checks).is_empty(), "{checks:?}");
        assert_eq!(checks.len(), 5);
    }

    #[test]
    fn a_young_or_held_draft_waits() {
        let settings = PostSettings::default();
        let mut young = input();
        young.rested = TimeDelta::minutes(10);
        assert_eq!(failed_names(&post_checks(&young, &settings)), ["rested"]);
        let mut held = input();
        held.held = true;
        assert_eq!(failed_names(&post_checks(&held, &settings)), ["rested"]);
    }

    #[test]
    fn posting_now_keeps_the_window_the_gap_and_the_day() {
        let settings = PostSettings::default();
        assert!(may_post_now(
            ist(12, 10, 0),
            &[],
            &settings,
            1,
            &Timing::any()
        ));
        assert!(!may_post_now(
            ist(12, 3, 0),
            &[],
            &settings,
            1,
            &Timing::any()
        ));
        assert!(!may_post_now(
            ist(12, 10, 0),
            &[ist(12, 9, 0)],
            &settings,
            3,
            &Timing::any()
        ));
        assert!(!may_post_now(
            ist(12, 20, 0),
            &[ist(12, 9, 0)],
            &settings,
            1,
            &Timing::any()
        ));
        assert!(may_post_now(
            ist(12, 20, 0),
            &[ist(12, 9, 0)],
            &settings,
            2,
            &Timing::any()
        ));
    }

    #[test]
    fn each_check_stops_a_draft() {
        let settings = PostSettings::default();
        let fails = |input: &PostInput<'_>| failed_names(&post_checks(input, &settings)).join(",");
        let mut copied = input();
        copied.copied_from = Some("123");
        assert_eq!(fails(&copied), "duplicate");
        let mut taken = input();
        taken.story_taken = true;
        assert_eq!(fails(&taken), "one_per_story");
        let mut rude = input();
        rude.house_rules = Some("begs for engagement".to_owned());
        assert_eq!(fails(&rude), "house_rules");
    }

    #[test]
    fn news_goes_stale_but_episodes_do_not() {
        let settings = PostSettings::default();
        let mut news = input();
        news.age_at_slot = Some(TimeDelta::hours(25));
        assert_eq!(failed_names(&post_checks(&news, &settings)), ["fresh"]);
        let mut reaction = input();
        reaction.kind = SourceKind::XPost;
        reaction.age_at_slot = Some(TimeDelta::hours(13));
        assert_eq!(failed_names(&post_checks(&reaction, &settings)), ["fresh"]);
        let mut episode = input();
        episode.kind = SourceKind::Episode;
        episode.age_at_slot = Some(TimeDelta::days(60));
        assert_eq!(
            failed_names(&post_checks(&episode, &settings)),
            [] as [&str; 0]
        );
        let mut unknown = input();
        unknown.age_at_slot = None;
        assert_eq!(failed_names(&post_checks(&unknown, &settings)), ["fresh"]);
    }

    static FITS: Verdict = Verdict {
        unsupported: None,
        fits: Some(true),
        noise: Some(false),
        understood: Some(true),
        sensible: Some(true),
        spelling: None,
        why: String::new(),
    };

    fn reply<'a>(text: &'a str, post: &'a str) -> ReplyInput<'a> {
        ReplyInput {
            reply: text,
            kind: "take",
            post_text: post,
            source: post,
            notes: &[],
            first_frame_only: false,
            verdict: &FITS,
            post_sensitive: Some(false),
            age: TimeDelta::minutes(20),
            thread_replied: false,
            copied_from: None,
            house_rules: None,
            recent_replies: &[],
        }
    }

    #[test]
    fn an_opener_is_not_reused_within_twenty_replies() {
        let earlier = ["the 7B size matters for laptops".to_owned()];
        let mut again = reply(
            "The 7B size is what makes it usable on a laptop GPU",
            "Qwen released a 7B model",
        );
        again.recent_replies = &earlier;
        let checks = reply_checks(&again, &ReplySettings::default());
        assert_eq!(failed_names(&checks), ["varied_opener"]);
    }

    #[test]
    fn a_specific_reply_to_an_ordinary_post_passes() {
        let checks = reply_checks(
            &reply(
                "The 7B size is what makes it usable on a laptop GPU",
                "Qwen released a new 7B model today",
            ),
            &ReplySettings::default(),
        );
        assert!(failed_names(&checks).is_empty(), "{checks:?}");
    }

    #[test]
    fn replies_that_say_nothing_do_not_go_out_and_a_short_reaction_does() {
        let settings = ReplySettings::default();
        for empty in ["Real", "same.", "Interested!", "so true", "Great post"] {
            let checks = reply_checks(&reply(empty, "Qwen released a model"), &settings);
            assert!(failed_names(&checks).contains(&"adds_something"), "{empty}");
        }
        let mut heck = reply("Wadu heck", "Qwen released a model");
        heck.kind = "reaction";
        assert_eq!(
            failed_names(&reply_checks(&heck, &settings)),
            ["says_something"]
        );
    }

    #[test]
    fn the_kalshi_reply_is_empty_awe_and_a_real_point_after_his_catchphrase_passes() {
        let post = "JUST IN: Southwest Airlines now has 111 planes equipped with SpaceX's Starlink";
        let settings = ReplySettings::default();
        for text in [
            "Wadu heck 111 planes is a crazy number",
            "111 planes is a crazy number",
        ] {
            let mut sent = reply(text, post);
            sent.kind = "reaction";
            let found = reply_checks(&sent, &settings);
            assert_eq!(failed_names(&found), ["says_something"], "{text}");
            // The judge saw no understanding of what 111 means for Southwest, and no sense.
            let lost = Verdict {
                understood: Some(false),
                sensible: Some(false),
                ..FITS.clone()
            };
            sent.verdict = &lost;
            let found = reply_checks(&sent, &settings);
            let names = failed_names(&found);
            assert!(names.contains(&"judge_understood"), "{names:?}");
            assert!(names.contains(&"judge_sensible"), "{names:?}");
        }
        let source = "JUST IN: Southwest Airlines now has 111 planes equipped with SpaceX's Starlink. Southwest flies roughly 800 planes";
        for text in [
            "Wadu heck 111 of roughly 800 is barely an eighth, curious how long the whole fleet takes",
            "111 of roughly 800 is barely an eighth, curious how long the whole fleet takes",
        ] {
            let mut good = reply(text, post);
            good.kind = "reaction";
            good.source = source;
            assert!(
                failed_names(&reply_checks(&good, &settings)).is_empty(),
                "{text}"
            );
        }
    }

    #[test]
    fn a_number_from_the_notes_counts_as_in_the_source() {
        let settings = ReplySettings::default();
        let post = "Everyone chases bookmarks to beat the algorithm";
        let text = "Bookmarks weigh 0 in the code, a copy-link share 20";
        let bare = reply(text, post);
        let source = crate::engine::reply::user_prompt("a", post, "", &[], &[]);
        let grounded = ReplyInput {
            source: &source,
            ..reply(text, post)
        };
        let names =
            |input: &ReplyInput<'_>| failed_names(&reply_checks(input, &settings)).join(",");
        assert!(names(&bare).contains("numbers_in_source"));
        assert!(!names(&grounded).contains("numbers_in_source"));
    }

    #[test]
    fn an_unseen_video_lets_a_reaction_through_only_when_the_words_carry_the_post() {
        let settings = ReplySettings::default();
        let understood = |input: &ReplyInput<'_>| {
            !failed_names(&reply_checks(input, &settings)).contains(&"understood")
        };
        let text = "skipping the re-explain part is the real win lol";
        let wordy = "Codex builds the login screen. Claude records the demo. You skip the part where you explain the whole project again.";
        let video = ["has a video I can't see".to_owned()];
        let mut reaction = reply(text, wordy);
        reaction.kind = "reaction";
        reaction.notes = &video;
        assert!(understood(&reaction), "a reaction to words that carry the post");
        let mut take = reply(text, wordy);
        take.notes = &video;
        assert!(!understood(&take), "a take needs the video itself");
        let mut short = reply(text, "watch this \u{1f525}");
        short.kind = "reaction";
        short.notes = &video;
        assert!(!understood(&short), "a few words cannot carry a video");
        let both = ["has a video I can't see".to_owned(), "has an image I can't see".to_owned()];
        let mut picture = reply(text, wordy);
        picture.kind = "reaction";
        picture.notes = &both;
        assert!(!understood(&picture), "an unseen picture still stops it");
    }

    #[test]
    fn replies_stop_at_each_risk() {
        let settings = ReplySettings::default();
        let text = "The 7B size is what makes it usable on a laptop GPU";
        let post = "Qwen released a new 7B model today";
        let fails =
            |input: &ReplyInput<'_>| failed_names(&reply_checks(input, &settings)).join(",");
        let mut late = reply(text, post);
        late.age = TimeDelta::minutes(31);
        assert_eq!(fails(&late), "in_time");
        let notes = ["has an image I can't see".to_owned()];
        let mut blind = reply(text, post);
        blind.notes = &notes;
        assert_eq!(fails(&blind), "understood");
        let mut frame = reply(text, post);
        frame.first_frame_only = true;
        assert_eq!(fails(&frame), "understood");
        frame.kind = "reaction";
        frame.reply = "That GPU fan is screaming";
        assert_eq!(fails(&frame), "");
        assert_eq!(
            fails(&reply(
                text,
                "RIP to a legend, died today, the 7B model guy"
            )),
            "not_sensitive"
        );
        // A take on a post outside his niche: only a short reaction fits there.
        assert_eq!(
            fails(&reply(
                "The 7B part is overrated",
                "The 7B team won the cup"
            )),
            "in_niche"
        );
        assert_eq!(
            fails(&reply(text, "Giveaway: win a laptop with a 7B model")),
            "not_sensitive"
        );
        let mut judged_sensitive = reply(text, post);
        judged_sensitive.post_sensitive = Some(true);
        assert_eq!(fails(&judged_sensitive), "not_sensitive");
        let mention = reply("@someone the 7B size is what makes it usable", post);
        assert_eq!(fails(&mention), "clean");
        let dash = reply("The 7B size \u{2014} usable on a laptop", post);
        assert_eq!(fails(&dash), "clean");
        let mut thread = reply(text, post);
        thread.thread_replied = true;
        assert_eq!(fails(&thread), "one_per_thread");
        let mut odd = reply(text, post);
        odd.kind = "experience";
        assert_eq!(fails(&odd), "adds_something");
        let invented = reply("The 9B size is what makes it usable", post);
        assert_eq!(fails(&invented), "numbers_in_source");
        let off = Verdict {
            fits: Some(false),
            ..FITS.clone()
        };
        let mut misfit = reply(text, post);
        misfit.verdict = &off;
        assert_eq!(fails(&misfit), "judge_fits");
        let spam = Verdict {
            noise: Some(true),
            ..FITS.clone()
        };
        let mut noisy = reply(text, post);
        noisy.verdict = &spam;
        assert_eq!(fails(&noisy), "judge_noise");
    }

    #[test]
    fn grief_religion_and_culture_war_are_sensitive_and_politics_or_a_figure_of_speech_is_not() {
        assert_eq!(
            sensitive_word("He was sued last week").as_deref(),
            Some("sued")
        );
        assert_eq!(sensitive_word("This model shows great breadth"), None);
        assert_eq!(sensitive_word("for God's sake ship the fix"), None);
        assert_eq!(sensitive_word("loading the adapter"), None);
        assert!(sensitive_word("RIP to a legend, he died today").is_some());
        assert!(sensitive_word("The woke mob is at it again").is_some());
        // Politics moves the markets he follows: the judge decides, not a list.
        assert_eq!(
            sensitive_word("SEC delays the ETF decision until after the election"),
            None
        );
        assert_eq!(sensitive_word("Tariffs on chips start Monday"), None);
    }

    #[test]
    fn a_reply_that_drags_his_niche_into_an_unrelated_post_does_not_fit() {
        let post = "BREAKING: Obama says America's past 'national unity' was because it excluded women, minorities, and poor people";
        let sent = "as a dev, i see the same pattern in tech cultures\u{2014}team talks about unity while ignoring underrepresented voices.";
        // The judge says it does not follow from the post.
        let forced = Verdict {
            fits: Some(false),
            why: "it drags tech into a post about politics".to_owned(),
            ..FITS.clone()
        };
        let mut input = reply(sent, post);
        input.verdict = &forced;
        let checks = reply_checks(&input, &ReplySettings::default());
        let failed = failed_names(&checks);
        assert_eq!(failed.first(), Some(&"judge_fits"));
        assert!(!failed.contains(&"not_sensitive"));
        assert!(failed.contains(&"forced_niche"));
        assert!(failed.contains(&"clean"));
        assert_eq!(
            forced_niche("In tech we ship it anyway").as_deref(),
            Some("in tech we")
        );
        assert_eq!(forced_niche("That is wild"), None);
    }

    #[test]
    fn freshness_and_a_soft_author_penalty_choose_the_target() {
        // A 20K-view post at 25 minutes from an author answered twice this hour, and a 1.5K-view
        // post at 4 minutes: the fresh one wins. Alone, the big one still wins.
        let kalshi = target_score(20_000, 0, 25, 2, false);
        let fresh = target_score(1_500, 0, 4, 0, false);
        assert!(fresh > kalshi);
        assert!(target_score(20_000, 0, 25, 0, false) > fresh);
        // A crowded thread counts against a post.
        assert!(target_score(1_500, 40, 4, 0, false) < fresh);
    }

    #[test]
    fn a_mutuals_post_outranks_a_faster_strangers_post_within_the_bonus() {
        // 3x the views per minute is inside the bonus; 10x is not.
        let mutual = target_score(400, 0, 10, 0, true);
        assert!(mutual > target_score(1_200, 0, 10, 0, false));
        assert!(mutual < target_score(4_000, 0, 10, 0, false));
    }

    #[test]
    fn the_gap_between_replies_varies_between_20_and_40_minutes() {
        let settings = ReplySettings {
            window_start: "00:00".to_owned(),
            window_end: "24:00".to_owned(),
            per_hour: 100,
            ..ReplySettings::default()
        };
        let mut gaps = std::collections::BTreeSet::new();
        for second in 0..60 {
            let last = Utc.with_ymd_and_hms(2027, 1, 3, 4, 45, second).unwrap();
            assert_eq!(
                reply_pacing(last + TimeDelta::minutes(19), &[last], &settings),
                Some("too soon after the last reply")
            );
            assert_eq!(
                reply_pacing(last + TimeDelta::minutes(41), &[last], &settings),
                None
            );
            let gap = (19..=41)
                .find(|minutes| {
                    reply_pacing(last + TimeDelta::minutes(*minutes), &[last], &settings).is_none()
                })
                .unwrap();
            assert!((20..=40).contains(&gap), "{gap}");
            gaps.insert(gap);
        }
        assert!(gaps.len() > 5, "the gap is not drawn at random: {gaps:?}");
    }

    #[test]
    fn only_the_autopilot_requests_carry_the_token() {
        let at = Utc.with_ymd_and_hms(2027, 1, 3, 4, 45, 0).unwrap();
        let schedule = schedule_request("hello", None, Some("cat"), at);
        assert_eq!(schedule["autopilot"], "posts");
        assert_eq!(schedule["schedule_at"], "2027-01-03T04:45:00Z");
        assert_eq!(schedule["mode"], "post");
        assert_eq!(schedule["gif_query"], "cat");
        let quote = schedule_request("hello", Some("https://x.com/a/status/1"), None, at);
        assert_eq!(quote["mode"], "quote");
        let post = post_request("hello", None, None);
        assert_eq!(post["autopilot"], "posts");
        assert_eq!(post["press"], "post");
        assert!(post.get("schedule_at").is_none());
        let reply = reply_request("42", "hi there");
        assert_eq!(reply["autopilot"], "replies");
        assert_eq!(reply["mode"], "reply");
        // The user's own compose paths never carry it: they only fill the composer.
        let plain = serde_json::json!({ "text": "hi", "mode": "reply", "in_reply_to": "42" });
        assert!(plain.get("autopilot").is_none());
        assert!(
            !include_str!("../xlab/publish.rs").contains("autopilot"),
            "the user's publish path must never ask Comma to press a control"
        );
    }

    #[test]
    fn posts_go_out_at_his_best_hours_and_other_days_take_one() {
        let settings = PostSettings {
            min_gap_hours: 1,
            ..PostSettings::default()
        };
        // He does best at 20:00 and 21:00 on Saturdays (the 12th of December 2026 is one).
        let timing = Timing {
            hours: vec![20, 21],
            days: vec![5],
            hours_learned: true,
            days_learned: true,
            detail: String::new(),
        };
        let slot = plan_slot(ist(12, 10, 0), &[], &settings, 2, &timing).unwrap();
        assert_eq!(slot, ist(12, 20, 0));
        assert!(!may_post_now(ist(12, 10, 0), &[], &settings, 2, &timing));
        assert!(may_post_now(
            ist(12, 21, 0),
            &[ist(12, 20, 0)],
            &settings,
            2,
            &timing
        ));
        // Sunday the 13th is not a best day: one post, then the day is full.
        assert!(may_post_now(ist(13, 20, 0), &[], &settings, 2, &timing));
        assert!(!may_post_now(
            ist(13, 21, 30),
            &[ist(13, 20, 0)],
            &settings,
            2,
            &timing
        ));
    }
}
