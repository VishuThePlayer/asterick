//! The autopilot's timer and its routes. The decisions are in `asterick_core::autopilot`; this
//! file calls them on a clock, pauses a channel when they say so, and shows the user what the
//! autopilot did, with a switch per channel.

use std::sync::Arc;
use std::time::Duration;

use asterick_core::autopilot::{self, Channel, Settings, posts, replies};
use asterick_core::bridge::BridgeClient;
use asterick_core::model::ModelClient;
use asterick_core::skills::SkillLibrary;
use asterick_core::store::{ChannelState, LogRow, OwnHandle, Store, StoreError};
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
const LOG_LIMIT: usize = 100;

/// Everything the loop works with.
pub struct Autopilot {
    pub store: Store,
    pub model: Arc<dyn ModelClient>,
    /// The background caller: its own browser tab, so the user's page never moves.
    pub bridge: BridgeClient,
    pub http: reqwest::Client,
    pub skills: Arc<SkillLibrary>,
    pub handle: OwnHandle,
    pub settings: Settings,
}

/// Runs for the life of the server: settles what the checker found, schedules a post when one
/// clears every check, and sends a reply when one does.
pub async fn run(autopilot: Autopilot) {
    let Autopilot {
        store,
        model,
        bridge,
        http,
        skills,
        handle,
        settings,
    } = autopilot;
    tracing::info!(
        posts = settings.posts.enabled,
        replies = settings.replies.enabled,
        "autopilot is on unless switched off in X Manager"
    );
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // The first pass waits a tick, so a restart does not act before everything else is up.
    ticker.tick().await;
    let mut last_posts = None;
    loop {
        ticker.tick().await;
        let now = Utc::now();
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
                hands: &bridge,
                http: &http,
                handle: &handle,
                settings: &settings,
            };
            match posts::tick(&ctx, now).await {
                Ok(posts::Tick::Scheduled { draft, at }) => {
                    tracing::info!(draft, %at, "autopilot scheduled a post");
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
            hands: &bridge,
            bridge: &bridge,
            http: &http,
            skills: &skills,
            handle: &handle,
            settings: &settings,
        };
        match replies::tick(&ctx, Utc::now()).await {
            Ok(replies::Tick::Sent { post_id }) => tracing::info!(post_id, "autopilot replied"),
            Ok(replies::Tick::Failed(why)) => {
                tracing::warn!(why, "autopilot's replies channel paused");
            }
            Ok(replies::Tick::Skipped { post_id, why }) => {
                tracing::info!(post_id, why, "autopilot left a post for you to reply to");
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
}

/// Which gate the posts channel runs under.
#[derive(Serialize)]
struct PostsGate {
    /// `interim`: pass/fail checks and the second reader decide alone. `full`: the reviewer has
    /// been measured, is trusted, and chooses which draft goes out.
    mode: &'static str,
    /// The reviewer's measurement and the pace in force, in plain words.
    detail: String,
}

#[derive(Serialize)]
struct Panel {
    posts: ChannelView,
    replies: ChannelView,
    posts_gate: PostsGate,
    settings: Settings,
    /// Scheduled on X and not yet out, soonest first.
    scheduled: Vec<LogRow>,
    /// What the autopilot decided, newest first.
    log: Vec<LogRow>,
    x_scheduled_url: &'static str,
}

async fn view(store: &Store, channel: Channel, configured: bool) -> Result<ChannelView, ApiError> {
    let state = store.autopilot_state(channel).await?;
    Ok(ChannelView {
        channel,
        configured,
        running: configured && !state.off && state.paused.is_none(),
        state,
    })
}

async fn panel(State(state): State<AppState>) -> Result<Json<Panel>, ApiError> {
    let store = &state.agent.store;
    let settings = autopilot::published_settings();
    let calibration = store.reviewer_calibration().await?;
    let posts_gate = if calibration.ready {
        PostsGate {
            mode: "full",
            detail: format!(
                "{} At most {} a day.",
                calibration.detail, settings.posts.per_day
            ),
        }
    } else {
        PostsGate {
            mode: "interim",
            detail: format!(
                "{} Pass/fail checks and the second reader decide; at most {} a day.",
                calibration.detail, settings.posts.interim_per_day
            ),
        }
    };
    Ok(Json(Panel {
        posts_gate,
        posts: view(store, Channel::Posts, settings.posts.enabled).await?,
        replies: view(store, Channel::Replies, settings.replies.enabled).await?,
        scheduled: store.autopilot_scheduled_list().await?,
        log: store.autopilot_log(LOG_LIMIT).await?,
        settings,
        x_scheduled_url: X_SCHEDULED_URL,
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
    state
        .agent
        .store
        .set_autopilot_off(channel_of(&channel)?, !body.on)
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
