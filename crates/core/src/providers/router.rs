//! Sends each request to the first provider on its route that may see it and has room, and moves
//! on to the next when one fails or is full.
//!
//! The local model sits behind the GPU gate and keeps waiting in its lanes. A cloud provider
//! never touches the gate: it has its own limits, counted in the ledger, and its own timeout.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::{DateTime, TimeDelta, Utc};
use futures_util::StreamExt;
use serde::Serialize;

use super::config::{HopSpec, Limit, PrivacyConfig, Provider, ProvidersConfig, RelayConfig};
use super::day;
use super::gemini::{GeminiClient, GeminiModel, Generated};
use super::guard;
use super::relay::RelayClient;
use crate::model::{
    ChatEvent, ChatRequest, ChatStream, Image, Message, ModelClient, ModelError, OpenAiClient,
    Purpose,
};
use crate::store::{ModelTotals, NewCall, Outcome, Store, StoreError, TaskTotals, Window};

/// After a 429 a model is left alone this long, whatever the counters say.
const RATE_LIMIT_COOLDOWN: TimeDelta = TimeDelta::seconds(60);
const DESCRIBE_TOKENS: u32 = 400;

/// The API keys, read from the environment by whoever starts the program. A provider without one
/// is skipped on every route.
#[derive(Default)]
pub struct Keys {
    pub gemini: Option<String>,
    pub groq: Option<String>,
}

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

/// One model at one provider.
pub struct Hop {
    provider: Provider,
    model: String,
    /// `None` when the provider has no key.
    client: Option<Arc<dyn ModelClient>>,
    /// Set for a Relay hop: the same client, kept so the answer's serving target can be read.
    relay: Option<Arc<RelayClient>>,
    /// `None` for the local model, which is as slow as the GPU is.
    timeout: Option<Duration>,
    limit: Limit,
}

pub struct Router {
    store: Store,
    http: reqwest::Client,
    relay: RelayConfig,
    privacy: PrivacyConfig,
    routes: HashMap<Purpose, Vec<Arc<Hop>>>,
    gemini: Option<Arc<GeminiClient>>,
}

/// Why a hop did not produce an answer.
enum Miss {
    /// Not tried: the provider may not see this, has no key or is full.
    Skipped(String),
    Failed(ModelError),
}

/// Whether the next provider should get a go when this one failed.
fn falls_back(error: &ModelError) -> bool {
    match error {
        ModelError::Transport(_) | ModelError::Stream(_) | ModelError::Timeout(_) => true,
        // 429 and 5xx are the cases that matter. A key or model the provider refuses is just as
        // unusable today, so the next one gets the request too.
        ModelError::Status { status, .. } => {
            matches!(status, 401 | 402 | 403 | 404 | 408 | 429) || *status >= 500
        }
        ModelError::Decode(_) | ModelError::Unavailable(_) => false,
    }
}

fn outcome_of(error: &ModelError) -> Outcome {
    match error {
        ModelError::Status { status: 429, .. } => Outcome::RateLimited,
        ModelError::Status { status, .. } if *status >= 500 => Outcome::ServerError,
        ModelError::Timeout(_) => Outcome::Timeout,
        ModelError::Transport(error) if error.is_timeout() => Outcome::Timeout,
        ModelError::Transport(_) => Outcome::Down,
        _ => Outcome::Error,
    }
}

/// Whether a model with `limit` can take one more request of about `estimate` tokens.
fn has_room(limit: Limit, window: Window, estimate: u32, now: DateTime<Utc>) -> bool {
    let full = |limit: u32, used: i64| limit > 0 && used >= i64::from(limit);
    if window
        .last_rate_limit
        .is_some_and(|at| now - at < RATE_LIMIT_COOLDOWN)
    {
        return false;
    }
    !(full(limit.rpm, window.requests_minute)
        || full(limit.rpd, window.requests_day)
        || (limit.tpm > 0 && window.tokens_minute + i64::from(estimate) > i64::from(limit.tpm)))
}

fn estimate_tokens(messages: &[Message], max_tokens: u32) -> u32 {
    let chars: usize = messages.iter().map(|message| message.text().len()).sum();
    u32::try_from(chars / 4)
        .unwrap_or(u32::MAX)
        .saturating_add(max_tokens)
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
        let gemini = keys.gemini.map(|key| {
            Arc::new(GeminiClient::new(
                http.clone(),
                &config.gemini.base_url,
                key,
            ))
        });
        let groq_key = keys.groq;
        let mut made: HashMap<(Provider, String), Arc<Hop>> = HashMap::new();
        let mut hop_for = |spec: &HopSpec| -> Arc<Hop> {
            let model = if spec.provider == Provider::Glm {
                local_name.clone()
            } else {
                spec.model.clone()
            };
            let hop = made
                .entry((spec.provider, model.clone()))
                .or_insert_with(|| {
                    let cloud = config.cloud(spec.provider);
                    let relay = (spec.provider == Provider::Relay).then(|| {
                        Arc::new(RelayClient::new(
                            http.clone(),
                            &config.relay.base_url,
                            &config.relay.caller,
                            &model,
                        ))
                    });
                    let client: Option<Arc<dyn ModelClient>> = match spec.provider {
                        Provider::Glm => Some(local.clone()),
                        Provider::Gemini => gemini.clone().map(|client| {
                            Arc::new(GeminiModel::new(client, &model)) as Arc<dyn ModelClient>
                        }),
                        Provider::Relay => {
                            relay.clone().map(|client| client as Arc<dyn ModelClient>)
                        }
                        Provider::Groq => groq_key.as_ref().zip(cloud).map(|(key, cloud)| {
                            let client = OpenAiClient::new(
                                http.clone(),
                                &cloud.base_url,
                                &model,
                                Some(key.clone()),
                            );
                            // gpt-oss reasons at length by default, and the reasoning is billed.
                            let client = if model.starts_with("openai/gpt-oss") {
                                client.with_reasoning_effort("low")
                            } else {
                                client
                            };
                            Arc::new(client) as Arc<dyn ModelClient>
                        }),
                    };
                    Arc::new(Hop {
                        provider: spec.provider,
                        limit: cloud
                            .and_then(|cloud| cloud.limits.get(&model))
                            .copied()
                            .unwrap_or_default(),
                        timeout: match spec.provider {
                            Provider::Relay => {
                                Some(Duration::from_secs(config.relay.timeout_seconds))
                            }
                            _ => cloud.map(|cloud| Duration::from_secs(cloud.timeout_seconds)),
                        },
                        model: model.clone(),
                        client,
                        relay,
                    })
                });
            Arc::clone(hop)
        };
        let routes = routes
            .iter()
            .map(|(task, specs)| (*task, specs.iter().map(&mut hop_for).collect()))
            .collect();
        Self {
            store,
            http,
            relay: config.relay.clone(),
            privacy: config.privacy,
            routes,
            gemini,
        }
    }

    fn route(&self, task: Purpose) -> &[Arc<Hop>] {
        self.routes.get(&task).map_or(&[], Vec::as_slice)
    }

    /// Every model on any route, once each, in a steady order.
    fn hops(&self) -> Vec<&Arc<Hop>> {
        let mut seen: Vec<&Arc<Hop>> = Vec::new();
        for hop in self.routes.values().flatten() {
            if !seen
                .iter()
                .any(|other| other.provider == hop.provider && other.model == hop.model)
            {
                seen.push(hop);
            }
        }
        seen.sort_by(|a, b| (a.provider.as_str(), &a.model).cmp(&(b.provider.as_str(), &b.model)));
        seen
    }

    /// Why this hop may not take the request, or `None` when it may. A cloud provider is held to
    /// the privacy rule and to its limits.
    async fn why_not(
        &self,
        hop: &Hop,
        task: Purpose,
        messages: &[Message],
        estimate: u32,
    ) -> Option<String> {
        if hop.client.is_none() {
            return Some(format!("{} has no API key", hop.provider.as_str()));
        }
        if !hop.provider.is_cloud() {
            return None;
        }
        let never = match self.store.never_mention().await {
            Ok(never) => never,
            Err(error) => return Some(format!("cannot read the never-mention list: {error}")),
        };
        if let Err(refusal) = guard::for_cloud_with(task, messages, &never, self.privacy) {
            return Some(refusal.to_string());
        }
        let now = Utc::now();
        let window = self
            .store
            .provider_window(
                hop.provider.as_str().to_owned(),
                hop.model.clone(),
                day::day_start(now),
            )
            .await;
        match window {
            Ok(window) if !has_room(hop.limit, window, estimate, now) => {
                Some(format!("{} is at its limit", hop.model))
            }
            Ok(_) => None,
            // A broken ledger must not take the providers down with it.
            Err(error) => {
                tracing::warn!(%error, "cannot read the provider ledger; not limiting");
                None
            }
        }
    }

    async fn note(
        &self,
        hop: &Hop,
        task: Purpose,
        started: Instant,
        outcome: Outcome,
    ) -> Option<i64> {
        let call = NewCall {
            provider: hop.provider.as_str(),
            model: hop.model.clone(),
            task: task.as_str(),
            outcome,
            latency_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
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

    async fn try_hop(&self, hop: &Hop, request: &ChatRequest<'_>) -> Result<ChatStream, Miss> {
        let estimate = estimate_tokens(request.messages, request.max_tokens);
        if let Some(reason) = self
            .why_not(hop, request.task, request.messages, estimate)
            .await
        {
            return Err(Miss::Skipped(reason));
        }
        let Some(client) = &hop.client else {
            return Err(Miss::Skipped(format!(
                "{} has no API key",
                hop.provider.as_str()
            )));
        };
        let messages = if hop.provider.is_cloud() {
            let never = self.store.never_mention().await.unwrap_or_default();
            guard::for_cloud_with(request.task, request.messages, &never, self.privacy)
                .map_err(|refusal| Miss::Skipped(refusal.to_string()))?
        } else {
            guard::for_local(request.messages)
        };
        let sent = ChatRequest {
            messages: &messages,
            tools: request.tools,
            max_tokens: request.max_tokens,
            json: request.json,
            lane: request.lane,
            label: request.label,
            task: request.task,
        };
        let started = Instant::now();
        let call = async {
            match &hop.relay {
                Some(relay) => relay
                    .chat_served(sent)
                    .await
                    .map(|(stream, served)| (stream, Some(served))),
                None => client.chat(sent).await.map(|stream| (stream, None)),
            }
        };
        let result = match hop.timeout {
            Some(limit) => tokio::time::timeout(limit, call)
                .await
                .unwrap_or(Err(ModelError::Timeout(limit.as_secs()))),
            None => call.await,
        };
        let outcome = result.as_ref().map_or_else(outcome_of, |_| Outcome::Ok);
        let id = self.note(hop, request.task, started, outcome).await;
        let result = result.map(|(stream, served)| {
            if let (Some(id), Some(served)) = (id, served) {
                self.note_served(id, served);
            }
            stream
        });
        match result {
            Ok(stream) => Ok(self.count_tokens(stream, id)),
            Err(error) => Err(Miss::Failed(error)),
        }
    }

    async fn describe_with(&self, hop: &Hop, image: &Image, prompt: &str) -> Result<String, Miss> {
        let messages = [Message::User {
            content: prompt.to_owned(),
        }];
        if let Some(reason) = self.why_not(hop, Purpose::Vision, &messages, 1_500).await {
            return Err(Miss::Skipped(reason));
        }
        let limit = hop.timeout.unwrap_or(Duration::from_secs(60));
        let started = Instant::now();
        let (result, served) = if let Some(relay) = &hop.relay {
            let asked = relay.describe_served(image, prompt, DESCRIBE_TOKENS);
            let result = tokio::time::timeout(limit, asked)
                .await
                .unwrap_or(Err(ModelError::Timeout(limit.as_secs())));
            match result {
                Ok((text, served)) => (
                    Ok(Generated {
                        text,
                        usage: None,
                        cut_off: false,
                    }),
                    Some(served),
                ),
                Err(error) => (Err(error), None),
            }
        } else {
            let Some(gemini) = &self.gemini else {
                return Err(Miss::Skipped("gemini has no API key".to_owned()));
            };
            let asked = gemini.generate(&hop.model, &messages, DESCRIBE_TOKENS, false, Some(image));
            let result = tokio::time::timeout(limit, asked)
                .await
                .unwrap_or(Err(ModelError::Timeout(limit.as_secs())));
            (result, None)
        };
        let outcome = result.as_ref().map_or_else(outcome_of, |_| Outcome::Ok);
        let id = self.note(hop, Purpose::Vision, started, outcome).await;
        if let (Some(id), Some(served)) = (id, served) {
            self.note_served(id, served);
        }
        let reply = result.map_err(Miss::Failed)?;
        if let (Some(id), Some(usage)) = (id, reply.usage) {
            let _ = self
                .store
                .add_call_tokens(id, usage.prompt_tokens, usage.completion_tokens)
                .await;
        }
        Ok(reply.text)
    }

    /// The vector for public text, from the first embedding model that can give it.
    pub async fn embed(&self, text: &str) -> Result<Vec<f32>, ModelError> {
        let mut last = None;
        for hop in self.route(Purpose::Embed) {
            let Some(gemini) = &self.gemini else { break };
            let messages = [Message::User {
                content: text.to_owned(),
            }];
            let estimate = estimate_tokens(&messages, 0);
            if let Some(reason) = self.why_not(hop, Purpose::Embed, &messages, estimate).await {
                tracing::debug!(model = hop.model, reason, "skipped an embedding model");
                continue;
            }
            let started = Instant::now();
            let result = gemini.embed(&hop.model, text).await;
            let outcome = result.as_ref().map_or_else(outcome_of, |_| Outcome::Ok);
            self.note(hop, Purpose::Embed, started, outcome).await;
            match result {
                Ok(vector) => return Ok(vector),
                Err(error) if falls_back(&error) => last = Some(error),
                Err(error) => return Err(error),
            }
        }
        Err(last.unwrap_or_else(|| {
            ModelError::Unavailable("no embedding model is available".to_owned())
        }))
    }

    /// One model on its own, with no fallback, for comparing providers. It still keeps to the
    /// privacy rule, the limits and the ledger. `None` when no route uses that model.
    #[must_use]
    pub fn only(self: &Arc<Self>, provider: Provider, model: &str) -> Option<Only> {
        let hop = self
            .hops()
            .into_iter()
            .find(|hop| hop.provider == provider && (hop.model == model || !provider.is_cloud()))?;
        Some(Only {
            router: Arc::clone(self),
            hop: Arc::clone(hop),
        })
    }

    /// One Relay route or target asked on its own, whether or not a route names it, with no
    /// fallback. It keeps to the privacy rule and the ledger like any hop.
    #[must_use]
    pub fn relay_only(self: &Arc<Self>, target: &str) -> Only {
        let client = Arc::new(RelayClient::new(
            self.http.clone(),
            &self.relay.base_url,
            &self.relay.caller,
            target,
        ));
        Only {
            router: Arc::clone(self),
            hop: Arc::new(Hop {
                provider: Provider::Relay,
                model: target.to_owned(),
                client: Some(client.clone()),
                relay: Some(client),
                timeout: Some(Duration::from_secs(self.relay.timeout_seconds)),
                limit: Limit::default(),
            }),
        }
    }

    /// What the usage tracker shows: every model on a route, with what it did today.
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
                key_set: hop.client.is_some(),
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
        let mut routes: Vec<(Purpose, Vec<String>)> = self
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
        let mut last = None;
        for hop in self.route(request.task) {
            match self.try_hop(hop, &request).await {
                Ok(stream) => return Ok(stream),
                Err(Miss::Skipped(reason)) => {
                    tracing::debug!(model = hop.model, reason, "skipped a provider");
                }
                Err(Miss::Failed(error)) if falls_back(&error) => {
                    tracing::warn!(
                        provider = hop.provider.as_str(),
                        model = hop.model,
                        %error,
                        "provider failed; trying the next"
                    );
                    last = Some(error);
                }
                Err(Miss::Failed(error)) => return Err(error),
            }
        }
        Err(last.unwrap_or_else(|| {
            ModelError::Unavailable(format!(
                "no provider on the {} route is available",
                request.task.as_str()
            ))
        }))
    }

    async fn describe(&self, image: &Image, prompt: &str) -> Result<String, ModelError> {
        let mut last = None;
        for hop in self.route(Purpose::Vision) {
            match self.describe_with(hop, image, prompt).await {
                Ok(text) => return Ok(text),
                Err(Miss::Skipped(reason)) => {
                    tracing::debug!(model = hop.model, reason, "skipped a vision model");
                }
                Err(Miss::Failed(error)) if falls_back(&error) => {
                    tracing::warn!(model = hop.model, %error, "vision model failed; trying the next");
                    last = Some(error);
                }
                Err(Miss::Failed(error)) => return Err(error),
            }
        }
        Err(last
            .unwrap_or_else(|| ModelError::Unavailable("no vision model is available".to_owned())))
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
            Err(Miss::Failed(error)) => Err(error),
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
    /// What Asterick holds itself to; absent for the local model.
    pub limit: Option<Limit>,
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
    use serde_json::json;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::super::config::RoutingConfig;
    use super::*;
    use crate::model::{FinishReason, Lane, Usage as TokenUsage};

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
        config
    }

    fn router(
        store: &Store,
        local: &Arc<Local>,
        config: &ProvidersConfig,
        keys: bool,
    ) -> Arc<Router> {
        Arc::new(Router::new(Setup {
            http: reqwest::Client::new(),
            store: store.clone(),
            local: local.clone(),
            local_name: "glm-test".into(),
            config,
            routes: RoutingConfig::default().resolve().unwrap(),
            keys: if keys {
                Keys {
                    gemini: Some("g".into()),
                    groq: Some("q".into()),
                }
            } else {
                Keys::default()
            },
        }))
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
            lane: Lane::User,
            label: "test",
            task,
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
        for task in [
            Purpose::Chat,
            Purpose::Post,
            Purpose::Learn,
            Purpose::JobPrivate,
            Purpose::Other,
        ] {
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
            lane: Lane::User,
            label: "test",
            task: Purpose::Reply,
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
}
