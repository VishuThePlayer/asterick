//! Provider-neutral chat types and the [`ModelClient`] trait.

mod gate;
mod openai;

use std::pin::Pin;

use async_trait::async_trait;
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};

pub use gate::{GateEntry, GateSnapshot, GatedModel, Lane, Speed, SpeedState};
pub use openai::OpenAiClient;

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

/// Sends everything it is asked to under one lane and label, so the code that builds a request
/// need not know where in the queue it belongs.
pub struct Labelled<'a> {
    inner: &'a dyn ModelClient,
    lane: Lane,
    label: &'static str,
}

impl<'a> Labelled<'a> {
    #[must_use]
    pub fn new(inner: &'a dyn ModelClient, lane: Lane, label: &'static str) -> Self {
        Self { inner, lane, label }
    }
}

#[async_trait]
impl ModelClient for Labelled<'_> {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let (lane, label) = (self.lane, self.label);
        self.inner
            .chat(ChatRequest {
                lane,
                label,
                ..request
            })
            .await
    }
}

pub type ChatStream = Pin<Box<dyn Stream<Item = Result<ChatEvent, ModelError>> + Send>>;

#[async_trait]
pub trait ModelClient: Send + Sync {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError>;
}
