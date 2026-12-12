//! The ship log, the playbook and the remix beta on a clock, and their routes
//! (`docs/design/todo-x-growth-voice.md`). The decisions are in `asterick_core::shiplog`; this
//! file makes the stories when they fall due, queues their drafting, reads the home feed, pauses
//! the posts autopilot when his reach falls, and serves his own media to the page.

use std::path::{Path, PathBuf};
use std::time::Duration;

use asterick_core::autopilot::{self, Channel, posts};
use asterick_core::bridge::BridgeClient;
use asterick_core::engine::home;
use asterick_core::projects;
use asterick_core::shiplog::make::{self, Maker};
use asterick_core::shiplog::playbook;
use asterick_core::shiplog::shots::ShotConfig;
use asterick_core::shiplog::{formats, timing::Timing};
use asterick_core::store::{
    DraftId, Made, NewProject, OwnHandle, ProjectPatch, Reach, Store, StoreError, TaskFilter,
};
use asterick_core::tasks::handlers;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use tokio::time::MissedTickBehavior;

use crate::config::{RepoConfig, ShipLogConfig};
use crate::error::ApiError;
use crate::routes::{AppState, queue};

const TICK: Duration = Duration::from_mins(5);
const FEED_TICK: Duration = Duration::from_mins(1);
const REACH_EVERY: TimeDelta = TimeDelta::hours(1);
/// After a reach warning, the next one waits this long, so a Resume is not undone at once.
const REACH_QUIET: TimeDelta = TimeDelta::days(7);
const REACH_WARNED_KEY: &str = "reach_warned_at";
const REMIX_LAST_KEY: &str = "remix_last_at";
const FORMAT_WINDOW: TimeDelta = TimeDelta::days(30);
const LIBRARY_SHOWN: usize = 30;
const MEDIA_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "mp4"];

/// What the ship log runs with.
#[derive(Clone)]
pub struct ShipLog {
    pub store: Store,
    pub handle: OwnHandle,
    pub offset_minutes: i32,
    pub evening_hour: u32,
    pub shots: Option<ShotConfig>,
    pub remix_every: Option<TimeDelta>,
    pub home_feed: bool,
}

impl ShipLog {
    pub fn new(config: &ShipLogConfig, store: Store, handle: OwnHandle) -> anyhow::Result<Self> {
        let shots = (!config.chrome.trim().is_empty()).then(|| ShotConfig {
            chrome: PathBuf::from(config.chrome.trim()),
            app: config.app_url.clone(),
            dir: config.shots_dir.clone(),
        });
        Ok(Self {
            store,
            handle,
            offset_minutes: config.utc_offset_minutes,
            evening_hour: config.evening_hour()?,
            shots,
            remix_every: (config.remix && config.remix_every_hours > 0)
                .then(|| TimeDelta::hours(config.remix_every_hours)),
            home_feed: config.home_feed,
        })
    }

    pub(crate) fn maker(&self, evening_hour: u32) -> Maker<'_> {
        Maker {
            store: &self.store,
            own: &self.handle,
            offset_minutes: self.offset_minutes,
            evening_hour,
            shots: self.shots.as_ref(),
        }
    }
}

/// Adds the repos named in `[projects]` that are not projects yet, readable and postable.
pub async fn seed_repos(store: &Store, repos: &[RepoConfig]) -> anyhow::Result<()> {
    let known = store.projects().await?;
    for repo in repos {
        let same = |path: &str| Path::new(path) == Path::new(&repo.path);
        if known.iter().any(|project| {
            project.repo_path.as_deref().is_some_and(same)
                || project.name.eq_ignore_ascii_case(&repo.name)
        }) {
            continue;
        }
        let added = projects::add(
            store,
            NewProject {
                name: repo.name.clone(),
                summary: repo.summary.clone(),
                link: None,
                repo_path: Some(repo.path.clone()),
            },
        )
        .await;
        match added {
            Ok((project, _)) => {
                store
                    .update_project(
                        project.id,
                        ProjectPatch {
                            may_post: Some(true),
                            ..ProjectPatch::default()
                        },
                    )
                    .await?;
                tracing::info!(project = repo.name, "added a project from asterick.toml");
            }
            Err(error) => tracing::warn!(project = repo.name, %error, "could not add a project"),
        }
    }
    Ok(())
}

async fn enqueue(store: &Store, ids: &[i64], what: &str) {
    if ids.is_empty() {
        return;
    }
    match store.enqueue(handlers::made_task(ids, what)).await {
        Ok((task, _)) => tracing::info!(task = task.id, what, "queued drafting from his own work"),
        Err(error) => tracing::warn!(%error, what, "queueing drafts failed"),
    }
}

/// One pass of the clock: whatever is due is made and queued.
async fn pass(ship: &ShipLog, now: DateTime<Utc>) -> Result<(), StoreError> {
    let store = &ship.store;
    let maker = ship.maker(ship.evening_hour);
    if let Some(id) = make::ship_log(&maker, now).await? {
        enqueue(store, &[id], "the day's ship log").await;
    }
    if let Some(path) = playbook::published() {
        for draft in playbook::pending(path) {
            if let Some((views_2h, views_24h)) = store.autopilot_views(draft).await?
                && (views_2h.is_some() || views_24h.is_some())
                && let Err(error) = playbook::settle(path, draft, (views_2h, views_24h))
            {
                tracing::warn!(%error, "could not update the playbook");
            }
        }
    }
    let settings = autopilot::published_settings();
    let timing = posts::timing(store, &ship.handle, &settings.posts).await?;
    if let Some(id) = make::weekly_post(&maker, now, &timing).await? {
        enqueue(store, &[id], "the weekly post").await;
    }
    enqueue(
        store,
        &make::week_plan(&maker, now, &timing).await?,
        "the week plan",
    )
    .await;
    enqueue(store, &make::encore(&maker, now).await?, "an encore").await;
    if let Some(every) = ship.remix_every {
        let last: Option<DateTime<Utc>> = store
            .setting(REMIX_LAST_KEY)
            .await?
            .and_then(|at| at.parse().ok());
        if last.is_none_or(|last| now - last >= every) {
            store.set_setting(REMIX_LAST_KEY, now.to_rfc3339()).await?;
            if let Err(error) = store.enqueue(handlers::remix_task()).await {
                tracing::warn!(%error, "queueing the remix pass failed");
            }
        }
    }
    Ok(())
}

/// Pauses the posts autopilot when his reach falls sharply, and says why in the pause. Once per
/// fall: after he resumes, it waits a week before it warns again.
async fn watch_reach(ship: &ShipLog, now: DateTime<Utc>) -> Result<(), StoreError> {
    let store = &ship.store;
    let reach = store.reach(ship.handle.clone()).await?;
    if !reach.fell {
        return Ok(());
    }
    let warned: Option<DateTime<Utc>> = store
        .setting(REACH_WARNED_KEY)
        .await?
        .and_then(|at| at.parse().ok());
    if warned.is_some_and(|at| now - at < REACH_QUIET) {
        return Ok(());
    }
    store
        .set_setting(REACH_WARNED_KEY, now.to_rfc3339())
        .await?;
    store
        .pause_autopilot(
            Channel::Posts,
            format!(
                "your reach fell sharply: {}. X may be limiting the account; look at your recent posts and replies before resuming",
                reach.detail
            ),
        )
        .await
}

/// Runs for the life of the server.
pub async fn run(ship: ShipLog) {
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // A restart does not start drafting at once.
    ticker.tick().await;
    let mut last_reach: Option<DateTime<Utc>> = None;
    loop {
        ticker.tick().await;
        let now = Utc::now();
        if let Err(error) = pass(&ship, now).await {
            tracing::warn!(%error, "ship log pass failed");
        }
        if last_reach.is_none_or(|at| now - at >= REACH_EVERY) {
            last_reach = Some(now);
            if let Err(error) = watch_reach(&ship, now).await {
                tracing::warn!(%error, "reach check failed");
            }
        }
    }
}

/// Reads his home timeline for the format library, behind every other reader.
pub async fn feed_loop(store: Store, bridge: BridgeClient) {
    let mut ticker = tokio::time::interval(FEED_TICK);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    ticker.tick().await;
    loop {
        ticker.tick().await;
        let busy = store
            .tasks(TaskFilter {
                kind: Some(handlers::REFRESH_OWN.to_owned()),
                state: Some("active".to_owned()),
                owner: None,
                limit: Some(1),
            })
            .await
            .is_ok_and(|tasks| !tasks.is_empty());
        match home::tick(&bridge, &store, busy, Utc::now()).await {
            Ok(home::Pass::Read { posts, new }) => {
                tracing::info!(posts, new, "read the home feed");
            }
            Ok(home::Pass::Walled) => tracing::warn!("the home feed showed a wall; it slows down"),
            Ok(home::Pass::Failed(why)) => tracing::debug!(why, "reading the home feed failed"),
            Ok(home::Pass::Waiting(_)) => {}
            Err(error) => tracing::warn!(%error, "the feed reader failed"),
        }
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/shiplog", get(overview))
        .route("/api/shiplog/run", post(run_now))
        .route("/api/shiplog/remix", post(remix_now))
        .route("/api/learning/formats", get(format_library))
        .route("/api/media", get(media))
        .route("/api/drafts/{id}/media", post(set_media))
}

#[derive(Serialize)]
struct Overview {
    made: Vec<Made>,
    timing: Timing,
    reach: Reach,
    feed: String,
}

async fn overview(State(state): State<AppState>) -> Result<Json<Overview>, ApiError> {
    let store = &state.agent.store;
    let settings = autopilot::published_settings();
    let feed = home::state(store).await?;
    Ok(Json(Overview {
        made: store.recent_made(30).await?,
        timing: posts::timing(store, &state.handle, &settings.posts).await?,
        reach: store.reach(state.handle.clone()).await?,
        feed: if state.ship_log.home_feed {
            feed.describe(settings.posts.utc_offset_minutes)
        } else {
            "Feed: off in asterick.toml".to_owned()
        },
    }))
}

/// Makes today's ship log now, whatever the hour, and queues its drafts.
async fn run_now(State(state): State<AppState>) -> Result<Response, ApiError> {
    let ship = &state.ship_log;
    let Some(id) = make::ship_log(&ship.maker(0), Utc::now()).await? else {
        return Err(ApiError::Conflict(
            "Nothing to make: today's and yesterday's ship logs are made, or had nothing real in them."
                .to_owned(),
        ));
    };
    queue(&state, handlers::made_task(&[id], "the day's ship log")).await
}

async fn remix_now(State(state): State<AppState>) -> Result<Response, ApiError> {
    queue(&state, handlers::remix_task()).await
}

#[derive(Serialize)]
struct Named {
    post_id: String,
    handle: String,
    views: i64,
    author_median: f64,
    breakdown: serde_json::Value,
}

#[derive(Serialize)]
struct Library {
    formats: Vec<formats::FormatStat>,
    /// Formats a model named from outlier posts.
    named: Vec<Named>,
}

async fn format_library(State(state): State<AppState>) -> Result<Json<Library>, ApiError> {
    let store = &state.agent.store;
    let samples = store.format_samples(Utc::now() - FORMAT_WINDOW).await?;
    let mut library = formats::library(&samples);
    library.truncate(LIBRARY_SHOWN);
    let named = store
        .remix_formats(12)
        .await?
        .into_iter()
        .map(|(post_id, handle, views, author_median, breakdown)| Named {
            post_id,
            handle,
            views,
            author_median,
            breakdown,
        })
        .collect();
    Ok(Json(Library {
        formats: library,
        named,
    }))
}

#[derive(Deserialize)]
struct MediaQuery {
    path: String,
}

/// Whether `path` is a media file inside one of his project folders or the shots folder.
async fn servable(state: &AppState, path: &Path) -> Result<bool, StoreError> {
    let Ok(path) = path.canonicalize() else {
        return Ok(false);
    };
    let is_media = path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| MEDIA_EXTENSIONS.contains(&extension.to_lowercase().as_str()));
    if !is_media {
        return Ok(false);
    }
    let mut roots: Vec<PathBuf> = state
        .agent
        .store
        .projects()
        .await?
        .into_iter()
        .filter_map(|project| project.repo_path.map(PathBuf::from))
        .collect();
    if let Some(shots) = &state.ship_log.shots {
        roots.push(shots.dir.clone());
    }
    Ok(roots
        .into_iter()
        .filter_map(|root| root.canonicalize().ok())
        .any(|root| path.starts_with(root)))
}

/// One of his own files, for the preview in Suggestions.
async fn media(
    State(state): State<AppState>,
    Query(query): Query<MediaQuery>,
) -> Result<Response, ApiError> {
    let path = PathBuf::from(&query.path);
    if !servable(&state, &path).await? {
        return Ok(StatusCode::NOT_FOUND.into_response());
    }
    let Ok(bytes) = tokio::fs::read(&path).await else {
        return Ok(StatusCode::NOT_FOUND.into_response());
    };
    let mime = match path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("mp4") => "video/mp4",
        _ => "image/jpeg",
    };
    Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
}

#[derive(Deserialize)]
struct SetMedia {
    /// One of the files the draft's story offers, or null to post without a picture.
    path: Option<String>,
}

/// Swaps or removes the file a draft carries. Only files its story offers can go on it.
async fn set_media(
    State(state): State<AppState>,
    UrlPath(draft): UrlPath<DraftId>,
    Json(body): Json<SetMedia>,
) -> Result<StatusCode, ApiError> {
    let store = &state.agent.store;
    if let Some(path) = &body.path {
        let candidate = store.autopilot_candidate(draft).await?;
        let offered = match candidate.story_id {
            Some(story_id) => store.made_for_story(story_id).await?,
            None => None,
        };
        if !offered.is_some_and(|made| made.media.iter().any(|file| &file.path == path)) {
            return Err(ApiError::Conflict(
                "That file is not one of this draft's own.".to_owned(),
            ));
        }
    }
    store.set_draft_file(draft, body.path).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The options of `asterick shiplog`.
struct CliOptions {
    config: PathBuf,
    db: PathBuf,
    days: i64,
    remix: bool,
}

fn cli_options(args: &[std::ffi::OsString]) -> anyhow::Result<CliOptions> {
    use anyhow::Context;
    let (mut db, mut days, mut remix) = (None, 3_i64, false);
    let mut config = PathBuf::from("asterick.toml");
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        match flag.to_string_lossy().as_ref() {
            "--remix" => remix = true,
            "--db" => db = args.next().map(PathBuf::from),
            "--config" => {
                config = args
                    .next()
                    .map(PathBuf::from)
                    .context("--config needs a path")?;
            }
            "--days" => {
                days = args
                    .next()
                    .and_then(|value| value.to_string_lossy().parse().ok())
                    .context("--days needs a number")?;
            }
            other => anyhow::bail!("unknown option {other}"),
        }
    }
    let db = db.context("--db <copy of the database> is required: this never uses the live one")?;
    Ok(CliOptions {
        config,
        db,
        days,
        remix,
    })
}

/// Drafts one made story and prints its material, its files and its drafts.
async fn print_story(
    model: &dyn asterick_core::model::ModelClient,
    store: &Store,
    skills: &asterick_core::skills::SkillLibrary,
    what: &str,
    id: i64,
) -> anyhow::Result<()> {
    let items = store.story_items(id).await?;
    let item = items.first();
    println!(
        "=== {what}: {}",
        item.map_or("", |item| item.title.as_str())
    );
    for line in item.map_or("", |item| item.summary.as_str()).lines() {
        println!("  material: {line}");
    }
    for file in store
        .made_for_story(id)
        .await?
        .map(|made| made.media)
        .unwrap_or_default()
    {
        println!("  media: {} ({})", file.path, file.why);
    }
    let http = reqwest::Client::new();
    let report =
        match asterick_core::engine::pipeline::draft_story(model, &http, store, skills, id).await {
            Ok(report) => report,
            Err(error) => {
                println!("  failed: {error}\n");
                return Ok(());
            }
        };
    for draft in &report.drafts {
        let shown = store.autopilot_candidate(*draft).await?;
        println!(
            "  DRAFT {draft} [{}]: {}",
            shown.format.unwrap_or_default(),
            shown.text
        );
        if shown.media_kind.as_deref() == Some("file") {
            println!("    with {}", shown.media_query.unwrap_or_default());
        }
    }
    for rejected in &report.rejected {
        println!("  dropped ({}): {}", rejected.reason, rejected.text);
    }
    if let Some(skipped) = &report.skipped {
        println!("  skipped: {skipped}");
    }
    println!();
    Ok(())
}

/// `asterick shiplog --db <copy of the database> [--days 3] [--remix]`: seeds the repos of
/// `[projects]`, makes the ship log of each of the last days from the real repos, drafts it
/// through the normal pipeline and prints the material and the drafts; with `--remix`, one remix
/// pass too. It never touches the live database, never posts and takes no screenshots.
pub async fn cli(args: &[std::ffi::OsString]) -> anyhow::Result<()> {
    use asterick_core::model::{Labelled, Lane, Purpose};
    use asterick_core::shiplog::remix;
    use asterick_core::skills::{SkillLibrary, SkillRoot};

    let options = cli_options(args)?;
    let config = crate::config::Config::load(&options.config)?;
    let (store, router) = crate::calibrate::connect(&config, &options.db)?;
    let handle = OwnHandle::from(config.x.handle.as_str());
    seed_repos(&store, &config.projects.repos).await?;
    let skills = SkillLibrary::open(vec![SkillRoot {
        dir: config.skills.dir.clone(),
        ability: "core",
        flat_only: false,
    }]);
    let model = Labelled::new(&*router, Lane::User, "Ship log on a copy").task(Purpose::Post);
    let offset = config.ship_log.utc_offset_minutes;
    let maker = Maker {
        store: &store,
        own: &handle,
        offset_minutes: offset,
        evening_hour: 0,
        shots: None,
    };
    let timing = posts::timing(&store, &handle, &config.autopilot.posts).await?;
    println!("posting times: {}\n", timing.detail);
    let library = formats::library(&store.format_samples(Utc::now() - FORMAT_WINDOW).await?);
    for stat in library.iter().filter(|stat| stat.topic == "all").take(12) {
        println!(
            "format: {} {:.1}x over {} posts ({} at 5x+); his: {} at {:?}",
            stat.format,
            stat.median_lift,
            stat.posts,
            stat.outliers,
            stat.own_posts,
            stat.own_median_pct
        );
    }
    println!();
    let today = (Utc::now() + TimeDelta::minutes(i64::from(offset))).date_naive();
    let mut stories = Vec::new();
    for back in (0..options.days).rev() {
        let date = today - TimeDelta::days(back);
        if let Some(id) = make::ship_log_for(&maker, date, back > 0).await? {
            stories.push((format!("ship log {date}"), id));
        } else {
            let made = store.made_by_keys(vec![format!("shiplog:{date}")]).await?;
            let why = made.into_values().next().and_then(|made| made.skipped);
            println!(
                "ship log {date}: skipped ({})\n",
                why.unwrap_or_else(|| "nothing real yet".to_owned())
            );
        }
    }
    if options.remix {
        let http = reqwest::Client::new();
        for id in remix::run(&model, &http, &store, &handle, Utc::now(), 2).await? {
            stories.push(("remix".to_owned(), id));
        }
    }
    for (what, id) in stories {
        print_story(&model, &store, &skills, &what, id).await?;
    }
    Ok(())
}
