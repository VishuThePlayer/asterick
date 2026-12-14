//! The ship log and the playbook on a clock, and their routes
//! (`docs/design/todo-x-growth-voice.md`). The decisions are in `asterick_core::shiplog`; this
//! file makes the stories when they fall due, queues their drafting, pauses
//! the posts autopilot when his reach falls, and serves his own media to the page.

use std::path::{Path, PathBuf};
use std::time::Duration;

use asterick_core::autopilot::{self, Channel, posts};
use asterick_core::model::{ChatRequest, ChatStream, ModelClient, ModelError, OpenAiClient};
use asterick_core::projects;
use asterick_core::providers::{Router as ProviderRouter, Setup as RouterSetup};
use asterick_core::shiplog::make::{self, Maker};
use asterick_core::shiplog::playbook;
use asterick_core::shiplog::shots::ShotConfig;
use asterick_core::shiplog::timing::Timing;
use asterick_core::store::{
    DraftId, Made, NewProject, OwnHandle, ProjectPatch, Reach, Store, StoreError,
};
use asterick_core::tasks::handlers;
use async_trait::async_trait;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::time::MissedTickBehavior;

use crate::config::{RepoConfig, ShipLogConfig};
use crate::error::ApiError;
use crate::routes::{AppState, queue};

const TICK: Duration = Duration::from_mins(5);
const REACH_EVERY: TimeDelta = TimeDelta::hours(1);
/// After a reach warning, the next one waits this long, so a Resume is not undone at once.
const REACH_QUIET: TimeDelta = TimeDelta::days(7);
const REACH_WARNED_KEY: &str = "reach_warned_at";
const MEDIA_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "mp4"];

/// What the ship log runs with.
#[derive(Clone)]
pub struct ShipLog {
    pub store: Store,
    pub handle: OwnHandle,
    pub offset_minutes: i32,
    pub evening_hour: u32,
    pub shots: Option<ShotConfig>,
    pub weekly_post: bool,
    pub week_plan: bool,
    pub encore: bool,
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
            weekly_post: config.weekly_post,
            week_plan: config.week_plan,
            encore: config.encore,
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
    if ship.weekly_post
        && let Some(id) = make::weekly_post(&maker, now, &timing).await?
    {
        enqueue(store, &[id], "the weekly post").await;
    }
    if ship.week_plan {
        enqueue(
            store,
            &make::week_plan(&maker, now, &timing).await?,
            "the week plan",
        )
        .await;
    }
    if ship.encore {
        enqueue(store, &make::encore(&maker, now).await?, "an encore").await;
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

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/shiplog", get(overview))
        .route("/api/shiplog/run", post(run_now))
        .route("/api/media", get(media))
        .route("/api/drafts/{id}/media", post(set_media))
}

#[derive(Serialize)]
struct Overview {
    made: Vec<Made>,
    timing: Timing,
    reach: Reach,
}

async fn overview(State(state): State<AppState>) -> Result<Json<Overview>, ApiError> {
    let store = &state.agent.store;
    let settings = autopilot::published_settings();
    Ok(Json(Overview {
        made: store.recent_made(30).await?,
        timing: posts::timing(store, &state.handle, &settings.posts).await?,
        reach: store.reach(state.handle.clone()).await?,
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
    /// Stories already in the copy, drafted again as they are (the retest's same fact packets).
    stories: Vec<i64>,
    /// Days whose ship log is made from the repos, in place of the last `days`.
    dates: Vec<chrono::NaiveDate>,
    /// Write down the move of each of his X lines first, as Sync now does.
    moves: bool,
}

fn cli_options(args: &[std::ffi::OsString]) -> anyhow::Result<CliOptions> {
    use anyhow::Context;
    let (mut db, mut days) = (None, 3_i64);
    let (mut stories, mut dates, mut moves) = (Vec::new(), Vec::new(), false);
    let mut config = PathBuf::from("asterick.toml");
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        match flag.to_string_lossy().as_ref() {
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
            "--moves" => moves = true,
            "--story" => stories.push(
                args.next()
                    .and_then(|value| value.to_string_lossy().parse().ok())
                    .context("--story needs a story id")?,
            ),
            "--date" => dates.push(
                args.next()
                    .and_then(|value| value.to_string_lossy().parse().ok())
                    .context("--date needs a day as YYYY-MM-DD")?,
            ),
            other => anyhow::bail!("unknown option {other}"),
        }
    }
    let db = db.context("--db <copy of the database> is required: this never uses the live one")?;
    Ok(CliOptions {
        config,
        db,
        days,
        stories,
        dates,
        moves,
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

/// `asterick shiplog --db <copy of the database> [--days 3] [--date YYYY-MM-DD]... [--story <id>]...`:
/// seeds the repos of `[projects]`, makes the ship log of each of the last days (or of each
/// `--date`) from the real repos, drafts it through the normal pipeline and prints the material
/// and the drafts. `--story` drafts a story already in the copy as it is, with no repo read. It never touches the live database, never posts and takes no screenshots.
pub async fn cli(args: &[std::ffi::OsString]) -> anyhow::Result<()> {
    use asterick_core::model::{Labelled, Lane, Purpose};
    use asterick_core::skills::{SkillLibrary, SkillRoot};

    let options = cli_options(args)?;
    let config = crate::config::Config::load(&options.config)?;
    let (store, router) = connect(&config, &options.db)?;
    // The routes the app set in that copy, and its local-model switch.
    crate::routing::apply_saved(&store, &router, &config).await?;
    let handle = OwnHandle::from(config.x.handle.as_str());
    seed_repos(&store, &config.projects.repos).await?;
    let skills = SkillLibrary::open(vec![SkillRoot {
        dir: config.skills.dir.clone(),
        ability: "core",
        flat_only: false,
    }]);
    if options.moves {
        let annotator = Labelled::new(&*router, Lane::User, "Writing down the move of each line")
            .task(Purpose::ShipLog);
        let written = asterick_core::engine::moves::annotate(
            &annotator,
            &store,
            MOVE_CALLS,
        )
        .await?;
        println!("moves written for {written} of his lines\n");
    }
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
    let today = (Utc::now() + TimeDelta::minutes(i64::from(offset))).date_naive();
    let mut stories: Vec<(String, i64)> = options
        .stories
        .iter()
        .map(|id| (format!("story {id}"), *id))
        .collect();
    let dates: Vec<chrono::NaiveDate> = if !options.stories.is_empty() {
        options.dates.clone()
    } else if options.dates.is_empty() {
        (0..options.days)
            .rev()
            .map(|back| today - TimeDelta::days(back))
            .collect()
    } else {
        options.dates.clone()
    };
    for date in dates {
        if let Some(id) = make::ship_log_for(&maker, date, date < today).await? {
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
    for (what, id) in stories {
        print_story(&model, &store, &skills, &what, id).await?;
    }
    Ok(())
}

/// The most calls `--moves` spends: about his 77 X lines, 20 a call.
const MOVE_CALLS: usize = 4;

/// Pause before each local generation: the GPU gate is not in this path, so the cooling it
/// would give is given here, a little shorter than its own.
const LOCAL_PAUSE: std::time::Duration = std::time::Duration::from_secs(4);

/// The local model, paced.
struct Paced(Arc<OpenAiClient>);

#[async_trait]
impl ModelClient for Paced {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        tokio::time::sleep(LOCAL_PAUSE).await;
        self.0.chat(request).await
    }
}

/// The command's own stack: a copy of the database, the local model paced, and the router over
/// the routes in `asterick.toml`.
pub(crate) fn connect(
    config: &crate::config::Config,
    db: &Path,
) -> anyhow::Result<(Store, Arc<ProviderRouter>)> {
    use anyhow::Context;
    let store = Store::open(db).with_context(|| format!("opening {}", db.display()))?;
    let http = reqwest::Client::builder()
        .user_agent(concat!("asterick-shiplog/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()?;
    let local = OpenAiClient::new(
        http.clone(),
        &config.model.base_url,
        &config.model.name,
        config.model.api_key()?,
    );
    let local = if config.model.thinking {
        local
    } else {
        local.without_thinking()
    };
    let router = Arc::new(ProviderRouter::new(RouterSetup {
        http,
        store: store.clone(),
        local: Arc::new(Paced(Arc::new(local))),
        local_name: config.model.name.clone(),
        config: &config.providers,
        routes: config
            .routing
            .resolve_with(config.providers.privacy)
            .context("[routing]")?,
        keys: config.provider_keys(),
    }));
    Ok((store, router))
}
