//! Relay, the local endpoint in front of Claude (Gemini, Groq and `OpenRouter` are called directly). One plain request, one
//! whole answer (Relay does not stream); the `provider` it reports is who actually answered.

use async_trait::async_trait;
use base64::Engine;
use futures_util::{StreamExt, stream};
use serde_json::{Value, json};

use crate::model::{
    ChatEvent, ChatRequest, ChatStream, FinishReason, Image, Message, ModelClient, ModelError,
    Thinking, Usage,
};

/// One Relay target, such as `claude:sonnet`.
pub struct RelayClient {
    http: reqwest::Client,
    url: String,
    caller: String,
    target: String,
    /// The thinking level sent with a Gemini web target; none for Claude.
    thinking: Option<String>,
}

impl RelayClient {
    pub fn new(http: reqwest::Client, base_url: &str, caller: &str, target: &str) -> Self {
        Self {
            http,
            url: format!("{}/chat/completions", base_url.trim_end_matches('/')),
            caller: caller.to_owned(),
            target: target.to_owned(),
            thinking: None,
        }
    }

    /// Sends `level` as Relay's `thinking` when the target is Gemini's web chat.
    #[must_use]
    pub fn with_thinking(mut self, level: &str) -> Self {
        if self.target.starts_with("gemini-web") && !level.trim().is_empty() {
            self.thinking = Some(level.trim().to_owned());
        }
        self
    }

    /// The answer as a stream, and the target Relay says served it.
    pub async fn chat_served(
        &self,
        request: ChatRequest<'_>,
    ) -> Result<(ChatStream, String), ModelError> {
        if !request.tools.is_empty() {
            return Err(ModelError::Unavailable("relay takes no tools".to_owned()));
        }
        let messages = wire_messages(request.messages);
        let thinking = self.thinking_for(request.thinking);
        self.send(messages, request.max_tokens, request.json, thinking)
            .await
    }

    /// What goes in the body's `thinking`: the chat's own level for a Gemini web target (Relay
    /// takes none, low and high), else the configured default. Claude takes none.
    fn thinking_for(&self, picked: Option<Thinking>) -> Option<String> {
        if !self.target.starts_with("gemini-web") {
            return None;
        }
        match picked {
            Some(Thinking::Off) => Some("none".to_owned()),
            Some(level) => Some(level.as_str().to_owned()),
            None => self.thinking.clone(),
        }
    }

    /// A picture and a question about it.
    pub async fn describe_served(
        &self,
        image: &Image,
        prompt: &str,
        max_tokens: u32,
    ) -> Result<(String, String), ModelError> {
        let message = picture_message(image, prompt);
        let (stream, served) = self
            .send(vec![message], max_tokens, false, self.thinking.clone())
            .await?;
        Ok((text_of(stream).await, served))
    }

    async fn send(
        &self,
        messages: Vec<Value>,
        max_tokens: u32,
        json_reply: bool,
        thinking: Option<String>,
    ) -> Result<(ChatStream, String), ModelError> {
        let mut body =
            json!({ "model": self.target, "messages": messages, "max_tokens": max_tokens });
        if json_reply {
            body["response_format"] = json!({ "type": "json_object" });
        }
        if let Some(level) = thinking {
            body["thinking"] = json!(level);
        }
        let response = self
            .http
            .post(&self.url)
            .header("x-caller", &self.caller)
            .json(&body)
            .send()
            .await?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(ModelError::Status {
                status: status.as_u16(),
                body,
            });
        }
        let reply: Value = response.json().await?;
        parse(&reply)
    }
}

/// Plain `OpenAI` chat messages.
pub(super) fn wire_messages(messages: &[Message]) -> Vec<Value> {
    messages
        .iter()
        .map(|message| {
            let role = match message {
                Message::System { .. } => "system",
                Message::Assistant { .. } => "assistant",
                Message::User { .. } | Message::Tool { .. } => "user",
            };
            json!({ "role": role, "content": message.text() })
        })
        .collect()
}

/// A user message with a question and a picture.
pub(super) fn picture_message(image: &Image, prompt: &str) -> Value {
    let data = base64::engine::general_purpose::STANDARD.encode(&image.bytes);
    let content = json!([
        { "type": "text", "text": prompt },
        { "type": "image_url", "image_url": { "url": format!("data:{};base64,{data}", image.mime) } },
    ]);
    json!({ "role": "user", "content": content })
}

/// The text of a finished answer.
pub(super) async fn text_of(stream: ChatStream) -> String {
    stream
        .fold(String::new(), |mut text, event| async move {
            if let Ok(ChatEvent::TextDelta(delta)) = event {
                text.push_str(&delta);
            }
            text
        })
        .await
}

/// The text, usage and serving target of an `OpenAI`-shaped reply.
fn parse(reply: &Value) -> Result<(ChatStream, String), ModelError> {
    let text = reply["choices"][0]["message"]["content"]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .ok_or_else(|| ModelError::Stream("relay answered with no text".to_owned()))?;
    let served = reply["provider"].as_str().unwrap_or("unknown").to_owned();
    Ok((answer(reply, text), served))
}

/// An `OpenAI`-shaped reply's usage and finish reason around its text.
pub(super) fn answer(reply: &Value, text: &str) -> ChatStream {
    let count = |name: &str| u32::try_from(reply["usage"][name].as_u64().unwrap_or(0)).unwrap_or(0);
    let usage = reply["usage"].is_object().then(|| Usage {
        prompt_tokens: count("prompt_tokens"),
        completion_tokens: count("completion_tokens"),
    });
    let finish = if reply["choices"][0]["finish_reason"] == "length" {
        FinishReason::Length
    } else {
        FinishReason::Stop
    };
    let events = [
        Ok(ChatEvent::TextDelta(text.to_owned())),
        Ok(ChatEvent::Done { finish, usage }),
    ];
    Box::pin(stream::iter(events))
}

#[async_trait]
impl ModelClient for RelayClient {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        self.chat_served(request).await.map(|(stream, _)| stream)
    }
}

#[cfg(test)]
mod tests {
    use futures_util::TryStreamExt;

    use super::*;

    #[tokio::test]
    async fn a_reply_becomes_text_usage_and_the_serving_target() {
        let reply = json!({
            "choices": [{ "message": { "content": "hi" }, "finish_reason": "stop" }],
            "usage": { "prompt_tokens": 7, "completion_tokens": 2 },
            "provider": "gemini:gemini-3.5-flash",
        });
        let (stream, served) = parse(&reply).unwrap();
        assert_eq!(served, "gemini:gemini-3.5-flash");
        let events: Vec<_> = stream.try_collect().await.unwrap();
        assert_eq!(events[0], ChatEvent::TextDelta("hi".into()));
        assert_eq!(
            events[1],
            ChatEvent::Done {
                finish: FinishReason::Stop,
                usage: Some(Usage {
                    prompt_tokens: 7,
                    completion_tokens: 2
                })
            }
        );
        assert!(parse(&json!({ "choices": [{ "message": { "content": null } }] })).is_err());
    }
}
