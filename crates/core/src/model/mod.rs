//! Provider-neutral chat types and the [`ModelClient`] trait.

mod gate;
mod openai;

use std::pin::Pin;

use async_trait::async_trait;
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};

pub use gate::{GateEntry, GateSnapshot, GatedModel, Lane, Speed, SpeedState};
pub use openai::OpenAiClient;

use crate::providers::PrivacyConfig;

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
    /// Drafting a post from a story, with the user's profile and what he taught it.
    Post,
    /// Reviewing his decisions to learn his style.
    Learn,
    /// Studying public X posts only: his posted posts, the posts he answered, and draft text that
    /// is about to be public. Builds the voice profile and judges the offline test.
    Study,
    /// Reply options for someone else's public post.
    Reply,
    /// Quote drafts of someone else's public post.
    Quote,
    /// Describing an image from a public post.
    Vision,
    /// Vectors for public text.
    Embed,
    /// A scene for a short clip, written from a public post.
    Scene,
    /// Reading a job posting or a company page.
    JobRead,
    /// Job work that carries the profile, the resume or a form.
    JobPrivate,
    /// Anything that did not say what it is for; treated as private.
    Other,
}

impl Purpose {
    pub const ALL: [Self; 12] = [
        Self::Chat,
        Self::Post,
        Self::Learn,
        Self::Study,
        Self::Reply,
        Self::Quote,
        Self::Vision,
        Self::Embed,
        Self::Scene,
        Self::JobRead,
        Self::JobPrivate,
        Self::Other,
    ];

    /// Only the content of these may be sent to a cloud provider: public X posts, web pages and
    /// images. Everything else stays on the local model.
    #[must_use]
    pub fn is_public(self) -> bool {
        matches!(
            self,
            Self::Study
                | Self::Reply
                | Self::Quote
                | Self::Vision
                | Self::Embed
                | Self::Scene
                | Self::JobRead
        )
    }

    /// [`Self::is_public`], plus job-application data when the user has allowed it: the one
    /// named exceptions to the privacy rule (`[providers.privacy]`): job data, and original posts.
    #[must_use]
    pub fn may_leave(self, privacy: PrivacyConfig) -> bool {
        self.is_public()
            || (privacy.job_data_to_cloud && self == Self::JobPrivate)
            || (privacy.posts_to_cloud && self == Self::Post)
            || (privacy.learning_to_cloud && self == Self::Learn)
    }

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Post => "post",
            Self::Learn => "learn",
            Self::Study => "study",
            Self::Reply => "reply",
            Self::Quote => "quote",
            Self::Vision => "vision",
            Self::Embed => "embed",
            Self::Scene => "scene",
            Self::JobRead => "job_read",
            Self::JobPrivate => "job_private",
            Self::Other => "other",
        }
    }
}

/// A picture to be described.
pub struct Image {
    pub mime: String,
    pub bytes: Vec<u8>,
}

pub struct ChatRequest<'a> {
    pub messages: &'a [Message],
    pub tools: &'a [ToolSpec],
    pub max_tokens: u32,
    /// Constrain the reply to a single JSON object (`response_format: json_object`).
    pub json: bool,
    /// Where the request queues at the GPU gate.
    pub lane: Lane,
    /// What the work is, shown to whoever waits behind it.
    pub label: &'a str,
    /// What the work is for; it decides which providers may see it.
    pub task: Purpose,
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
    TextDelta(String),
    ToolCall(ToolCall),
    /// Always the last event. `usage` is absent when the provider does not report it.
    Done {
        finish: FinishReason,
        usage: Option<Usage>,
    },
}

#[derive(Debug, thiserror::Error)]
pub enum ModelError {
    #[error("model endpoint unreachable: {0}")]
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
    let request = ChatRequest {
        messages,
        tools: &[],
        max_tokens,
        json,
        lane: Lane::Background,
        label: "Model work",
        task: Purpose::Other,
    };
    let mut stream = model.chat(request).await?;
    let mut text = String::new();
    while let Some(event) = stream.next().await {
        match event? {
            ChatEvent::TextDelta(delta) => text.push_str(&delta),
            ChatEvent::ToolCall(_) => {}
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
/// request need not know where in the queue it belongs or which providers may see it.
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
        let (lane, label, task) = (self.lane, self.label, self.task);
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
}
