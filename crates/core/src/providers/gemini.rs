//! Google's Gemini API: `generateContent` for text and pictures, `embedContent` for vectors.
//! The key goes in a header and nowhere else, and this type cannot be printed.

use std::sync::Arc;

use async_trait::async_trait;
use base64::Engine as _;
use futures_util::stream;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::model::{
    ChatEvent, ChatRequest, ChatStream, FinishReason, Image, Message, ModelClient, ModelError,
    Usage,
};

pub struct GeminiClient {
    http: reqwest::Client,
    base_url: String,
    key: String,
}

/// A finished answer.
pub struct Generated {
    pub text: String,
    pub usage: Option<Usage>,
    pub cut_off: bool,
}

#[derive(Deserialize)]
struct Response {
    #[serde(default)]
    candidates: Vec<Candidate>,
    #[serde(rename = "usageMetadata")]
    usage: Option<UsageMetadata>,
}

#[derive(Deserialize)]
struct Candidate {
    content: Option<Content>,
    #[serde(rename = "finishReason")]
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct Content {
    #[serde(default)]
    parts: Vec<Part>,
}

#[derive(Deserialize)]
struct Part {
    text: Option<String>,
    #[serde(default)]
    thought: bool,
}

#[derive(Deserialize)]
struct UsageMetadata {
    #[serde(default, rename = "promptTokenCount")]
    prompt: u32,
    #[serde(default, rename = "candidatesTokenCount")]
    candidates: u32,
    /// Reasoning is billed and limited as output.
    #[serde(default, rename = "thoughtsTokenCount")]
    thoughts: u32,
}

#[derive(Deserialize)]
struct Embedded {
    embedding: Embedding,
}

#[derive(Deserialize)]
struct Embedding {
    values: Vec<f32>,
}

impl GeminiClient {
    /// `base_url` is the API root, e.g. `https://generativelanguage.googleapis.com/v1beta`.
    pub fn new(http: reqwest::Client, base_url: impl Into<String>, key: impl Into<String>) -> Self {
        Self {
            http,
            base_url: base_url.into(),
            key: key.into(),
        }
    }

    async fn post(&self, model: &str, method: &str, body: &Value) -> Result<String, ModelError> {
        let url = format!(
            "{}/models/{model}:{method}",
            self.base_url.trim_end_matches('/')
        );
        let response = self
            .http
            .post(url)
            .header("x-goog-api-key", &self.key)
            .json(body)
            .send()
            .await?;
        let status = response.status();
        let text = response.text().await?;
        if status.is_success() {
            Ok(text)
        } else {
            Err(ModelError::Status {
                status: status.as_u16(),
                body: text,
            })
        }
    }

    /// One answer to `messages`, with `image` beside the last user message when there is one.
    pub async fn generate(
        &self,
        model: &str,
        messages: &[Message],
        max_tokens: u32,
        json_reply: bool,
        image: Option<&Image>,
    ) -> Result<Generated, ModelError> {
        let body = request_body(model, messages, max_tokens, json_reply, image);
        let text = self.post(model, "generateContent", &body).await?;
        let response: Response = serde_json::from_str(&text)?;
        let candidate = response.candidates.into_iter().next();
        let cut_off = candidate
            .as_ref()
            .and_then(|candidate| candidate.finish_reason.as_deref())
            == Some("MAX_TOKENS");
        let answer: String = candidate
            .and_then(|candidate| candidate.content)
            .map(|content| {
                content
                    .parts
                    .into_iter()
                    .filter(|part| !part.thought)
                    .filter_map(|part| part.text)
                    .collect()
            })
            .unwrap_or_default();
        if answer.is_empty() && !cut_off {
            return Err(ModelError::Stream(
                "Gemini returned no text (the answer was blocked or empty)".to_owned(),
            ));
        }
        Ok(Generated {
            text: answer,
            usage: response.usage.map(|usage| Usage {
                prompt_tokens: usage.prompt,
                completion_tokens: usage.candidates + usage.thoughts,
            }),
            cut_off,
        })
    }

    pub async fn embed(&self, model: &str, text: &str) -> Result<Vec<f32>, ModelError> {
        let body = json!({ "content": { "parts": [{ "text": text }] } });
        let answer = self.post(model, "embedContent", &body).await?;
        let embedded: Embedded = serde_json::from_str(&answer)?;
        Ok(embedded.embedding.values)
    }
}

fn request_body(
    model: &str,
    messages: &[Message],
    max_tokens: u32,
    json_reply: bool,
    image: Option<&Image>,
) -> Value {
    let system: Vec<&str> = messages
        .iter()
        .filter(|message| matches!(message, Message::System { .. }))
        .map(Message::text)
        .collect();
    let mut contents: Vec<Value> = messages
        .iter()
        .filter(|message| !matches!(message, Message::System { .. }))
        .map(|message| {
            let role = if matches!(message, Message::Assistant { .. }) {
                "model"
            } else {
                "user"
            };
            json!({ "role": role, "parts": [{ "text": message.text() }] })
        })
        .collect();
    if let Some(image) = image
        && let Some(parts) = contents
            .last_mut()
            .and_then(|content| content["parts"].as_array_mut())
    {
        parts.push(json!({ "inline_data": {
            "mime_type": image.mime,
            "data": base64::engine::general_purpose::STANDARD.encode(&image.bytes),
        }}));
    }
    let mut config = json!({ "maxOutputTokens": max_tokens });
    if json_reply {
        config["responseMimeType"] = json!("application/json");
    }
    // The 3.x models think before they answer, and the thinking is counted in the output limit.
    // Writing short posts gains nothing from it.
    if model.starts_with("gemini-3") {
        config["thinkingConfig"] = json!({ "thinkingLevel": "minimal" });
    }
    let mut body = json!({ "contents": contents, "generationConfig": config });
    if !system.is_empty() {
        body["systemInstruction"] = json!({ "parts": [{ "text": system.join("\n\n") }] });
    }
    body
}

/// One Gemini model as a [`ModelClient`], so a router can treat it like the local one. The answer
/// comes whole, not streamed: nobody watches a cloud answer arrive.
pub struct GeminiModel {
    client: Arc<GeminiClient>,
    model: String,
}

impl GeminiModel {
    #[must_use]
    pub fn new(client: Arc<GeminiClient>, model: impl Into<String>) -> Self {
        Self {
            client,
            model: model.into(),
        }
    }
}

#[async_trait]
impl ModelClient for GeminiModel {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let reply = self
            .client
            .generate(
                &self.model,
                request.messages,
                request.max_tokens,
                request.json,
                None,
            )
            .await?;
        let finish = if reply.cut_off {
            FinishReason::Length
        } else {
            FinishReason::Stop
        };
        let events = [
            Ok(ChatEvent::TextDelta(reply.text)),
            Ok(ChatEvent::Done {
                finish,
                usage: reply.usage,
            }),
        ];
        Ok(Box::pin(stream::iter(events)))
    }
}

#[cfg(test)]
mod tests {
    use futures_util::TryStreamExt;
    use wiremock::matchers::{body_partial_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::model::{Lane, Purpose};

    fn client(server: &MockServer) -> Arc<GeminiClient> {
        Arc::new(GeminiClient::new(
            reqwest::Client::new(),
            format!("{}/v1beta", server.uri()),
            "test-key",
        ))
    }

    fn answer(text: &str) -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({
            "candidates": [{ "content": { "parts": [
                { "text": "weighing it up", "thought": true },
                { "text": text }
            ]}, "finishReason": "STOP" }],
            "usageMetadata": { "promptTokenCount": 21, "candidatesTokenCount": 19,
                               "thoughtsTokenCount": 4 }
        }))
    }

    #[tokio::test]
    async fn text_goes_with_a_system_instruction_a_header_key_and_no_reasoning() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1beta/models/gemini-3.5-flash:generateContent"))
            .and(header("x-goog-api-key", "test-key"))
            .and(body_partial_json(json!({
                "systemInstruction": { "parts": [{ "text": "be brief" }] },
                "contents": [{ "role": "user", "parts": [{ "text": "hi" }] }],
                "generationConfig": {
                    "maxOutputTokens": 50,
                    "responseMimeType": "application/json",
                    "thinkingConfig": { "thinkingLevel": "minimal" }
                }
            })))
            .respond_with(answer("{\"a\":1}"))
            .mount(&server)
            .await;
        let model = GeminiModel::new(client(&server), "gemini-3.5-flash");
        let messages = [
            Message::System {
                content: "be brief".into(),
            },
            Message::User {
                content: "hi".into(),
            },
        ];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 50,
            json: true,
            lane: Lane::Background,
            label: "test",
            task: Purpose::Reply,
        };
        let events: Vec<_> = model
            .chat(request)
            .await
            .unwrap()
            .try_collect()
            .await
            .unwrap();
        // The thought is left out; reasoning counts as output tokens.
        assert_eq!(
            events,
            vec![
                ChatEvent::TextDelta("{\"a\":1}".into()),
                ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: Some(Usage {
                        prompt_tokens: 21,
                        completion_tokens: 23
                    })
                }
            ]
        );
    }

    #[tokio::test]
    async fn a_picture_travels_inline_beside_the_prompt() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(body_partial_json(json!({
                "contents": [{ "role": "user", "parts": [
                    { "text": "describe it" },
                    { "inline_data": { "mime_type": "image/png", "data": "AQID" } }
                ]}]
            })))
            .respond_with(answer("a cat"))
            .mount(&server)
            .await;
        let image = Image {
            mime: "image/png".into(),
            bytes: vec![1, 2, 3],
        };
        let messages = [Message::User {
            content: "describe it".into(),
        }];
        let reply = client(&server)
            .generate("gemini-3.5-flash-lite", &messages, 100, false, Some(&image))
            .await
            .unwrap();
        assert_eq!(reply.text, "a cat");
    }

    #[tokio::test]
    async fn errors_keep_their_status_and_vectors_come_back() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1beta/models/busy:generateContent"))
            .respond_with(ResponseTemplate::new(429).set_body_string("quota"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/v1beta/models/gemini-embedding-2:embedContent"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({ "embedding": { "values": [0.5, -0.25] } })),
            )
            .mount(&server)
            .await;
        let gemini = client(&server);
        let messages = [Message::User {
            content: "hi".into(),
        }];
        let error = gemini
            .generate("busy", &messages, 10, false, None)
            .await
            .err()
            .unwrap();
        assert!(matches!(error, ModelError::Status { status: 429, .. }));
        let vector = gemini.embed("gemini-embedding-2", "hello").await.unwrap();
        assert_eq!(vector, [0.5, -0.25]);
    }
}
