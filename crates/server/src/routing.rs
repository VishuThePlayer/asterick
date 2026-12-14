//! The routing page's API: which models do which job, changed from the app without a restart.
//!
//! `asterick.toml` stays the defaults, with their reasons; what the owner changes in the app is a
//! row in `route_overrides`, and every change is a `route_revisions` row holding the state before
//! and after (the backup and the undo source). The server never writes the file.
//!
//! Every write goes through [`RoutingService::write`]: take the lock, compare the revision the
//! page started from, validate the whole proposed table, commit, swap the router's table, then
//! announce `routing_changed`. The swap is in memory and cannot fail, so the database and the
//! router never disagree.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;

use asterick_core::model::{ChatEvent, ChatRequest, Image, Lane, Message, ModelClient, Purpose};
use asterick_core::providers::presets::{self, CostClass, Facts, PresetId, PresetOutcome};
use asterick_core::providers::rules::{self, LOCKED, Report, RuleContext, Violation};
use asterick_core::providers::suggest::{self, JobFacts, Suggestion};
use asterick_core::providers::{
    Cap, HopSpec, PrivacyConfig, Provider, ProvidersConfig, Router as ModelRouter, RoutingConfig,
    StepState, StepStatus,
};
use asterick_core::store::{RouteRevision, RoutingSnapshot, Saved, Store, StoreError};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{Mutex, broadcast};

use crate::error::ApiError;
use crate::routes::AppState;

/// A route test's question: short, public and the same every time.
const TEST_QUESTION: &str = "Answer with the one word: ok";
const TEST_TOKENS: u32 = 16;
/// An 8x8 grey PNG, for testing the picture route.
const TEST_PICTURE: [u8; 72] = [
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0,
    0, 0, 75, 109, 41, 220, 0, 0, 0, 15, 73, 68, 65, 84, 120, 218, 99, 104, 192, 1, 24, 134, 150,
    4, 0, 130, 243, 96, 1, 37, 149, 179, 99, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];
const LOCKED_WHY: &str = "Stays on this machine: the local model only.";

pub struct RoutingService {
    store: Store,
    router: Arc<ModelRouter>,
    /// The toml layer as loaded: the defaults Reset returns to.
    file: RoutingConfig,
    /// From the toml; not editable in the app, on purpose.
    privacy: PrivacyConfig,
    caps: Vec<Cap>,
    write_lock: Mutex<()>,
    testing: Mutex<()>,
    /// Overrides set aside at start because they no longer pass, in words.
    boot_notes: Vec<String>,
    changes: broadcast::Sender<i64>,
}

/// Where a job's route comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RouteSource {
    CodeDefault,
    File,
    Override,
}

#[derive(Debug, Serialize)]
pub struct Addable {
    pub step: String,
    pub allowed: bool,
    pub why_not: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct JobRoute {
    pub job: Purpose,
    pub source: RouteSource,
    pub locked: Option<&'static str>,
    pub may_leave: bool,
    /// In order, the local model included even while it is off.
    pub steps: Vec<StepStatus>,
    /// What Reset returns to.
    pub file_steps: Vec<String>,
    /// The step that would take the next call.
    pub serving: Option<usize>,
    /// No usable step once the local model is off.
    pub needs_local: bool,
    pub addable: Vec<Addable>,
}

#[derive(Debug, Serialize)]
pub struct ModelFacts {
    pub step: String,
    pub cost: CostClass,
}

#[derive(Debug, Serialize)]
pub struct RoutingState {
    pub revision: i64,
    pub local_off: bool,
    /// Whether the local model server answers now.
    pub local_up: bool,
    pub jobs: Vec<JobRoute>,
    pub models: Vec<ModelFacts>,
    pub boot_notes: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TestOutcome {
    Answered,
    Failed,
    NotCalled,
}

#[derive(Debug, Serialize)]
pub struct StepTest {
    pub step: String,
    pub outcome: TestOutcome,
    pub ms: Option<i64>,
    pub words: String,
}

#[derive(Debug, Serialize)]
pub struct TestRun {
    pub job: Purpose,
    pub results: Vec<StepTest>,
}

/// Why a write or a test did not happen.
#[derive(Debug)]
pub enum Refusal {
    /// Another change came first; this is the latest revision.
    Stale(i64),
    Invalid(Vec<Violation>),
    Busy(&'static str),
    NotFound(String),
    Bad(String),
    Store(StoreError),
}

impl From<StoreError> for Refusal {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        match self {
            Self::Stale(revision) => (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": "The routes changed elsewhere; your edit is based on an older version.",
                    "revision": revision,
                })),
            )
                .into_response(),
            Self::Invalid(violations) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({
                    "error": violations.first().map_or("This change breaks a rule.", |v| v.message.as_str()),
                    "violations": violations,
                })),
            )
                .into_response(),
            Self::Busy(why) => (StatusCode::CONFLICT, Json(json!({ "error": why }))).into_response(),
            Self::NotFound(why) => (StatusCode::NOT_FOUND, Json(json!({ "error": why }))).into_response(),
            Self::Bad(why) => (StatusCode::BAD_REQUEST, Json(json!({ "error": why }))).into_response(),
            Self::Store(error) => ApiError::from(error).into_response(),
        }
    }
}

/// The state's words for a step that a test does not call.
fn not_called_words(state: &StepState) -> String {
    match state {
        StepState::NoKey => "no key set".to_owned(),
        StepState::KeyRefused => "the provider refused the key".to_owned(),
        StepState::Cooling { until } => {
            format!("cooling down until {}", until.format("%H:%M:%S UTC"))
        }
        StepState::Capped { .. } => "its cap is reached".to_owned(),
        StepState::QuotaOut { .. } => "used up for today".to_owned(),
        StepState::Down { why } if why == "not running" => {
            "not running; a test does not start it".to_owned()
        }
        StepState::Down { why } => why.clone(),
        StepState::Off => "the local model is off".to_owned(),
        StepState::Ready | StepState::Paced => String::new(),
    }
}

fn parse_steps(steps: &[String]) -> Vec<HopSpec> {
    steps.iter().filter_map(|step| step.parse().ok()).collect()
}

impl RoutingService {
    /// Seeds the models the app may pick from, loads what the app changed, sets aside any change
    /// that no longer passes (writing a `boot-drop` revision when `record`), and puts the result
    /// in force. A bad override never stops the server; a bad toml already did.
    pub async fn start(
        store: Store,
        router: Arc<ModelRouter>,
        file: RoutingConfig,
        providers: &ProvidersConfig,
        chat_models: &[String],
        record: bool,
    ) -> anyhow::Result<Self> {
        let mut seeds: Vec<String> = RoutingConfig::code_defaults().into_values().flatten().collect();
        seeds.extend(file.steps().into_values().flatten());
        seeds.extend(chat_models.iter().cloned());
        seeds.extend(providers.caps.iter().map(|cap| cap.step.clone()));
        // Each direct Gemini web step offers its Relay twin too, the fallback the routing page
        // lists under its own heading (in no default).
        let twins: Vec<String> = seeds
            .iter()
            .filter_map(|step| {
                step.strip_prefix("comma:")
                    .map(|model| format!("relay:{model}"))
            })
            .collect();
        seeds.extend(twins);
        // AI Studio's picture models are always known, so the image route can be set to one from
        // the routing page (no route names them by default before the cutover). No Relay twin.
        seeds.extend(
            asterick_core::providers::AISTUDIO_PICTURE_MODELS
                .iter()
                .map(|id| format!("comma:aistudio:{id}")),
        );
        router.register(&parse_steps(&seeds));
        if record && store.seed_scores().await? {
            tracing::info!("seeded the bake-off scores of 2026-12-13");
        }
        let (changes, _) = broadcast::channel(16);
        let mut service = Self {
            store,
            router,
            file,
            privacy: providers.privacy,
            caps: providers.caps.clone(),
            write_lock: Mutex::new(()),
            testing: Mutex::new(()),
            boot_notes: Vec::new(),
            changes,
        };
        let saved = service.store.routing().await?;
        let (kept, notes) = service.settle(saved.overrides());
        let mut revision = saved.revision;
        if !notes.is_empty() {
            for note in &notes {
                tracing::warn!(note, "set aside a routing change at start");
            }
            if record {
                let after = RoutingSnapshot {
                    overrides: kept.iter().map(|(k, v)| (*k, v.clone())).collect(),
                    local_off: saved.snapshot.local_off,
                };
                if let Saved::Written(id) = service
                    .store
                    .save_routing(Some(saved.revision), after, "boot-drop".into(), Some(notes.join(" ")))
                    .await?
                {
                    revision = id;
                }
            }
        }
        service.boot_notes = notes;
        service.put_in_force(revision, &kept, saved.snapshot.local_off);
        Ok(service)
    }

    /// The overrides that pass with the file, and a note for each one set aside.
    fn settle(
        &self,
        mut overrides: HashMap<Purpose, Vec<String>>,
    ) -> (HashMap<Purpose, Vec<String>>, Vec<String>) {
        let mut notes = Vec::new();
        loop {
            let (_, report) = self.proposed(&overrides);
            if report.passes() || overrides.is_empty() {
                return (overrides, notes);
            }
            let mut dropped = false;
            for violation in &report.violations {
                if overrides.remove(&violation.job).is_some() {
                    notes.push(format!(
                        "Your change to {} was set aside at start: {}",
                        rules::title(violation.job),
                        violation.message
                    ));
                    dropped = true;
                }
            }
            if !dropped {
                // A rule broken across jobs by overrides on other jobs: back to the file.
                notes.push(format!(
                    "Your routing changes were set aside at start: {}",
                    report.violations.first().map_or("", |v| v.message.as_str())
                ));
                overrides.clear();
            }
        }
    }

    fn known(&self) -> HashSet<String> {
        self.router.registry_steps().into_iter().collect()
    }

    /// The whole table with `overrides` in place, and how it fares against the rules.
    fn proposed(&self, overrides: &HashMap<Purpose, Vec<String>>) -> (HashMap<Purpose, Vec<String>>, Report) {
        let table = self.file.overlaid(overrides).steps();
        let known = self.known();
        let overridden: Vec<Purpose> = overrides.keys().copied().collect();
        let report = rules::validate(
            &table,
            &RuleContext {
                privacy: self.privacy,
                known: Some(&known),
                caps: &self.caps,
                overridden: &overridden,
            },
        );
        (table, report)
    }

    fn put_in_force(&self, revision: i64, overrides: &HashMap<Purpose, Vec<String>>, local_off: bool) {
        let routes = match self.file.overlaid(overrides).resolve_with(self.privacy) {
            Ok(routes) => routes,
            Err(error) => {
                // Validation passed, so this is not expected; the file's own routes resolved at start.
                tracing::error!(%error, "a stored route does not resolve; using the file's");
                self.file.resolve_with(self.privacy).unwrap_or_default()
            }
        };
        self.router.swap_routes(revision, &routes, local_off);
    }

    /// Announces each new revision.
    pub fn subscribe(&self) -> broadcast::Receiver<i64> {
        self.changes.subscribe()
    }

    /// The one way anything is written: compare, validate, commit, swap, announce.
    async fn write(
        &self,
        base: i64,
        build: impl FnOnce(&RoutingSnapshot) -> Result<RoutingSnapshot, Refusal>,
        source: String,
        note: Option<String>,
    ) -> Result<i64, Refusal> {
        let _writing = self.write_lock.lock().await;
        let saved = self.store.routing().await?;
        if saved.revision != base {
            return Err(Refusal::Stale(saved.revision));
        }
        let mut after = build(&saved.snapshot)?;
        let asked: HashMap<Purpose, Vec<String>> =
            after.overrides.iter().map(|(k, v)| (*k, v.clone())).collect();
        let (_, report) = self.proposed(&asked);
        if !report.passes() {
            return Err(Refusal::Invalid(report.violations));
        }
        // An override that says what the file says is no change.
        after.overrides.retain(|job, steps| *steps != self.file.route(*job));
        let overrides: HashMap<Purpose, Vec<String>> =
            after.overrides.iter().map(|(k, v)| (*k, v.clone())).collect();
        if let Err(error) = self.file.overlaid(&overrides).resolve_with(self.privacy) {
            return Err(Refusal::Bad(error.to_string()));
        }
        let local_off = after.local_off;
        match self.store.save_routing(Some(base), after, source, note).await? {
            Saved::Stale(latest) => Err(Refusal::Stale(latest)),
            Saved::Written(revision) => {
                self.put_in_force(revision, &overrides, local_off);
                let _ = self.changes.send(revision);
                Ok(revision)
            }
        }
    }

    /// Everything the page shows.
    pub async fn state(&self, local_up: bool) -> Result<RoutingState, StoreError> {
        let saved = self.store.routing().await?;
        let overrides = saved.overrides();
        let scores = self.store.model_scores().await?;
        let facts = Facts { scores: &scores };
        let (current, _) = self.proposed(&overrides);
        let mut known: Vec<String> = self.known().into_iter().collect();
        known.sort();
        let mut jobs = Vec::new();
        for job in Purpose::ALL {
            let mut steps = self.router.route_status(job, local_up).await;
            for step in &mut steps {
                step.score = presets::score_for(&facts, job, &step.step).cloned();
            }
            let on_route = current.get(&job).cloned().unwrap_or_default();
            let addable = if LOCKED.contains(&job) {
                Vec::new()
            } else {
                known
                    .iter()
                    .filter(|step| !on_route.contains(step))
                    .map(|step| self.addable(&overrides, job, &on_route, step))
                    .collect()
            };
            jobs.push(JobRoute {
                job,
                source: if overrides.contains_key(&job) {
                    RouteSource::Override
                } else if self.file.named().contains_key(&job) {
                    RouteSource::File
                } else {
                    RouteSource::CodeDefault
                },
                locked: LOCKED.contains(&job).then_some(LOCKED_WHY),
                may_leave: job.may_leave(self.privacy),
                serving: steps.iter().position(|step| step.state.takes_work()),
                needs_local: !steps.is_empty() && steps.iter().all(|step| step.step == "glm"),
                file_steps: self.file.route(job),
                steps,
                addable,
            });
        }
        Ok(RoutingState {
            revision: saved.revision,
            local_off: saved.snapshot.local_off,
            local_up,
            jobs,
            models: known
                .iter()
                .filter_map(|step| {
                    let spec: HopSpec = step.parse().ok()?;
                    Some(ModelFacts {
                        step: step.clone(),
                        cost: presets::cost_class(&spec),
                    })
                })
                .collect(),
            boot_notes: self.boot_notes.clone(),
        })
    }

    /// Whether `step` may be added to the end of `job`'s route, with the server's reason if not.
    fn addable(
        &self,
        overrides: &HashMap<Purpose, Vec<String>>,
        job: Purpose,
        on_route: &[String],
        step: &str,
    ) -> Addable {
        let mut next = overrides.clone();
        next.insert(job, on_route.iter().cloned().chain([step.to_owned()]).collect());
        let (_, report) = self.proposed(&next);
        let why_not = report
            .violations
            .iter()
            .find(|violation| violation.step.as_deref() == Some(step))
            .map(|violation| violation.message.clone());
        Addable {
            step: step.to_owned(),
            allowed: why_not.is_none(),
            why_not,
        }
    }

    /// The rules over the stored state with `changes` laid on it; writes nothing.
    async fn check(&self, changes: &HashMap<Purpose, Vec<String>>) -> Result<Report, StoreError> {
        let mut overrides = self.store.routing().await?.overrides();
        overrides.extend(changes.iter().map(|(k, v)| (*k, v.clone())));
        Ok(self.proposed(&overrides).1)
    }

    /// One tiny call per step, in order, with no fallback; nothing is posted. A step that is
    /// held back is not called, the local model is never started, and Gemini web only when
    /// asked for.
    pub async fn test(
        &self,
        job: Purpose,
        draft: Option<Vec<String>>,
        include_paced: bool,
        local_up: bool,
    ) -> Result<TestRun, Refusal> {
        let Ok(_running) = self.testing.try_lock() else {
            return Err(Refusal::Busy("A route test is already running."));
        };
        let steps = match draft {
            Some(steps) => {
                let report = self.check(&HashMap::from([(job, steps.clone())])).await?;
                if !report.passes() {
                    return Err(Refusal::Invalid(report.violations));
                }
                steps
            }
            None => self
                .router
                .table()
                .listed(job)
                .iter()
                .map(|spec| if spec.provider == Provider::Glm { "glm".to_owned() } else { format!("{}:{}", spec.provider.as_str(), spec.model) })
                .collect(),
        };
        let mut results = Vec::new();
        for step in steps {
            results.push(self.test_step(job, &step, include_paced, local_up).await);
        }
        Ok(TestRun { job, results })
    }

    async fn test_step(&self, job: Purpose, step: &str, include_paced: bool, local_up: bool) -> StepTest {
        let not_called = |words: String| StepTest {
            step: step.to_owned(),
            outcome: TestOutcome::NotCalled,
            ms: None,
            words,
        };
        let Ok(spec) = step.parse::<HopSpec>() else {
            return not_called("not a model step".to_owned());
        };
        let status = self.router.step_status(job, &spec, local_up).await;
        if !status.state.takes_work() {
            return not_called(not_called_words(&status.state));
        }
        if status.state == StepState::Paced && !include_paced {
            return not_called("skipped: each test opens a real Gemini web chat".to_owned());
        }
        let Some(only) = self.router.pinned(step) else {
            return not_called("not a model Asterick knows".to_owned());
        };
        let started = Instant::now();
        let answer = if job == Purpose::Vision {
            let picture = Image {
                mime: "image/png".to_owned(),
                bytes: TEST_PICTURE.to_vec(),
            };
            only.describe(&picture, "Describe this picture in three words.").await
        } else {
            let messages = [Message::User {
                content: TEST_QUESTION.to_owned(),
            }];
            let request = ChatRequest {
                messages: &messages,
                tools: &[],
                max_tokens: TEST_TOKENS,
                json: false,
                schema: None,
                lane: Lane::User,
                label: "route test",
                task: job,
                pin: None,
                thinking: None,
            };
            match only.chat(request).await {
                Ok(stream) => stream
                    .try_fold(String::new(), |mut text, event| async move {
                        if let ChatEvent::TextDelta(delta) = event {
                            text.push_str(&delta);
                        }
                        Ok(text)
                    })
                    .await,
                Err(error) => Err(error),
            }
        };
        let ms = i64::try_from(started.elapsed().as_millis()).unwrap_or(i64::MAX);
        match answer {
            Ok(text) => StepTest {
                step: step.to_owned(),
                outcome: TestOutcome::Answered,
                ms: Some(ms),
                words: text.trim().chars().take(80).collect(),
            },
            Err(error) => StepTest {
                step: step.to_owned(),
                outcome: TestOutcome::Failed,
                ms: Some(ms),
                words: error.to_string(),
            },
        }
    }

    /// A preset over `jobs`, as the change it would make; writes nothing.
    async fn preview(&self, preset: PresetId, jobs: Option<Vec<Purpose>>) -> Result<Preview, StoreError> {
        let saved = self.store.routing().await?;
        let overrides = saved.overrides();
        let scores = self.store.model_scores().await?;
        let facts = Facts { scores: &scores };
        let (current, _) = self.proposed(&overrides);
        if preset == PresetId::NoLocal && jobs.is_none() {
            let stops = Purpose::ALL
                .into_iter()
                .filter(|job| current.get(job).is_some_and(|steps| steps.iter().all(|step| step == "glm")))
                .collect();
            return Ok(Preview {
                changes: HashMap::new(),
                unchanged: Vec::new(),
                violations: Vec::new(),
                local_off: true,
                stops,
            });
        }
        let jobs = jobs.unwrap_or_else(|| Purpose::ALL.to_vec());
        let mut changes = HashMap::new();
        let mut unchanged = Vec::new();
        for job in jobs {
            let steps = current.get(&job).cloned().unwrap_or_default();
            match presets::apply(preset, job, &steps, &facts) {
                PresetOutcome::Changed { steps } => {
                    changes.insert(job, steps);
                }
                PresetOutcome::Unchanged { why } => unchanged.push(Unchanged { job, why }),
            }
        }
        let mut proposed = overrides;
        proposed.extend(changes.iter().map(|(k, v)| (*k, v.clone())));
        let (_, report) = self.proposed(&proposed);
        Ok(Preview {
            changes,
            unchanged,
            violations: report.violations,
            local_off: false,
            stops: Vec::new(),
        })
    }

    async fn suggestions(&self, local_up: bool) -> Result<Vec<Suggestion>, StoreError> {
        let overrides = self.store.routing().await?.overrides();
        let scores = self.store.model_scores().await?;
        let facts = Facts { scores: &scores };
        let (table, _) = self.proposed(&overrides);
        let mut statuses = Vec::new();
        for job in Purpose::ALL {
            statuses.push((job, self.router.route_status(job, local_up).await));
        }
        let jobs: Vec<JobFacts<'_>> = statuses
            .iter()
            .map(|(job, steps)| JobFacts { job: *job, steps })
            .collect();
        let known = self.known();
        let overridden: Vec<Purpose> = overrides.keys().copied().collect();
        let ctx = RuleContext {
            privacy: self.privacy,
            known: Some(&known),
            caps: &self.caps,
            overridden: &overridden,
        };
        Ok(suggest::suggest(&jobs, &facts, &table, &ctx, chrono::Utc::now().date_naive()))
    }
}

/// Loads what the app changed into a router built from the file, for a command that runs on a
/// copy of the database (`asterick shiplog`). Writes nothing.
pub async fn apply_saved(
    store: &Store,
    router: &Arc<ModelRouter>,
    config: &crate::config::Config,
) -> anyhow::Result<()> {
    RoutingService::start(
        store.clone(),
        Arc::clone(router),
        config.routing.clone(),
        &config.providers,
        &config.chat.models,
        false,
    )
    .await?;
    Ok(())
}

#[derive(Debug, Serialize)]
struct Unchanged {
    job: Purpose,
    why: String,
}

#[derive(Debug, Serialize)]
struct Preview {
    changes: HashMap<Purpose, Vec<String>>,
    unchanged: Vec<Unchanged>,
    violations: Vec<Violation>,
    /// The preset turns the local-model switch off instead of editing routes.
    local_off: bool,
    /// The jobs that stop while it is off.
    stops: Vec<Purpose>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/routing", get(get_state).put(put_changes))
        .route("/api/routing/check", post(check))
        .route("/api/routing/local", put(set_local))
        .route("/api/routing/history", get(history))
        .route("/api/routing/undo", post(undo))
        .route("/api/routing/presets", get(list_presets))
        .route("/api/routing/presets/{id}/preview", post(preview))
        .route("/api/routing/suggestions", get(suggestions))
        .route("/api/routing/{job}", delete(reset))
        .route("/api/routing/{job}/test", post(test_route))
}

async fn current(state: &AppState) -> Result<Json<RoutingState>, Refusal> {
    let up = crate::routes::local_model_up(state).await;
    Ok(Json(state.routing.state(up).await?))
}

async fn get_state(State(state): State<AppState>) -> Result<Json<RoutingState>, Refusal> {
    current(&state).await
}

#[derive(Deserialize)]
struct Changes {
    changes: HashMap<Purpose, Vec<String>>,
}

async fn check(State(state): State<AppState>, Json(body): Json<Changes>) -> Result<Json<Report>, Refusal> {
    Ok(Json(state.routing.check(&body.changes).await?))
}

#[derive(Deserialize)]
struct Put {
    base_revision: i64,
    changes: HashMap<Purpose, Vec<String>>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    note: Option<String>,
}

/// What a page may name as the source of a change.
fn source_of(source: Option<String>) -> Result<String, Refusal> {
    let source = source.unwrap_or_else(|| "manual".to_owned());
    let allowed = source == "manual"
        || source
            .strip_prefix("preset:")
            .is_some_and(|id| PresetId::ALL.iter().any(|preset| preset.as_str() == id))
        || source.strip_prefix("suggestion:").is_some_and(|kind| {
            !kind.is_empty() && kind.chars().all(|c| c.is_ascii_lowercase() || c == '_')
        });
    if allowed {
        Ok(source)
    } else {
        Err(Refusal::Bad(format!("{source:?} is not a source of a change")))
    }
}

async fn put_changes(State(state): State<AppState>, Json(body): Json<Put>) -> Result<Json<RoutingState>, Refusal> {
    let source = source_of(body.source)?;
    if body.changes.is_empty() {
        return Err(Refusal::Bad("nothing to change".to_owned()));
    }
    let changes = body.changes;
    state
        .routing
        .write(
            body.base_revision,
            |before| {
                let mut after = before.clone();
                after.overrides.extend(changes);
                Ok(after)
            },
            source,
            body.note,
        )
        .await?;
    current(&state).await
}

#[derive(Deserialize)]
struct Base {
    base_revision: i64,
}

async fn reset(
    State(state): State<AppState>,
    Path(job): Path<Purpose>,
    Json(body): Json<Base>,
) -> Result<Json<RoutingState>, Refusal> {
    state
        .routing
        .write(
            body.base_revision,
            |before| {
                let mut after = before.clone();
                if after.overrides.remove(&job).is_none() {
                    return Err(Refusal::NotFound(format!(
                        "{} has no change to reset",
                        rules::title(job)
                    )));
                }
                Ok(after)
            },
            "reset".to_owned(),
            None,
        )
        .await?;
    current(&state).await
}

#[derive(Deserialize)]
struct Local {
    off: bool,
    base_revision: i64,
}

/// Leaves the local model out of every route, or puts it back. No route is edited, and the
/// model process is not stopped (that is the System section's).
async fn set_local(State(state): State<AppState>, Json(body): Json<Local>) -> Result<Json<RoutingState>, Refusal> {
    let off = body.off;
    state
        .routing
        .write(
            body.base_revision,
            |before| {
                Ok(RoutingSnapshot {
                    local_off: off,
                    ..before.clone()
                })
            },
            if off { "local-off" } else { "local-on" }.to_owned(),
            None,
        )
        .await?;
    current(&state).await
}

#[derive(Deserialize)]
struct Limit {
    limit: Option<usize>,
}

async fn history(State(state): State<AppState>, Query(query): Query<Limit>) -> Result<Json<Vec<RouteRevision>>, Refusal> {
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    Ok(Json(state.routing.store.route_revisions(limit).await?))
}

#[derive(Deserialize)]
struct Undo {
    revision: i64,
    base_revision: i64,
}

/// A new revision whose state is the one before `revision`. Validated like any write.
async fn undo(State(state): State<AppState>, Json(body): Json<Undo>) -> Result<Json<RoutingState>, Refusal> {
    let Some(target) = state.routing.store.route_revision(body.revision).await? else {
        return Err(Refusal::NotFound(format!("revision {} does not exist", body.revision)));
    };
    state
        .routing
        .write(body.base_revision, |_| Ok(target.before.clone()), format!("undo:{}", target.id), None)
        .await?;
    current(&state).await
}

#[derive(Serialize)]
struct PresetInfo {
    id: PresetId,
    title: &'static str,
    line: &'static str,
}

async fn list_presets() -> Json<Vec<PresetInfo>> {
    Json(
        PresetId::ALL
            .into_iter()
            .map(|id| PresetInfo {
                id,
                title: id.title(),
                line: id.line(),
            })
            .collect(),
    )
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Scope {
    Jobs(Vec<Purpose>),
    Word(String),
}

#[derive(Deserialize)]
struct PreviewBody {
    jobs: Scope,
}

async fn preview(
    State(state): State<AppState>,
    Path(id): Path<PresetId>,
    Json(body): Json<PreviewBody>,
) -> Result<Json<Preview>, Refusal> {
    let jobs = match body.jobs {
        Scope::Jobs(jobs) => Some(jobs),
        Scope::Word(word) if word == "all" => None,
        Scope::Word(word) => return Err(Refusal::Bad(format!("{word:?} is not a scope"))),
    };
    Ok(Json(state.routing.preview(id, jobs).await?))
}

async fn suggestions(State(state): State<AppState>) -> Result<Json<Vec<Suggestion>>, Refusal> {
    let up = crate::routes::local_model_up(&state).await;
    Ok(Json(state.routing.suggestions(up).await?))
}

#[derive(Deserialize)]
struct TestBody {
    #[serde(default)]
    steps: Option<Vec<String>>,
    #[serde(default)]
    include_paced: bool,
}

async fn test_route(
    State(state): State<AppState>,
    Path(job): Path<Purpose>,
    Json(body): Json<TestBody>,
) -> Result<Json<TestRun>, Refusal> {
    let up = crate::routes::local_model_up(&state).await;
    Ok(Json(state.routing.test(job, body.steps, body.include_paced, up).await?))
}

#[cfg(test)]
mod tests {
    use std::path::Path as FilePath;

    use super::*;
    use crate::config::Config;

    #[test]
    fn the_file_in_the_repo_passes_every_rule() {
        let root = FilePath::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let config = Config::load(&root.join("asterick.toml")).unwrap();
        let mut known: HashSet<String> = RoutingConfig::code_defaults().into_values().flatten().collect();
        known.extend(config.routing.steps().into_values().flatten());
        known.extend(config.chat.models.iter().cloned());
        let table = config.routing.steps();
        let report = rules::validate(
            &table,
            &RuleContext {
                privacy: config.providers.privacy,
                known: Some(&known),
                caps: &config.providers.caps,
                overridden: &[],
            },
        );
        assert!(report.passes(), "{:?}", report.violations);
        assert!(config.routing.resolve_with(config.providers.privacy).is_ok());
        // Every preset over the real file passes too.
        let scores = HashMap::new();
        let facts = Facts { scores: &scores };
        for preset in PresetId::ALL {
            let mut proposed = table.clone();
            let mut changed = Vec::new();
            for (job, steps) in &table {
                if let PresetOutcome::Changed { steps: next } = presets::apply(preset, *job, steps, &facts) {
                    proposed.insert(*job, next);
                    changed.push(*job);
                }
            }
            let report = rules::validate(
                &proposed,
                &RuleContext {
                    privacy: config.providers.privacy,
                    known: Some(&known),
                    caps: &config.providers.caps,
                    overridden: &changed,
                },
            );
            assert!(report.passes(), "{preset:?}: {:?}", report.violations);
        }
    }

    #[test]
    fn a_page_names_only_known_sources() {
        assert!(source_of(None).is_ok());
        assert!(source_of(Some("preset:free_first".into())).is_ok());
        assert!(source_of(Some("suggestion:failing".into())).is_ok());
        assert!(source_of(Some("boot-drop".into())).is_err());
        assert!(source_of(Some("preset:nope".into())).is_err());
    }
}
