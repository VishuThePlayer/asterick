//! The routes behind X Manager's Suggestions and Automation pages: every post as a card, the work
//! done under each, and the presses he can make himself (`docs/design/x-pages.md`).

use std::collections::HashMap;

use asterick_core::autopilot::{self, Press, gate, posts};
use asterick_core::engine::reply::{ReplyError, status_id as x_status_id};
use asterick_core::store::{
    Analytics, Draft, DraftAuto, DraftId, LogRow, MADE_URL_PREFIX, MediaFile, PostOutcome,
    PostSummary, StoredStep, XAuthor, XPost,
};
use asterick_core::tasks::handlers;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::routes::{AppState, answer_when_done};

/// A step still running after this long is shown as one that did not finish.
const UNFINISHED_AFTER: TimeDelta = TimeDelta::minutes(10);
const FEED_LIMIT: usize = 40;
const OWN_POSTS_LIMIT: usize = 100;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/autopilot/feed", get(feed))
        .route("/api/x/trace/{trace_id}", get(trace))
        .route("/api/x/me", get(me))
        .route("/api/drafts", get(list_drafts))
        .route("/api/me/posts", get(my_posts))
        .route("/api/me/analytics", get(analytics))
        .route("/api/drafts/{id}/schedule", post(schedule_now))
        .route("/api/drafts/{id}/post", post(post_now))
        .route("/api/drafts/{id}/hold", post(hold))
        .route("/api/replies/candidates/{id}/send", post(send_now))
}

/// One model call as the timeline names it.
#[derive(Serialize)]
struct ModelCall {
    provider: String,
    model: String,
    served_by: Option<String>,
    /// The key's place in `key_envs`, when the provider has more than one.
    key: Option<usize>,
    outcome: String,
    ms: i64,
    tokens_in: i64,
    tokens_out: i64,
}

#[derive(Serialize)]
struct Line {
    ok: Option<bool>,
    label: String,
    text: String,
}

/// One step of work, as the page draws it.
#[derive(Serialize)]
struct Step {
    id: String,
    run: i64,
    round: Option<u32>,
    kind: String,
    /// `ok`, `failed`, `skipped` or `waiting`.
    state: &'static str,
    at: Option<DateTime<Utc>>,
    summary: String,
    fail: Option<String>,
    lines: Vec<Line>,
    fallbacks: Vec<String>,
    calls: Vec<ModelCall>,
}

impl Step {
    /// A step built from a log row, with no calls.
    fn of_row(row: &LogRow, kind: &str, state: &'static str, summary: String) -> Self {
        Self {
            id: format!("{kind}:{}", row.id),
            run: row.acted_at.timestamp_millis(),
            round: None,
            kind: kind.to_owned(),
            state,
            at: Some(row.finished_at.unwrap_or(row.acted_at)),
            summary,
            fail: None,
            lines: Vec::new(),
            fallbacks: Vec::new(),
            calls: Vec::new(),
        }
    }
}

fn shown(state: &AppState, step: StoredStep, now: DateTime<Utc>) -> Step {
    let (state_name, summary) = match step.state.as_str() {
        "ok" => ("ok", step.summary),
        "failed" => ("failed", step.summary),
        "skipped" => ("skipped", step.summary),
        _ if now - step.started_at > UNFINISHED_AFTER => ("failed", "Did not finish.".to_owned()),
        _ => ("waiting", step.summary),
    };
    Step {
        id: step.id.to_string(),
        run: step.run,
        round: step.round,
        kind: step.kind,
        state: state_name,
        at: Some(step.started_at),
        summary,
        fail: step.fail,
        lines: step
            .lines
            .into_iter()
            .map(|line| Line {
                ok: line.ok,
                label: line.label,
                text: line.text,
            })
            .collect(),
        fallbacks: step.fallbacks,
        calls: step
            .calls
            .into_iter()
            .map(|call| ModelCall {
                key: state.router.key_number(&call.provider, &call.key_env),
                provider: call.provider,
                model: call.model,
                served_by: call.served_by,
                outcome: call.outcome,
                ms: call.ms,
                tokens_in: call.tokens_in,
                tokens_out: call.tokens_out,
            })
            .collect(),
    }
}

async fn steps(state: &AppState, traces: Vec<String>) -> Result<Vec<Step>, ApiError> {
    let now = Utc::now();
    Ok(state
        .agent
        .store
        .steps_of(traces)
        .await?
        .into_iter()
        .map(|step| shown(state, step, now))
        .collect())
}

/// The items whose steps belong to a log row.
fn traces_of(row: &LogRow) -> Vec<String> {
    let mut traces = Vec::new();
    if let Some(parent) = &row.parent_id {
        traces.push(format!("reply:{parent}"));
    }
    if let Some(story) = row.story_id {
        traces.push(format!("story:{story}"));
    }
    if let Some(draft) = row.draft_id {
        traces.push(format!("draft:{draft}"));
    }
    traces
}

/// "1.9K": a count the way the page writes it.
fn count(views: i64) -> String {
    #[allow(clippy::cast_precision_loss, reason = "views are far below 2^52")]
    let value = views as f64;
    if views >= 1_000_000 {
        format!("{:.1}M", value / 1_000_000.0)
    } else if views >= 1_000 {
        format!("{:.1}K", value / 1_000.0)
    } else {
        views.to_string()
    }
}

/// The outcome step: what became of it on X.
fn outcome(row: &LogRow) -> Option<Step> {
    let (state, summary) = match row.status.as_str() {
        "posted" => match (row.views_2h, row.views_24h) {
            (Some(early), Some(day)) => (
                "ok",
                format!("{} views at 2 h, {} at 24 h", count(early), count(day)),
            ),
            (Some(early), None) => (
                "waiting",
                format!("{} views at 2 h. 24 h not read yet.", count(early)),
            ),
            _ => ("waiting", "Views not read yet".to_owned()),
        },
        "missing" => ("failed", "Deleted or cancelled on X".to_owned()),
        "unverified" => ("failed", "Never turned up on your profile".to_owned()),
        "scheduled" | "scheduling" => ("waiting", "Not on X yet".to_owned()),
        "sent" | "sending" => ("waiting", "Looking for it on your profile".to_owned()),
        _ => return None,
    };
    Some(Step::of_row(row, "outcome", state, summary))
}

/// For a row older than the work steps: its checks and its action, from the row itself.
fn from_row(row: &LogRow) -> Vec<Step> {
    let mut built = Vec::new();
    if !row.checks.is_empty() {
        let failed = autopilot::first_failed(&row.checks);
        let summary = failed.map_or_else(
            || format!("{0} of {0} passed", row.checks.len()),
            |check| format!("Failed: {}", check.detail),
        );
        let mut checks = Step::of_row(
            row,
            "checks",
            if failed.is_some() { "failed" } else { "ok" },
            summary,
        );
        checks.fail = failed.map(|check| check.name.clone());
        checks.lines = row
            .checks
            .iter()
            .map(|check| Line {
                ok: Some(check.passed),
                label: check.name.clone(),
                text: check.detail.clone(),
            })
            .collect();
        checks.lines.push(Line {
            ok: None,
            label: "note".to_owned(),
            text: "Model details are kept for 14 days.".to_owned(),
        });
        built.push(checks);
    }
    let detail = row.detail.clone().unwrap_or_default();
    let action = match row.status.as_str() {
        "skipped" => Some(("skipped", format!("Skipped: {detail}"))),
        "failed" => Some(("failed", format!("Comma could not press: {detail}"))),
        "scheduled" | "posted" | "missing" if row.mode != "reply" => {
            Some(("ok", "Scheduled on X".to_owned()))
        }
        "sent" | "posted" | "unverified" => Some(("ok", "Sent the reply".to_owned())),
        _ => None,
    };
    if let Some((state, summary)) = action {
        built.push(Step::of_row(row, "action", state, summary));
    }
    built
}

/// One thing the autopilot did or decided, with its posts and the work under it.
#[derive(Serialize)]
struct AutomationItem {
    row: LogRow,
    /// The post answered or quoted.
    target: Option<XPost>,
    /// His post once it is found on X.
    sent: Option<XPost>,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
struct FeedQuery {
    limit: Option<usize>,
    before: Option<i64>,
}

/// The post a log row answers or quotes: the reply's parent, or the X post a quote's story is.
async fn target_ids(state: &AppState, rows: &[LogRow]) -> Result<HashMap<i64, String>, ApiError> {
    let mut found = HashMap::new();
    for row in rows {
        if let Some(parent) = &row.parent_id {
            found.insert(row.id, parent.clone());
        } else if row.mode == "quote"
            && let Some(story) = row.story_id
        {
            let items = state.agent.store.story_items(story).await?;
            if let Some(id) = items.first().and_then(|item| x_status_id(&item.url)) {
                found.insert(row.id, id.to_owned());
            }
        }
    }
    Ok(found)
}

async fn feed(
    State(state): State<AppState>,
    Query(query): Query<FeedQuery>,
) -> Result<Json<Vec<AutomationItem>>, ApiError> {
    let store = &state.agent.store;
    let rows = store
        .autopilot_feed(query.limit.unwrap_or(FEED_LIMIT).min(100), query.before)
        .await?;
    let targets = target_ids(&state, &rows).await?;
    let mut ids: Vec<String> = targets.values().cloned().collect();
    ids.extend(rows.iter().filter_map(|row| row.post_id.clone()));
    let cards = store.x_cards(ids).await?;
    let mut items = Vec::new();
    for row in rows {
        let mut work = steps(&state, traces_of(&row)).await?;
        // A post looked at again later keeps only the passes up to the one that made this row.
        let cut = row.acted_at + TimeDelta::minutes(1);
        let last_run = work
            .iter()
            .filter(|step| step.at.is_some_and(|at| at <= cut))
            .map(|step| step.run)
            .max();
        work.retain(|step| last_run.is_some_and(|last| step.run <= last));
        if work.is_empty() {
            work = from_row(&row);
        }
        work.extend(outcome(&row));
        items.push(AutomationItem {
            target: targets.get(&row.id).and_then(|id| cards.get(id).cloned()),
            sent: row.post_id.as_ref().and_then(|id| cards.get(id).cloned()),
            steps: work,
            row,
        });
    }
    Ok(Json(items))
}

/// The work under one item. A draft's work includes its story's.
async fn trace(
    State(state): State<AppState>,
    Path(trace_id): Path<String>,
) -> Result<Json<Vec<Step>>, ApiError> {
    let mut traces = vec![trace_id.clone()];
    if let Some(id) = trace_id.strip_prefix("draft:")
        && let Ok(id) = serde_json::from_str::<DraftId>(id)
        && let Ok(draft) = state.agent.store.autopilot_candidate(id).await
        && let Some(story) = draft.story_id
    {
        traces.insert(0, format!("story:{story}"));
    }
    Ok(Json(steps(&state, traces).await?))
}

async fn me(State(state): State<AppState>) -> Result<Json<XAuthor>, ApiError> {
    Ok(Json(state.agent.store.x_me(state.handle.clone()).await?))
}

#[derive(Serialize)]
struct DraftView {
    #[serde(flatten)]
    draft: Draft,
    /// The post a quote answers, as its card.
    target: Option<XPost>,
    auto: Option<DraftAuto>,
    /// What a story made from his own work is: a ship log, thread, week plan, encore or remix.
    made: Option<MadeView>,
}

#[derive(Clone, Serialize)]
struct MadeView {
    kind: String,
    not_before: Option<DateTime<Utc>>,
    /// The files of his a post of it may carry; the draft's own is in `media_query`.
    media: Vec<MediaFile>,
    /// The post an encore rewrites or a remix borrows the format of, as its card.
    source: Option<XPost>,
    /// A remix: what the model said the source's format is.
    breakdown: Option<serde_json::Value>,
}

async fn list_drafts(State(state): State<AppState>) -> Result<Json<Vec<DraftView>>, ApiError> {
    let store = &state.agent.store;
    let drafts = store.open_drafts().await?;
    let rest = TimeDelta::minutes(autopilot::published_settings().posts.hold_minutes);
    let auto = store
        .drafts_auto(drafts.iter().map(|draft| draft.id).collect(), rest)
        .await?;
    let quoted: Vec<String> = drafts
        .iter()
        .filter_map(|draft| draft.story_url.as_deref().and_then(x_status_id))
        .map(str::to_owned)
        .collect();
    let keys: Vec<String> = drafts
        .iter()
        .filter_map(|draft| draft.story_url.as_deref()?.strip_prefix(MADE_URL_PREFIX))
        .map(str::to_owned)
        .collect();
    let made = store.made_by_keys(keys).await?;
    let sources: Vec<String> = made
        .values()
        .filter_map(|made| made.source_post_id.clone())
        .collect();
    let mut cards = store.x_cards(quoted).await?;
    cards.extend(store.x_cards(sources).await?);
    let mut views = HashMap::new();
    for one in made.into_values() {
        let breakdown = match (&one.source_post_id, one.kind.as_str()) {
            (Some(id), "remix") => store.remix_format(id.clone()).await?,
            _ => None,
        };
        views.insert(
            one.key.clone(),
            MadeView {
                source: one
                    .source_post_id
                    .as_ref()
                    .and_then(|id| cards.get(id).cloned()),
                kind: one.kind,
                not_before: one.not_before,
                media: one.media,
                breakdown,
            },
        );
    }
    Ok(Json(
        drafts
            .into_iter()
            .map(|draft| DraftView {
                made: draft
                    .story_url
                    .as_deref()
                    .and_then(|url| url.strip_prefix(MADE_URL_PREFIX))
                    .and_then(|key| views.get(key).cloned()),
                target: draft
                    .story_url
                    .as_deref()
                    .and_then(x_status_id)
                    .and_then(|id| cards.get(id).cloned()),
                auto: auto.get(&draft.id).cloned(),
                draft,
            })
            .collect(),
    ))
}

#[derive(Serialize)]
struct OwnPost {
    #[serde(flatten)]
    post: PostSummary,
    card: Option<XPost>,
    /// What the learner measured: who wrote it, its views by 2 h and 24 h, and how it stands
    /// among his own posts. `None` for a post it has not measured.
    outcome: Option<PostOutcome>,
}

async fn analytics(State(state): State<AppState>) -> Result<Json<Analytics>, ApiError> {
    let offset = autopilot::published_settings().posts.utc_offset_minutes;
    Ok(Json(
        state
            .agent
            .store
            .own_analytics(state.handle.clone(), offset)
            .await?,
    ))
}

async fn my_posts(State(state): State<AppState>) -> Result<Json<Vec<OwnPost>>, ApiError> {
    let store = &state.agent.store;
    let posts = store
        .own_posts(state.handle.clone(), OWN_POSTS_LIMIT)
        .await?;
    let ids: Vec<String> = posts.iter().map(|post| post.id.clone()).collect();
    let mut cards = store.x_cards(ids).await?;
    let mut outcomes: HashMap<String, PostOutcome> = store
        .outcomes()
        .await?
        .into_iter()
        .map(|outcome| (outcome.post_id.clone(), outcome))
        .collect();
    Ok(Json(
        posts
            .into_iter()
            .map(|post| OwnPost {
                card: cards.remove(&post.id),
                outcome: outcomes.remove(&post.id),
                post,
            })
            .collect(),
    ))
}

#[derive(Deserialize, Default)]
struct PressBody {
    /// His edited text, when he changed it.
    text: Option<String>,
}

async fn press(
    state: &AppState,
    id: DraftId,
    body: PressBody,
    press: Press,
) -> Result<Response, ApiError> {
    // A draft that is not there is the user's mistake, not a failure of the task.
    state.agent.store.draft(id).await?;
    answer_when_done(state, handlers::press_task(id, body.text.as_deref(), press)).await
}

/// Schedule now: approves with the current text and schedules at the next free slot, at least 60
/// minutes ahead, the gap and window kept, the daily cap not applied.
async fn schedule_now(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    body: Option<Json<PressBody>>,
) -> Result<Response, ApiError> {
    let body = body.map(|Json(body)| body).unwrap_or_default();
    press(&state, id, body, Press::Schedule).await
}

/// Post now, offered only when `[autopilot.posts] press = "post"`.
async fn post_now(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    body: Option<Json<PressBody>>,
) -> Result<Response, ApiError> {
    if autopilot::published_settings().posts.press != Press::Post {
        return Err(asterick_core::store::StoreError::Invalid(
            "Post now is switched off. Use Schedule, or set press = \"post\" in asterick.toml."
                .to_owned(),
        )
        .into());
    }
    let body = body.map(|Json(body)| body).unwrap_or_default();
    press(&state, id, body, Press::Post).await
}

#[derive(Deserialize)]
struct HoldBody {
    held: bool,
}

/// Hold or Release: the autopilot leaves a held draft alone.
async fn hold(
    State(state): State<AppState>,
    Path(id): Path<DraftId>,
    Json(body): Json<HoldBody>,
) -> Result<StatusCode, ApiError> {
    state.agent.store.hold_draft(id, body.held).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct SendBody {
    text: String,
    suggestion_id: Option<i64>,
}

/// Send now: Comma presses Reply with this text. The answer waits for the press.
async fn send_now(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<SendBody>,
) -> Result<Response, ApiError> {
    if state
        .agent
        .store
        .candidate_post(id.clone())
        .await?
        .is_none()
    {
        return Err(ReplyError::PostMissing.into());
    }
    answer_when_done(
        &state,
        handlers::send_task(&id, &body.text, body.suggestion_id),
    )
    .await
}

/// What the Automation page shows about the posts channel: when the next automatic post can go
/// out, and the gate in force.
#[derive(Serialize)]
pub struct PostsOutlook {
    pub next_slot: Option<DateTime<Utc>>,
    pub gate: gate::Gate,
}

pub async fn posts_outlook(state: &AppState) -> Result<PostsOutlook, ApiError> {
    let settings = autopilot::published_settings();
    let store = &state.agent.store;
    Ok(PostsOutlook {
        next_slot: posts::next_slot(store, &state.handle, &settings, Utc::now()).await?,
        gate: gate::current(store, &settings.posts).await?,
    })
}
