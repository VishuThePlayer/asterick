//! Sends each request to the first provider on its route that may see it and has room, and moves
//! on to the next when one fails or is full.
//!
//! The local model sits behind the GPU gate and keeps waiting in its lanes. A cloud provider
//! never touches the gate: it has its own limits, counted in the ledger per key, and its own
//! timeout. A provider with several keys tries them least recently used first, and leaves a key
//! alone when the provider refuses it (see [`super::keys`]).

mod picker;
mod status;

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::{DateTime, TimeDelta, Utc};
use futures_util::StreamExt;
use serde::Serialize;

use super::comma::{CommaClient, How};
use super::config::{
    Cap, HopSpec, Limit, NeonVia, PrivacyConfig, Provider, ProvidersConfig, RelayConfig, Site,
    ToolChannel,
};
use super::day;
use super::gemini::{GeminiClient, GeminiModel, Generated};
use super::guard;
use super::keys::{Hold, Key, KeyBook, Keys, hold_for};
use super::openrouter::OpenRouterClient;
use super::relay::RelayClient;
use super::strength;
use super::text_tools;
use crate::model::{
    ChatEvent, ChatRequest, ChatStream, Image, Message, ModelClient, ModelError, OpenAiClient,
    Purpose, Thinking, ToolSpec,
};
use crate::store::{
    KeyTotals, ModelTotals, NewCall, Outcome, Store, StoreError, TaskTotals, Window,
};
use crate::trace;

pub use picker::{ChatModel, ToolUse};
pub use status::{Blocker, Quota, Skipped, StepError, StepState, StepStatus, blocker};

/// After a 429 a model is left alone this long, whatever the counters say.
const RATE_LIMIT_COOLDOWN: TimeDelta = TimeDelta::seconds(60);
/// Why a hop was passed over when every key is resting or at its limit.
const NO_KEY: &str = "no key is ready";
/// The least output a cloud chat step is given when a per-minute token limit is tight.
const MIN_CHAT_OUTPUT: u32 = 1_024;
const DESCRIBE_TOKENS: u32 = 400;
/// Why a Relay Gemini web step was passed over after the direct one failed in the same turn.
const SAME_COMMA: &str = "the direct Gemini web step just failed, and Relay reaches the same Comma";
/// Why the local model was passed over while the app's switch has it off.
pub const LOCAL_OFF: &str = "the local model is off";

pub struct Setup<'a> {
    pub http: reqwest::Client,
    pub store: Store,
    /// The local model, already behind the GPU gate.
    pub local: Arc<dyn ModelClient>,
    pub local_name: String,
    pub config: &'a ProvidersConfig,
    pub routes: HashMap<Purpose, Vec<HopSpec>>,
    pub keys: Keys,
}

/// One way to reach a model: one API key, or the local model or Relay, which have none.
#[derive(Clone)]
struct Slot {
    /// The name of the key's environment variable; empty when there is no key.
    key: String,
    client: Arc<dyn ModelClient>,
    /// Set for a Gemini key, whose pictures and vectors do not go through `client`.
    gemini: Option<Arc<GeminiClient>>,
}

/// One model at one provider.
pub struct Hop {
    provider: Provider,
    model: String,
    /// Empty when the provider has no key.
    slots: Vec<Slot>,
    /// Set for a Relay hop: the same client, kept so the answer's serving target can be read.
    relay: Option<Arc<RelayClient>>,
    /// Set for a `comma:gemini-web` hop sent straight to the bridge, so the router can say how
    /// to read it (live, or with tool text held back).
    comma: Option<Arc<CommaClient>>,
    /// `None` for the local model, which is as slow as the GPU is.
    timeout: Option<Duration>,
    limit: Limit,
}

pub struct Router {
    store: Store,
    http: reqwest::Client,
    relay: RelayConfig,
    caps: Vec<Cap>,
    privacy: PrivacyConfig,
    /// Requests one piece of work may have in flight on a cloud-first route.
    parallel: usize,
    /// The output budget of a chat step on a cloud model.
    chat_output: u32,
    /// The routes in force. Each call clones the `Arc` once and walks that snapshot to its end.
    table: RwLock<Arc<RouteTable>>,
    /// Every model that may be routed to or pinned, built once each and kept across swaps. Not
    /// derived from the routes, so a model taken off its last route stays pinnable.
    registry: Mutex<HashMap<(Provider, String), Arc<Hop>>>,
    factory: HopFactory,
    book: Mutex<KeyBook>,
    /// How often each step was passed over for each job since start, and why.
    skips: Mutex<HashMap<(Purpose, String), Skipped>>,
    /// Every key that is set, by provider and variable name.
    keys: Vec<(Provider, String)>,
}

/// The routes in force, as one value: swapped whole, never edited.
pub struct RouteTable {
    /// The `route_revisions` row it came from; 0 is the file alone.
    pub revision: i64,
    /// The app's switch: the local model is left out of every route.
    pub local_off: bool,
    /// The hops each job tries, already without the local model when it is off.
    routes: HashMap<Purpose, Arc<[Arc<Hop>]>>,
    /// The steps as stored, the local model included, for the status page.
    listed: HashMap<Purpose, Vec<HopSpec>>,
}

impl RouteTable {
    fn route(&self, task: Purpose) -> &[Arc<Hop>] {
        self.routes.get(&task).map_or(&[], |hops| hops)
    }

    /// The job's steps as stored, the local model included even while it is off.
    #[must_use]
    pub fn listed(&self, task: Purpose) -> &[HopSpec] {
        self.listed.get(&task).map_or(&[], Vec::as_slice)
    }
}

/// What a hop is built from: the clients and settings the router was started with.
struct HopFactory {
    http: reqwest::Client,
    local: Arc<dyn ModelClient>,
    local_name: String,
    config: ProvidersConfig,
    keys: Keys,
}

impl HopFactory {
    /// The registry's key for a step: the local model goes by its own name.
    fn key(&self, spec: &HopSpec) -> (Provider, String) {
        let model = if spec.provider == Provider::Glm {
            self.local_name.clone()
        } else {
            spec.model.clone()
        };
        (spec.provider, model)
    }

    fn build(&self, spec: &HopSpec) -> Hop {
        let (provider, model) = self.key(spec);
        let config = &self.config;
        let cloud = config.cloud(provider);
        // The web chat a `comma:` step drives. Relay has no AI Studio, so `[neon] via = "relay"`
        // sends only a Gemini web step through Relay as before: the kill switch.
        let site = spec.site().unwrap_or(Site::GeminiWeb);
        let via_relay = provider == Provider::Comma
            && site == Site::GeminiWeb
            && config.neon.via == NeonVia::Relay;
        let relay = (provider == Provider::Relay || via_relay).then(|| {
            Arc::new(
                RelayClient::new(
                    self.http.clone(),
                    &config.relay.base_url,
                    &config.relay.caller,
                    &model,
                )
                .with_thinking(&config.relay.gemini_thinking)
                .with_deadline(config.relay.timeout_seconds),
            )
        });
        let comma = (provider == Provider::Comma && !via_relay).then(|| {
            let client = CommaClient::new(self.http.clone(), &config.neon, site, &model)
                .with_thinking(&config.relay.gemini_thinking);
            Arc::new(match site {
                Site::GeminiWeb => client,
                Site::AiStudio => client.with_timeout(config.aistudio.timeout_seconds),
            })
        });
        let base_url = cloud.map_or("", |cloud| cloud.base_url.as_str());
        let keyless = |client: Arc<dyn ModelClient>| {
            vec![Slot {
                key: String::new(),
                client,
                gemini: None,
            }]
        };
        let slots = match provider {
            Provider::Glm => keyless(self.local.clone()),
            Provider::Relay => relay.iter().flat_map(|r| keyless(r.clone())).collect(),
            Provider::Comma => match (&comma, &relay) {
                (Some(comma), _) => keyless(comma.clone()),
                (None, Some(relay)) => keyless(relay.clone()),
                (None, None) => Vec::new(),
            },
            provider => self
                .keys
                .of(provider)
                .iter()
                .map(|key| key_slot(&self.http, provider, base_url, &model, key))
                .collect(),
        };
        Hop {
            provider,
            limit: cloud
                .and_then(|cloud| cloud.limits.get(&model))
                .copied()
                .unwrap_or_default(),
            timeout: match provider {
                Provider::Relay => Some(Duration::from_secs(config.relay.timeout_seconds)),
                Provider::Comma if via_relay => {
                    Some(Duration::from_secs(config.relay.timeout_seconds))
                }
                Provider::Comma => comma.as_ref().map(|comma| comma.wait()),
                _ => cloud.map(|cloud| Duration::from_secs(cloud.timeout_seconds)),
            },
            model,
            slots,
            relay,
            comma,
        }
    }
}

/// Why a hop did not produce an answer.
enum Miss {
    /// Not tried: the provider may not see this, has no key or is full.
    Skipped(String),
    Failed(ModelError),
    /// Every key was refused; each refusal is already on the open step.
    Refused(ModelError),
}

/// How a failure reads on the open step: "rate limited", "timed out after 30 s".
fn failure_words(provider: Provider, error: &ModelError) -> String {
    match error {
        ModelError::Status { status: 429, .. } => "rate limited".to_owned(),
        ModelError::Status { status: 402, .. } => "is out of quota".to_owned(),
        ModelError::Status {
            status: 401 | 403, ..
        } => "refused the key".to_owned(),
        ModelError::Status { status, .. } => format!("answered {status}"),
        ModelError::Timeout(seconds) => format!("timed out after {seconds} s"),
        ModelError::Transport(error) if error.is_timeout() => "timed out".to_owned(),
        ModelError::Transport(_)
            if matches!(provider, Provider::Glm | Provider::Relay | Provider::Comma) =>
        {
            "is not running".to_owned()
        }
        ModelError::Transport(_) => "could not be reached".to_owned(),
        ModelError::Down { .. } => "is not running".to_owned(),
        ModelError::Stream(_) => "broke off its answer".to_owned(),
        ModelError::Decode(_) => "answered something unreadable".to_owned(),
        ModelError::Unavailable(reason) => reason.clone(),
        ModelError::Cooling { .. } => "has no key ready".to_owned(),
        ModelError::Provider(error) if error.status == 429 => "rate limited".to_owned(),
        ModelError::Provider(error) => format!("failed ({})", error.code),
    }
}

/// How long a refused key is left alone, in words.
fn hold_words(hold: &Hold, now: DateTime<Utc>) -> String {
    match hold {
        Hold::Until(until) => {
            let seconds = (*until - now).num_seconds().max(0);
            if seconds <= 120 {
                format!("left alone for {seconds} s")
            } else if seconds <= 2 * 3600 {
                format!("left alone for {} min", seconds / 60)
            } else {
                "left alone until the provider's day resets".to_owned()
            }
        }
        Hold::Session(_) => "left alone until restart".to_owned(),
    }
}

/// A step that is Gemini's web chat, through Relay or straight to Comma.
/// The log with the tool protocol in the prompt for a step on `site` (`envelope`: AI Studio's
/// schema channel), and whether older output was shortened to fit the site's bound.
fn with_tools_in_prompt(
    messages: &[Message],
    tools: &[ToolSpec],
    site: Option<Site>,
    envelope: bool,
) -> (Vec<Message>, bool) {
    let code = text_tools::code();
    let mut rendered = if envelope {
        text_tools::render_envelope(messages, tools, &code)
    } else {
        text_tools::render(messages, tools, &code)
    };
    let limit = match site {
        Some(Site::GeminiWeb) => text_tools::WEB_PROMPT_CHARS,
        Some(Site::AiStudio) => text_tools::AISTUDIO_PROMPT_CHARS,
        None => return (rendered, false),
    };
    let shortened = text_tools::fit(&mut rendered, limit);
    (rendered, shortened)
}

fn is_gemini_web(hop: &Hop) -> bool {
    matches!(hop.provider, Provider::Relay | Provider::Comma) && hop.model.starts_with("gemini-web")
}

/// How a direct Gemini web step is read. A pinned chat is read live: its status lines and text
/// show as they come, and its failure is its own. On a route the first text is waited for, so a
/// failure before it moves on to the next step; after it, every delta goes on as it comes. A chat
/// with tools in the prompt streams too: the tool reader hides tool blocks as they stream, and
/// reads a rewritten answer afresh. Work nobody watches reads the whole answer at the end (its
/// readers count text deltas only).
/// Live 2026-12-14: tool prompts were read whole, so a chat with tools got one delta at the end.
fn comma_how(request: &ChatRequest<'_>) -> How {
    How {
        live: request.pin.is_some() && request.task.is_chat(),
        buffered: !request.task.is_chat(),
        priority: if request.task.is_chat() {
            "user"
        } else {
            "auto"
        },
        search: false,
    }
}

/// Whether the next provider should get a go when this one failed.
fn falls_back(error: &ModelError) -> bool {
    match error {
        ModelError::Transport(_)
        | ModelError::Down { .. }
        | ModelError::Stream(_)
        | ModelError::Timeout(_) => true,
        // 429 and 5xx are the cases that matter. A key or model the provider refuses is just as
        // unusable today, so the next one gets the request too.
        ModelError::Status { status, .. } => {
            matches!(status, 401 | 402 | 403 | 404 | 408 | 429) || *status >= 500
        }
        ModelError::Provider(error) => {
            matches!(error.status, 401 | 402 | 403 | 404 | 408 | 429) || error.status >= 500
        }
        ModelError::Decode(_) | ModelError::Unavailable(_) | ModelError::Cooling { .. } => false,
    }
}

fn outcome_of(error: &ModelError) -> Outcome {
    match error {
        ModelError::Status { status: 429, .. } => Outcome::RateLimited,
        ModelError::Provider(error) if error.status == 429 => Outcome::RateLimited,
        ModelError::Status { status, .. } if *status >= 500 => Outcome::ServerError,
        ModelError::Provider(error) if error.status >= 500 => Outcome::ServerError,
        ModelError::Timeout(_) => Outcome::Timeout,
        ModelError::Transport(error) if error.is_timeout() => Outcome::Timeout,
        ModelError::Transport(_) | ModelError::Down { .. } => Outcome::Down,
        _ => Outcome::Error,
    }
}

/// Whether a model with `limit` can take one more request of about `estimate` tokens, given what
/// this key has used of it.
#[cfg(test)]
fn has_room(limit: Limit, window: Window, estimate: u32, now: DateTime<Utc>) -> bool {
    room_in(limit, window, estimate, now).is_none()
}

/// How long until there is room, or `None` when there is room now. The minute's counts clear
/// as its oldest call turns a minute old; the day's at the provider's reset.
fn room_in(limit: Limit, window: Window, estimate: u32, now: DateTime<Utc>) -> Option<TimeDelta> {
    let full = |limit: u32, used: i64| limit > 0 && used >= i64::from(limit);
    let mut waits = Vec::new();
    if let Some(at) = window.last_rate_limit
        && now - at < RATE_LIMIT_COOLDOWN
    {
        waits.push(at + RATE_LIMIT_COOLDOWN - now);
    }
    let minute_full = full(limit.rpm, window.requests_minute)
        || (limit.tpm > 0 && window.tokens_minute + i64::from(estimate) > i64::from(limit.tpm));
    if minute_full {
        let minute = TimeDelta::minutes(1);
        waits.push(
            window
                .oldest_in_minute
                .map_or(minute, |at| at + minute - now),
        );
    }
    if full(limit.rpd, window.requests_day) {
        waits.push(day::next_reset(now) - now);
    }
    waits
        .into_iter()
        .max()
        .map(|wait| wait.max(TimeDelta::zero()))
}

fn estimate_tokens(messages: &[Message], max_tokens: u32) -> u32 {
    let chars: usize = messages.iter().map(|message| message.text().len()).sum();
    u32::try_from(chars / 4)
        .unwrap_or(u32::MAX)
        .saturating_add(max_tokens)
}

/// The client that reaches `model` at `provider` with one key.
fn key_slot(
    http: &reqwest::Client,
    provider: Provider,
    base_url: &str,
    model: &str,
    key: &Key,
) -> Slot {
    let value = key.value.clone();
    let mut gemini = None;
    let client: Arc<dyn ModelClient> = match provider {
        Provider::Gemini => {
            let shared = Arc::new(GeminiClient::new(http.clone(), base_url, value));
            gemini = Some(shared.clone());
            Arc::new(GeminiModel::new(shared, model))
        }
        Provider::OpenRouter => {
            Arc::new(OpenRouterClient::new(http.clone(), base_url, model, value))
        }
        _ => {
            let client = OpenAiClient::new(http.clone(), base_url, model, Some(value));
            // gpt-oss reasons at length by default, and it is billed.
            if model.starts_with("openai/gpt-oss") {
                Arc::new(client.with_reasoning_effort("low"))
            } else {
                Arc::new(client)
            }
        }
    };
    Slot {
        key: key.env.clone(),
        client,
        gemini,
    }
}

impl Router {
    #[must_use]
    pub fn new(setup: Setup<'_>) -> Self {
        let Setup {
            http,
            store,
            local,
            local_name,
            config,
            routes,
            keys,
        } = setup;
        let key_names = [Provider::Gemini, Provider::Groq, Provider::OpenRouter]
            .into_iter()
            .flat_map(|provider| {
                keys.of(provider)
                    .iter()
                    .map(move |key| (provider, key.env.clone()))
            })
            .collect();
        let router = Self {
            store,
            http: http.clone(),
            relay: config.relay.clone(),
            caps: config.caps.clone(),
            privacy: config.privacy,
            parallel: config.parallel.max(1),
            chat_output: config.chat_output.max(1),
            table: RwLock::new(Arc::new(RouteTable {
                revision: 0,
                local_off: false,
                routes: HashMap::new(),
                listed: HashMap::new(),
            })),
            registry: Mutex::new(HashMap::new()),
            factory: HopFactory {
                http,
                local,
                local_name,
                config: config.clone(),
                keys,
            },
            book: Mutex::new(KeyBook::default()),
            skips: Mutex::new(HashMap::new()),
            keys: key_names,
        };
        router.swap_routes(0, &routes, false);
        router
    }

    /// The routes in force now. Hold the `Arc` for the length of one call.
    #[must_use]
    pub fn table(&self) -> Arc<RouteTable> {
        Arc::clone(&self.table.read().unwrap_or_else(PoisonError::into_inner))
    }

    fn local_off(&self) -> bool {
        self.table().local_off
    }

    /// The registry's hop for a step, built the first time it is named.
    fn hop(&self, spec: &HopSpec) -> Arc<Hop> {
        let key = self.factory.key(spec);
        let mut registry = self.registry.lock().unwrap_or_else(PoisonError::into_inner);
        Arc::clone(
            registry
                .entry(key)
                .or_insert_with(|| Arc::new(self.factory.build(spec))),
        )
    }

    /// Adds steps to the models that may be routed to or pinned, without routing anything to them.
    pub fn register(&self, specs: &[HopSpec]) {
        for spec in specs {
            self.hop(spec);
        }
    }

    /// Every registered model as a route step names it, sorted.
    #[must_use]
    pub fn registry_steps(&self) -> Vec<String> {
        self.hops()
            .iter()
            .map(|hop| spec_text(&hop_spec(hop)))
            .collect()
    }

    /// Puts a new route table in force. Calls in flight finish on the table they started with;
    /// the next call uses this one. Hops are taken from the registry, so a key's rest and a
    /// model's cooldown carry over. Infallible: the caller has validated and stored the table.
    pub fn swap_routes(
        &self,
        revision: i64,
        routes: &HashMap<Purpose, Vec<HopSpec>>,
        local_off: bool,
    ) {
        let built = routes
            .iter()
            .map(|(task, specs)| {
                let hops: Vec<Arc<Hop>> = specs
                    .iter()
                    .map(|spec| self.hop(spec))
                    .filter(|hop| !(local_off && hop.provider == Provider::Glm))
                    .collect();
                (*task, Arc::from(hops))
            })
            .collect();
        let table = Arc::new(RouteTable {
            revision,
            local_off,
            routes: built,
            listed: routes.clone(),
        });
        *self.table.write().unwrap_or_else(PoisonError::into_inner) = table;
    }

    /// A key's place among its provider's keys, from 1; `None` when the provider has one key.
    #[must_use]
    pub fn key_number(&self, provider: &str, env: &str) -> Option<usize> {
        let keys: Vec<&String> = self
            .keys
            .iter()
            .filter(|(owner, _)| owner.as_str() == provider)
            .map(|(_, key)| key)
            .collect();
        if keys.len() < 2 {
            return None;
        }
        keys.iter().position(|key| *key == env).map(|at| at + 1)
    }

    /// "Gemini · gemini-3.5-flash-lite (key 2)": a hop as the work steps name it.
    fn hop_label(&self, hop: &Hop, key: &str) -> String {
        let model = match hop.provider {
            Provider::Glm => "local",
            Provider::Relay => hop.model.strip_prefix("claude:").unwrap_or(&hop.model),
            _ => &hop.model,
        };
        let number = self
            .key_number(hop.provider.as_str(), key)
            .map(|n| format!(" (key {n})"))
            .unwrap_or_default();
        format!("{} · {model}{number}", hop.provider.label())
    }

    /// Every cap that holds `hop` for `task` work, with what it has used: the
    /// `[[providers.caps]]` entries, and for chat the caps set from the picker. A step with no cap
    /// is unlimited. A ledger that cannot be read does not stop it.
    async fn cap_lines(&self, hop: &Hop, task: Purpose) -> Vec<CapLine> {
        let step = hop_key(hop);
        let mut caps: Vec<Cap> = self
            .caps
            .iter()
            .filter(|cap| cap.step == step && (cap.tasks.is_empty() || cap.tasks.contains(&task)))
            .cloned()
            .collect();
        if task.is_chat() {
            match self.store.chat_caps().await {
                Ok(set) => caps.extend(set.into_iter().filter(|cap| cap.step == step).map(
                    |cap| Cap {
                        step: cap.step,
                        per_day: cap.per_day,
                        per_hour: cap.per_hour,
                        tasks: vec![Purpose::Chat, Purpose::PrivateChat],
                    },
                )),
                Err(error) => tracing::warn!(%error, "cannot read the chat caps; not capping"),
            }
        }
        let now = Utc::now();
        let mut lines = Vec::new();
        for cap in caps {
            let tasks: Vec<String> = cap
                .tasks
                .iter()
                .map(|task| task.as_str().to_owned())
                .collect();
            let windows = [
                (cap.per_day, day::day_start(now), CapWindow::Day),
                (cap.per_hour, now - TimeDelta::hours(1), CapWindow::Hour),
            ];
            for (limit, since, window) in windows {
                let Some(limit) = limit else { continue };
                let calls = self
                    .store
                    .step_calls(
                        hop.provider.as_str().to_owned(),
                        hop.model.clone(),
                        tasks.clone(),
                        since,
                    )
                    .await;
                match calls {
                    Ok(used) => lines.push(CapLine {
                        used,
                        limit,
                        window,
                    }),
                    Err(error) => {
                        tracing::warn!(%error, "cannot read the provider ledger; not capping {step}");
                    }
                }
            }
        }
        lines
    }

    /// Why `hop` may not take more `task` work now under a cap, or `None`.
    async fn capped(&self, hop: &Hop, task: Purpose) -> Option<String> {
        self.cap_lines(hop, task)
            .await
            .into_iter()
            .find(|line| line.used >= u64::from(line.limit))
            .map(|line| {
                let when = match line.window {
                    CapWindow::Day => "today",
                    CapWindow::Hour => "in the last hour",
                };
                format!("used its cap of {} calls {when}", line.limit)
            })
    }

    /// Whether a cloud step on the chat route could take a message: it has a key (or needs
    /// none, like Relay) and chat may leave the machine. The local model is checked apart.
    #[must_use]
    pub fn chat_has_cloud(&self) -> bool {
        Purpose::Chat.may_leave(self.privacy)
            && self
                .table()
                .route(Purpose::Chat)
                .iter()
                .any(|hop| hop.provider.is_cloud() && !hop.slots.is_empty())
    }

    /// Notes on the open step that a hop was passed over or failed, before the next is tried, and
    /// counts a pass-over for the routing page.
    async fn note_miss(&self, hop: &Hop, task: Purpose, miss: &Miss) {
        if let Miss::Skipped(reason) = miss {
            let mut skips = self.skips.lock().unwrap_or_else(PoisonError::into_inner);
            let entry = skips
                .entry((task, spec_text(&hop_spec(hop))))
                .or_insert_with(|| Skipped {
                    count: 0,
                    last_reason: String::new(),
                    last_at: Utc::now(),
                });
            entry.count += 1;
            entry.last_reason.clone_from(reason);
            entry.last_at = Utc::now();
        }
        let text = match miss {
            // A provider with no key is how it is set up, not something that happened.
            Miss::Skipped(reason) if reason.ends_with("has no API key") => return,
            Miss::Skipped(reason) => format!("{}: {reason}", self.hop_label(hop, "")),
            Miss::Failed(error) => format!(
                "{} {}",
                self.hop_label(hop, ""),
                failure_words(hop.provider, error)
            ),
            Miss::Refused(_) => return,
        };
        trace::fallback(text).await;
    }

    fn book(&self) -> MutexGuard<'_, KeyBook> {
        self.book.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Every registered model, once each, in a steady order.
    fn hops(&self) -> Vec<Arc<Hop>> {
        let mut seen: Vec<Arc<Hop>> = self
            .registry
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
            .cloned()
            .collect();
        seen.sort_by(|a, b| (a.provider.as_str(), &a.model).cmp(&(b.provider.as_str(), &b.model)));
        seen
    }

    /// Why this hop may not take the request, or `None` when it may. A hop needs a key, and a
    /// cloud provider is held to the privacy rule. Limits are checked per key in [`Self::ready`].
    async fn refusal(&self, hop: &Hop, task: Purpose, messages: &[Message]) -> Option<String> {
        // The switch is read here, before the local client is touched, whatever the route said.
        if hop.provider == Provider::Glm && self.local_off() {
            return Some(LOCAL_OFF.to_owned());
        }
        if hop.slots.is_empty() {
            return Some(format!("{} has no API key", hop.provider.as_str()));
        }
        if !hop.provider.is_cloud() {
            return None;
        }
        let never = match self.store.never_mention().await {
            Ok(never) => never,
            Err(error) => return Some(format!("cannot read the never-mention list: {error}")),
        };
        guard::for_cloud_with(task, messages, &never, self.privacy)
            .err()
            .map(|refusal| refusal.to_string())
    }

    /// The keys that may take a request of about `estimate` tokens now: not being left alone, and
    /// inside this model's limits for that key. Least recently used first.
    async fn ready(&self, hop: &Hop, estimate: u32) -> Vec<Slot> {
        let now = Utc::now();
        let mut ready = Vec::new();
        for slot in &hop.slots {
            if self.slot_wait(hop, slot, estimate, now).await == Some(TimeDelta::zero()) {
                ready.push(slot.clone());
            }
        }
        let book = self.book();
        ready.sort_by_key(|slot| book.rank(&slot.key));
        ready
    }

    /// How long until `slot` may take a request of about `estimate` tokens: zero when it may
    /// now, `None` when its key was refused for the session.
    async fn slot_wait(
        &self,
        hop: &Hop,
        slot: &Slot,
        estimate: u32,
        now: DateTime<Utc>,
    ) -> Option<TimeDelta> {
        let resting = self.book().wait(&slot.key, &hop.model, now)?;
        if resting > TimeDelta::zero() {
            return Some(resting);
        }
        let window = self
            .store
            .provider_window(
                hop.provider.as_str().to_owned(),
                hop.model.clone(),
                slot.key.clone(),
                day::day_start(now),
            )
            .await;
        match window {
            Ok(window) => Some(room_in(hop.limit, window, estimate, now).unwrap_or_default()),
            // A broken ledger must not take the providers down with it.
            Err(error) => {
                tracing::warn!(%error, "cannot read the provider ledger; not limiting");
                Some(TimeDelta::zero())
            }
        }
    }

    /// The soonest any of the hop's keys may take the request, in whole seconds rounded up;
    /// `None` when none will this session.
    async fn soonest_key(&self, hop: &Hop, estimate: u32) -> Option<i64> {
        let now = Utc::now();
        let mut soonest: Option<TimeDelta> = None;
        for slot in &hop.slots {
            if let Some(wait) = self.slot_wait(hop, slot, estimate, now).await {
                soonest = Some(soonest.map_or(wait, |was| was.min(wait)));
            }
        }
        soonest.map(|wait| (wait.num_milliseconds() + 999) / 1000)
    }

    /// The output budget a chat step gets on `hop`: the cloud budget, kept inside what is left
    /// of a per-minute token limit, so a free model with a small one is still asked (a reply
    /// cut short is continued); other work keeps its own.
    async fn output_for(&self, hop: &Hop, request: &ChatRequest<'_>) -> u32 {
        if !(request.task.is_chat() && hop.provider.is_cloud()) {
            return request.max_tokens;
        }
        if hop.limit.tpm == 0 {
            return self.chat_output;
        }
        let now = Utc::now();
        let mut left = 0;
        for slot in &hop.slots {
            let window = self
                .store
                .provider_window(
                    hop.provider.as_str().to_owned(),
                    hop.model.clone(),
                    slot.key.clone(),
                    day::day_start(now),
                )
                .await
                .unwrap_or_default();
            let used = u32::try_from(window.tokens_minute.max(0)).unwrap_or(u32::MAX);
            left = left.max(hop.limit.tpm.saturating_sub(used));
        }
        let prompt = estimate_tokens(request.messages, 0);
        self.chat_output
            .min(left.saturating_sub(prompt).max(MIN_CHAT_OUTPUT))
    }

    /// Runs `call` on each ready key in turn. A key the provider refuses (429, 402, 401, 403) is
    /// left alone and the next key gets the request; any other failure ends the hop, since another
    /// key would fail the same way. Every attempt is written to the ledger under its key.
    async fn with_keys<T, Fut>(
        &self,
        hop: &Hop,
        task: Purpose,
        estimate: u32,
        call: impl Fn(Slot) -> Fut,
    ) -> Result<(T, Option<i64>), Miss>
    where
        Fut: Future<Output = Result<T, ModelError>>,
    {
        let slots = self.ready(hop, estimate).await;
        if slots.is_empty() {
            return Err(Miss::Skipped(NO_KEY.to_owned()));
        }
        let mut last = None;
        for slot in slots {
            self.book().used(&slot.key);
            let started = Instant::now();
            let result = match hop.timeout {
                Some(limit) => tokio::time::timeout(limit, call(slot.clone()))
                    .await
                    .unwrap_or(Err(ModelError::Timeout(limit.as_secs()))),
                None => call(slot.clone()).await,
            };
            let outcome = result.as_ref().map_or_else(outcome_of, |_| Outcome::Ok);
            let id = self.note(hop, &slot.key, task, started, outcome).await;
            let error = match result {
                Ok(value) => return Ok((value, id)),
                Err(error) => error,
            };
            let refused_at = Utc::now();
            let hold = hold_for(&error, hop.provider, refused_at);
            match hold.filter(|_| !slot.key.is_empty()) {
                Some(hold) => {
                    tracing::warn!(
                        provider = hop.provider.as_str(),
                        model = hop.model,
                        key = slot.key,
                        ?hold,
                        "key refused; leaving it alone"
                    );
                    trace::fallback(format!(
                        "{} {}, {}",
                        self.hop_label(hop, &slot.key),
                        failure_words(hop.provider, &error),
                        hold_words(&hold, refused_at)
                    ))
                    .await;
                    self.book().hold(&slot.key, &hop.model, hold);
                    last = Some(error);
                }
                None => return Err(Miss::Failed(error)),
            }
        }
        Err(last.map_or_else(
            || Miss::Skipped("no key was tried".to_owned()),
            Miss::Refused,
        ))
    }

    async fn note(
        &self,
        hop: &Hop,
        key: &str,
        task: Purpose,
        started: Instant,
        outcome: Outcome,
    ) -> Option<i64> {
        let call = NewCall {
            provider: hop.provider.as_str(),
            model: hop.model.clone(),
            task: task.as_str(),
            key: key.to_owned(),
            outcome,
            latency_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            step: trace::step_id(),
        };
        match self.store.record_call(call).await {
            Ok(id) => Some(id),
            Err(error) => {
                tracing::warn!(%error, "cannot record a model call");
                None
            }
        }
    }

    /// Writes who Relay says answered onto the call's ledger row, without making the caller wait.
    fn note_served(&self, id: i64, served: String) {
        let store = self.store.clone();
        tokio::spawn(async move {
            let _ = store.set_call_served_by(id, served).await;
        });
    }

    /// Adds the tokens a streamed answer used to its ledger row when the stream ends.
    fn count_tokens(&self, stream: ChatStream, id: Option<i64>) -> ChatStream {
        let store = self.store.clone();
        Box::pin(stream.inspect(move |event| {
            if let (
                Some(id),
                Ok(ChatEvent::Done {
                    usage: Some(usage), ..
                }),
            ) = (id, event)
            {
                let (store, usage) = (store.clone(), *usage);
                tokio::spawn(async move {
                    let _ = store
                        .add_call_tokens(id, usage.prompt_tokens, usage.completion_tokens)
                        .await;
                });
            }
        }))
    }

    /// `[aistudio] tool_channel = "schema"` on an AI Studio step: its every reply is one JSON
    /// envelope, held to a schema built from the tool list.
    fn envelope_on(&self, site: Option<Site>) -> bool {
        site == Some(Site::AiStudio)
            && self.factory.config.aistudio.tool_channel == ToolChannel::Schema
    }

    async fn try_hop(&self, hop: &Hop, request: &ChatRequest<'_>) -> Result<ChatStream, Miss> {
        if let Some(reason) = self.refusal(hop, request.task, request.messages).await {
            return Err(Miss::Skipped(reason));
        }
        let messages = if hop.provider.is_cloud() {
            let never = self.store.never_mention().await.unwrap_or_default();
            guard::for_cloud_with(request.task, request.messages, &never, self.privacy)
                .map_err(|refusal| Miss::Skipped(refusal.to_string()))?
        } else {
            guard::for_local(request.messages)
        };
        // Only a step that can think is sent the chat's level, or its nearest (Medium where only
        // AI Studio lists it).
        let thinking = request
            .thinking
            .and_then(|level| hop_spec(hop).thinking_for(level));
        // A chat step whose client sends no tools gets them in the prompt. Gemini web at thinking
        // high answers without them: a turn of slow tool steps spends its hourly allowance. An
        // AI Studio step gets them at every level.
        let site = hop_spec(hop).site();
        let answer_only = site == Some(Site::GeminiWeb)
            && thinking.map_or_else(
                || matches!(self.relay.gemini_thinking.trim(), "high" | "xhigh"),
                |level| level == Thinking::High,
            );
        let tool_use = hop.provider.tool_use();
        let text = request.task.is_chat()
            && tool_use == ToolUse::Text
            && !request.tools.is_empty()
            && !answer_only;
        let envelope = text && self.envelope_on(site);
        let envelope_schema = envelope.then(|| text_tools::envelope_schema(request.tools));
        let schema = envelope_schema.as_ref().or(request.schema);
        let rendered;
        let mut shortened = false;
        let (messages, tools): (&[Message], &[ToolSpec]) = if text {
            (rendered, shortened) = with_tools_in_prompt(&messages, request.tools, site, envelope);
            (&rendered, &[])
        } else if tool_use == ToolUse::Native || !request.task.is_chat() {
            (&messages, request.tools)
        } else {
            (&messages, &[])
        };
        let max_tokens = self.output_for(hop, request).await;
        // The rendered messages, so the protocol text counts against the model's room.
        let estimate = estimate_tokens(messages, max_tokens);
        let (relay, comma) = (&hop.relay, &hop.comma);
        let how = comma_how(request);
        let ((stream, served), id) = self
            .with_keys(hop, request.task, estimate, move |slot| async move {
                let sent = ChatRequest {
                    messages,
                    tools,
                    max_tokens,
                    json: request.json || envelope,
                    schema,
                    lane: request.lane,
                    label: request.label,
                    task: request.task,
                    // A pinned request tells Relay so: Gemini web's own failure comes back,
                    // never a silent stand-in by the Gemini API.
                    pin: request.pin.clone(),
                    thinking,
                };
                match (relay, comma) {
                    (Some(relay), _) => relay
                        .chat_served(sent)
                        .await
                        .map(|(stream, served)| (stream, Some(served))),
                    (None, Some(comma)) => comma
                        .chat_with(sent, how)
                        .await
                        .map(|stream| (stream, None)),
                    (None, None) => slot.client.chat(sent).await.map(|stream| (stream, None)),
                }
            })
            .await?;
        // Relay's Gemini API standing in for the web chat is said in the footer, never hidden.
        let stood_in = served
            .as_deref()
            .filter(|served| served.starts_with("gemini-api:"))
            .map(|served| format!("{} > {served}", hop_key(hop)));
        if let (Some(id), Some(served)) = (id, served) {
            self.note_served(id, served);
        }
        let stream = self.count_tokens(stream, id);
        if !request.task.is_chat() {
            return Ok(stream);
        }
        let stream = if envelope {
            text_tools::read_envelope_stream(stream, text_tools::names(request.tools))
        } else if text {
            text_tools::read_stream(stream, text_tools::names(request.tools))
        } else {
            stream
        };
        let served = ChatEvent::Served {
            model: stood_in.unwrap_or_else(|| hop_key(hop)),
            tools: text || !tools.is_empty(),
        };
        let mut first = vec![Ok(served)];
        if shortened {
            first.push(Ok(ChatEvent::Note {
                code: "output_shortened".to_owned(),
                text: "Older tool output was shortened to fit Gemini.".to_owned(),
            }));
        }
        Ok(Box::pin(futures_util::stream::iter(first).chain(stream)))
    }

    async fn describe_with(&self, hop: &Hop, image: &Image, prompt: &str) -> Result<String, Miss> {
        let messages = [Message::User {
            content: prompt.to_owned(),
        }];
        if let Some(reason) = self.refusal(hop, Purpose::Vision, &messages).await {
            return Err(Miss::Skipped(reason));
        }
        let (messages, relay) = (&messages, &hop.relay);
        let ((reply, served), id) = self
            .with_keys(hop, Purpose::Vision, 1_500, move |slot| async move {
                let said = |text| Generated {
                    text,
                    usage: None,
                    cut_off: false,
                };
                if let Some(relay) = relay {
                    let asked = relay.describe_served(image, prompt, DESCRIBE_TOKENS).await;
                    asked.map(|(text, served)| (said(text), Some(served)))
                } else if let Some(gemini) = &slot.gemini {
                    let asked = gemini
                        .generate(&hop.model, messages, DESCRIBE_TOKENS, false, Some(image))
                        .await;
                    asked.map(|reply| (reply, None))
                } else {
                    let asked = slot.client.describe(image, prompt).await;
                    asked.map(|text| (said(text), None))
                }
            })
            .await?;
        if let (Some(id), Some(served)) = (id, served) {
            self.note_served(id, served);
        }
        if let (Some(id), Some(usage)) = (id, reply.usage) {
            let _ = self
                .store
                .add_call_tokens(id, usage.prompt_tokens, usage.completion_tokens)
                .await;
        }
        Ok(reply.text)
    }

    /// One model on its own, with no fallback, for comparing providers. It still keeps to the
    /// privacy rule, the limits and the ledger. `None` when the model is not registered.
    #[must_use]
    pub fn only(self: &Arc<Self>, provider: Provider, model: &str) -> Option<Only> {
        let hop = self
            .hops()
            .into_iter()
            .find(|hop| hop.provider == provider && (hop.model == model || !provider.is_cloud()))?;
        Some(Only {
            router: Arc::clone(self),
            hop,
        })
    }

    /// One route step written as in `[routing]`, such as `gemini:gemini-3.5-flash` or
    /// `relay:claude:opus`, asked on its own with no fallback. A Relay target need not be on any
    /// route; any other must be. `None` when the step is not one or its model is on no route.
    #[must_use]
    pub fn pinned(self: &Arc<Self>, step: &str) -> Option<Only> {
        let spec: HopSpec = step.parse().ok()?;
        match spec.provider {
            Provider::Relay => Some(self.relay_only(&spec.model)),
            Provider::Comma => self.step_hop(&spec).map(|hop| Only {
                router: Arc::clone(self),
                hop,
            }),
            provider => self.only(provider, &spec.model),
        }
    }

    /// One Relay target asked on its own, whether or not a route names it, with no fallback. It
    /// keeps to the privacy rule and the ledger like any hop.
    #[must_use]
    pub fn relay_only(self: &Arc<Self>, target: &str) -> Only {
        Only {
            router: Arc::clone(self),
            hop: self.relay_hop(target),
        }
    }

    /// A Relay hop for `target`, built on demand.
    fn relay_hop(&self, target: &str) -> Arc<Hop> {
        let client = Arc::new(
            RelayClient::new(
                self.http.clone(),
                &self.relay.base_url,
                &self.relay.caller,
                target,
            )
            .with_thinking(&self.relay.gemini_thinking)
            .with_deadline(self.relay.timeout_seconds),
        );
        Arc::new(Hop {
            provider: Provider::Relay,
            model: target.to_owned(),
            slots: vec![Slot {
                key: String::new(),
                client: client.clone(),
                gemini: None,
            }],
            relay: Some(client),
            comma: None,
            timeout: Some(Duration::from_secs(self.relay.timeout_seconds)),
            limit: Limit::default(),
        })
    }

    /// The hop a route step names: one on a route, or for Relay any target. `None` when the
    /// step's model is on no route.
    fn step_hop(&self, spec: &HopSpec) -> Option<Arc<Hop>> {
        let found = self.hops().into_iter().find(|hop| {
            hop.provider == spec.provider && (hop.model == spec.model || !spec.provider.is_cloud())
        });
        match found {
            Some(hop) => Some(hop),
            None if spec.provider == Provider::Relay => Some(self.relay_hop(&spec.model)),
            // Any Gemini web name may be pinned, routed or not, as through Relay.
            None if spec.provider == Provider::Comma => Some(self.hop(spec)),
            None => None,
        }
    }

    /// What the usage tracker shows: every model on a route, with what it did today, and every
    /// key, with what it did and whether it is being left alone.
    pub async fn usage(&self) -> Result<Usage, StoreError> {
        let now = Utc::now();
        let day_start = day::day_start(now);
        let totals = self.store.model_totals(day_start).await?;
        let mut models = Vec::new();
        for hop in self.hops() {
            let window = self
                .store
                .provider_window(
                    hop.provider.as_str().to_owned(),
                    hop.model.clone(),
                    String::new(),
                    day_start,
                )
                .await?;
            let row: Option<&ModelTotals> = totals
                .iter()
                .find(|row| row.provider == hop.provider.as_str() && row.model == hop.model);
            models.push(ModelUsage {
                provider: hop.provider.as_str().to_owned(),
                model: hop.model.clone(),
                local: !hop.provider.is_cloud(),
                key_set: !hop.slots.is_empty(),
                requests: row.map_or(0, |row| row.requests),
                tokens_in: row.map_or(0, |row| row.tokens_in),
                tokens_out: row.map_or(0, |row| row.tokens_out),
                errors: row.map_or(0, |row| row.errors),
                last_rate_limit: window.last_rate_limit,
                avg_latency_ms: row.and_then(|row| row.avg_latency_ms),
                requests_minute: window.requests_minute,
                limit: hop.provider.is_cloud().then_some(hop.limit),
            });
        }
        let used: Vec<KeyTotals> = self.store.key_totals(day_start).await?;
        let keys = self
            .keys
            .iter()
            .map(|(provider, key)| {
                let row = used
                    .iter()
                    .find(|row| row.provider == provider.as_str() && row.key == *key);
                let (cooling, refused) = self.book().status(key, now);
                KeyUsage {
                    provider: provider.as_str().to_owned(),
                    key: key.clone(),
                    requests: row.map_or(0, |row| row.requests),
                    tokens_in: row.map_or(0, |row| row.tokens_in),
                    tokens_out: row.map_or(0, |row| row.tokens_out),
                    errors: row.map_or(0, |row| row.errors),
                    cooling: cooling
                        .into_iter()
                        .map(|(model, until)| Cooling { model, until })
                        .collect(),
                    refused: refused.map(|status| {
                        format!("the provider answered {status}; the key is out until restart")
                    }),
                }
            })
            .collect();
        let table = self.table();
        let mut routes: Vec<(Purpose, Vec<String>)> = table
            .routes
            .iter()
            .map(|(task, hops)| {
                let steps = hops
                    .iter()
                    .map(|hop| {
                        if hop.provider.is_cloud() {
                            format!("{}:{}", hop.provider.as_str(), hop.model)
                        } else {
                            "glm".to_owned()
                        }
                    })
                    .collect();
                (*task, steps)
            })
            .collect();
        routes.sort_by_key(|(task, _)| *task);
        Ok(Usage {
            day_started: day_start,
            resets_at: day::next_reset(now),
            models,
            keys,
            by_task: self.store.task_totals(day_start).await?,
            routes: routes
                .into_iter()
                .map(|(task, steps)| Route {
                    task: task.as_str().to_owned(),
                    public: task.may_leave(self.privacy),
                    steps,
                })
                .collect(),
        })
    }
}

#[async_trait]
impl ModelClient for Router {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        self.chat_on_route(request, Reader::Any).await
    }

    async fn chat_avoiding(
        &self,
        request: ChatRequest<'_>,
        avoid: &str,
    ) -> Result<ChatStream, ModelError> {
        self.chat_on_route(request, Reader::Not(avoid)).await
    }

    async fn chat_judging(
        &self,
        request: ChatRequest<'_>,
        writer: &str,
    ) -> Result<ChatStream, ModelError> {
        self.chat_on_route(request, Reader::Judge(writer)).await
    }

    /// Several at once only when the first step that has a key is a cloud model that may see
    /// the task; otherwise the work goes to the local model, one request at a time.
    fn parallel(&self, task: Purpose) -> usize {
        let table = self.table();
        let first = table.route(task).iter().find(|hop| !hop.slots.is_empty());
        match first {
            Some(hop) if hop.provider.is_cloud() && task.may_leave(self.privacy) => self.parallel,
            _ => 1,
        }
    }

    async fn describe(&self, image: &Image, prompt: &str) -> Result<String, ModelError> {
        let mut last = None;
        let table = self.table();
        for hop in table.route(Purpose::Vision) {
            let miss = match self.describe_with(hop, image, prompt).await {
                Ok(text) => return Ok(text),
                Err(miss) => miss,
            };
            self.note_miss(hop, Purpose::Vision, &miss).await;
            match miss {
                Miss::Skipped(reason) => {
                    tracing::debug!(model = hop.model, reason, "skipped a vision model");
                }
                Miss::Failed(error) | Miss::Refused(error) if falls_back(&error) => {
                    tracing::warn!(model = hop.model, %error, "vision model failed; trying the next");
                    last = Some(error);
                }
                Miss::Failed(error) | Miss::Refused(error) => return Err(error),
            }
        }
        Err(last
            .unwrap_or_else(|| ModelError::Unavailable("no vision model is available".to_owned())))
    }
}

impl Router {
    /// The one step the chat pinned, with no fallback: its refusal or failure is the answer.
    async fn chat_pinned(
        &self,
        spec: &HopSpec,
        request: &ChatRequest<'_>,
    ) -> Result<ChatStream, ModelError> {
        let Some(hop) = self.step_hop(spec) else {
            return Err(ModelError::Unavailable(format!(
                "{} is on no route in [routing]",
                spec_text(spec)
            )));
        };
        if let Some(reason) = self.capped(&hop, request.task).await {
            return Err(ModelError::Unavailable(format!(
                "{} {reason}",
                self.hop_label(&hop, "")
            )));
        }
        match self.try_hop(&hop, request).await {
            Ok(stream) => Ok(stream),
            // Every key resting: say so, and when one is free, rather than the router's words.
            Err(Miss::Skipped(reason)) if reason == NO_KEY && !hop.slots.is_empty() => {
                let output = self.output_for(&hop, request).await;
                let estimate = estimate_tokens(request.messages, output);
                Err(ModelError::Cooling {
                    step: spec_text(spec),
                    seconds: self.soonest_key(&hop, estimate).await,
                })
            }
            Err(Miss::Skipped(reason)) => Err(ModelError::Unavailable(reason)),
            Err(Miss::Failed(error) | Miss::Refused(error)) => Err(error),
        }
    }

    /// Each step of the request's route in turn, leaving out the writer's own model
    /// ("provider:model") for a second reader, and for a judge every model weaker than the writer
    /// too. A judge's route that ends with no answer says what became of each step.
    #[allow(
        clippy::too_many_lines,
        reason = "one walk down the route: who is passed over, who is tried, what is said at the end"
    )]
    async fn chat_on_route(
        &self,
        request: ChatRequest<'_>,
        reader: Reader<'_>,
    ) -> Result<ChatStream, ModelError> {
        let avoid = reader.writer();
        // What became of each step, for a judge that could not run.
        let mut tried: Vec<String> = Vec::new();
        if let Some(spec) = &request.pin {
            return self.chat_pinned(spec, &request).await;
        }
        let mut last = None;
        // One snapshot for the whole call: a swap meanwhile does not change the steps it tries.
        let table = self.table();
        let route = table.route(request.task);
        if route.is_empty() && table.local_off && !table.listed(request.task).is_empty() {
            return Err(ModelError::Unavailable(
                if request.task.may_leave(self.privacy) {
                    "The local model is off, and this route has no other model."
                } else {
                    "The local model is off, and this work may not leave this machine."
                }
                .to_owned(),
            ));
        }
        // Both Gemini web steps reach the same Comma, bridge and Google account: after the direct
        // one failed, the Relay one would fail the same way, so it is passed over this turn.
        let mut direct_failed = false;
        for hop in route {
            if avoid.is_some_and(|avoid| avoid == hop_key(hop)) {
                tracing::debug!(model = hop.model, "left out the model that wrote the text");
                continue;
            }
            let step = spec_text(&hop_spec(hop));
            if let Reader::Judge(writer) = reader
                && !strength::may_judge(Some(writer), &hop_key(hop))
            {
                let miss = Miss::Skipped(format!("{TOO_WEAK} {writer}"));
                self.note_miss(hop, request.task, &miss).await;
                tried.push(format!("{step} {TOO_WEAK} it"));
                continue;
            }
            if direct_failed && hop.provider == Provider::Relay && is_gemini_web(hop) {
                let miss = Miss::Skipped(SAME_COMMA.to_owned());
                self.note_miss(hop, request.task, &miss).await;
                continue;
            }
            if let Some(reason) = self.capped(hop, request.task).await {
                tried.push(format!("{step} {reason}"));
                let miss = Miss::Skipped(reason);
                self.note_miss(hop, request.task, &miss).await;
                continue;
            }
            let miss = match self.try_hop(hop, &request).await {
                Ok(stream) => return Ok(stream),
                Err(miss) => miss,
            };
            self.note_miss(hop, request.task, &miss).await;
            if hop.provider == Provider::Comma && matches!(miss, Miss::Failed(_) | Miss::Refused(_))
            {
                direct_failed = true;
            }
            match miss {
                Miss::Skipped(reason) => {
                    tracing::debug!(model = hop.model, reason, "skipped a provider");
                    tried.push(format!("{step}: {reason}"));
                }
                Miss::Failed(error) | Miss::Refused(error) if falls_back(&error) => {
                    tracing::warn!(
                        provider = hop.provider.as_str(),
                        model = hop.model,
                        %error,
                        "provider failed; trying the next"
                    );
                    tried.push(format!("{step} {}", failure_words(hop.provider, &error)));
                    last = Some(error);
                }
                Miss::Failed(error) | Miss::Refused(error) => return Err(error),
            }
        }
        if let Reader::Judge(writer) = reader {
            // Never handed down to a weaker model: the caller leaves the text for the owner.
            let tried = if tried.is_empty() {
                "the route has no other model".to_owned()
            } else {
                tried.join("; ")
            };
            tracing::warn!(writer, tried, "no judge strong enough could answer");
            return Err(ModelError::Unavailable(format!(
                "{NO_JUDGE} {writer} could answer ({tried})"
            )));
        }
        Err(last.unwrap_or_else(|| {
            ModelError::Unavailable(format!(
                "no provider on the {} route is available",
                request.task.as_str()
            ))
        }))
    }
}

/// Who a request is for, when it reads text a model wrote.
#[derive(Debug, Clone, Copy)]
enum Reader<'a> {
    /// Nobody's text: every step of the route.
    Any,
    /// A second reader: every step but the writer's ("provider:model").
    Not(&'a str),
    /// A judge: never the writer, and never a model weaker than it or a light one.
    Judge(&'a str),
}

impl<'a> Reader<'a> {
    fn writer(self) -> Option<&'a str> {
        match self {
            Self::Any => None,
            Self::Not(writer) | Self::Judge(writer) => Some(writer),
        }
    }
}

/// Why a step is passed over for a judge, before the writer's name.
const TOO_WEAK: &str = "is too weak to judge";
/// How the error of a judge that could not run starts, before the writer's name. The autopilot
/// reads it to tell "no judge" from any other failure.
pub const NO_JUDGE: &str = "no judge at least as strong as";

/// "provider:model", as the ledger names a call.
fn hop_key(hop: &Hop) -> String {
    format!("{}:{}", hop.provider.as_str(), hop.model)
}

/// The hop as a route step names it (`glm` for the local model, whatever it is called).
fn hop_spec(hop: &Hop) -> HopSpec {
    HopSpec {
        provider: hop.provider,
        model: if hop.provider == Provider::Glm {
            String::new()
        } else {
            hop.model.clone()
        },
    }
}

/// One cap's window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CapWindow {
    Day,
    Hour,
}

/// A cap on a step and what it has used of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct CapLine {
    pub used: u64,
    pub limit: u32,
    pub window: CapWindow,
}

/// A step as `[routing]` writes it.
fn spec_text(spec: &HopSpec) -> String {
    if spec.provider == Provider::Glm {
        "glm".to_owned()
    } else {
        format!("{}:{}", spec.provider.as_str(), spec.model)
    }
}

/// One provider and model, asked directly.
pub struct Only {
    router: Arc<Router>,
    hop: Arc<Hop>,
}

#[async_trait]
impl ModelClient for Only {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        match self.router.try_hop(&self.hop, &request).await {
            Ok(stream) => Ok(stream),
            Err(Miss::Skipped(reason)) => Err(ModelError::Unavailable(reason)),
            Err(Miss::Failed(error) | Miss::Refused(error)) => Err(error),
        }
    }

    async fn describe(&self, image: &Image, prompt: &str) -> Result<String, ModelError> {
        match self.router.describe_with(&self.hop, image, prompt).await {
            Ok(text) => Ok(text),
            Err(Miss::Skipped(reason)) => Err(ModelError::Unavailable(reason)),
            Err(Miss::Failed(error) | Miss::Refused(error)) => Err(error),
        }
    }

    fn parallel(&self, task: Purpose) -> usize {
        if self.hop.provider.is_cloud() && task.may_leave(self.router.privacy) {
            self.router.parallel
        } else {
            1
        }
    }
}

/// The usage tracker's answer.
#[derive(Debug, Serialize)]
pub struct Usage {
    /// The start of the provider's day, when today's counters began.
    pub day_started: DateTime<Utc>,
    /// When they reset.
    pub resets_at: DateTime<Utc>,
    pub models: Vec<ModelUsage>,
    /// Every API key that is set, by the name of its environment variable (never the value).
    pub keys: Vec<KeyUsage>,
    pub by_task: Vec<TaskTotals>,
    pub routes: Vec<Route>,
}

#[derive(Debug, Serialize)]
pub struct ModelUsage {
    pub provider: String,
    pub model: String,
    /// Free and unlimited, on this machine.
    pub local: bool,
    pub key_set: bool,
    pub requests: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub errors: i64,
    pub last_rate_limit: Option<DateTime<Utc>>,
    pub avg_latency_ms: Option<i64>,
    pub requests_minute: i64,
    /// What Asterick holds itself to, for each key; absent for the local model.
    pub limit: Option<Limit>,
}

/// One API key, named by its environment variable.
#[derive(Debug, Serialize)]
pub struct KeyUsage {
    pub provider: String,
    pub key: String,
    pub requests: i64,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub errors: i64,
    /// Models this key is being left alone for, and until when.
    pub cooling: Vec<Cooling>,
    /// Set when the provider refused the key itself (401 or 403): it is out until a restart.
    pub refused: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Cooling {
    pub model: String,
    pub until: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct Route {
    pub task: String,
    /// May leave the machine at all.
    pub public: bool,
    pub steps: Vec<String>,
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use futures_util::{TryStreamExt, stream};
    use serde_json::{Value, json};
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::super::config::{RoutingConfig, RoutingError};
    use super::*;
    use crate::model::{FinishReason, Lane, Thinking, ToolSpec, Usage as TokenUsage};

    /// The local model: answers "local", or fails the way a loading server does.
    struct Local {
        up: bool,
        calls: AtomicUsize,
        saw: Mutex<Vec<String>>,
    }

    #[async_trait]
    impl ModelClient for Local {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.saw
                .lock()
                .unwrap()
                .push(request.messages.iter().map(Message::text).collect());
            if !self.up {
                return Err(ModelError::Status {
                    status: 503,
                    body: "loading".into(),
                });
            }
            let events = [
                Ok(ChatEvent::TextDelta("local".into())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: Some(TokenUsage {
                        prompt_tokens: 5,
                        completion_tokens: 1,
                    }),
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    fn local(up: bool) -> Arc<Local> {
        Arc::new(Local {
            up,
            calls: AtomicUsize::new(0),
            saw: Mutex::new(Vec::new()),
        })
    }

    fn config(server: &MockServer) -> ProvidersConfig {
        let mut config = ProvidersConfig::default();
        config.gemini.base_url = format!("{}/gemini", server.uri());
        config.groq.base_url = format!("{}/groq", server.uri());
        config.openrouter.base_url = format!("{}/openrouter", server.uri());
        config
    }

    fn key(env: &str, value: &str) -> Key {
        Key {
            env: env.into(),
            value: value.into(),
        }
    }

    fn steps(list: &[&str]) -> Vec<HopSpec> {
        list.iter().map(|step| step.parse().unwrap()).collect()
    }

    /// The default routes, except that replies and quotes try the local model first.
    fn routes_for(reply: &[&str]) -> HashMap<Purpose, Vec<HopSpec>> {
        let mut routes = RoutingConfig::default().resolve().unwrap();
        routes.insert(Purpose::Reply, steps(reply));
        routes.insert(Purpose::Quote, steps(reply));
        routes
    }

    const LOCAL_FIRST: [&str; 3] = ["glm", "gemini:gemini-3.5-flash", "groq:openai/gpt-oss-120b"];

    fn router_with(
        store: &Store,
        local: &Arc<Local>,
        config: &ProvidersConfig,
        keys: Keys,
        routes: HashMap<Purpose, Vec<HopSpec>>,
    ) -> Arc<Router> {
        Arc::new(Router::new(Setup {
            http: reqwest::Client::new(),
            store: store.clone(),
            local: local.clone(),
            local_name: "glm-test".into(),
            config,
            routes,
            keys,
        }))
    }

    fn router(
        store: &Store,
        local: &Arc<Local>,
        config: &ProvidersConfig,
        keys: bool,
    ) -> Arc<Router> {
        let keys = if keys {
            Keys {
                gemini: vec![key("GEMINI_API_KEY", "g")],
                groq: vec![key("GROQ_API_KEY", "q")],
                openrouter: vec![],
            }
        } else {
            Keys::default()
        };
        router_with(store, local, config, keys, routes_for(&LOCAL_FIRST))
    }

    #[tokio::test]
    async fn only_a_cloud_first_route_runs_several_at_once() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let mut config = config(&server);
        config.parallel = 4;
        let router = router(&store, &local(true), &config, true);
        // Replies start with glm here; the study route starts with Gemini.
        assert_eq!(router.parallel(Purpose::Reply), 1);
        assert_eq!(router.parallel(Purpose::Study), 4);
        // Chat's default route is the local model alone.
        assert_eq!(router.parallel(Purpose::Chat), 1);
        // A cloud-first post route still means glm while posts_to_cloud is off.
        let mut cloud_posts = routes_for(&LOCAL_FIRST);
        cloud_posts.insert(Purpose::Post, steps(&["gemini:gemini-3.5-flash", "glm"]));
        let gemini_only = || Keys {
            gemini: vec![key("GEMINI_API_KEY", "g")],
            groq: vec![],
            openrouter: vec![],
        };
        let private = router_with(
            &store,
            &local(true),
            &config,
            gemini_only(),
            cloud_posts.clone(),
        );
        assert_eq!(private.parallel(Purpose::Post), 1);
        config.privacy.posts_to_cloud = true;
        let allowed = router_with(&store, &local(true), &config, gemini_only(), cloud_posts);
        assert_eq!(allowed.parallel(Purpose::Post), 4);
    }

    fn gemini_answer(text: &str) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({
            "candidates": [{ "content": { "parts": [{ "text": text }] },
                            "finishReason": "STOP" }],
            "usageMetadata": { "promptTokenCount": 10, "candidatesTokenCount": 3 }
        }))
    }

    fn groq_answer(text: &str) -> ResponseTemplate {
        let chunk = json!({ "choices": [{ "delta": { "content": text },
                                          "finish_reason": "stop" }] });
        ResponseTemplate::new(200)
            .insert_header("content-type", "text/event-stream")
            .set_body_string(format!("data: {chunk}\n\ndata: [DONE]\n\n"))
    }

    async fn ask(router: &Router, task: Purpose, text: &str) -> Result<String, ModelError> {
        let messages = [Message::User {
            content: text.to_owned(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::User,
            label: "test",
            task,
            pin: None,
            thinking: None,
        };
        let events: Vec<_> = router.chat(request).await?.try_collect().await?;
        Ok(events
            .into_iter()
            .filter_map(|event| match event {
                ChatEvent::TextDelta(text) => Some(text),
                _ => None,
            })
            .collect())
    }

    #[tokio::test]
    async fn a_reply_goes_to_the_local_model_first() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        assert_eq!(
            ask(&router, Purpose::Reply, "a post").await.unwrap(),
            "local"
        );
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_judge_is_never_the_model_that_wrote() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(gemini_answer("from gemini"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        let messages = [Message::User {
            content: "check this".to_owned(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::User,
            label: "test",
            task: Purpose::Reply,
            pin: None,
            thinking: None,
        };
        // glm wrote it and is first on the route, so the next step answers.
        let events: Vec<_> = router
            .chat_avoiding(request, "glm:glm-test")
            .await
            .unwrap()
            .try_collect()
            .await
            .unwrap();
        assert!(matches!(&events[0], ChatEvent::TextDelta(text) if text == "from gemini"));
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_local_model_that_is_down_hands_a_reply_to_gemini() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(gemini_answer("from gemini"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let router = router(&store, &glm, &config(&server), true);
        assert_eq!(
            ask(&router, Purpose::Reply, "a post").await.unwrap(),
            "from gemini"
        );
        // The ledger knows who failed and who served.
        let totals = store
            .model_totals(Utc::now() - TimeDelta::hours(1))
            .await
            .unwrap();
        let gemini = totals.iter().find(|row| row.provider == "gemini").unwrap();
        assert_eq!((gemini.requests, gemini.errors), (1, 0));
        let local = totals.iter().find(|row| row.provider == "glm").unwrap();
        assert_eq!(local.errors, 1);
    }

    #[tokio::test]
    async fn a_429_moves_on_to_the_next_provider_and_the_model_is_left_alone_for_a_minute() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(ResponseTemplate::new(429).set_body_string("quota"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("from groq"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let router = router(&store, &glm, &config(&server), true);
        assert_eq!(
            ask(&router, Purpose::Quote, "a post").await.unwrap(),
            "from groq"
        );
        let window = store
            .provider_window(
                "gemini".into(),
                "gemini-3.5-flash".into(),
                String::new(),
                Utc::now() - TimeDelta::hours(1),
            )
            .await
            .unwrap();
        assert!(window.last_rate_limit.is_some());

        let before = server.received_requests().await.unwrap().len();
        ask(&router, Purpose::Quote, "again").await.unwrap();
        let requests = server.received_requests().await.unwrap();
        let gemini_calls = requests
            .iter()
            .skip(before)
            .filter(|request| request.url.path().starts_with("/gemini"))
            .count();
        assert_eq!(gemini_calls, 0);
    }

    #[tokio::test]
    async fn a_5xx_moves_on_too() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(ResponseTemplate::new(503))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("from groq"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let router = router(&store, &glm, &config(&server), true);
        assert_eq!(
            ask(&router, Purpose::Reply, "a post").await.unwrap(),
            "from groq"
        );
    }

    #[tokio::test]
    async fn a_slow_provider_times_out_and_the_next_one_answers() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(gemini_answer("late").set_delay(Duration::from_secs(3)))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("quick"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let mut config = config(&server);
        config.gemini.timeout_seconds = 1;
        let router = router(&store, &glm, &config, true);
        assert_eq!(
            ask(&router, Purpose::Reply, "a post").await.unwrap(),
            "quick"
        );
        let totals = store
            .model_totals(Utc::now() - TimeDelta::hours(1))
            .await
            .unwrap();
        let gemini = totals.iter().find(|row| row.provider == "gemini").unwrap();
        assert_eq!(gemini.errors, 1);
    }

    #[tokio::test]
    async fn private_work_never_reaches_a_cloud_provider_even_when_the_local_model_is_down() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let router = router(&store, &glm, &config(&server), true);
        for task in [Purpose::Chat, Purpose::Post, Purpose::Learn, Purpose::Other] {
            let error = ask(&router, task, "my private notes").await.unwrap_err();
            assert!(matches!(error, ModelError::Status { status: 503, .. }));
        }
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_profile_stays_local_when_a_quote_is_written_in_the_cloud() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(gemini_answer("ok"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let down = local(false);
        let router = router(&store, &down, &config(&server), true);
        let prompt = format!("Quote it. {}", guard::private("PROFILE-SECRET"));
        ask(&router, Purpose::Quote, &prompt).await.unwrap();
        let sent = server.received_requests().await.unwrap();
        let body = String::from_utf8_lossy(&sent[0].body).into_owned();
        assert!(body.contains("Quote it."));
        assert!(!body.contains("PROFILE-SECRET"));
        // The local model got the profile, without the markers.
        let saw = down.saw.lock().unwrap();
        assert!(saw[0].contains("PROFILE-SECRET") && !saw[0].contains("<<private>>"));
    }

    #[tokio::test]
    async fn a_never_mention_term_keeps_a_reply_off_the_cloud() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        store.add_never_term("Acme Corp", "").await.unwrap();
        let glm = local(false);
        let router = router(&store, &glm, &config(&server), true);
        assert!(
            ask(&router, Purpose::Reply, "Acme Corp shipped it")
                .await
                .is_err()
        );
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_full_model_is_skipped_before_it_is_called() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("groq"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(gemini_answer("gemini"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let mut config = config(&server);
        let one_a_minute = Limit {
            rpm: 1,
            tpm: 0,
            rpd: 0,
        };
        config
            .gemini
            .limits
            .insert("gemini-3.5-flash".into(), one_a_minute);
        let router = router(&store, &glm, &config, true);
        assert_eq!(ask(&router, Purpose::Reply, "one").await.unwrap(), "gemini");
        // One request a minute is all it may have: the second goes straight to Groq.
        assert_eq!(ask(&router, Purpose::Reply, "two").await.unwrap(), "groq");
    }

    #[tokio::test]
    async fn without_a_key_the_route_is_just_the_local_model() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let router = router(&store, &glm, &config(&server), false);
        let error = ask(&router, Purpose::Reply, "a post").await.unwrap_err();
        assert!(matches!(error, ModelError::Status { status: 503, .. }));
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_picture_is_described_by_the_first_vision_model_and_counted() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash-lite:generateContent"))
            .respond_with(gemini_answer("a red cat"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        let image = Image {
            mime: "image/png".into(),
            bytes: vec![1],
        };
        let said = router.describe(&image, "what is it").await.unwrap();
        assert_eq!(said, "a red cat");
        let usage = router.usage().await.unwrap();
        let lite = usage
            .models
            .iter()
            .find(|model| model.model == "gemini-3.5-flash-lite")
            .unwrap();
        assert_eq!((lite.requests, lite.tokens_in, lite.tokens_out), (1, 10, 3));
        assert_eq!(usage.by_task[0].task, "vision");
        assert!(usage.resets_at > usage.day_started);
        assert!(usage.models.iter().any(|model| model.local));
    }

    #[tokio::test]
    async fn a_pinned_model_is_asked_alone_without_fallback() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(ResponseTemplate::new(503))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        let only = router.only(Provider::Gemini, "gemini-3.5-flash").unwrap();
        let messages = [Message::User {
            content: "hi".into(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 10,
            json: false,
            schema: None,
            lane: Lane::User,
            label: "test",
            task: Purpose::Reply,
            pin: None,
            thinking: None,
        };
        let error = only.chat(request).await.err().unwrap();
        assert!(matches!(error, ModelError::Status { status: 503, .. }));
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
        assert!(router.only(Provider::Gemini, "no-such-model").is_none());
    }

    fn relay_router(store: &Store, glm: &Arc<Local>, base_url: &str, step: &str) -> Arc<Router> {
        let mut config = ProvidersConfig::default();
        config.relay.base_url = base_url.to_owned();
        let routes = RoutingConfig::from_steps(Purpose::Reply, &[step, "glm"])
            .resolve()
            .unwrap();
        Arc::new(Router::new(Setup {
            http: reqwest::Client::new(),
            store: store.clone(),
            local: glm.clone(),
            local_name: "glm-test".into(),
            config: &config,
            routes,
            keys: Keys::default(),
        }))
    }

    #[tokio::test]
    async fn relay_answers_and_the_ledger_names_who_served_it() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .and(wiremock::matchers::header("x-caller", "asterick"))
            .and(wiremock::matchers::body_partial_json(
                json!({ "model": "claude:sonnet" }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{ "message": { "content": "from relay" }, "finish_reason": "stop" }],
                "usage": { "prompt_tokens": 4, "completion_tokens": 2 },
                "provider": "claude:sonnet"
            })))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = relay_router(
            &store,
            &glm,
            &format!("{}/v1", server.uri()),
            "relay:claude:sonnet",
        );
        assert_eq!(
            ask(&router, Purpose::Reply, "hi").await.unwrap(),
            "from relay"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
        let by_task = store.task_totals(day::day_start(Utc::now())).await.unwrap();
        assert_eq!(
            (by_task[0].provider.as_str(), by_task[0].model.as_str()),
            ("relay", "claude:sonnet > claude:sonnet")
        );
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
    }

    /// A Relay that answers `claude:sonnet` and `gemini-web:Neon` by name, or refuses Neon as
    /// Gemini's web chat does when it is full.
    async fn two_targets(neon_status: u16) -> MockServer {
        let server = MockServer::start().await;
        for (target, status) in [("claude:sonnet", 200), ("gemini-web:Neon", neon_status)] {
            let template = if status == 200 {
                ResponseTemplate::new(200).set_body_json(json!({
                    "choices": [{ "message": { "content": format!("from {target}") },
                                  "finish_reason": "stop" }],
                    "provider": target
                }))
            } else {
                ResponseTemplate::new(status).set_body_json(json!({
                    "error": { "code": "hourly_cap", "message": "hourly cap of 20 Gemini requests reached" }
                }))
            };
            Mock::given(method("POST"))
                .and(path("/v1/chat/completions"))
                .and(wiremock::matchers::body_partial_json(
                    json!({ "model": target }),
                ))
                .respond_with(template)
                .mount(&server)
                .await;
        }
        server
    }

    fn reply_router(
        store: &Store,
        glm: &Arc<Local>,
        server: &MockServer,
        budget: u32,
    ) -> Arc<Router> {
        let mut config = ProvidersConfig::default();
        config.relay.base_url = format!("{}/v1", server.uri());
        config.caps = vec![Cap {
            step: "relay:claude:sonnet".into(),
            per_day: Some(budget),
            per_hour: None,
            tasks: vec![Purpose::Reply, Purpose::Quote, Purpose::Check],
        }];
        let routes = RoutingConfig::from_steps(
            Purpose::Reply,
            &["relay:claude:sonnet", "relay:gemini-web:Neon", "glm"],
        )
        .resolve()
        .unwrap();
        Arc::new(Router::new(Setup {
            http: reqwest::Client::new(),
            store: store.clone(),
            local: glm.clone(),
            local_name: "glm-test".into(),
            config: &config,
            routes,
            keys: Keys::default(),
        }))
    }

    #[tokio::test]
    async fn replies_leave_claude_calls_for_project_posts() {
        let server = two_targets(200).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = reply_router(&store, &glm, &server, 2);
        for _ in 0..2 {
            assert_eq!(
                ask(&router, Purpose::Reply, "hi").await.unwrap(),
                "from claude:sonnet"
            );
        }
        // Two Claude calls today: the third reply goes to Neon, at the bake-off's thinking level.
        assert_eq!(
            ask(&router, Purpose::Reply, "hi").await.unwrap(),
            "from gemini-web:Neon"
        );
        let sent = server.received_requests().await.unwrap();
        let neon: Value = serde_json::from_slice(&sent.last().unwrap().body).unwrap();
        assert_eq!(
            (neon["model"].as_str(), neon["thinking"].as_str()),
            (Some("gemini-web:Neon"), Some("high"))
        );
        let sonnet: Value = serde_json::from_slice(&sent[0].body).unwrap();
        assert!(
            sonnet.get("thinking").is_none(),
            "Claude takes no thinking level"
        );
        // A budget of 0 keeps replies off Claude from the first one.
        let store = Store::open_in_memory().unwrap();
        let router = reply_router(&store, &glm, &server, 0);
        assert_eq!(
            ask(&router, Purpose::Reply, "hi").await.unwrap(),
            "from gemini-web:Neon"
        );
    }

    fn chat_router(
        store: &Store,
        glm: &Arc<Local>,
        server: &MockServer,
        steps: &[&str],
        keys: Keys,
        caps: Vec<Cap>,
    ) -> Arc<Router> {
        let mut config = config(server);
        config.relay.base_url = format!("{}/v1", server.uri());
        config.caps = caps;
        let routes = RoutingConfig::from_steps(Purpose::Chat, steps)
            .resolve_with(config.privacy)
            .unwrap();
        router_with(store, glm, &config, keys, routes)
    }

    /// A chat request carrying one tool; the events it got back.
    async fn chat_with_a_tool(router: &Router) -> Vec<ChatEvent> {
        let messages = [Message::User {
            content: "what is a Rust lifetime".into(),
        }];
        let tools = [ToolSpec {
            name: "web_search",
            description: "Search the web.",
            parameters: json!({ "type": "object", "properties": {} }),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &tools,
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::Interactive,
            label: "test",
            task: Purpose::Chat,
            pin: None,
            thinking: None,
        };
        router
            .chat(request)
            .await
            .unwrap()
            .try_collect()
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_text_model_calls_a_tool_and_reads_the_result() {
        let server = MockServer::start().await;
        let block = "Searching.\n```tool\n{\"name\": \"web_search\", \"arguments\": {\"query\": \"lifetimes\"}}\n```";
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{ "message": { "content": block }, "finish_reason": "stop" }],
                "provider": "claude:sonnet"
            })))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let router = chat_router(
            &store,
            &glm,
            &server,
            &["relay:claude:sonnet", "glm"],
            Keys::default(),
            Vec::new(),
        );
        let events = chat_with_a_tool(&router).await;
        assert_eq!(
            events[0],
            ChatEvent::Served {
                model: "relay:claude:sonnet".into(),
                tools: true
            }
        );
        assert_eq!(events[1], ChatEvent::TextDelta("Searching.\n".into()));
        let ChatEvent::ToolCall(call) = &events[2] else {
            panic!("{events:?}");
        };
        assert_eq!(
            (call.name.as_str(), call.arguments.as_str()),
            ("web_search", r#"{"query":"lifetimes"}"#)
        );
        let sent = bodies(&server).await;
        assert!(
            sent[0].get("tools").is_none(),
            "Relay was sent no tool definitions"
        );
        let system = sent[0]["messages"][0]["content"].as_str().unwrap();
        assert!(system.contains("# Tools") && system.contains("- web_search: Search the web."));

        // The next step sends the result back, framed, in a user message.
        let messages = [
            Message::User {
                content: "what is a Rust lifetime".into(),
            },
            Message::Assistant {
                content: "Searching.".into(),
                tool_calls: vec![call.clone()],
            },
            Message::Tool {
                tool_call_id: call.id.clone(),
                content: "A lifetime is a scope.".into(),
                sources: Vec::new(),
            },
        ];
        let tools = [ToolSpec {
            name: "web_search",
            description: "Search the web.",
            parameters: json!({ "type": "object", "properties": {} }),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &tools,
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::Interactive,
            label: "test",
            task: Purpose::Chat,
            pin: None,
            thinking: None,
        };
        let _: Vec<ChatEvent> = router
            .chat(request)
            .await
            .unwrap()
            .try_collect()
            .await
            .unwrap();
        let sent = bodies(&server).await;
        let last = sent[1]["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        assert_eq!(last["role"], "user");
        let result = last["content"].as_str().unwrap();
        assert!(result.starts_with("TOOL RESULT web_search #"), "{result}");
        assert!(result.contains("\nA lifetime is a scope.\nEND RESULT #"));
    }

    #[tokio::test]
    async fn relay_gets_the_tools_as_text_and_groq_natively() {
        let server = two_targets(200).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let router = chat_router(
            &store,
            &glm,
            &server,
            &["relay:claude:sonnet", "glm"],
            Keys::default(),
            Vec::new(),
        );
        let events = chat_with_a_tool(&router).await;
        assert_eq!(
            events[0],
            ChatEvent::Served {
                model: "relay:claude:sonnet".into(),
                tools: true
            }
        );
        assert_eq!(events[1], ChatEvent::TextDelta("from claude:sonnet".into()));
        let sent: Value =
            serde_json::from_slice(&server.received_requests().await.unwrap()[0].body).unwrap();
        assert!(sent.get("tools").is_none(), "Relay gets the tools as text");
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);

        // Groq takes tools, so it gets them and says so.
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("from groq"))
            .mount(&server)
            .await;
        let keys = Keys {
            gemini: vec![],
            groq: vec![key("GROQ_API_KEY", "q")],
            openrouter: vec![],
        };
        let router = chat_router(
            &store,
            &glm,
            &server,
            &["groq:openai/gpt-oss-120b", "glm"],
            keys,
            Vec::new(),
        );
        let events = chat_with_a_tool(&router).await;
        assert_eq!(
            events[0],
            ChatEvent::Served {
                model: "groq:openai/gpt-oss-120b".into(),
                tools: true
            }
        );
        let requests = server.received_requests().await.unwrap();
        let sent: Value = serde_json::from_slice(&requests.last().unwrap().body).unwrap();
        assert_eq!(sent["tools"][0]["function"]["name"], "web_search");
    }

    #[tokio::test]
    async fn gemini_web_at_thinking_high_answers_without_tools_with_or_without_a_cap() {
        let server = two_targets(200).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let roomy = vec![Cap {
            step: "relay:gemini-web:Neon".into(),
            per_day: None,
            per_hour: Some(20),
            tasks: vec![Purpose::Chat],
        }];
        let neon = Some("relay:gemini-web:Neon");
        // Auto takes `gemini_thinking`, high by default; pinned, the picked level counts.
        for (caps, pin, thinking, tools) in [
            (Vec::new(), None, None, false),
            (roomy.clone(), None, None, false),
            (Vec::new(), neon, Some(Thinking::High), false),
            (Vec::new(), neon, Some(Thinking::Low), true),
        ] {
            let router = chat_router(
                &store,
                &glm,
                &server,
                &["relay:gemini-web:Neon", "glm"],
                Keys::default(),
                caps,
            );
            let messages = [Message::User {
                content: "hi".into(),
            }];
            let specs = [ToolSpec {
                name: "web_search",
                description: "Search the web.",
                parameters: json!({ "type": "object", "properties": {} }),
            }];
            let request = ChatRequest {
                messages: &messages,
                tools: &specs,
                max_tokens: 100,
                json: false,
                schema: None,
                lane: Lane::Interactive,
                label: "test",
                task: Purpose::Chat,
                pin: pin.map(|step| step.parse().unwrap()),
                thinking,
            };
            let events: Vec<ChatEvent> = router
                .chat(request)
                .await
                .unwrap()
                .try_collect()
                .await
                .unwrap();
            assert_eq!(
                events[0],
                ChatEvent::Served {
                    model: "relay:gemini-web:Neon".into(),
                    tools
                },
                "{thinking:?}"
            );
        }
    }

    fn sonnet_cap(per_day: Option<u32>, per_hour: Option<u32>, tasks: Vec<Purpose>) -> Vec<Cap> {
        vec![Cap {
            step: "relay:claude:sonnet".into(),
            per_day,
            per_hour,
            tasks,
        }]
    }

    const CHAT_STEPS: [&str; 3] = ["relay:claude:sonnet", "relay:gemini-web:Neon", "glm"];

    #[tokio::test]
    async fn chat_leaves_claude_calls_for_posts() {
        let server = two_targets(200).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let caps = sonnet_cap(Some(2), None, vec![Purpose::Chat]);
        let router = chat_router(&store, &glm, &server, &CHAT_STEPS, Keys::default(), caps);
        for _ in 0..2 {
            assert_eq!(
                ask(&router, Purpose::Chat, "hi").await.unwrap(),
                "from claude:sonnet"
            );
        }
        // Chat's two Sonnet calls for today are used: the third goes to Neon.
        assert_eq!(
            ask(&router, Purpose::Chat, "hi").await.unwrap(),
            "from gemini-web:Neon"
        );
        // The cap is chat's alone: a reply still gets Sonnet.
        assert_eq!(
            ask(&router, Purpose::Reply, "hi").await.unwrap(),
            "from claude:sonnet"
        );
    }

    /// A chat request pinned to `pin` (or Auto) at `thinking`: who served it and its text.
    async fn ask_chat(
        router: &Router,
        task: Purpose,
        pin: Option<&str>,
        thinking: Option<Thinking>,
    ) -> Result<(String, String), ModelError> {
        let messages = [Message::User {
            content: "hi".into(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::Interactive,
            label: "test",
            task,
            pin: pin.map(|step| step.parse().unwrap()),
            thinking,
        };
        let events: Vec<_> = router.chat(request).await?.try_collect().await?;
        let (mut served, mut text) = (String::new(), String::new());
        for event in events {
            match event {
                ChatEvent::Served { model, .. } => served = model,
                ChatEvent::TextDelta(delta) => text.push_str(&delta),
                _ => {}
            }
        }
        Ok((served, text))
    }

    async fn bodies(server: &MockServer) -> Vec<Value> {
        server
            .received_requests()
            .await
            .unwrap_or_default()
            .iter()
            .map(|request| serde_json::from_slice(&request.body).unwrap())
            .collect()
    }

    #[tokio::test]
    async fn a_pinned_model_never_swaps() {
        // Neon refuses as Gemini's web chat does when it is full.
        let server = two_targets(429).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = chat_router(
            &store,
            &glm,
            &server,
            &CHAT_STEPS,
            Keys::default(),
            Vec::new(),
        );
        let pinned = ask_chat(&router, Purpose::Chat, Some("relay:gemini-web:Neon"), None).await;
        assert!(
            matches!(&pinned, Err(ModelError::Status { status: 429, .. }))
                || matches!(&pinned, Err(ModelError::Provider(typed)) if typed.status == 429),
            "{pinned:?}"
        );
        assert_eq!(bodies(&server).await.len(), 1, "only Neon was asked");
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0, "GLM was not asked");
        // Pinned to Sonnet, Sonnet answers and is named.
        let (who, text) = ask_chat(&router, Purpose::Chat, Some("relay:claude:sonnet"), None)
            .await
            .unwrap();
        assert_eq!(
            (who.as_str(), text.as_str()),
            ("relay:claude:sonnet", "from claude:sonnet")
        );
        // A model on no route is refused, not swapped for the route's first.
        let lost = ask_chat(&router, Purpose::Chat, Some("groq:nobody"), None).await;
        assert!(
            matches!(lost, Err(ModelError::Unavailable(reason)) if reason.contains("no route"))
        );
        // Auto walks the route past the refusal.
        let (who, _) = ask_chat(&router, Purpose::Chat, None, None).await.unwrap();
        assert_eq!(who, "relay:claude:sonnet");
    }

    #[tokio::test]
    async fn thinking_reaches_relay_for_gemini_web() {
        let server = two_targets(200).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = chat_router(
            &store,
            &glm,
            &server,
            &CHAT_STEPS,
            Keys::default(),
            Vec::new(),
        );
        let neon = Some("relay:gemini-web:Neon");
        ask_chat(&router, Purpose::Chat, neon, Some(Thinking::High))
            .await
            .unwrap();
        ask_chat(&router, Purpose::Chat, neon, Some(Thinking::Off))
            .await
            .unwrap();
        ask_chat(
            &router,
            Purpose::Chat,
            Some("relay:claude:sonnet"),
            Some(Thinking::High),
        )
        .await
        .unwrap();
        let sent = bodies(&server).await;
        assert_eq!(sent[0]["model"], "gemini-web:Neon");
        assert_eq!(sent[0]["thinking"], "high");
        assert_eq!(sent[1]["thinking"], "none");
        // Claude takes it too: Relay turns it into the CLI's thinking budget.
        assert_eq!(sent[2]["model"], "claude:sonnet");
        assert_eq!(sent[2]["thinking"], "high");
    }

    #[tokio::test]
    async fn a_private_chat_cannot_leave_the_machine() {
        // Start-up refuses a cloud step on the private chat route, even with chat open to the
        // cloud.
        let open = PrivacyConfig {
            chat_to_cloud: true,
            ..PrivacyConfig::NONE
        };
        let refused = RoutingConfig::from_steps(Purpose::PrivateChat, &["relay:claude:sonnet"])
            .resolve_with(open);
        assert!(matches!(
            refused,
            Err(RoutingError::PrivateOnCloud {
                task: Purpose::PrivateChat,
                ..
            })
        ));
        // With GLM down, a private chat errors and nothing reaches the cloud, pinned or not.
        let server = two_targets(200).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let mut config = config(&server);
        config.relay.base_url = format!("{}/v1", server.uri());
        let mut table = RoutingConfig::from_steps(Purpose::Chat, &CHAT_STEPS)
            .resolve_with(config.privacy)
            .unwrap();
        assert_eq!(table[&Purpose::PrivateChat], steps(&["glm"]));
        table.insert(Purpose::PrivateChat, steps(&["glm"]));
        let router = router_with(&store, &glm, &config, Keys::default(), table);
        assert!(
            ask_chat(&router, Purpose::PrivateChat, None, None)
                .await
                .is_err()
        );
        let pinned = ask_chat(
            &router,
            Purpose::PrivateChat,
            Some("relay:claude:sonnet"),
            None,
        )
        .await;
        assert!(pinned.is_err());
        assert_eq!(bodies(&server).await.len(), 0, "no cloud call");
        assert_eq!(glm.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_capped_model_is_not_offered() {
        let server = two_targets(200).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = chat_router(
            &store,
            &glm,
            &server,
            &CHAT_STEPS,
            Keys::default(),
            Vec::new(),
        );
        // No cap: offered, with no cap line.
        let sonnet = router.chat_model("relay:claude:sonnet").await;
        assert!(sonnet.available && sonnet.cap.is_none());
        // One chat call a day, set from the picker.
        store
            .set_chat_cap(crate::store::ChatCap {
                step: "relay:claude:sonnet".into(),
                per_day: Some(1),
                per_hour: None,
            })
            .await
            .unwrap();
        let (who, _) = ask_chat(&router, Purpose::Chat, None, None).await.unwrap();
        assert_eq!(who, "relay:claude:sonnet");
        let sonnet = router.chat_model("relay:claude:sonnet").await;
        assert!(!sonnet.available);
        assert!(sonnet.why_not.unwrap().contains("cap of 1"));
        assert_eq!(
            sonnet.cap,
            Some(CapLine {
                used: 1,
                limit: 1,
                window: CapWindow::Day
            })
        );
        // Pinned, it says why and nothing is sent; Auto moves on to Neon.
        let pinned = ask_chat(&router, Purpose::Chat, Some("relay:claude:sonnet"), None).await;
        assert!(matches!(pinned, Err(ModelError::Unavailable(reason)) if reason.contains("cap")));
        let (who, _) = ask_chat(&router, Purpose::Chat, None, None).await.unwrap();
        assert_eq!(who, "relay:gemini-web:Neon");
        assert_eq!(bodies(&server).await.len(), 2);
        // The others are offered as they are; Gemini web says who paces it.
        let neon = router.chat_model("relay:gemini-web:Neon").await;
        assert!(neon.available && neon.cap.is_none() && neon.hint.is_some());
        assert_eq!(neon.thinking.len(), 3);
        let lost = router.chat_model("groq:nobody").await;
        assert!(!lost.available);
        // The list holds the configured models, then the routed ones, once each.
        let ids: Vec<String> = router
            .chat_models(&["relay:claude:opus".to_owned(), "glm".to_owned()])
            .await
            .into_iter()
            .map(|row| row.id)
            .collect();
        assert_eq!(ids[..2], ["relay:claude:opus", "glm"]);
        assert!(ids.contains(&"relay:gemini-web:Neon".to_owned()));
        assert_eq!(ids.iter().filter(|id| *id == "glm").count(), 1);
    }

    #[tokio::test]
    async fn a_step_with_no_cap_is_unlimited_and_a_set_cap_is_kept() {
        let server = two_targets(200).await;
        let glm = local(false);
        // No cap configured: every call goes to Sonnet.
        let store = Store::open_in_memory().unwrap();
        let open = chat_router(
            &store,
            &glm,
            &server,
            &CHAT_STEPS,
            Keys::default(),
            Vec::new(),
        );
        for _ in 0..5 {
            assert_eq!(
                ask(&open, Purpose::Chat, "hi").await.unwrap(),
                "from claude:sonnet"
            );
        }
        // One call an hour, for every kind of work: the second moves on.
        let store = Store::open_in_memory().unwrap();
        let caps = sonnet_cap(None, Some(1), Vec::new());
        let hourly = chat_router(&store, &glm, &server, &CHAT_STEPS, Keys::default(), caps);
        assert_eq!(
            ask(&hourly, Purpose::Chat, "hi").await.unwrap(),
            "from claude:sonnet"
        );
        assert_eq!(
            ask(&hourly, Purpose::Chat, "hi").await.unwrap(),
            "from gemini-web:Neon"
        );
        // A cap parses from the file, and a cap of 0 keeps the step out from the first call.
        let caps: Vec<Cap> = serde_json::from_value(json!([
            { "step": "relay:claude:sonnet", "per_day": 0, "tasks": ["chat"] }
        ]))
        .unwrap();
        let store = Store::open_in_memory().unwrap();
        let shut = chat_router(&store, &glm, &server, &CHAT_STEPS, Keys::default(), caps);
        assert_eq!(
            ask(&shut, Purpose::Chat, "hi").await.unwrap(),
            "from gemini-web:Neon"
        );
    }

    #[tokio::test]
    async fn a_capped_relay_step_moves_on() {
        // Gemini web's hourly cap answers 429; Relay busy answers 503. Either way the next step
        // answers and the reply does not fail.
        for status in [429, 503] {
            let server = two_targets(status).await;
            let store = Store::open_in_memory().unwrap();
            let glm = local(true);
            let router = reply_router(&store, &glm, &server, 0);
            assert_eq!(
                ask(&router, Purpose::Reply, "hi").await.unwrap(),
                "local",
                "{status}"
            );
        }
    }

    #[tokio::test]
    async fn relay_not_running_fails_fast_and_the_next_provider_answers() {
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        // Nothing listens on port 9.
        let router = relay_router(&store, &glm, "http://127.0.0.1:9/v1", "relay:fast");
        let started = Instant::now();
        assert_eq!(ask(&router, Purpose::Reply, "hi").await.unwrap(), "local");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    async fn a_post_goes_to_the_cloud_only_by_exception_and_a_never_mention_term_keeps_it_home() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{ "message": { "content": "from relay" }, "finish_reason": "stop" }],
                "provider": "gemini:gemini-3.5-flash"
            })))
            .mount(&server)
            .await;
        let mut config = ProvidersConfig::default();
        config.relay.base_url = format!("{}/v1", server.uri());
        config.privacy.posts_to_cloud = true;
        let post_routes = RoutingConfig::from_steps(Purpose::Post, &["relay:smart", "glm"])
            .resolve_with(config.privacy)
            .unwrap();
        let store = Store::open_in_memory().unwrap();
        store.add_never_term("Acme Corp", "").await.unwrap();
        let glm = local(true);
        let router = Arc::new(Router::new(Setup {
            http: reqwest::Client::new(),
            store: store.clone(),
            local: glm.clone(),
            local_name: "glm-test".into(),
            config: &config,
            routes: post_routes,
            keys: Keys::default(),
        }));
        let secret = guard::private("PROFILE-SECRET");
        let prompt = format!("Write a post. {secret}");
        assert_eq!(
            ask(&router, Purpose::Post, &prompt).await.unwrap(),
            "from relay"
        );
        let sent = String::from_utf8_lossy(&server.received_requests().await.unwrap()[0].body)
            .into_owned();
        assert!(sent.contains("Write a post.") && !sent.contains("PROFILE-SECRET"));
        // A never-mention term keeps the request on the local model.
        assert_eq!(
            ask(&router, Purpose::Post, "Acme Corp shipped it")
                .await
                .unwrap(),
            "local"
        );
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn relay_never_sees_a_never_mention_term() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        store.add_never_term("Acme Corp", "").await.unwrap();
        let glm = local(true);
        let router = relay_router(&store, &glm, &format!("{}/v1", server.uri()), "relay:fast");
        assert_eq!(
            ask(&router, Purpose::Reply, "Acme Corp shipped it")
                .await
                .unwrap(),
            "local"
        );
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    const FLASH: &str = "/gemini/models/gemini-3.5-flash:generateContent";

    fn gemini_keys(count: usize) -> Keys {
        Keys {
            gemini: (1..=count)
                .map(|n| key(&format!("GEMINI_KEY_{n}"), &format!("v{n}")))
                .collect(),
            ..Keys::default()
        }
    }

    /// The key values the mock saw on Gemini calls, in order.
    async fn keys_seen(server: &MockServer) -> Vec<String> {
        let requests = server.received_requests().await.unwrap();
        requests
            .iter()
            .filter(|request| request.url.path().starts_with("/gemini"))
            .map(|request| {
                request.headers["x-goog-api-key"]
                    .to_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    }

    fn gemini_only(
        store: &Store,
        config: &ProvidersConfig,
        keys: Keys,
        tail: &[&str],
    ) -> (Arc<Router>, Arc<Local>) {
        let glm = local(false);
        let reply: Vec<&str> = ["gemini:gemini-3.5-flash"]
            .into_iter()
            .chain(tail.iter().copied())
            .collect();
        (
            router_with(store, &glm, config, keys, routes_for(&reply)),
            glm,
        )
    }

    #[tokio::test]
    async fn keys_take_turns_least_recently_used_first_and_the_ledger_names_them() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(FLASH))
            .respond_with(gemini_answer("ok"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let (router, _) = gemini_only(&store, &config(&server), gemini_keys(3), &[]);
        for _ in 0..4 {
            ask(&router, Purpose::Reply, "a post").await.unwrap();
        }
        assert_eq!(keys_seen(&server).await, ["v1", "v2", "v3", "v1"]);
        let usage = router.usage().await.unwrap();
        let counts: Vec<_> = usage
            .keys
            .iter()
            .map(|key| (key.key.as_str(), key.requests))
            .collect();
        assert_eq!(
            counts,
            [
                ("GEMINI_KEY_1", 2),
                ("GEMINI_KEY_2", 1),
                ("GEMINI_KEY_3", 1)
            ]
        );
        // Names only: no value is anywhere in what the API shows.
        let shown = serde_json::to_string(&usage).unwrap();
        assert!(
            ["\"v1\"", "\"v2\"", "\"v3\""]
                .iter()
                .all(|value| !shown.contains(value))
        );
    }

    #[tokio::test]
    async fn a_429_cools_that_key_for_that_model_and_the_next_key_answers() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(FLASH))
            .and(wiremock::matchers::header("x-goog-api-key", "v1"))
            .respond_with(ResponseTemplate::new(429).set_body_string("slow down"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path(FLASH))
            .respond_with(gemini_answer("from v2"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let (router, glm) = gemini_only(&store, &config(&server), gemini_keys(2), &[]);
        assert_eq!(ask(&router, Purpose::Reply, "a").await.unwrap(), "from v2");
        assert_eq!(ask(&router, Purpose::Reply, "b").await.unwrap(), "from v2");
        // The first key was tried once, then left alone; the local model was never needed.
        assert_eq!(keys_seen(&server).await, ["v1", "v2", "v2"]);
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
        let usage = router.usage().await.unwrap();
        let cooling = &usage.keys[0].cooling;
        assert_eq!(cooling[0].model, "gemini-3.5-flash");
        let wait = cooling[0].until - Utc::now();
        assert!(wait > TimeDelta::seconds(50) && wait <= TimeDelta::seconds(60));
        assert!(usage.keys[1].cooling.is_empty());
    }

    #[tokio::test]
    async fn a_402_cools_the_key_for_the_providers_day_and_a_401_for_the_session() {
        let server = MockServer::start().await;
        for (value, status) in [("v1", 402), ("v2", 401)] {
            Mock::given(method("POST"))
                .and(path(FLASH))
                .and(wiremock::matchers::header("x-goog-api-key", value))
                .respond_with(ResponseTemplate::new(status).set_body_string("no"))
                .mount(&server)
                .await;
        }
        Mock::given(method("POST"))
            .and(path(FLASH))
            .respond_with(gemini_answer("from v3"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let (router, _) = gemini_only(&store, &config(&server), gemini_keys(3), &[]);
        assert_eq!(ask(&router, Purpose::Reply, "a").await.unwrap(), "from v3");
        assert_eq!(ask(&router, Purpose::Reply, "b").await.unwrap(), "from v3");
        assert_eq!(keys_seen(&server).await, ["v1", "v2", "v3", "v3"]);
        let usage = router.usage().await.unwrap();
        let reset = day::next_reset(Utc::now());
        assert_eq!(usage.keys[0].cooling[0].until, reset);
        assert!(usage.keys[0].refused.is_none());
        assert!(usage.keys[1].cooling.is_empty());
        assert!(usage.keys[1].refused.as_deref().unwrap().contains("401"));
    }

    #[tokio::test]
    async fn when_every_key_is_refused_the_next_route_step_answers() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(FLASH))
            .respond_with(ResponseTemplate::new(429).set_body_string("slow down"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("from groq"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let mut keys = gemini_keys(2);
        keys.groq = vec![key("GROQ_API_KEY", "q")];
        let glm = local(false);
        let steps = routes_for(&["gemini:gemini-3.5-flash", "groq:openai/gpt-oss-120b"]);
        let router = router_with(&store, &glm, &config(&server), keys, steps);
        assert_eq!(
            ask(&router, Purpose::Reply, "a").await.unwrap(),
            "from groq"
        );
        assert_eq!(keys_seen(&server).await, ["v1", "v2"]);
    }

    #[tokio::test]
    async fn a_step_shows_each_key_and_provider_passed_over_and_who_answered() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(FLASH))
            .respond_with(ResponseTemplate::new(429).set_body_string("slow down"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("from groq"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let mut keys = gemini_keys(2);
        keys.groq = vec![key("GROQ_API_KEY", "q")];
        let glm = local(false);
        let steps = routes_for(&["gemini:gemini-3.5-flash", "groq:openai/gpt-oss-120b"]);
        let router = router_with(&store, &glm, &config(&server), keys, steps);
        trace::scope(&store, "reply:1".into(), async {
            let step = trace::begin(trace::Kind::Writer).await;
            ask(&router, Purpose::Reply, "a").await.unwrap();
            step.end(trace::State::Ok, "wrote", None, vec![]).await;
            // The next pass finds both keys cooling and says so.
            let step = trace::begin(trace::Kind::Writer).await;
            ask(&router, Purpose::Reply, "b").await.unwrap();
            step.end(trace::State::Ok, "wrote", None, vec![]).await;
        })
        .await;
        let recorded = store.steps_of(vec!["reply:1".into()]).await.unwrap();
        assert_eq!(
            recorded[0].fallbacks,
            [
                "Gemini · gemini-3.5-flash (key 1) rate limited, left alone for 60 s",
                "Gemini · gemini-3.5-flash (key 2) rate limited, left alone for 60 s",
            ]
        );
        assert_eq!(
            recorded[1].fallbacks,
            ["Gemini · gemini-3.5-flash: no key is ready"]
        );
        // Every attempt is stamped with its step; the one that answered says so.
        let outcomes: Vec<(&str, &str, &str)> = recorded[0]
            .calls
            .iter()
            .map(|call| {
                (
                    call.provider.as_str(),
                    call.key_env.as_str(),
                    call.outcome.as_str(),
                )
            })
            .collect();
        assert_eq!(
            outcomes,
            [
                ("gemini", "GEMINI_KEY_1", "rate_limited"),
                ("gemini", "GEMINI_KEY_2", "rate_limited"),
                ("groq", "GROQ_API_KEY", "ok"),
            ]
        );
        assert_eq!(router.key_number("gemini", "GEMINI_KEY_2"), Some(2));
        assert_eq!(router.key_number("groq", "GROQ_API_KEY"), None);
    }

    #[tokio::test]
    async fn the_limits_apply_to_each_key_so_two_keys_give_twice_the_quota() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(FLASH))
            .respond_with(gemini_answer("gemini"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("groq"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let mut config = config(&server);
        let one_a_minute = Limit {
            rpm: 1,
            tpm: 0,
            rpd: 0,
        };
        config
            .gemini
            .limits
            .insert("gemini-3.5-flash".into(), one_a_minute);
        let mut keys = gemini_keys(2);
        keys.groq = vec![key("GROQ_API_KEY", "q")];
        let glm = local(false);
        let steps = routes_for(&["gemini:gemini-3.5-flash", "groq:openai/gpt-oss-120b"]);
        let router = router_with(&store, &glm, &config, keys, steps);
        for expected in ["gemini", "gemini", "groq"] {
            assert_eq!(ask(&router, Purpose::Reply, "x").await.unwrap(), expected);
        }
        assert_eq!(keys_seen(&server).await, ["v1", "v2"]);
    }

    fn openrouter_answer(content: &Value) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({
            "choices": [{ "message": { "content": content }, "finish_reason": "stop" }],
            "usage": { "prompt_tokens": 6, "completion_tokens": 2 }
        }))
    }

    fn openrouter_router(store: &Store, server: &MockServer, glm: &Arc<Local>) -> Arc<Router> {
        let keys = Keys {
            openrouter: vec![key("OPENROUTER_API_KEY", "or")],
            ..Keys::default()
        };
        let free = "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free";
        router_with(
            store,
            glm,
            &config(server),
            keys,
            routes_for(&[free, "glm"]),
        )
    }

    #[tokio::test]
    async fn an_openrouter_answer_with_no_content_falls_through_to_the_next_step() {
        let server = MockServer::start().await;
        for empty in [
            Value::Null,
            json!(""),
            json!("<think>all my budget</think>"),
        ] {
            server.reset().await;
            Mock::given(method("POST"))
                .and(path("/openrouter/chat/completions"))
                .and(wiremock::matchers::header("authorization", "Bearer or"))
                .respond_with(openrouter_answer(&empty))
                .mount(&server)
                .await;
            let store = Store::open_in_memory().unwrap();
            let glm = local(true);
            let router = openrouter_router(&store, &server, &glm);
            assert_eq!(ask(&router, Purpose::Reply, "hi").await.unwrap(), "local");
            assert_eq!(
                server.received_requests().await.unwrap().len(),
                1,
                "{empty}"
            );
        }
    }

    #[tokio::test]
    async fn an_openrouter_answer_loses_its_leading_think_block() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/openrouter/chat/completions"))
            .and(wiremock::matchers::body_partial_json(
                json!({ "model": "nvidia/nemotron-3-ultra-550b-a55b:free" }),
            ))
            .respond_with(openrouter_answer(&json!(
                "<think>hmm</think>\n\nthe answer"
            )))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = openrouter_router(&store, &server, &glm);
        assert_eq!(
            ask(&router, Purpose::Reply, "hi").await.unwrap(),
            "the answer"
        );
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_model_with_no_key_ready_hands_over_on_auto_and_says_when_if_picked() {
        let server = two_targets(200).await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("from groq"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let keys = Keys {
            groq: vec![key("GROQ_API_KEY", "q")],
            ..Keys::default()
        };
        let steps = ["groq:openai/gpt-oss-120b", "relay:claude:sonnet"];
        let router = chat_router(&store, &glm, &server, &steps, keys, Vec::new());
        let (who, _) = ask_chat(&router, Purpose::Chat, None, None).await.unwrap();
        assert_eq!(who, "groq:openai/gpt-oss-120b");
        // The cloud output budget (8,192) is kept inside Groq's 6,000-token minute.
        let requests = server.received_requests().await.unwrap();
        let sent: Value = serde_json::from_slice(&requests.last().unwrap().body).unwrap();
        let asked = sent["max_tokens"].as_u64().unwrap();
        assert!((1_024..=6_000).contains(&asked), "{asked}");
        // With most of the minute spent, the next step is asked for less rather than skipped.
        let id = store
            .record_call(crate::store::NewCall {
                provider: "groq",
                model: "openai/gpt-oss-120b".into(),
                task: "chat",
                key: "GROQ_API_KEY".into(),
                outcome: Outcome::Ok,
                latency_ms: 1,
                step: None,
            })
            .await
            .unwrap();
        store.add_call_tokens(id, 3_000, 1_000).await.unwrap();
        let (who, _) = ask_chat(&router, Purpose::Chat, None, None).await.unwrap();
        assert_eq!(who, "groq:openai/gpt-oss-120b");
        let requests = server.received_requests().await.unwrap();
        let sent: Value = serde_json::from_slice(&requests.last().unwrap().body).unwrap();
        assert!(sent["max_tokens"].as_u64().unwrap() <= 2_000);

        // Its one key rests after that step: Auto hands the next one to Claude.
        let until = Utc::now() + TimeDelta::seconds(40);
        router
            .book()
            .hold("GROQ_API_KEY", "openai/gpt-oss-120b", Hold::Until(until));
        let (who, _) = ask_chat(&router, Purpose::Chat, None, None).await.unwrap();
        assert_eq!(who, "relay:claude:sonnet");
        // Picked, it says when to try again instead of the router's words.
        let pinned = ask_chat(&router, Purpose::Chat, Some(steps[0]), None).await;
        let Err(ModelError::Cooling { step, seconds }) = pinned else {
            panic!("expected a cooling error, got {pinned:?}");
        };
        let seconds = seconds.unwrap();
        assert!((39..=40).contains(&seconds), "{seconds}");
        assert_eq!(
            ModelError::Cooling {
                step,
                seconds: Some(seconds)
            }
            .to_string(),
            format!(
                "groq:openai/gpt-oss-120b's keys are cooling down; try again in {seconds} s or pick another model"
            )
        );
    }

    #[test]
    fn room_comes_back_when_the_minutes_oldest_call_ages_out() {
        let now = Utc::now();
        let limit = Limit {
            rpm: 0,
            tpm: 6_000,
            rpd: 0,
        };
        let busy = Window {
            tokens_minute: 4_000,
            oldest_in_minute: Some(now - TimeDelta::seconds(20)),
            ..Window::default()
        };
        assert_eq!(room_in(limit, busy, 1_000, now), None);
        assert_eq!(
            room_in(limit, busy, 3_000, now),
            Some(TimeDelta::seconds(40))
        );
    }

    #[test]
    fn room_depends_on_the_minute_the_day_the_tokens_and_a_recent_429() {
        let now = Utc::now();
        let limit = Limit {
            rpm: 2,
            tpm: 1_000,
            rpd: 10,
        };
        let empty = Window::default();
        assert!(has_room(limit, empty, 500, now));
        let busy = Window {
            requests_minute: 2,
            ..empty
        };
        assert!(!has_room(limit, busy, 1, now));
        let spent = Window {
            requests_day: 10,
            ..empty
        };
        assert!(!has_room(limit, spent, 1, now));
        let talkative = Window {
            tokens_minute: 800,
            ..empty
        };
        assert!(!has_room(limit, talkative, 300, now));
        let just_limited = Window {
            last_rate_limit: Some(now - TimeDelta::seconds(10)),
            ..empty
        };
        assert!(!has_room(limit, just_limited, 1, now));
        let long_ago = Window {
            last_rate_limit: Some(now - TimeDelta::minutes(5)),
            ..empty
        };
        assert!(has_room(limit, long_ago, 1, now));
        let heavy_day = Window {
            requests_day: 9_999,
            ..empty
        };
        assert!(has_room(Limit::default(), heavy_day, 1, now));
    }

    // The route table swapped at run time, and the local-model switch.

    fn table_with(reply: &[&str]) -> HashMap<Purpose, Vec<HopSpec>> {
        routes_for(reply)
    }

    async fn ask_pinned(router: &Router, task: Purpose, step: &str) -> Result<String, ModelError> {
        let messages = [Message::User {
            content: "hi".to_owned(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::User,
            label: "test",
            task,
            pin: Some(step.parse().unwrap()),
            thinking: None,
        };
        let events: Vec<_> = router.chat(request).await?.try_collect().await?;
        Ok(events
            .into_iter()
            .filter_map(|event| match event {
                ChatEvent::TextDelta(text) => Some(text),
                _ => None,
            })
            .collect())
    }

    async fn calls_to(server: &MockServer, prefix: &str) -> usize {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|request| request.url.path().starts_with(prefix))
            .count()
    }

    #[tokio::test]
    async fn a_call_in_flight_finishes_on_the_route_it_started_with() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(ResponseTemplate::new(503).set_delay(Duration::from_millis(400)))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(gemini_answer("from the old route"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let config = config(&server);
        let router = router(&store, &glm, &config, true);
        router.swap_routes(
            1,
            &table_with(&["groq:openai/gpt-oss-120b", "gemini:gemini-3.5-flash"]),
            false,
        );
        let asking = Arc::clone(&router);
        let call = tokio::spawn(async move { ask(&asking, Purpose::Reply, "a post").await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        router.swap_routes(2, &table_with(&["groq:openai/gpt-oss-120b", "glm"]), false);
        assert_eq!(call.await.unwrap().unwrap(), "from the old route");
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
        assert_eq!(router.table().revision, 2);
    }

    #[tokio::test]
    async fn the_next_call_after_a_swap_uses_the_new_route() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(gemini_answer("from gemini"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        assert_eq!(
            ask(&router, Purpose::Reply, "a post").await.unwrap(),
            "local"
        );
        router.swap_routes(1, &table_with(&["gemini:gemini-3.5-flash", "glm"]), false);
        assert_eq!(
            ask(&router, Purpose::Reply, "a post").await.unwrap(),
            "from gemini"
        );
        assert_eq!(glm.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_cooling_key_is_still_cooling_after_a_swap() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(ResponseTemplate::new(429).set_body_string("quota"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("from groq"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(false);
        let router = router(&store, &glm, &config(&server), true);
        router.swap_routes(
            1,
            &table_with(&["gemini:gemini-3.5-flash", "groq:openai/gpt-oss-120b"]),
            false,
        );
        assert_eq!(
            ask(&router, Purpose::Reply, "a").await.unwrap(),
            "from groq"
        );
        assert_eq!(calls_to(&server, "/gemini").await, 1);
        router.swap_routes(
            2,
            &table_with(&["gemini:gemini-3.5-flash", "groq:openai/gpt-oss-120b", "glm"]),
            false,
        );
        assert_eq!(
            ask(&router, Purpose::Reply, "b").await.unwrap(),
            "from groq"
        );
        assert_eq!(
            calls_to(&server, "/gemini").await,
            1,
            "the rest carried over the swap"
        );
        let status = router
            .step_status(
                Purpose::Reply,
                &"gemini:gemini-3.5-flash".parse().unwrap(),
                false,
            )
            .await;
        assert!(
            matches!(status.state, StepState::Cooling { .. }),
            "{:?}",
            status.state
        );
    }

    #[tokio::test]
    async fn with_local_off_the_local_model_is_never_called() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(ResponseTemplate::new(503))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        router.swap_routes(1, &table_with(&["gemini:gemini-3.5-flash", "glm"]), true);
        assert!(ask(&router, Purpose::Reply, "a post").await.is_err());
        // A route the switch emptied names the switch, and the stored route still lists glm.
        assert!(ask(&router, Purpose::Learn, "notes").await.is_err());
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
        assert_eq!(router.table().listed(Purpose::Reply).len(), 2);
        let status = router.route_status(Purpose::Reply, true).await;
        assert_eq!(status[1].state, StepState::Off);
    }

    #[tokio::test]
    async fn with_local_off_a_private_job_fails_and_no_cloud_request_is_made() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        router.swap_routes(1, &routes_for(&LOCAL_FIRST), true);
        let error = ask(&router, Purpose::Post, "my draft").await.unwrap_err();
        assert!(
            error.to_string().contains("may not leave this machine"),
            "{error}"
        );
        assert!(ask(&router, Purpose::PrivateChat, "hello").await.is_err());
        assert!(server.received_requests().await.unwrap().is_empty());
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn with_local_off_a_chat_pinned_to_glm_is_refused() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        router.swap_routes(1, &routes_for(&LOCAL_FIRST), true);
        let error = ask_pinned(&router, Purpose::Chat, "glm").await.unwrap_err();
        assert!(error.to_string().contains(LOCAL_OFF), "{error}");
        let only = router.pinned("glm").unwrap();
        let messages = [Message::User {
            content: "hi".to_owned(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 10,
            json: false,
            schema: None,
            lane: Lane::User,
            label: "test",
            task: Purpose::Chat,
            pin: None,
            thinking: None,
        };
        assert!(only.chat(request).await.is_err());
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
        let row = router.chat_model("glm").await;
        assert!(!row.available);
    }

    #[tokio::test]
    async fn turning_local_back_on_restores_the_route() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        let table = routes_for(&LOCAL_FIRST);
        router.swap_routes(1, &table, true);
        assert!(ask(&router, Purpose::Post, "draft").await.is_err());
        router.swap_routes(2, &table, false);
        assert_eq!(ask(&router, Purpose::Post, "draft").await.unwrap(), "local");
        assert_eq!(
            ask(&router, Purpose::Reply, "a post").await.unwrap(),
            "local"
        );
    }

    #[tokio::test]
    async fn a_model_off_every_route_is_still_pinnable() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(
                "/gemini/models/gemini-flash-lite-latest:generateContent",
            ))
            .respond_with(gemini_answer("lite"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        let lite = "gemini:gemini-flash-lite-latest";
        assert!(router.pinned(lite).is_none(), "not registered yet");
        router.register(&steps(&[lite]));
        assert!(router.registry_steps().contains(&lite.to_owned()));
        router.swap_routes(1, &table_with(&[lite, "glm"]), false);
        router.swap_routes(2, &table_with(&["glm"]), false);
        assert!(router.pinned(lite).is_some());
        assert_eq!(
            ask_pinned(&router, Purpose::Chat, lite).await.unwrap(),
            "lite"
        );
        assert!(
            router
                .chat_models(&[])
                .await
                .iter()
                .any(|row| row.id == lite)
        );
    }

    #[tokio::test]
    async fn a_skipped_step_is_counted_with_its_reason() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        // No keys: the Groq step is passed over on every call.
        let router = router(&store, &glm, &config(&server), false);
        router.swap_routes(1, &table_with(&["groq:openai/gpt-oss-120b", "glm"]), false);
        for _ in 0..2 {
            ask(&router, Purpose::Reply, "a post").await.unwrap();
        }
        let status = router.route_status(Purpose::Reply, true).await;
        let skipped = status[0].skipped.clone().unwrap();
        assert_eq!(skipped.count, 2);
        assert!(
            skipped.last_reason.contains("no API key"),
            "{}",
            skipped.last_reason
        );
        assert_eq!(status[0].state, StepState::NoKey);
        assert_eq!(status[1].state, StepState::Ready);
        assert!(status[1].last_ok.is_some());
        assert_eq!(status[1].calls_24h, 2);
    }

    #[tokio::test]
    async fn the_checker_still_avoids_the_writer_after_a_swap() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/groq/chat/completions"))
            .respond_with(groq_answer("from groq"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = router(&store, &glm, &config(&server), true);
        let mut table = routes_for(&LOCAL_FIRST);
        table.insert(
            Purpose::Check,
            steps(&["gemini:gemini-3.5-flash", "groq:openai/gpt-oss-120b"]),
        );
        router.swap_routes(1, &table, false);
        let messages = [Message::User {
            content: "check this".to_owned(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::User,
            label: "test",
            task: Purpose::Check,
            pin: None,
            thinking: None,
        };
        let events: Vec<_> = router
            .chat_avoiding(request, "gemini:gemini-3.5-flash")
            .await
            .unwrap()
            .try_collect()
            .await
            .unwrap();
        assert!(matches!(&events[0], ChatEvent::TextDelta(text) if text == "from groq"));
        assert_eq!(calls_to(&server, "/gemini").await, 0);
    }

    /// A router whose second reader is Opus through Relay, then Flash, as the owner's is. Relay
    /// answers Opus with `opus` (a status and a body); Flash answers "from flash".
    async fn judge_router(server: &MockServer, store: &Store, opus: ResponseTemplate) -> Arc<Router> {
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .and(wiremock::matchers::body_partial_json(
                json!({ "model": "claude:opus" }),
            ))
            .respond_with(opus)
            .mount(server)
            .await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.5-flash:generateContent"))
            .respond_with(gemini_answer("from flash"))
            .mount(server)
            .await;
        let mut config = config(server);
        config.relay.base_url = format!("{}/v1", server.uri());
        let mut table = routes_for(&LOCAL_FIRST);
        table.insert(
            Purpose::Check,
            steps(&["relay:claude:opus", "gemini:gemini-3.5-flash"]),
        );
        let keys = Keys {
            gemini: vec![key("GEMINI_API_KEY", "g")],
            groq: vec![],
            openrouter: vec![],
        };
        router_with(store, &local(true), &config, keys, table)
    }

    /// A judge's request for what `writer` wrote: the text that came back, or the error.
    async fn judged_by(router: &Router, writer: &str) -> Result<String, ModelError> {
        let messages = [Message::User {
            content: "judge this".to_owned(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::Background,
            label: "test",
            task: Purpose::Check,
            pin: None,
            thinking: None,
        };
        let events: Vec<ChatEvent> = router
            .chat_judging(request, writer)
            .await?
            .try_collect()
            .await?;
        Ok(events
            .into_iter()
            .filter_map(|event| match event {
                ChatEvent::TextDelta(text) => Some(text),
                _ => None,
            })
            .collect())
    }

    #[tokio::test]
    async fn with_sonnet_writing_the_judge_is_opus() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let opus = ResponseTemplate::new(200).set_body_json(json!({
            "choices": [{ "message": { "content": "from opus" }, "finish_reason": "stop" }],
            "provider": "claude:opus"
        }));
        let router = judge_router(&server, &store, opus).await;
        assert_eq!(
            judged_by(&router, "relay:claude:sonnet").await.unwrap(),
            "from opus"
        );
        assert_eq!(calls_to(&server, "/gemini").await, 0);
    }

    #[tokio::test]
    async fn a_judge_never_collapses_to_a_weaker_model_when_opus_is_rate_limited() {
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        // Relay's own answer when the Claude plan is rate-limited.
        let limited = ResponseTemplate::new(429).set_body_json(json!({
            "error": { "code": "rate_limited", "action": "wait",
                       "message": "the Claude plan is rate-limited: 5-hour limit reached" }
        }));
        let router = judge_router(&server, &store, limited).await;
        // Sonnet wrote: Opus cannot answer, and Flash is weaker than Sonnet, so nobody judges.
        let error = judged_by(&router, "relay:claude:sonnet").await.unwrap_err();
        let ModelError::Unavailable(why) = &error else {
            panic!("{error:?}");
        };
        assert!(why.starts_with(NO_JUDGE), "{why}");
        assert!(why.contains("relay:claude:sonnet"), "{why}");
        assert!(why.contains("relay:claude:opus rate limited"), "{why}");
        assert!(
            why.contains("gemini:gemini-3.5-flash is too weak to judge it"),
            "{why}"
        );
        assert_eq!(calls_to(&server, "/gemini").await, 0, "Flash was never asked");
        // The route page shows why Flash was passed over.
        let status = router.route_status(Purpose::Check, true).await;
        let flash = status
            .iter()
            .find(|step| step.step == "gemini:gemini-3.5-flash")
            .unwrap();
        assert!(
            flash
                .skipped
                .as_ref()
                .is_some_and(|skipped| skipped.last_reason.contains("too weak to judge")),
            "{:?}",
            flash.skipped
        );
        // Neon wrote: Flash is as strong as the writer, so the route goes on to it.
        assert_eq!(
            judged_by(&router, "comma:gemini-web:Neon").await.unwrap(),
            "from flash"
        );
        // A second reader that judges nothing (the worth step) still falls through to Flash.
        assert_eq!(ask(&router, Purpose::Check, "worth it?").await.unwrap(), "from flash");
    }

    #[tokio::test]
    async fn a_light_model_never_judges_even_a_light_writer() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gemini/models/gemini-3.1-flash-lite:generateContent"))
            .respond_with(gemini_answer("from lite"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let mut table = routes_for(&LOCAL_FIRST);
        table.insert(
            Purpose::Check,
            steps(&["gemini:gemini-3.1-flash-lite", "glm"]),
        );
        let keys = Keys {
            gemini: vec![key("GEMINI_API_KEY", "g")],
            groq: vec![],
            openrouter: vec![],
        };
        let glm = local(true);
        let router = router_with(&store, &glm, &config(&server), keys, table);
        let error = judged_by(&router, "gemini:gemini-3.5-flash-lite").await.unwrap_err();
        assert!(matches!(&error, ModelError::Unavailable(why) if why.starts_with(NO_JUDGE)), "{error:?}");
        assert_eq!(calls_to(&server, "/gemini").await, 0);
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
    }

    /// The bridge's SSE answer to `/v1/gemini/chat`: progress, two deltas, then `done`.
    fn bridge_sse(text: &str) -> String {
        let (head, tail) = text.split_at(text.len() / 2);
        let event = |name: &str, data: Value| format!("event: {name}\ndata: {data}\n\n");
        [
            ": ping\n\n".to_owned(),
            event("progress", json!({ "stage": "typing", "at": "now" })),
            event("delta", json!({ "seq": 1, "text": head })),
            event("delta", json!({ "seq": 2, "text": tail })),
            event("done", json!({ "text": text, "model": "Neon", "model_after": "Neon", "thinking_set": true, "timings": { "total": 900 } })),
        ]
        .concat()
    }

    /// A router whose chat route is `steps`, with the bridge and Relay both on `server`.
    fn neon_router(
        store: &Store,
        glm: &Arc<Local>,
        server: &MockServer,
        steps: &[&str],
        via: NeonVia,
    ) -> Arc<Router> {
        let mut config = config(server);
        config.relay.base_url = format!("{}/v1", server.uri());
        config.neon.bridge = format!("{}/v1", server.uri());
        config.neon.via = via;
        // At high Gemini web answers without tools; these tests read the tool protocol.
        config.relay.gemini_thinking = "low".into();
        let routes = RoutingConfig::from_steps(Purpose::Chat, steps)
            .resolve_with(config.privacy)
            .unwrap();
        router_with(store, glm, &config, Keys::default(), routes)
    }

    #[test]
    fn both_gemini_web_steps_are_gemini_web() {
        let direct: HopSpec = "comma:gemini-web:Neon".parse().unwrap();
        assert_eq!(
            (direct.provider, direct.model.as_str()),
            (Provider::Comma, "gemini-web:Neon")
        );
        assert_eq!(
            "comma:gemini-web".parse::<HopSpec>().unwrap().provider,
            Provider::Comma
        );
        assert!(
            "comma:claude:sonnet".parse::<HopSpec>().is_err(),
            "Comma reaches Gemini web and AI Studio only"
        );
        let store = Store::open_in_memory().unwrap();
        let factory = HopFactory {
            http: reqwest::Client::new(),
            local: local(true),
            local_name: "glm".into(),
            config: ProvidersConfig::default(),
            keys: Keys::default(),
        };
        drop(store);
        for step in ["comma:gemini-web:Neon", "relay:gemini-web:Neon"] {
            let hop = factory.build(&step.parse().unwrap());
            assert!(is_gemini_web(&hop), "{step}");
        }
        let hop = factory.build(&direct);
        assert!(hop.comma.is_some() && hop.relay.is_none());
        assert_eq!(hop.timeout, Some(Duration::from_secs(330)));
        assert!(!is_gemini_web(
            &factory.build(&"relay:claude:sonnet".parse().unwrap())
        ));
    }

    #[tokio::test]
    async fn a_pinned_aistudio_chat_goes_to_its_route_with_tools_at_every_level() {
        let server = MockServer::start().await;
        let done = json!({ "text": "from AI Studio", "model": "gemini-4-neon" });
        Mock::given(method("POST"))
            .and(path("/v1/aistudio/chat"))
            .and(wiremock::matchers::header("x-asterick", "1"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(format!("event: done\ndata: {done}\n\n"), "text/event-stream"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        // On no route, and `[neon] via = "relay"`: AI Studio still goes straight to the bridge.
        let mut config = config(&server);
        config.neon.bridge = format!("{}/v1", server.uri());
        config.neon.via = NeonVia::Relay;
        config.aistudio.timeout_seconds = 200;
        let local_only = RoutingConfig::from_steps(Purpose::Chat, &["glm"])
            .resolve_with(config.privacy)
            .unwrap();
        let router = router_with(&store, &glm, &config, Keys::default(), local_only);
        let specs = [ToolSpec {
            name: "web_search",
            description: "Search the web.",
            parameters: json!({ "type": "object", "properties": {} }),
        }];
        for thinking in [Thinking::Off, Thinking::Medium, Thinking::High] {
            let messages = [Message::User { content: "hi".into() }];
            let request = ChatRequest {
                messages: &messages,
                tools: &specs,
                max_tokens: 100,
                json: false,
                schema: None,
                lane: Lane::Interactive,
                label: "test",
                task: Purpose::Chat,
                pin: Some("comma:aistudio:gemini-4-neon".parse().unwrap()),
                thinking: Some(thinking),
            };
            let events: Vec<ChatEvent> = router.chat(request).await.unwrap().try_collect().await.unwrap();
            assert_eq!(
                events[0],
                ChatEvent::Served { model: "comma:aistudio:gemini-4-neon".into(), tools: true },
                "{thinking:?}"
            );
        }
        let sent = bodies(&server).await;
        let words: Vec<&Value> = sent.iter().map(|body| &body["thinking"]).collect();
        assert_eq!(words, [&json!("off"), &json!("medium"), &json!("high")]);
        assert!(sent.iter().all(|body| body["model"] == "gemini-4-neon" && body["deadline_ms"] == 190_000));
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
        let row = router.chat_model("comma:aistudio:gemini-4-neon").await;
        assert_eq!(row.group, "AI Studio (beta)");
        assert_eq!(row.label, "Gemini 4 Neon");
        assert_eq!(row.thinking, [Thinking::Off, Thinking::Low, Thinking::Medium, Thinking::High]);
        assert!(row.available, "{:?}", row.why_not);
        let spec: HopSpec = "comma:aistudio:gemini-4-neon".parse().unwrap();
        assert_eq!(router.step_status(Purpose::Chat, &spec, true).await.state, StepState::Paced);
    }

    #[tokio::test]
    async fn a_pinned_direct_neon_streams_its_text_and_names_the_step() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/gemini/chat"))
            .and(wiremock::matchers::header("x-asterick", "1"))
            .and(wiremock::matchers::body_partial_json(json!({ "client": "asterick", "model": "Neon", "priority": "user", "stream": true, "mode": "text", "deadline_ms": 320_000 })))
            .respond_with(ResponseTemplate::new(200).set_body_raw(bridge_sse("Hello from Neon"), "text/event-stream"))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = neon_router(
            &store,
            &glm,
            &server,
            &["comma:gemini-web:Neon", "glm"],
            NeonVia::Comma,
        );
        let messages = [Message::User {
            content: "hi".into(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::Interactive,
            label: "test",
            task: Purpose::Chat,
            pin: Some("comma:gemini-web:Neon".parse().unwrap()),
            thinking: Some(Thinking::Low),
        };
        let events: Vec<_> = router
            .chat(request)
            .await
            .unwrap()
            .try_collect()
            .await
            .unwrap();
        assert!(
            matches!(&events[0], ChatEvent::Served { model, .. } if model == "comma:gemini-web:Neon")
        );
        assert!(
            matches!(&events[1], ChatEvent::Progress { stage, .. } if stage == "typing"),
            "{events:?}"
        );
        let deltas: Vec<&str> = events
            .iter()
            .filter_map(|event| match event {
                ChatEvent::TextDelta(text) => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            deltas.len(),
            2,
            "streamed in two pieces, nothing added at the end"
        );
        assert_eq!(deltas.concat(), "Hello from Neon");
        assert!(
            events
                .iter()
                .any(|event| matches!(event, ChatEvent::Note { code, .. } if code == "timings"))
        );
        assert!(matches!(events.last(), Some(ChatEvent::Done { .. })));
        let sent = bodies(&server).await;
        assert_eq!(sent[0]["thinking"], "low");
        assert_eq!(sent[0]["messages"][0]["content"], "hi");
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn via_relay_sends_the_direct_step_through_relay() {
        let server = two_targets(200).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = neon_router(
            &store,
            &glm,
            &server,
            &["comma:gemini-web:Neon", "glm"],
            NeonVia::Relay,
        );
        let (who, text) = ask_chat(&router, Purpose::Chat, Some("comma:gemini-web:Neon"), None)
            .await
            .unwrap();
        assert_eq!(
            (who.as_str(), text.as_str()),
            ("comma:gemini-web:Neon", "from gemini-web:Neon")
        );
        let sent = bodies(&server).await;
        assert_eq!(
            sent[0]["model"], "gemini-web:Neon",
            "Relay was asked, the bridge was not"
        );
        assert_eq!(calls_to(&server, "/v1/gemini/chat").await, 0);
    }

    #[tokio::test]
    async fn after_the_direct_step_fails_the_relay_step_is_passed_over() {
        let server = two_targets(200).await;
        Mock::given(method("POST"))
            .and(path("/v1/gemini/chat"))
            .and(wiremock::matchers::header("x-asterick", "1"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(
                "event: progress\ndata: {\"stage\":\"queued\"}\n\nevent: error\ndata: {\"code\":\"hourly_cap\",\"message\":\"Hourly cap of 20 Gemini web requests reached.\"}\n\n",
                "text/event-stream",
            ))
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = neon_router(
            &store,
            &glm,
            &server,
            &[
                "comma:gemini-web:Neon",
                "relay:gemini-web:Neon",
                "relay:claude:sonnet",
                "glm",
            ],
            NeonVia::Comma,
        );
        // On a route the failure before any text comes back from the call, so the route goes on.
        let (who, text) = ask_chat(&router, Purpose::Chat, None, None).await.unwrap();
        assert_eq!(
            (who.as_str(), text.as_str()),
            ("relay:claude:sonnet", "from claude:sonnet")
        );
        let relay_neon = bodies(&server)
            .await
            .iter()
            .filter(|body| body["model"] == "gemini-web:Neon")
            .count();
        assert_eq!(
            relay_neon, 0,
            "Relay's Neon reaches the same Comma, so it was not asked"
        );
        // Pinned, the failure is the chat's own (or, right after a 429, the step's rest), never
        // another model's answer.
        let router = neon_router(
            &store,
            &glm,
            &server,
            &["comma:gemini-web:Neon", "glm"],
            NeonVia::Comma,
        );
        let pinned = ask_chat(&router, Purpose::Chat, Some("comma:gemini-web:Neon"), None).await;
        assert!(
            matches!(&pinned, Err(ModelError::Provider(typed)) if typed.code == "hourly_cap" && typed.status == 429)
                || matches!(&pinned, Err(ModelError::Cooling { .. })),
            "{pinned:?}"
        );
        assert_eq!(glm.calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_tool_prompt_on_direct_neon_hides_the_tool_block_while_it_streams() {
        let server = MockServer::start().await;
        let fence = "```tool\n{\"name\":\"web_search\",\"arguments\":{\"query\":\"rust\"}}\n```";
        Mock::given(method("POST"))
            .and(path("/v1/gemini/chat"))
            .and(wiremock::matchers::header("x-asterick", "1"))
            .respond_with(
                ResponseTemplate::new(200).set_body_raw(bridge_sse(fence), "text/event-stream"),
            )
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let router = neon_router(
            &store,
            &glm,
            &server,
            &["comma:gemini-web:Neon", "glm"],
            NeonVia::Comma,
        );
        let events = chat_with_a_tool(&router).await;
        assert!(
            events.iter().any(
                |event| matches!(event, ChatEvent::ToolCall(call) if call.name == "web_search")
            ),
            "{events:?}"
        );
        assert!(
            !events.iter().any(
                |event| matches!(event, ChatEvent::TextDelta(text) if text.contains("```tool"))
            ),
            "{events:?}"
        );
        assert!(
            !events
                .iter()
                .any(|event| matches!(event, ChatEvent::TextReplace(_)))
        );
    }

    /// A bridge on a raw socket that sends its deltas `gap` apart (and refuses a call without
    /// `x-asterick: 1`, as the live one does). Returns its address and when each event was sent.
    async fn paced_bridge(deltas: Vec<&'static str>, done: String, gap: Duration) -> (String, Arc<Mutex<Vec<std::time::Instant>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/v1", listener.local_addr().unwrap());
        let sent: Arc<Mutex<Vec<std::time::Instant>>> = Arc::default();
        let log = Arc::clone(&sent);
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0u8; 64 * 1024];
            let read = socket.read(&mut buffer).await.unwrap();
            let head = String::from_utf8_lossy(&buffer[..read]).to_ascii_lowercase();
            if !head.contains("x-asterick: 1") {
                let body = r#"{"code":"MISSING_HEADER","message":"Send x-asterick: 1"}"#;
                let reply = format!("HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}", body.len());
                socket.write_all(reply.as_bytes()).await.unwrap();
                return;
            }
            let start = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n";
            socket.write_all(start.as_bytes()).await.unwrap();
            let mut chunks: Vec<String> = deltas
                .iter()
                .enumerate()
                .map(|(n, text)| format!("event: delta\ndata: {}\n\n", json!({ "seq": n + 1, "text": text })))
                .collect();
            chunks.push(format!("event: done\ndata: {}\n\n", json!({ "text": done, "model": "Neon" })));
            for chunk in chunks {
                tokio::time::sleep(gap).await;
                socket.write_all(format!("{:x}\r\n{chunk}\r\n", chunk.len()).as_bytes()).await.unwrap();
                socket.flush().await.unwrap();
                log.lock().unwrap().push(std::time::Instant::now());
            }
            socket.write_all(b"0\r\n\r\n").await.unwrap();
        });
        (address, sent)
    }

    /// Live 2026-12-14: a chat with tools on a route got one text delta of 2035 characters at the
    /// very end. After the first text, each delta reaches the turn as it comes, in order, before
    /// the end; with tools in the prompt as well.
    #[tokio::test]
    async fn direct_neon_on_a_route_streams_each_delta_as_it_comes() {
        for tools in [false, true] {
            let deltas = vec!["The fan pulls air in.\n", "The compressor squeezes it.\n", "Fuel burns.\n", "The turbine spins."];
            let whole = "The fan pulls air in.\nThe compressor squeezes it.\nFuel burns.\nThe turbine spins.";
            let (bridge, sent) = paced_bridge(deltas.clone(), whole.to_owned(), Duration::from_millis(250)).await;
            let server = MockServer::start().await;
            let store = Store::open_in_memory().unwrap();
            let glm = local(true);
            let mut config = config(&server);
            config.neon.bridge = bridge;
            config.neon.via = NeonVia::Comma;
            config.relay.gemini_thinking = "low".into();
            let chat_routes = RoutingConfig::from_steps(Purpose::Chat, &["comma:gemini-web:Neon", "glm"])
                .resolve_with(config.privacy)
                .unwrap();
            let router = router_with(&store, &glm, &config, Keys::default(), chat_routes);
            let messages = [Message::User {
                content: "Explain how a jet engine works".into(),
            }];
            let specs = [ToolSpec {
                name: "web_search",
                description: "Search the web.",
                parameters: json!({ "type": "object", "properties": {} }),
            }];
            let request = ChatRequest {
                messages: &messages,
                tools: if tools { &specs } else { &[] },
                max_tokens: 100,
                json: false,
                schema: None,
                lane: Lane::Interactive,
                label: "test",
                task: Purpose::Chat,
                pin: None,
                thinking: Some(Thinking::Low),
            };
            let mut stream = router.chat(request).await.unwrap();
            let mut got: Vec<(ChatEvent, std::time::Instant)> = Vec::new();
            while let Some(event) = stream.next().await {
                got.push((event.unwrap(), std::time::Instant::now()));
            }
            let texts: Vec<(&str, std::time::Instant)> = got
                .iter()
                .filter_map(|(event, at)| match event {
                    ChatEvent::TextDelta(text) => Some((text.as_str(), *at)),
                    _ => None,
                })
                .collect();
            let done_at = got.iter().find(|(event, _)| matches!(event, ChatEvent::Done { .. })).map(|(_, at)| *at).unwrap();
            let shown: String = texts.iter().map(|(text, _)| *text).collect();
            assert_eq!(shown, whole, "tools: {tools}");
            assert!(texts.len() >= 3, "tools: {tools}, {texts:?}");
            // The first part reached the turn before the bridge had even sent the last one.
            let sent = sent.lock().unwrap().clone();
            assert!(texts[0].1 < sent[deltas.len() - 1], "tools: {tools}: the first delta came only at the end");
            assert!(texts.iter().all(|(_, at)| *at <= done_at));
            assert!(!got.iter().any(|(event, _)| matches!(event, ChatEvent::TextReplace(_))));
        }
    }

    #[tokio::test]
    async fn a_rewritten_tool_answer_is_read_afresh_and_its_call_still_made() {
        let fence = "```tool\n{\"name\":\"web_search\",\"arguments\":{\"query\":\"rust\"}}\n```";
        let (bridge, _) = paced_bridge(vec!["Draft that will change.\n"], format!("Looking it up.\n{fence}"), Duration::from_millis(20)).await;
        let server = MockServer::start().await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let mut config = config(&server);
        config.neon.bridge = bridge;
        config.relay.gemini_thinking = "low".into();
        let chat_routes = RoutingConfig::from_steps(Purpose::Chat, &["comma:gemini-web:Neon", "glm"])
            .resolve_with(config.privacy)
            .unwrap();
        let router = router_with(&store, &glm, &config, Keys::default(), chat_routes);
        let events = chat_with_a_tool(&router).await;
        assert!(events.iter().any(|event| matches!(event, ChatEvent::TextReplace(text) if text.starts_with("Looking it up."))), "{events:?}");
        assert!(events.iter().any(|event| matches!(event, ChatEvent::ToolCall(call) if call.name == "web_search")), "{events:?}");
        assert!(!events.iter().any(|event| matches!(event, ChatEvent::TextDelta(text) | ChatEvent::TextReplace(text) if text.contains("```"))), "{events:?}");
    }

    fn web_search() -> [ToolSpec; 1] {
        [ToolSpec {
            name: "web_search",
            description: "Search the web.",
            parameters: json!({ "type": "object", "properties": {} }),
        }]
    }

    fn sse_done(done: &Value) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_raw(format!("event: done\ndata: {done}\n\n"), "text/event-stream")
    }

    /// Plan 2.2: Gemini web at High answers without tools (its hourly allowance); an AI Studio
    /// step at High is sent them.
    #[tokio::test]
    async fn an_aistudio_step_at_high_is_sent_the_tools_and_gemini_web_is_not() {
        let server = MockServer::start().await;
        let done = json!({ "text": "an answer", "model": "x" });
        for route in ["/v1/aistudio/chat", "/v1/gemini/chat"] {
            Mock::given(method("POST")).and(path(route)).respond_with(sse_done(&done)).mount(&server).await;
        }
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let mut config = config(&server);
        config.neon.bridge = format!("{}/v1", server.uri());
        config.neon.via = NeonVia::Comma;
        let local_only = RoutingConfig::from_steps(Purpose::Chat, &["glm"]).resolve_with(config.privacy).unwrap();
        let router = router_with(&store, &glm, &config, Keys::default(), local_only);
        let specs = web_search();
        for (step, tools) in [("comma:aistudio:gemini-4-neon", true), ("comma:gemini-web:Neon", false)] {
            let messages = [Message::User { content: "hi".into() }];
            let request = ChatRequest {
                messages: &messages,
                tools: &specs,
                max_tokens: 100,
                json: false,
                schema: None,
                lane: Lane::Interactive,
                label: "test",
                task: Purpose::Chat,
                pin: Some(step.parse().unwrap()),
                thinking: Some(Thinking::High),
            };
            let events: Vec<ChatEvent> = router.chat(request).await.unwrap().try_collect().await.unwrap();
            assert_eq!(events[0], ChatEvent::Served { model: step.into(), tools }, "{step}");
        }
        let sent = bodies(&server).await;
        assert_eq!(sent.len(), 2);
        let prompt = |body: &Value| body["messages"].to_string();
        assert!(prompt(&sent[0]).contains("# Tools") && prompt(&sent[0]).contains("web_search"), "{}", sent[0]);
        assert!(!prompt(&sent[1]).contains("# Tools"), "{}", sent[1]);
        // The text channel sends no schema.
        assert!(sent[0].get("schema").is_none());
    }

    /// `tool_channel = "schema"`: the envelope schema goes with the request, and the envelope
    /// that comes back in `json` is read into the same calls.
    #[tokio::test]
    async fn the_schema_channel_sends_the_envelope_schema_and_reads_the_calls() {
        let server = MockServer::start().await;
        let envelope = json!({ "say": "Looking it up.", "calls": [{ "name": "web_search", "arguments": "{\"query\":\"rust\"}" }], "answer": "" });
        let done = json!({ "text": "{\"say\": \"Looking it up.\", \"calls\": [", "json": envelope, "model": "gemini-4-neon" });
        Mock::given(method("POST")).and(path("/v1/aistudio/chat")).respond_with(sse_done(&done)).mount(&server).await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let mut config = config(&server);
        config.neon.bridge = format!("{}/v1", server.uri());
        config.aistudio.tool_channel = ToolChannel::Schema;
        let local_only = RoutingConfig::from_steps(Purpose::Chat, &["glm"]).resolve_with(config.privacy).unwrap();
        let router = router_with(&store, &glm, &config, Keys::default(), local_only);
        let specs = web_search();
        let messages = [Message::User { content: "find rust".into() }];
        let request = ChatRequest {
            messages: &messages,
            tools: &specs,
            max_tokens: 100,
            json: false,
            schema: None,
            lane: Lane::Interactive,
            label: "test",
            task: Purpose::Chat,
            pin: Some("comma:aistudio:gemini-4-neon".parse().unwrap()),
            thinking: Some(Thinking::High),
        };
        let events: Vec<ChatEvent> = router.chat(request).await.unwrap().try_collect().await.unwrap();
        assert!(events.contains(&ChatEvent::TextDelta("Looking it up.".into())), "{events:?}");
        assert!(events.iter().any(|event| matches!(event, ChatEvent::ToolCall(call) if call.name == "web_search" && call.arguments == "{\"query\":\"rust\"}")), "{events:?}");
        assert!(!events.iter().any(|event| matches!(event, ChatEvent::TextDelta(text) if text.contains('{'))), "{events:?}");
        let sent = bodies(&server).await;
        assert_eq!(sent[0]["json"], true);
        assert_eq!(sent[0]["schema"], text_tools::envelope_schema(&specs));
        assert!(sent[0]["messages"].to_string().contains("\\\"say\\\", \\\"calls\\\" and \\\"answer\\\""), "{}", sent[0]);
    }

    /// A reply that did not parse or fit the schema (`bad_json`) moves the route on to its next
    /// step, which answers.
    #[tokio::test]
    async fn bad_json_moves_the_route_on() {
        let server = MockServer::start().await;
        let failed = json!({ "code": "bad_json", "message": "The reply did not fit the schema.", "sent": true });
        Mock::given(method("POST"))
            .and(path("/v1/aistudio/chat"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(format!("event: error\ndata: {failed}\n\n"), "text/event-stream"))
            .expect(1)
            .mount(&server)
            .await;
        let store = Store::open_in_memory().unwrap();
        let glm = local(true);
        let mut config = config(&server);
        config.neon.bridge = format!("{}/v1", server.uri());
        let check_routes = RoutingConfig::from_steps(Purpose::Check, &["comma:aistudio:gemini-3.5-flash-lite", "glm"])
            .resolve_with(config.privacy)
            .unwrap();
        let router = router_with(&store, &glm, &config, Keys::default(), check_routes);
        let schema = json!({ "type": "object", "required": ["text"], "properties": { "text": { "type": "string" } } });
        let messages = [Message::User { content: "check it".into() }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 100,
            json: true,
            schema: Some(&schema),
            lane: Lane::Background,
            label: "test",
            task: Purpose::Check,
            pin: None,
            thinking: None,
        };
        let events: Vec<ChatEvent> = router.chat(request).await.unwrap().try_collect().await.unwrap();
        assert!(events.contains(&ChatEvent::TextDelta("local".into())), "{events:?}");
        assert_eq!(glm.calls.load(Ordering::SeqCst), 1);
        let sent = bodies(&server).await;
        assert_eq!((&sent[0]["schema"], &sent[0]["json"]), (&schema, &json!(true)));
    }
}
