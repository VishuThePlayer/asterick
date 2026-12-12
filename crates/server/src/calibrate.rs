//! Measuring the reviewer, as a task and from the command line.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context;
use asterick_core::engine::learn;
use asterick_core::engine::reviewer::{self, ReviewerError};
use asterick_core::model::{ChatRequest, ChatStream, Lane, ModelClient, ModelError, OpenAiClient};
use asterick_core::providers::{Router, Setup as RouterSetup};
use asterick_core::store::{NewTask, OwnHandle, Pool, Store};
use asterick_core::tasks::{Done, Handler, Spec, TaskCtx, TaskError};
use async_trait::async_trait;

use crate::config::Config;

pub const KIND: &str = "learning.calibrate";
/// What a measurement by the configured route is filed under.
const ROUTE: &str = "judge route";

/// Queues a measurement of the reviewer. A second ask while one waits or runs is the same task.
#[must_use]
pub fn task(lane: Lane) -> NewTask {
    NewTask::new(KIND, "Measuring the reviewer", lane, Pool::of(lane)).deduped_on(KIND)
}

pub struct CalibrateTask {
    pub store: Store,
    /// The router: the reviewer asks under the `judge` route.
    pub model: Arc<dyn ModelClient>,
}

#[async_trait]
impl Handler for CalibrateTask {
    fn spec(&self) -> Spec {
        Spec {
            kind: KIND,
            requeue: true,
            cancellable: true,
        }
    }

    async fn run(&self, ctx: &TaskCtx) -> Result<Done, TaskError> {
        let (store, id) = (self.store.clone(), ctx.task().id);
        let progress = move |line: String| {
            let store = store.clone();
            tokio::spawn(async move {
                if let Err(error) = store.set_task_progress(id, line).await {
                    tracing::debug!(%error, "could not record the measurement's progress");
                }
            });
        };
        let run = reviewer::calibrate(&*self.model, &self.store, ROUTE, &progress)
            .await
            .map_err(|error| match error {
                ReviewerError::Store(error) => TaskError::from(error),
                // No judge could answer: the next learning run asks for a measurement again.
                other => TaskError::Fatal(other.to_string()),
            })?;
        Done::of(&serde_json::json!({
            "pairs": run.pairs,
            "correct": run.correct,
            "trusted": run.trusted,
            "summary": run.summary,
        }))
    }
}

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

/// The options of `asterick calibrate`.
struct Options {
    config: PathBuf,
    db: PathBuf,
    /// One route step to judge on its own, such as `groq:openai/gpt-oss-120b`, instead of the
    /// `judge` route: for comparing judges.
    judge: Option<String>,
    /// Run one learning pass first and print what it did.
    learn: bool,
    /// Afterwards, have the reviewer choose among the drafts that wait, and print each one's
    /// standing. Nothing is scheduled.
    pick: bool,
}

fn options(args: &[OsString]) -> anyhow::Result<Options> {
    let (mut config, mut db, mut judge) = (PathBuf::from("asterick.toml"), None, None);
    let (mut learn, mut pick) = (false, false);
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        if flag == "--learn" {
            learn = true;
            continue;
        }
        if flag == "--pick" {
            pick = true;
            continue;
        }
        let value = args.next().context("each option needs a value")?;
        match flag.to_string_lossy().as_ref() {
            "--config" => config = value.into(),
            "--db" => db = Some(PathBuf::from(value)),
            "--judge" => judge = Some(value.to_string_lossy().into_owned()),
            other => anyhow::bail!("unknown option {other}"),
        }
    }
    let db = db.context(
        "--db <copy of the database> is required: a measurement never uses the live one",
    )?;
    Ok(Options {
        config,
        db,
        judge,
        learn,
        pick,
    })
}

/// The command's own stack: a copy of the database, the local model paced, and the router over
/// the routes in `asterick.toml`.
pub(crate) fn connect(config: &Config, db: &Path) -> anyhow::Result<(Store, Arc<Router>)> {
    let store = Store::open(db).with_context(|| format!("opening {}", db.display()))?;
    let http = reqwest::Client::builder()
        .user_agent(concat!("asterick-calibrate/", env!("CARGO_PKG_VERSION")))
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
    let router = Arc::new(Router::new(RouterSetup {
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

/// `asterick calibrate --db <copy of the database> [--judge <route step>] [--learn] [--pick]`:
/// measures his posts, optionally runs one learning pass, then measures the reviewer once and
/// prints the numbers; with `--pick` it also has the reviewer choose among the waiting drafts.
/// Like the benchmark, it never touches the live database.
pub async fn cli(args: &[OsString]) -> anyhow::Result<()> {
    let options = options(args)?;
    let config = Config::load(&options.config)?;
    let (store, router) = connect(&config, &options.db)?;
    let handle = OwnHandle::from(config.x.handle.as_str());

    if options.learn {
        let ctx = learn::Ctx {
            model: &*router,
            store: &store,
            handle: &handle,
            lane: Lane::User,
            asked: true,
        };
        let report = learn::run(&ctx, &|step| println!("  {step}")).await?;
        println!("learning pass: {}\n", report.summary());
        if let Some(voice) = store.live_voice().await? {
            println!("voice profile {}:\n{}\n", voice.id, voice.text);
        }
    } else {
        let measured = store.measure_posts(handle).await?;
        println!("measured {} posts", measured.posts);
    }

    let progress = |line: String| println!("  {line}");
    let run = match &options.judge {
        Some(step) => {
            let judge = router
                .pinned(step)
                .with_context(|| format!("{step} is not a model on any route"))?;
            reviewer::calibrate(&judge, &store, step, &progress).await?
        }
        None => reviewer::calibrate(&*router, &store, ROUTE, &progress).await?,
    };
    println!("\n{}", run.summary);
    println!("{}", serde_json::to_string_pretty(&run.detail)?);

    if options.pick {
        let waiting = store.autopilot_post_candidates().await?;
        let chosen = reviewer::pick(&*router, &store, &waiting).await?;
        println!("\n{} drafts wait", waiting.len());
        for draft in store.autopilot_post_candidates().await? {
            if let Some(standing) = &draft.reviewer {
                println!(
                    "- {:.2} {}",
                    standing.score,
                    draft.text.replace('\n', " / ")
                );
                println!("  {}", standing.lines.join(", "));
            }
        }
        match chosen {
            Some((draft, why)) => println!("the reviewer would send draft {draft}: {why}"),
            None => println!("the reviewer would send none of them"),
        }
    }
    Ok(())
}
