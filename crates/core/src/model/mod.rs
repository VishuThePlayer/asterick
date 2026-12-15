//! Provider-neutral chat types and the [`ModelClient`] trait.

mod gate;
mod openai;

use std::pin::Pin;

use async_trait::async_trait;
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};

pub use gate::{GateEntry, GateSnapshot, GatedModel, Lane, Speed, SpeedState};
pub use openai::OpenAiClient;

use crate::providers::{HopSpec, PrivacyConfig};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "role", rename_all = "lowercase")]
pub enum Message {
    System {
        content: String,
    },
    User {
        content: String,
    },
    Assistant {
        content: String,
        tool_calls: Vec<ToolCall>,
    },
    Tool {
        tool_call_id: String,
        content: String,
        /// Pages the tool drew on, shown to the user; never sent to the model.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        sources: Vec<Source>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub title: String,
    pub url: String,
}

impl Message {
    #[must_use]
    pub fn text(&self) -> &str {
        match self {
            Self::System { content }
            | Self::User { content }
            | Self::Assistant { content, .. }
            | Self::Tool { content, .. } => content,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    /// Raw JSON as produced by the model; it may be malformed and is validated by the tool.
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub parameters: serde_json::Value,
}

/// What a model call is for (not to be confused with a queued task). The router picks its providers by this, and only the public kinds may
/// leave the machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Purpose {
    /// A conversation with the X Manager.
    Chat,
    /// A chat he locked to this machine: no privacy exception applies, so its route is `glm`
    /// alone and it never falls back to the cloud.
    PrivateChat,
    /// Drafting a post from a story, with the user's profile and what he taught it.
    Post,
    /// Writing posts about his own projects (ship log, episodes, the weekly post, encores): the
    /// same as [`Self::Post`] for privacy, with its own route so these can go to one model.
    #[serde(rename = "shiplog")]
    ShipLog,
    /// Reviewing his decisions to learn his style.
    Learn,
    /// Studying public X posts only: his posted posts and the posts he answered. Builds the voice
    /// profile.
    Study,
    /// Reply options for someone else's public post.
    Reply,
    /// Quote drafts of someone else's public post.
    Quote,
    /// Describing an image from a public post.
    Vision,
    /// The autopilot's second reader: reads a reply or post it did not write, which is public text
    /// or text about to be public. Routed away from the writer's own model.
    Check,
    /// Drawing a picture he asked for in a chat (the Image chip, or the `generate_image` tool).
    /// The prompt is sent to an image model on purpose; a locked chat refuses before routing.
    Image,
    /// Anything that did not say what it is for; treated as private.
    Other,
}

impl Purpose {
    pub const ALL: [Self; 12] = [
        Self::Chat,
        Self::PrivateChat,
        Self::Post,
        Self::ShipLog,
        Self::Learn,
        Self::Study,
        Self::Reply,
        Self::Quote,
        Self::Vision,
        Self::Check,
        Self::Image,
        Self::Other,
    ];

    /// Only the content of these may be sent to a cloud provider: public X posts, web pages and
    /// images. Everything else stays on the local model.
    #[must_use]
    pub fn is_public(self) -> bool {
        matches!(
            self,
            Self::Study | Self::Reply | Self::Quote | Self::Vision | Self::Check
        )
    }

    /// [`Self::is_public`], plus the named exceptions to the privacy rule (`[providers.privacy]`):
    /// original posts, learning and chat.
    #[must_use]
    pub fn may_leave(self, privacy: PrivacyConfig) -> bool {
        self.is_public()
            || (privacy.posts_to_cloud && matches!(self, Self::Post | Self::ShipLog))
            || (privacy.learning_to_cloud && self == Self::Learn)
            || (privacy.chat_to_cloud && self == Self::Chat)
            // Only image models draw; asking for a picture is asking to send its prompt there.
            || self == Self::Image
    }

    /// A conversation in the chat page, open or locked: the router names who served it.
    #[must_use]
    pub fn is_chat(self) -> bool {
        matches!(self, Self::Chat | Self::PrivateChat)
    }

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::PrivateChat => "private_chat",
            Self::Post => "post",
            Self::ShipLog => "shiplog",
            Self::Learn => "learn",
            Self::Study => "study",
            Self::Reply => "reply",
            Self::Quote => "quote",
            Self::Vision => "vision",
            Self::Check => "check",
            Self::Image => "image",
            Self::Other => "other",
        }
    }
}

/// A picture to be described.
pub struct Image {
    pub mime: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone)]
pub struct ChatRequest<'a> {
    pub messages: &'a [Message],
    pub tools: &'a [ToolSpec],
    pub max_tokens: u32,
    /// Constrain the reply to a single JSON object (`response_format: json_object`).
    pub json: bool,
    /// The JSON reply's fixed shape, a Gemini schema (type, properties, required, enum, items,
    /// description). The Gemini API sends it as `responseSchema`; AI Studio sets it in its
    /// Structured outputs and the bridge checks the reply against it (`bad_json`). The rest
    /// ignore it and keep to `json`. Meant with `json: true`.
    pub schema: Option<&'a serde_json::Value>,
    /// Where the request queues at the GPU gate.
    pub lane: Lane,
    /// What the work is, shown to whoever waits behind it.
    pub label: &'a str,
    /// What the work is for; it decides which providers may see it.
    pub task: Purpose,
    /// One route step asked alone: a pinned model that fails returns its error and never hands
    /// the request to another. `None` walks the route (Auto).
    pub pin: Option<HopSpec>,
    /// How hard a model that can think should; `None` leaves each provider at its default.
    pub thinking: Option<Thinking>,
}

/// The thinking level picked for a chat. AI Studio takes all four; Gemini web and Claude (both
/// through Relay or Comma) off, low and high; the local model only off and on (high); the rest
/// take none. `sessions.thinking` holds `as_str`, as text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Thinking {
    Off,
    Low,
    /// AI Studio's own middle level. A step that lists no Medium is sent its nearest
    /// (`HopSpec::thinking_for`).
    Medium,
    High,
}

impl Thinking {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }

    #[must_use]
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "off" => Some(Self::Off),
            "low" => Some(Self::Low),
            "medium" => Some(Self::Medium),
            "high" => Some(Self::High),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FinishReason {
    Stop,
    ToolCalls,
    Length,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Usage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ChatEvent {
    /// Which route step took a chat request ("provider:model"), and whether it was sent the
    /// tools. Only the router sends it, first, and only for [`Purpose::Chat`].
    Served {
        model: String,
        tools: bool,
    },
    TextDelta(String),
    /// The whole text so far, instead of what was streamed: Gemini web's final answer did not
    /// start with the prefix shown while it was written. The chat swaps the message's text.
    TextReplace(String),
    /// Where a Gemini web request is before its text comes (queued, opening, typing, sent,
    /// answering), for the chat's status line. Never stored.
    Progress {
        stage: String,
        /// Requests ahead of it, while queued.
        ahead: Option<u32>,
    },
    ToolCall(ToolCall),
    /// Something about how the answer was made that he should know (Gemini used another model,
    /// the thinking level was not applied, older output was shortened). One quiet line.
    Note {
        code: String,
        text: String,
    },
    /// Pictures the model drew inside its answer, as addresses to fetch them from (Relay's).
    Images(Vec<String>),
    /// The pages the model grounded its own answer on (Gemini's search), with no tool call.
    Sources(Vec<Source>),
    /// Always the last event. `usage` is absent when the provider does not report it.
    Done {
        finish: FinishReason,
        usage: Option<Usage>,
    },
}

/// What the user reads when the model server cannot be reached: the local model is the usual one.
fn transport_text(error: &reqwest::Error) -> String {
    if error.is_connect() {
        "The local model (GLM) is not running. Start it from Settings \u{2192} System.".to_owned()
    } else {
        format!("model endpoint unreachable: {error}")
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ModelError {
    #[error("{}", transport_text(.0))]
    Transport(#[from] reqwest::Error),
    #[error("model endpoint returned {status}: {body}")]
    Status { status: u16, body: String },
    #[error("the model server stopped mid-reply (crashed or was stopped): {0}")]
    Stream(String),
    #[error("malformed stream chunk: {0}")]
    Decode(#[from] serde_json::Error),
    #[error("the model endpoint did not answer within {0} seconds")]
    Timeout(u64),
    #[error("no provider can take this request: {0}")]
    Unavailable(String),
    /// A picked model whose every key is resting; `seconds` is how long until one may take the
    /// request, when that is known.
    #[error("{}", cooling_text(.step, *.seconds))]
    Cooling { step: String, seconds: Option<i64> },
    /// A server Asterick talks through (Relay) is not running: named, never blamed on GLM.
    #[error("{what} is not running ({at}). Start it from Settings \u{2192} System.")]
    Down { what: String, at: String },
    /// A provider's own typed failure (Relay's `{ "error": { "code", "message", "action" } }`),
    /// kept whole so the chat can show what to do about it.
    #[error("{}", .0.message)]
    Provider(Box<ProviderError>),
}

/// A typed failure as the provider sent it. `action` is what he can do: `sign_in`, `captcha`,
/// `allow_site`, `start_comma`, `start_relay`, `pick_model` or `wait`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ProviderError {
    pub status: u16,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    /// When a limit lifts (RFC 3339), when the page said.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_at: Option<String>,
    /// A kept Gemini chat to open.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat_url: Option<String>,
    /// The provider's own words (Gemini's refusal, or its text instead of a picture).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// The names to pick from, for `pick_model`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
    /// Whether the prompt had reached the provider when it failed (Comma says so): a request
    /// that failed before its send may be tried once more, one after it never.
    #[serde(skip)]
    pub sent: Option<bool>,
}

impl ProviderError {
    /// Relay's error body at `status`, when it is the typed shape.
    #[must_use]
    pub fn from_body(status: u16, body: &str) -> Option<Self> {
        let value: serde_json::Value = serde_json::from_str(body).ok()?;
        let error = value.get("error")?;
        let text = |name: &str| {
            error
                .get(name)
                .and_then(serde_json::Value::as_str)
                .filter(|text| !text.is_empty())
                .map(str::to_owned)
        };
        Some(Self {
            status,
            code: text("code")?,
            message: text("message")?,
            action: text("action"),
            retry_at: text("retry_at"),
            chat_url: text("chat_url"),
            detail: text("detail"),
            choices: error
                .get("choices")
                .and_then(serde_json::Value::as_array)
                .map(|names| {
                    names
                        .iter()
                        .filter_map(serde_json::Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
            sent: None,
        })
    }
}

impl ModelError {
    /// A connection refused by Relay at `url` reads as Relay being down; anything else is kept.
    #[must_use]
    pub fn from_relay(error: reqwest::Error, url: &str) -> Self {
        if error.is_connect() {
            let at = reqwest::Url::parse(url)
                .ok()
                .and_then(|url| Some(format!("{}:{}", url.host_str()?, url.port_or_known_default()?)))
                .unwrap_or_else(|| url.to_owned());
            Self::Down {
                what: "Relay".to_owned(),
                at,
            }
        } else {
            Self::Transport(error)
        }
    }

    /// The typed view of this error for the chat's action card: a provider's own, or one made
    /// here for a server that is not running.
    #[must_use]
    pub fn typed(&self) -> Option<ProviderError> {
        match self {
            Self::Provider(error) => Some((**error).clone()),
            Self::Down { .. } => Some(ProviderError {
                code: "relay_down".to_owned(),
                message: self.to_string(),
                action: Some("start_relay".to_owned()),
                ..ProviderError::default()
            }),
            _ => None,
        }
    }
}

/// "groq:openai/gpt-oss-120b's keys are cooling down; try again in 40 s or pick another model".
fn cooling_text(step: &str, seconds: Option<i64>) -> String {
    match seconds {
        Some(seconds) => format!(
            "{step}'s keys are cooling down; try again in {} s or pick another model",
            seconds.max(1)
        ),
        None => format!("{step}'s keys are cooling down; pick another model"),
    }
}

#[derive(Debug, thiserror::Error)]
pub enum CompleteError {
    #[error(transparent)]
    Model(#[from] ModelError),
    #[error("the reply was cut off at {0} tokens")]
    Truncated(u32),
}

/// One tool-free request, drained to its full text.
pub async fn complete(
    model: &dyn ModelClient,
    messages: &[Message],
    max_tokens: u32,
    json: bool,
) -> Result<String, CompleteError> {
    complete_shaped(model, messages, max_tokens, json, None).await
}

/// [`complete`] with the JSON reply's fixed shape (`ChatRequest::schema`).
pub async fn complete_shaped(
    model: &dyn ModelClient,
    messages: &[Message],
    max_tokens: u32,
    json: bool,
    schema: Option<&serde_json::Value>,
) -> Result<String, CompleteError> {
    let request = ChatRequest {
        messages,
        tools: &[],
        max_tokens,
        json,
        schema,
        lane: Lane::Background,
        label: "Model work",
        task: Purpose::Other,
        pin: None,
        thinking: None,
    };
    let mut stream = model.chat(request).await?;
    let mut text = String::new();
    while let Some(event) = stream.next().await {
        match event? {
            ChatEvent::TextDelta(delta) => text.push_str(&delta),
            ChatEvent::TextReplace(whole) => text = whole,
            ChatEvent::ToolCall(_)
            | ChatEvent::Served { .. }
            | ChatEvent::Note { .. }
            | ChatEvent::Progress { .. }
            | ChatEvent::Images(_)
            | ChatEvent::Sources(_) => {}
            ChatEvent::Done {
                finish: FinishReason::Length,
                ..
            } => {
                return Err(CompleteError::Truncated(max_tokens));
            }
            ChatEvent::Done { .. } => break,
        }
    }
    Ok(text)
}

/// Sends everything it is asked to under one lane, label and task, so the code that builds a
/// request need not know where in the queue it belongs or which providers may see it. A request
/// that already names its task keeps it: a `Labelled` wrapped around another can send one kind of
/// work under the inner one's lane, such as the fact check of replies on the `check` route.
pub struct Labelled<'a> {
    inner: &'a dyn ModelClient,
    lane: Lane,
    label: &'static str,
    task: Purpose,
}

impl<'a> Labelled<'a> {
    /// The task starts as [`Purpose::Other`], which never leaves the machine.
    #[must_use]
    pub fn new(inner: &'a dyn ModelClient, lane: Lane, label: &'static str) -> Self {
        Self {
            inner,
            lane,
            label,
            task: Purpose::Other,
        }
    }

    #[must_use]
    pub fn task(mut self, task: Purpose) -> Self {
        self.task = task;
        self
    }
}

#[async_trait]
impl ModelClient for Labelled<'_> {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let (lane, label) = (self.lane, self.label);
        let task = if request.task == Purpose::Other {
            self.task
        } else {
            request.task
        };
        self.inner
            .chat(ChatRequest {
                lane,
                label,
                task,
                ..request
            })
            .await
    }

    async fn describe(&self, image: &Image, prompt: &str) -> Result<String, ModelError> {
        self.inner.describe(image, prompt).await
    }

    async fn chat_avoiding(
        &self,
        request: ChatRequest<'_>,
        avoid: &str,
    ) -> Result<ChatStream, ModelError> {
        let (lane, label) = (self.lane, self.label);
        let task = if request.task == Purpose::Other {
            self.task
        } else {
            request.task
        };
        self.inner
            .chat_avoiding(
                ChatRequest {
                    lane,
                    label,
                    task,
                    ..request
                },
                avoid,
            )
            .await
    }

    async fn chat_judging(
        &self,
        request: ChatRequest<'_>,
        writer: &str,
    ) -> Result<ChatStream, ModelError> {
        let (lane, label) = (self.lane, self.label);
        let task = if request.task == Purpose::Other {
            self.task
        } else {
            request.task
        };
        self.inner
            .chat_judging(
                ChatRequest {
                    lane,
                    label,
                    task,
                    ..request
                },
                writer,
            )
            .await
    }

    fn parallel(&self, task: Purpose) -> usize {
        self.inner.parallel(task)
    }
}

/// Sends every request to any model but `avoid` ("provider:model"): the one that wrote what the
/// request checks, so a judge is never the writer.
pub struct Avoiding<'a> {
    inner: &'a dyn ModelClient,
    avoid: String,
}

impl<'a> Avoiding<'a> {
    #[must_use]
    pub fn new(inner: &'a dyn ModelClient, avoid: String) -> Self {
        Self { inner, avoid }
    }
}

#[async_trait]
impl ModelClient for Avoiding<'_> {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        self.inner.chat_avoiding(request, &self.avoid).await
    }

    fn parallel(&self, task: Purpose) -> usize {
        self.inner.parallel(task)
    }
}

/// Sends every request to a model that may judge what `writer` ("provider:model") wrote: never
/// the writer itself, never a weaker model, never a light one (`providers::strength`). With
/// Sonnet writing that is Opus. When no such model can answer the request fails and says why;
/// it is never handed to a weaker one.
pub struct Judging<'a> {
    inner: &'a dyn ModelClient,
    writer: String,
}

impl<'a> Judging<'a> {
    #[must_use]
    pub fn new(inner: &'a dyn ModelClient, writer: String) -> Self {
        Self { inner, writer }
    }
}

#[async_trait]
impl ModelClient for Judging<'_> {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        self.inner.chat_judging(request, &self.writer).await
    }

    fn parallel(&self, task: Purpose) -> usize {
        self.inner.parallel(task)
    }
}

/// Asks one route step first (a pin) for every request that does not name one itself. The
/// caller decides what a failure of that step means: this never falls back on its own.
pub struct Pinned<'a> {
    inner: &'a dyn ModelClient,
    step: HopSpec,
}

impl<'a> Pinned<'a> {
    #[must_use]
    pub fn new(inner: &'a dyn ModelClient, step: HopSpec) -> Self {
        Self { inner, step }
    }
}

#[async_trait]
impl ModelClient for Pinned<'_> {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let pin = request.pin.clone().or_else(|| Some(self.step.clone()));
        self.inner.chat(ChatRequest { pin, ..request }).await
    }

    fn parallel(&self, task: Purpose) -> usize {
        self.inner.parallel(task)
    }
}

pub type ChatStream = Pin<Box<dyn Stream<Item = Result<ChatEvent, ModelError>> + Send>>;

#[async_trait]
pub trait ModelClient: Send + Sync {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError>;

    /// A description of a picture from a public post, including any text in it. Only the router
    /// can do this; a plain text model says so.
    async fn describe(&self, _image: &Image, _prompt: &str) -> Result<String, ModelError> {
        Err(ModelError::Unavailable(
            "this model cannot read images".to_owned(),
        ))
    }

    /// The same as [`Self::chat`], on any model but `avoid` ("provider:model"). Only the router
    /// has a choice to make; any other client answers as it would.
    async fn chat_avoiding(
        &self,
        request: ChatRequest<'_>,
        _avoid: &str,
    ) -> Result<ChatStream, ModelError> {
        self.chat(request).await
    }

    /// The same as [`Self::chat_avoiding`], for a judge of what `writer` wrote: also never on a
    /// model weaker than the writer. Only the router has a choice to make.
    async fn chat_judging(
        &self,
        request: ChatRequest<'_>,
        writer: &str,
    ) -> Result<ChatStream, ModelError> {
        self.chat_avoiding(request, writer).await
    }

    /// How many requests for `task` one piece of work may have in flight at once. More than one
    /// only where the route starts with a cloud model, which keeps its own limits; the local
    /// model takes one request at a time behind the GPU gate, so work for it goes one by one.
    fn parallel(&self, _task: Purpose) -> usize {
        1
    }
}
