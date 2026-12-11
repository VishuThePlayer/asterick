//! The offline test as a task, and what the Learned page shows of the learner: his voice
//! profile, the house rules his data supports and how the last test went.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context;
use asterick_core::engine::eval::{self, EvalError, Judge, Setup};
use asterick_core::engine::profile;
use asterick_core::model::{
    ChatRequest, ChatStream, Labelled, Lane, ModelClient, ModelError, OpenAiClient, Purpose,
};
use asterick_core::providers::{Only, Provider, Router, Setup as RouterSetup};
use asterick_core::skills::{SkillLibrary, SkillRoot};
use asterick_core::store::{
    EvalRunRow, NewTask, OwnHandle, Pool, Rule, Store, StoreError, TaskFilter, Voice,
};
use asterick_core::tasks::{Done, Handler, Spec, TaskCtx, TaskError};
use async_trait::async_trait;
use serde::Serialize;

use crate::config::Config;

pub const KIND: &str = "learning.eval";
/// Judges, in order: the first that answers decides each pair. Never the local writer.
const JUDGES: [(Provider, &str); 3] = [
    (Provider::Gemini, "gemini-3.5-flash-lite"),
    (Provider::Gemini, "gemini-3.5-flash"),
    (Provider::Groq, "openai/gpt-oss-120b"),
];

/// Queues the offline test. A second ask while one waits or runs is the same task.
#[must_use]
pub fn task(lane: Lane) -> NewTask {
    NewTask::new(KIND, "Testing the new voice profile", lane, Pool::of(lane)).deduped_on(KIND)
}

pub struct EvalTask {
    pub store: Store,
    pub router: Arc<Router>,
    pub skills: Arc<SkillLibrary>,
    pub handle: OwnHandle,
}

/// The cloud models that may judge, each asked alone: never the local model that wrote.
struct Panel {
    lane: Lane,
    pinned: Vec<(String, Only)>,
}

impl Panel {
    fn new(router: &Arc<Router>, lane: Lane) -> Self {
        let pinned = JUDGES
            .iter()
            .filter_map(|(provider, model)| {
                router
                    .only(*provider, model)
                    .map(|only| (format!("{}:{model}", provider.as_str()), only))
            })
            .collect();
        Self { lane, pinned }
    }

    /// They read public posts only, so they are `Study` work and may be in the cloud.
    fn judges(&self) -> Vec<Judge<'_>> {
        self.pinned
            .iter()
            .map(|(name, only)| Judge {
                name: name.clone(),
                model: Box::new(
                    Labelled::new(only, self.lane, "Offline test judge").task(Purpose::Study),
                ),
            })
            .collect()
    }
}

impl EvalTask {
    /// Runs the offline test once. Both arms are written by the local model, so the profile and
    /// what he taught stay home.
    async fn test(
        &self,
        lane: Lane,
        progress: &(dyn Fn(String) + Sync),
    ) -> Result<eval::Outcome, EvalError> {
        let writer = Labelled::new(&*self.router, lane, "Offline test").task(Purpose::Post);
        let panel = Panel::new(&self.router, lane);
        let judges = panel.judges();
        println!(
            "judges: {}",
            judges
                .iter()
                .map(|judge| judge.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );
        let setup = Setup {
            store: &self.store,
            skills: &self.skills,
            handle: &self.handle,
            generator: &writer,
            generator_name: "glm".to_owned(),
            reviewer: &writer,
            judges: &judges,
        };
        eval::run(&setup, progress).await
    }
}

#[async_trait]
impl Handler for EvalTask {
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
                    tracing::debug!(%error, "could not record the test's progress");
                }
            });
        };
        let outcome = self
            .test(ctx.task().lane, &progress)
            .await
            .map_err(|error| match error {
                EvalError::Store(error) => TaskError::from(error),
                other => TaskError::Fatal(other.to_string()),
            })?;
        Done::of(&serde_json::json!({
            "run": outcome.run,
            "verdict": outcome.verdict,
            "wins_a": outcome.wins_a,
            "wins_b": outcome.wins_b,
            "reasons": outcome.reasons,
        }))
    }
}

/// What the Learned page shows of the learner.
#[derive(Debug, Serialize)]
pub struct Learner {
    /// His hand-written posts measured, and how many have settled.
    pub posts: usize,
    pub settled: usize,
    pub live: Option<Voice>,
    pub candidate: Option<Voice>,
    pub house: Vec<Rule>,
    /// The newest run with a verdict, without its per-case results.
    pub last_run: Option<EvalRunRow>,
    pub running: bool,
    /// A candidate waits for its first test.
    pub waiting: bool,
}

pub async fn learner(store: &Store) -> Result<Learner, StoreError> {
    let (posts, settled) = store.own_counts().await?;
    let mut last_run = store.last_decided_run().await?;
    if let Some(run) = &mut last_run
        && let Some(serde_json::Value::Object(results)) = &mut run.results
    {
        results.remove("cases");
    }
    let running = !store
        .tasks(TaskFilter {
            kind: Some(KIND.to_owned()),
            state: Some("active".to_owned()),
            ..TaskFilter::default()
        })
        .await?
        .is_empty();
    Ok(Learner {
        posts,
        settled,
        live: store.live_voice().await?,
        candidate: store.candidate_voice().await?,
        house: store.house_rules().await?,
        last_run,
        running,
        waiting: store.eval_waiting().await?,
    })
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

/// `--config` and `--db` of `asterick eval`.
fn options(args: &[OsString]) -> anyhow::Result<(PathBuf, PathBuf)> {
    let (mut config, mut db) = (PathBuf::from("asterick.toml"), None);
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        let value = args.next().context("each option needs a value")?;
        match flag.to_string_lossy().as_ref() {
            "--config" => config = value.into(),
            "--db" => db = Some(PathBuf::from(value)),
            other => anyhow::bail!("unknown option {other}"),
        }
    }
    let db =
        db.context("--db <copy of the database> is required: the test never uses the live one")?;
    Ok((config, db))
}

/// The test's own stack: a copy of the database, the local model paced, and the router over
/// the routes in `asterick.toml`.
fn connect(config: &Config, db: &Path) -> anyhow::Result<EvalTask> {
    let store = Store::open(db).with_context(|| format!("opening {}", db.display()))?;
    let http = reqwest::Client::builder()
        .user_agent(concat!("asterick-eval/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()?;
    let keys = config.provider_keys();
    anyhow::ensure!(
        keys.gemini.is_some() || keys.groq.is_some(),
        "set {} or {} so a cloud model can judge",
        config.providers.gemini.key_env,
        config.providers.groq.key_env
    );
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
            .resolve_with(config.providers.privacy.job_data_to_cloud)
            .context("[routing]")?,
        keys,
    }));
    let skills = Arc::new(SkillLibrary::open(vec![SkillRoot {
        dir: config.skills.dir.clone(),
        ability: "core",
        flat_only: false,
    }]));
    Ok(EvalTask {
        store,
        router,
        skills,
        handle: OwnHandle::from(config.x.handle.as_str()),
    })
}

/// `asterick eval --db <copy of the database>`: measures his posts, builds the candidate voice
/// profile if none waits, and runs the offline test once. Like the benchmark, it never touches
/// the live database.
pub async fn cli(args: &[OsString]) -> anyhow::Result<()> {
    let (config_path, db) = options(args)?;
    let config = Config::load(&config_path)?;
    let task = connect(&config, &db)?;

    let study = Labelled::new(&*task.router, Lane::User, "Studying his posts").task(Purpose::Study);
    let never = task.store.never_mention().await?;
    let prepared = profile::prepare(&study, &task.store, &task.handle, &never).await?;
    println!("measured {} of his posts; {prepared:?}", prepared.posts);
    if let Some(voice) = task.store.candidate_voice().await? {
        println!("candidate voice profile {}:\n{}\n", voice.id, voice.text);
    }
    let outcome = task.test(Lane::User, &|line| println!("  {line}")).await?;
    println!("\nrun {}: {}", outcome.run, outcome.verdict.to_uppercase());
    println!(
        "wins A (live) {}  wins B (candidate) {}  ties {}  p = {:.3}",
        outcome.wins_a, outcome.wins_b, outcome.ties, outcome.p_value
    );
    for reason in &outcome.reasons {
        println!("  {reason}");
    }
    Ok(())
}
