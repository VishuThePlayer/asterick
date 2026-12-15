//! The autopilot's timer and its routes. The decisions are in `asterick_core::autopilot`; this
//! file calls them on a clock, pauses a channel when they say so, and shows the user what the
//! autopilot did, with a mode and a switch per channel.
//!
//! # The safety layer's API (`docs/design/x-pipeline-plan-fable-review.md`, a.2)
//!
//! Each channel (`posts`, `replies`) has a mode: `"off"`, `"draft"` or `"auto"`. Draft runs the
//! whole pipeline and stops before the press: the item is logged as `skipped` with an `approval`
//! check, and Today shows it with Send (the existing send and press tasks). At most five wait;
//! no more are written until one is sent or dismissed. Auto presses, inside the limits, only
//! under a post whose account or search has `auto_reply` on, and for posts only project posts
//! that clear the bar. The off switch always wins over the mode. Draft is the default.
//!
//! `GET /api/autopilot` (the old fields stay: `posts`, `replies`, `settings`, `scheduled`,
//! `posts_next_slot`, `x_scheduled_url`, `low_reach`) now also returns:
//!
//! ```json
//! {
//!   "posts":   { "channel": "posts", "configured": true, "off": false, "paused": null,
//!                "running": true,
//!                "mode": "draft",            // effective: "off" when switched off or not configured
//!                "fell_back": null,          // why the autopilot dropped it to Draft itself, or text
//!                "writer_down": null,        // or { "why": "Relay is down", "until": null }: no model on
//!                                            // the channel's own route can write now (never the
//!                                            // local model alone: a cloud route runs without it)
//!                "quiet": null,              // replies, outside the sending hours: { "until": "09:30",
//!                                            // "at": "..." }; nothing is sent by itself, drafts wait
//!                "no_judge": null,           // or { "why", "since", "at", "left", "retry_at" }: no judge
//!                                            // strong enough answered, so replies are left for him
//!                "waiting": 0 },             // drafts waiting for his Send (at most 5)
//!   "replies": { /* same shape */ },
//!   "limits":   { /* what the autopilot works with now: toml ceilings tightened by what he set */
//!     "replies": { "per_hour": 2, "per_day": 8, "per_author_per_day": 1,
//!                  "min_gap_minutes": 20, "max_gap_minutes": 40,
//!                  "send_from": "09:30", "send_until": "22:30",
//!                  "kinds": ["add", "take", "question"], "max_age_minutes": 30,
//!                  "min_views": 1000, "min_followers": 5000,
//!                  "auto_reply_any": false },  // his switch; when stored it wins over the file
//!     "posts":   { "per_day": 2, "gap_minutes": 240, "min_score": 8.5 } },
//!   "ceilings": { /* the same shape: the values in asterick.toml; a limit may not be looser */ },
//!   "today": {                                // his day, in the configured zone
//!     "replies": { "sent": 0, "drafted": 0, "remaining": 8, "limit": 8, "waiting": 0 },
//!     "posts":   { "sent": 0, "drafted": 0, "remaining": 2, "limit": 2, "waiting": 0 } },
//!   "dry_run": false,                         // [autopilot] dry_run: nothing is pressed on X
//!   "auto_falls_back_at": "..."               // last `seen` + 18 h: when Auto drops to Draft unless
//!                                             // he opens X Manager first; null before the first `seen`
//! }
//! ```
//!
//! Limits are looser when a send hour opens earlier, a gap is shorter, a count is higher, a kind
//! is added, the post may be older, or the reach is lower. A body above the ceilings is refused
//! with 422 and nothing is stored.
//!
//! * `PUT /api/autopilot/{channel}/mode` with `{"mode": "off" | "draft" | "auto"}`: 204. Draft and
//!   Auto switch the channel on (and clear `fell_back`); Off is the off switch. 409 if the
//!   channel is disabled in the file.
//! * `PUT /api/autopilot/limits` with a partial body, any of the fields above, e.g.
//!   `{"replies": {"per_day": 5, "kinds": ["take"]}, "posts": {"per_day": 1}}`: 200 with the new
//!   `limits`. Unknown fields are refused.
//! * `POST /api/autopilot/stop`: both channels off and the reading of accounts off. 204.
//! * `POST /api/autopilot/seen`: "he opened X Manager"; the UI calls it when X Manager opens and
//!   about every ten minutes while it stays open. 18 hours without it drop Auto to Draft. 204.
//! * `PUT /api/authors/{handle}/auto` and `PUT /api/searches/{id}/auto` with `{"on": bool}`: 204.
//!   `GET /api/authors` lists `auto_reply` per account and `GET /api/searches` per search.
//! * `PUT /api/autopilot/{channel}/switch` (`{"on": bool}`), `POST .../resume` and
//!   `POST /api/autopilot/log/{id}/cancelled` are as before.
//!
//! A draft that waits is a log row (`GET /api/autopilot/feed`) with `status: "skipped"` and a check
//! named `approval`; in a dry run the row that would have been pressed has a check named `dry_run`
//! ("would have replied under @x: ...", "would have scheduled for 14:15") instead.

use std::sync::Arc;
use std::time::Duration;

use asterick_core::autopilot::safety::{self, ChannelMode, Limits};
use asterick_core::autopilot::{self, Channel, Hands, Settings, posts, replies};
use asterick_core::bridge::BridgeClient;
use asterick_core::engine::authors;
use asterick_core::model::{ModelClient, Purpose};
use asterick_core::providers::{Blocker, blocker};
use asterick_core::skills::SkillLibrary;
use asterick_core::store::{ChannelState, LogRow, LowReach, NoJudge, OwnHandle, Store, StoreError};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::time::MissedTickBehavior;

use crate::error::ApiError;
use crate::routes::AppState;

const TICK: Duration = Duration::from_secs(30);
/// A scheduling pass looks for a draft this often: it costs model calls only when a draft clears
/// the cheap checks.
const POSTS_EVERY: Duration = Duration::from_mins(5);
/// X's own list of scheduled posts, where the user can see and delete what the autopilot scheduled.
const X_SCHEDULED_URL: &str = "https://x.com/compose/post/unsent/scheduled";

/// Everything the loop works with.
pub struct Autopilot {
    pub store: Store,
    pub model: Arc<dyn ModelClient>,
    /// The background caller: its own browser tab, so the user's page never moves.
    pub bridge: BridgeClient,
    /// What presses Reply, Schedule and Post: Comma, or nothing in a dry run.
    pub hands: Arc<dyn Hands>,
    pub http: reqwest::Client,
    pub skills: Arc<SkillLibrary>,
    pub handle: OwnHandle,
    pub settings: Settings,
    /// The reading window: Draft mode writes only inside it.
    pub reading: asterick_core::engine::authors::Schedule,
}

/// Runs for the life of the server: settles what the checker found, schedules a post when one
/// clears every check, and sends a reply when one does.
#[allow(
    clippy::too_many_lines,
    reason = "one loop: settle, guard, the posts pass, the replies pass"
)]
pub async fn run(autopilot: Autopilot) {
    let Autopilot {
        store,
        model,
        bridge,
        hands,
        http,
        skills,
        handle,
        settings: file,
        reading,
    } = autopilot;
    tracing::info!(
        posts = file.posts.enabled,
        replies = file.replies.enabled,
        dry_run = file.dry_run,
        "autopilot works in the mode set in X Manager (Draft until chosen), unless switched off"
    );
    // Replies that passed every check while another went out, until the pace allows them.
    let ready = replies::Ready::default();
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // The first pass waits a tick, so a restart does not act before everything else is up.
    ticker.tick().await;
    let mut last_posts = None;
    loop {
        ticker.tick().await;
        let now = Utc::now();
        // The file's settings, tightened by the limits he set, and the guards that drop a channel
        // from Auto to Draft when he has not looked or the replies went unseen.
        let settings = match safety::effective(&store, &file).await {
            Ok(settings) => settings,
            Err(error) => {
                tracing::warn!(%error, "reading the autopilot's limits failed; using the file's");
                file.clone()
            }
        };
        match safety::guards(&store, now).await {
            Ok(did) => {
                for what in did {
                    tracing::warn!(what, "autopilot dropped a channel to Draft");
                }
            }
            Err(error) => tracing::warn!(%error, "the autopilot's guards failed"),
        }
        match store.autopilot_settle(now).await {
            Ok(settled) => {
                if settled.found + settled.lost > 0 {
                    tracing::info!(
                        found = settled.found,
                        lost = settled.lost,
                        "autopilot settled items"
                    );
                }
                for (channel, reason) in settled.pauses {
                    if let Err(error) = store.pause_autopilot(channel, reason).await {
                        tracing::warn!(%error, "pausing the autopilot failed");
                    }
                }
            }
            Err(error) => tracing::warn!(%error, "settling the autopilot's items failed"),
        }

        let due = last_posts.is_none_or(|at: tokio::time::Instant| at.elapsed() >= POSTS_EVERY);
        if due {
            last_posts = Some(tokio::time::Instant::now());
            let ctx = posts::Ctx {
                model: &*model,
                store: &store,
                hands: &*hands,
                http: &http,
                handle: &handle,
                settings: &settings,
            };
            match posts::tick(&ctx, now).await {
                Ok(posts::Tick::Scheduled { draft, at }) => {
                    tracing::info!(draft, %at, "autopilot scheduled a post");
                }
                Ok(posts::Tick::Posted { draft }) => {
                    tracing::info!(draft, "autopilot posted on X");
                }
                Ok(posts::Tick::Drafted { draft }) => {
                    tracing::info!(draft, "autopilot drafted a post for your approval");
                }
                Ok(posts::Tick::DryRun { draft }) => {
                    tracing::info!(draft, "dry run: a post would have been pressed");
                }
                Ok(posts::Tick::Failed(why)) => {
                    tracing::warn!(why, "autopilot's posts channel paused");
                }
                Ok(tick) => tracing::debug!(?tick, "autopilot posts pass"),
                Err(error) => tracing::warn!(%error, "autopilot posts pass failed"),
            }
        }

        let ctx = replies::Ctx {
            model: &*model,
            store: &store,
            hands: &*hands,
            bridge: &bridge,
            http: &http,
            skills: &skills,
            handle: &handle,
            settings: &settings,
            ready: &ready,
            reading: Some(reading),
        };
        match replies::tick(&ctx, Utc::now()).await {
            Ok(replies::Tick::Sent { post_id }) => tracing::info!(post_id, "autopilot replied"),
            Ok(replies::Tick::Failed(why)) => {
                tracing::warn!(why, "autopilot's replies channel paused");
            }
            Ok(replies::Tick::Skipped { post_id, why }) => {
                tracing::info!(post_id, why, "autopilot left a post for you to reply to");
            }
            Ok(replies::Tick::Drafted { post_id }) => {
                tracing::info!(post_id, "autopilot drafted a reply for your approval");
            }
            Ok(replies::Tick::DryRun { post_id }) => {
                tracing::info!(post_id, "dry run: a reply would have gone out");
            }
            Ok(tick) => tracing::trace!(?tick, "autopilot replies pass"),
            Err(error) => tracing::warn!(%error, "autopilot replies pass failed"),
        }
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/autopilot", get(panel))
        .route("/api/autopilot/{channel}/switch", put(switch))
        .route("/api/autopilot/{channel}/mode", put(set_mode))
        .route("/api/autopilot/limits", put(set_limits))
        .route("/api/autopilot/stop", post(stop))
        .route("/api/autopilot/seen", post(seen))
        .route("/api/autopilot/{channel}/resume", post(resume))
        .route("/api/autopilot/log/{id}/cancelled", post(cancelled))
}

#[derive(Serialize)]
struct ChannelView {
    channel: Channel,
    /// `enabled` in `asterick.toml`.
    configured: bool,
    #[serde(flatten)]
    state: ChannelState,
    /// Whether it is acting now: configured, switched on and not paused.
    running: bool,
    /// What it does with an item that clears every check; `off` when switched off or disabled.
    mode: ChannelMode,
    /// Why the autopilot dropped the channel from Auto to Draft itself, while it stays dropped.
    fell_back: Option<String>,
    /// Why no model on the channel's own route can write now, and until when if that is known.
    /// `null` while any step of the route can: the local model being off is no blocker then.
    writer_down: Option<Blocker>,
    /// Replies, outside the sending hours: when they open again. Nothing is sent by itself
    /// meanwhile; what is written waits as a draft.
    quiet: Option<Quiet>,
    /// No judge strong enough could read what the channel wrote, so it is left for him: why,
    /// since when, how many, and when the channel tries again. `null` while a judge answers.
    no_judge: Option<NoJudgeView>,
    /// Drafts waiting for his Send.
    waiting: usize,
}

#[derive(Serialize)]
struct Quiet {
    /// The hour the sending hours open, on his own clock: "09:30".
    until: String,
    at: chrono::DateTime<Utc>,
}

/// Why nothing can be written for a channel now: its own routes, with the state the routing page
/// shows. Replies are written on the reply route; posts on the post and project-post routes.
async fn writer_down(state: &AppState, channel: Channel) -> Option<Blocker> {
    let local_up = crate::routes::local_model_up(state).await;
    let (routes, work): (&[Purpose], &str) = match channel {
        Channel::Replies => (&[Purpose::Reply], "reply"),
        Channel::Posts => (&[Purpose::ShipLog, Purpose::Post], "post"),
    };
    let mut first = None;
    for route in routes {
        let steps = state.router.route_status(*route, local_up).await;
        match blocker(&steps, work) {
            // Any route that can write is enough.
            None => return None,
            Some(found) => first = first.or(Some(found)),
        }
    }
    first
}

#[derive(Serialize)]
struct NoJudgeView {
    #[serde(flatten)]
    alert: NoJudge,
    /// When the channel writes again to see whether a judge answers.
    retry_at: chrono::DateTime<Utc>,
}

/// What one channel did today, and has left.
#[derive(Serialize)]
struct DayView {
    sent: usize,
    drafted: usize,
    remaining: usize,
    limit: usize,
    waiting: usize,
}

#[derive(Serialize)]
struct Today {
    replies: DayView,
    posts: DayView,
}

#[derive(Serialize)]
struct Panel {
    posts: ChannelView,
    replies: ChannelView,
    settings: Settings,
    /// Scheduled on X and not yet out, soonest first.
    scheduled: Vec<LogRow>,
    /// When the next automatic post can go out.
    posts_next_slot: Option<chrono::DateTime<Utc>>,
    x_scheduled_url: &'static str,
    /// Autopilot replies that had under 5 views an hour in, out of those read at that age: the
    /// review's early sign of replies nobody sees.
    low_reach: LowReach,
    /// What the autopilot works with now, and the file's ceilings over it.
    limits: Limits,
    ceilings: Limits,
    today: Today,
    /// `[autopilot] dry_run`: nothing is pressed or opened on X.
    dry_run: bool,
    /// When a channel on Auto drops to Draft by itself for want of him opening X Manager: the
    /// last time he opened it plus 18 hours. `null` until he has opened it once.
    auto_falls_back_at: Option<chrono::DateTime<Utc>>,
}

async fn view(
    app: &AppState,
    channel: Channel,
    file: &Settings,
    effective: &Settings,
) -> Result<ChannelView, ApiError> {
    let store = &app.agent.store;
    let configured = match channel {
        Channel::Posts => file.posts.enabled,
        Channel::Replies => file.replies.enabled,
    };
    let state = store.autopilot_state(channel).await?;
    let quiet = (channel == Channel::Replies)
        .then(|| autopilot::quiet_until(Utc::now(), &effective.replies))
        .flatten()
        .map(|(at, until)| Quiet { until, at });
    Ok(ChannelView {
        channel,
        configured,
        writer_down: writer_down(app, channel).await,
        quiet,
        running: configured && !state.off && state.paused.is_none(),
        mode: safety::mode_of(store, file, channel).await?,
        fell_back: store.autopilot_fell_back(channel).await?,
        no_judge: store
            .autopilot_no_judge(channel)
            .await?
            .map(|alert| NoJudgeView {
                retry_at: alert.at + replies::JUDGE_RETRY,
                alert,
            }),
        waiting: store.autopilot_waiting(channel, Utc::now()).await?,
        state,
    })
}

async fn day(
    store: &Store,
    channel: Channel,
    (limit, offset_minutes): (u32, i32),
    now: chrono::DateTime<Utc>,
) -> Result<DayView, ApiError> {
    let counts = store
        .autopilot_day_counts(channel, safety::day_start(now, offset_minutes))
        .await?;
    let limit = limit as usize;
    Ok(DayView {
        sent: counts.sent,
        drafted: counts.drafted,
        remaining: limit.saturating_sub(counts.sent),
        limit,
        waiting: store.autopilot_waiting(channel, now).await?,
    })
}

async fn panel(State(state): State<AppState>) -> Result<Json<Panel>, ApiError> {
    let store = &state.agent.store;
    let file = autopilot::published_settings();
    let settings = safety::effective(store, &file).await?;
    let outlook = crate::xpages::posts_outlook(&state).await?;
    let now = Utc::now();
    let today = Today {
        replies: day(
            store,
            Channel::Replies,
            (
                settings.replies.per_day,
                settings.replies.utc_offset_minutes,
            ),
            now,
        )
        .await?,
        posts: day(
            store,
            Channel::Posts,
            (
                settings.posts.project_per_day,
                settings.posts.utc_offset_minutes,
            ),
            now,
        )
        .await?,
    };
    Ok(Json(Panel {
        posts: view(&state, Channel::Posts, &file, &settings).await?,
        replies: view(&state, Channel::Replies, &file, &settings).await?,
        limits: settings.limits(),
        ceilings: file.limits(),
        today,
        dry_run: file.dry_run,
        scheduled: store.autopilot_scheduled_list().await?,
        posts_next_slot: outlook.next_slot,
        settings: file,
        x_scheduled_url: X_SCHEDULED_URL,
        low_reach: store.low_reach_replies().await?,
        auto_falls_back_at: store
            .autopilot_seen()
            .await?
            .map(|seen| seen + safety::UNSEEN_FALLBACK),
    }))
}

fn channel_of(name: &str) -> Result<Channel, ApiError> {
    Channel::parse(name)
        .ok_or_else(|| StoreError::Invalid(format!("unknown channel {name:?}")).into())
}

#[derive(Deserialize)]
struct Switch {
    on: bool,
}

/// The user's off switch for one channel. Switching on does not clear a pause.
async fn switch(
    State(state): State<AppState>,
    Path(channel): Path<String>,
    Json(body): Json<Switch>,
) -> Result<StatusCode, ApiError> {
    let channel = channel_of(&channel)?;
    let settings = autopilot::published_settings();
    let configured = match channel {
        Channel::Posts => settings.posts.enabled,
        Channel::Replies => settings.replies.enabled,
    };
    if body.on && !configured {
        return Err(ApiError::Conflict(
            "this channel is disabled in asterick.toml".to_owned(),
        ));
    }
    state
        .agent
        .store
        .set_autopilot_off(channel, !body.on)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Lets a channel that paused itself act again, after the user has looked at why.
async fn resume(
    State(state): State<AppState>,
    Path(channel): Path<String>,
) -> Result<StatusCode, ApiError> {
    state
        .agent
        .store
        .resume_autopilot(channel_of(&channel)?)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// "I deleted it on X": a scheduled post the user removed from X's list, noted at once.
async fn cancelled(
    State(state): State<AppState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    if state.agent.store.autopilot_cancelled(id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StoreError::Invalid("that post is not waiting on X".to_owned()).into())
    }
}

#[derive(Deserialize)]
struct ModeBody {
    mode: ChannelMode,
}

/// `PUT /api/autopilot/{channel}/mode`: Off, Draft or Auto.
async fn set_mode(
    State(state): State<AppState>,
    Path(channel): Path<String>,
    Json(body): Json<ModeBody>,
) -> Result<StatusCode, ApiError> {
    let channel = channel_of(&channel)?;
    let file = autopilot::published_settings();
    let configured = match channel {
        Channel::Posts => file.posts.enabled,
        Channel::Replies => file.replies.enabled,
    };
    if body.mode != ChannelMode::Off && !configured {
        return Err(ApiError::Conflict(
            "this channel is disabled in asterick.toml".to_owned(),
        ));
    }
    state
        .agent
        .store
        .set_autopilot_mode(channel, body.mode)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// What the UI may change in the replies' limits; a missing field is left as it is.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct ReplyPatch {
    per_hour: Option<u32>,
    per_day: Option<u32>,
    per_author_per_day: Option<u32>,
    min_gap_minutes: Option<i64>,
    max_gap_minutes: Option<i64>,
    send_from: Option<String>,
    send_until: Option<String>,
    kinds: Option<Vec<String>>,
    max_age_minutes: Option<i64>,
    min_views: Option<i64>,
    min_followers: Option<i64>,
    auto_reply_any: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct PostPatch {
    per_day: Option<u32>,
    gap_minutes: Option<i64>,
    min_score: Option<f64>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct LimitsPatch {
    replies: Option<ReplyPatch>,
    posts: Option<PostPatch>,
}

impl LimitsPatch {
    fn apply(self, mut limits: Limits, stored_any: Option<bool>) -> Limits {
        // Saving other limits must not freeze the file's value as his own choice.
        limits.replies.auto_reply_any = stored_any;
        if let Some(patch) = self.replies {
            let replies = &mut limits.replies;
            replies.per_hour = patch.per_hour.unwrap_or(replies.per_hour);
            replies.per_day = patch.per_day.unwrap_or(replies.per_day);
            replies.per_author_per_day = patch
                .per_author_per_day
                .unwrap_or(replies.per_author_per_day);
            replies.min_gap_minutes = patch.min_gap_minutes.unwrap_or(replies.min_gap_minutes);
            replies.max_gap_minutes = patch.max_gap_minutes.unwrap_or(replies.max_gap_minutes);
            replies.send_from = patch.send_from.unwrap_or_else(|| replies.send_from.clone());
            replies.send_until = patch
                .send_until
                .unwrap_or_else(|| replies.send_until.clone());
            replies.kinds = patch.kinds.unwrap_or_else(|| replies.kinds.clone());
            replies.max_age_minutes = patch.max_age_minutes.unwrap_or(replies.max_age_minutes);
            replies.min_views = patch.min_views.unwrap_or(replies.min_views);
            replies.min_followers = patch.min_followers.unwrap_or(replies.min_followers);
            if patch.auto_reply_any.is_some() {
                replies.auto_reply_any = patch.auto_reply_any;
            }
        }
        if let Some(patch) = self.posts {
            let posts = &mut limits.posts;
            posts.per_day = patch.per_day.unwrap_or(posts.per_day);
            posts.gap_minutes = patch.gap_minutes.unwrap_or(posts.gap_minutes);
            posts.min_score = patch.min_score.unwrap_or(posts.min_score);
        }
        limits
    }
}

/// `PUT /api/autopilot/limits`: sets limits at or below the file's ceilings, or refuses them all.
async fn set_limits(
    State(state): State<AppState>,
    Json(patch): Json<LimitsPatch>,
) -> Result<Json<Limits>, ApiError> {
    let store = &state.agent.store;
    let file = autopilot::published_settings();
    let ceilings = file.limits();
    let now = safety::effective(store, &file).await?.limits();
    let stored_any = store
        .autopilot_limits()
        .await?
        .and_then(|stored| stored.replies.auto_reply_any);
    let wanted = patch.apply(now, stored_any);
    wanted
        .within(&ceilings)
        .map_err(|why| ApiError::from(StoreError::Invalid(why)))?;
    store.set_autopilot_limits(&wanted).await?;
    Ok(Json(wanted))
}

/// `POST /api/autopilot/stop`: the kill switch. Both channels off, and the reading of accounts off.
async fn stop(State(state): State<AppState>) -> Result<StatusCode, ApiError> {
    let store = &state.agent.store;
    for channel in Channel::ALL {
        store.set_autopilot_off(channel, true).await?;
    }
    authors::switch(store, false).await?;
    tracing::warn!("autopilot: stop everything pressed; both channels and the reading are off");
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/autopilot/seen`: he has X Manager open. Eighteen hours without it drop Auto to Draft.
async fn seen(State(state): State<AppState>) -> Result<StatusCode, ApiError> {
    state.agent.store.autopilot_mark_seen(Utc::now()).await?;
    Ok(StatusCode::NO_CONTENT)
}
