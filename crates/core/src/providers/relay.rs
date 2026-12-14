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
    /// The time Relay has for a Gemini web request, in ms: Asterick's own timeout less 30 s.
    deadline_ms: Option<u64>,
}

impl RelayClient {
    pub fn new(http: reqwest::Client, base_url: &str, caller: &str, target: &str) -> Self {
        Self {
            http,
            url: format!("{}/chat/completions", base_url.trim_end_matches('/')),
            caller: caller.to_owned(),
            target: target.to_owned(),
            thinking: None,
            deadline_ms: None,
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

    /// Sends a `deadline_ms` 30 s inside `timeout_seconds` (Asterick's wait) with a Gemini web
    /// target, so Relay, the jobs API and Comma each finish inside the layer above.
    #[must_use]
    pub fn with_deadline(mut self, timeout_seconds: u64) -> Self {
        if self.target.starts_with("gemini-web") {
            self.deadline_ms = Some(timeout_seconds.saturating_sub(30).max(30) * 1_000);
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

    /// What goes in the body's `thinking`: the chat's own level (Relay takes none, low and high,
    /// for Gemini web and for Claude), else the configured default, which only Gemini web has.
    fn thinking_for(&self, picked: Option<Thinking>) -> Option<String> {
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
        if let Some(deadline) = self.deadline_ms {
            // One id per request, end to end: a repeat is answered from Comma's record, never
            // typed into Gemini a second time, and Relay cancels it by this id.
            body["request_id"] = json!(format!("ast-{}", uuid::Uuid::new_v4().simple()));
            body["deadline_ms"] = json!(deadline);
        }
        let response = self
            .http
            .post(&self.url)
            .header("x-caller", &self.caller)
            .json(&body)
            .send()
            .await
            .map_err(|error| ModelError::from_relay(error, &self.url))?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(ModelError::Status {
                status: status.as_u16(),
                body: error_words(&body),
            });
        }
        let reply: Value = response.json().await?;
        parse(&reply)
    }
}

/// Relay's `{ "error": { "code", "message" } }` as "message (code)"; any other body as it is.
fn error_words(body: &str) -> String {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return body.to_owned();
    };
    let error = &value["error"];
    match (error["message"].as_str(), error["code"].as_str()) {
        (Some(message), Some(code)) => format!("{message} ({code})"),
        (Some(message), None) => message.to_owned(),
        _ => body.to_owned(),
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
    // Claude replies name a `provider`; a Gemini web reply's `model` says who answered, which is
    // the Gemini API ("gemini-api:...") when it stood in.
    let served = reply["provider"]
        .as_str()
        .or_else(|| reply["model"].as_str().filter(|model| model.starts_with("gemini-api:")))
        .unwrap_or("unknown")
        .to_owned();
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

    #[tokio::test]
    async fn a_closed_relay_port_says_relay_is_not_running() {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let client = RelayClient::new(
            reqwest::Client::new(),
            &format!("http://127.0.0.1:{port}/v1"),
            "asterick",
            "gemini-web:Neon",
        )
        .with_deadline(330);
        assert_eq!(client.deadline_ms, Some(300_000));
        let Err(error) = client.send(Vec::new(), 10, false, None).await else {
            panic!("a closed port answered");
        };
        let text = error.to_string();
        assert!(text.starts_with("Relay is not running (127.0.0.1:"), "{text}");
        assert!(!text.contains("GLM"));
    }

    #[test]
    fn relay_error_bodies_read_as_words() {
        let body = r#"{"error":{"message":"Gemini asked to sign in.","code":"not_logged_in"}}"#;
        assert_eq!(error_words(body), "Gemini asked to sign in. (not_logged_in)");
        assert_eq!(error_words("plain"), "plain");
    }

    #[test]
    fn a_stand_in_by_the_gemini_api_is_named() {
        let reply = json!({ "model": "gemini-api:gemini-3.1-flash-lite (gemini-web failed: timeout)", "choices": [{ "message": { "content": "hi" } }] });
        assert_eq!(parse(&reply).unwrap().1, "gemini-api:gemini-3.1-flash-lite (gemini-web failed: timeout)");
        let web = json!({ "model": "gemini-web:Neon", "choices": [{ "message": { "content": "hi" } }] });
        assert_eq!(parse(&web).unwrap().1, "unknown");
    }
}
