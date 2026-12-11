//! `OpenRouter`, an `OpenAI`-compatible API with free models. One plain request, one whole answer.
//! Reasoning models may spend their whole budget thinking and answer with nothing, which is a
//! failure here so the router moves on.

use async_trait::async_trait;
use serde_json::{Value, json};

use super::relay::{answer, picture_message, text_of, wire_messages};
use crate::model::{ChatRequest, ChatStream, Image, ModelClient, ModelError};

/// One model with one key. It has no `Debug`, so the key cannot be printed.
pub struct OpenRouterClient {
    http: reqwest::Client,
    url: String,
    model: String,
    key: String,
}

impl OpenRouterClient {
    pub fn new(http: reqwest::Client, base_url: &str, model: &str, key: String) -> Self {
        Self {
            http,
            url: format!("{}/chat/completions", base_url.trim_end_matches('/')),
            model: model.to_owned(),
            key,
        }
    }

    async fn send(
        &self,
        messages: Vec<Value>,
        max_tokens: u32,
        json_reply: bool,
    ) -> Result<ChatStream, ModelError> {
        let mut body =
            json!({ "model": self.model, "messages": messages, "max_tokens": max_tokens });
        if json_reply {
            body["response_format"] = json!({ "type": "json_object" });
        }
        let response = self
            .http
            .post(&self.url)
            .bearer_auth(&self.key)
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
        let text = reply["choices"][0]["message"]["content"]
            .as_str()
            .map(without_thoughts)
            .filter(|text| !text.is_empty())
            .ok_or_else(|| ModelError::Stream("openrouter answered with no text".to_owned()))?;
        Ok(answer(&reply, text))
    }
}

/// The answer without a leading `<think>` block. A block that never closes leaves nothing.
fn without_thoughts(text: &str) -> &str {
    let text = text.trim();
    match text.strip_prefix("<think>") {
        Some(rest) => rest
            .split_once("</think>")
            .map_or("", |(_, after)| after.trim()),
        None => text,
    }
}

#[async_trait]
impl ModelClient for OpenRouterClient {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        if !request.tools.is_empty() {
            return Err(ModelError::Unavailable(
                "openrouter takes no tools".to_owned(),
            ));
        }
        let messages = wire_messages(request.messages);
        self.send(messages, request.max_tokens, request.json).await
    }

    async fn describe(&self, image: &Image, prompt: &str) -> Result<String, ModelError> {
        let message = picture_message(image, prompt);
        Ok(text_of(self.send(vec![message], 400, false).await?).await)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_leading_think_block_is_stripped() {
        assert_eq!(without_thoughts("<think>hmm</think>\n\nanswer"), "answer");
        assert_eq!(without_thoughts("  plain "), "plain");
        assert_eq!(
            without_thoughts("a <think>x</think> b"),
            "a <think>x</think> b"
        );
        assert_eq!(without_thoughts("<think>never ends"), "");
    }
}
