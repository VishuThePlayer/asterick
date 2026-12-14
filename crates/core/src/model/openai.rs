//! Streaming client for OpenAI-compatible chat endpoints (`llama.cpp`, Ollama, Groq, `OpenAI`).

use std::collections::{BTreeMap, VecDeque};
use std::fmt::Display;

use async_trait::async_trait;
use eventsource_stream::{Event, EventStreamError, Eventsource};
use futures_util::{Stream, StreamExt, stream};
use serde::{Deserialize, Serialize};

use super::{
    ChatEvent, ChatRequest, ChatStream, FinishReason, Message, ModelClient, ModelError, Thinking,
    ToolCall, ToolSpec, Usage,
};

pub struct OpenAiClient {
    http: reqwest::Client,
    base_url: String,
    model: String,
    api_key: Option<String>,
    thinking: bool,
    reasoning_effort: Option<&'static str>,
}

impl OpenAiClient {
    /// `base_url` is the API root, e.g. `http://127.0.0.1:8080/v1`.
    pub fn new(
        http: reqwest::Client,
        base_url: impl Into<String>,
        model: impl Into<String>,
        api_key: Option<String>,
    ) -> Self {
        Self {
            http,
            base_url: base_url.into(),
            model: model.into(),
            api_key,
            thinking: true,
            reasoning_effort: None,
        }
    }

    /// Asks a hosted reasoning model (`gpt-oss` on Groq) to think briefly: its reasoning tokens
    /// count against `max_tokens` and rarely help short writing tasks.
    #[must_use]
    pub fn with_reasoning_effort(mut self, effort: &'static str) -> Self {
        self.reasoning_effort = Some(effort);
        self
    }

    /// Turns off reasoning on llama.cpp-served models whose chat template supports it (GLM,
    /// Qwen). Reasoning tokens count against `max_tokens` and rarely help short writing tasks.
    #[must_use]
    pub fn without_thinking(mut self) -> Self {
        self.thinking = false;
        self
    }
}

#[async_trait]
impl ModelClient for OpenAiClient {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let body = WireRequest {
            model: &self.model,
            messages: request.messages.iter().map(WireMessage::from).collect(),
            tools: request.tools.iter().map(WireTool::from).collect(),
            max_tokens: request.max_tokens,
            stream: true,
            stream_options: StreamOptions {
                include_usage: true,
            },
            response_format: request.json.then_some(ResponseFormat {
                kind: "json_object",
            }),
            // A chat's own level wins: off turns reasoning off, low or high turns it on.
            chat_template_kwargs: (!request
                .thinking
                .map_or(self.thinking, |level| level != Thinking::Off))
            .then_some(TemplateArgs {
                enable_thinking: false,
            }),
            reasoning_effort: self.reasoning_effort,
        };
        let url = format!("{}/chat/completions", self.base_url.trim_end_matches('/'));
        let mut builder = self.http.post(url).json(&body);
        if let Some(key) = &self.api_key {
            builder = builder.bearer_auth(key);
        }
        let response = builder.send().await?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(ModelError::Status {
                status: status.as_u16(),
                body,
            });
        }
        Ok(Box::pin(decode(response.bytes_stream().eventsource())))
    }
}

/// Turns server-sent chunks into [`ChatEvent`]s. Tool-call fragments are assembled by index and
/// released together with `Done` once the stream ends, because usage arrives after the finish
/// reason.
fn decode<S, E>(events: S) -> impl Stream<Item = Result<ChatEvent, ModelError>> + Send
where
    S: Stream<Item = Result<Event, EventStreamError<E>>> + Send + Unpin + 'static,
    E: Display,
{
    let decoder = Decoder {
        events,
        assembler: Assembler::default(),
        ready: VecDeque::new(),
    };
    stream::unfold(Some(decoder), |state| async move {
        let mut decoder = state?;
        loop {
            if let Some(event) = decoder.ready.pop_front() {
                return Some((Ok(event), Some(decoder)));
            }
            if decoder.assembler.closed {
                return None;
            }
            match decoder.events.next().await {
                None => decoder.close(),
                Some(Err(error)) => {
                    return Some((Err(ModelError::Stream(error.to_string())), None));
                }
                Some(Ok(event)) if event.data == "[DONE]" => decoder.close(),
                Some(Ok(event)) => match serde_json::from_str::<WireChunk>(&event.data) {
                    Ok(chunk) => decoder.assembler.absorb(chunk, &mut decoder.ready),
                    Err(error) => return Some((Err(error.into()), None)),
                },
            }
        }
    })
}

struct Decoder<S> {
    events: S,
    assembler: Assembler,
    ready: VecDeque<ChatEvent>,
}

impl<S> Decoder<S> {
    fn close(&mut self) {
        self.assembler.finish(&mut self.ready);
    }
}

#[derive(Default)]
struct Assembler {
    calls: BTreeMap<u32, PartialCall>,
    finish: Option<FinishReason>,
    usage: Option<Usage>,
    closed: bool,
}

#[derive(Default)]
struct PartialCall {
    id: String,
    name: String,
    arguments: String,
}

impl Assembler {
    fn absorb(&mut self, chunk: WireChunk, ready: &mut VecDeque<ChatEvent>) {
        if let Some(usage) = chunk.usage {
            self.usage = Some(Usage {
                prompt_tokens: usage.prompt_tokens,
                completion_tokens: usage.completion_tokens,
            });
        }
        for choice in chunk.choices {
            if let Some(text) = choice.delta.content.filter(|text| !text.is_empty()) {
                ready.push_back(ChatEvent::TextDelta(text));
            }
            for fragment in choice.delta.tool_calls.unwrap_or_default() {
                let call = self.calls.entry(fragment.index).or_default();
                if let Some(id) = fragment.id {
                    call.id = id;
                }
                if let Some(function) = fragment.function {
                    call.name
                        .push_str(function.name.as_deref().unwrap_or_default());
                    call.arguments
                        .push_str(function.arguments.as_deref().unwrap_or_default());
                }
            }
            if let Some(reason) = choice.finish_reason {
                self.finish = Some(match reason.as_str() {
                    "length" => FinishReason::Length,
                    "tool_calls" => FinishReason::ToolCalls,
                    _ => FinishReason::Stop,
                });
            }
        }
    }

    fn finish(&mut self, ready: &mut VecDeque<ChatEvent>) {
        self.closed = true;
        let has_calls = !self.calls.is_empty();
        for (index, call) in std::mem::take(&mut self.calls) {
            let id = if call.id.is_empty() {
                format!("call_{index}")
            } else {
                call.id
            };
            ready.push_back(ChatEvent::ToolCall(ToolCall {
                id,
                name: call.name,
                arguments: call.arguments,
            }));
        }
        let fallback = if has_calls {
            FinishReason::ToolCalls
        } else {
            FinishReason::Stop
        };
        ready.push_back(ChatEvent::Done {
            finish: self.finish.unwrap_or(fallback),
            usage: self.usage,
        });
    }
}

#[derive(Serialize)]
struct WireRequest<'a> {
    model: &'a str,
    messages: Vec<WireMessage<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tools: Vec<WireTool<'a>>,
    max_tokens: u32,
    stream: bool,
    stream_options: StreamOptions,
    #[serde(skip_serializing_if = "Option::is_none")]
    response_format: Option<ResponseFormat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    chat_template_kwargs: Option<TemplateArgs>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reasoning_effort: Option<&'static str>,
}

#[derive(Serialize)]
struct TemplateArgs {
    enable_thinking: bool,
}

#[derive(Serialize)]
struct ResponseFormat {
    #[serde(rename = "type")]
    kind: &'static str,
}

#[derive(Serialize)]
struct StreamOptions {
    include_usage: bool,
}

#[derive(Serialize)]
struct WireMessage<'a> {
    role: &'static str,
    content: &'a str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tool_calls: Vec<WireToolCall<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_call_id: Option<&'a str>,
}

impl<'a> From<&'a Message> for WireMessage<'a> {
    fn from(message: &'a Message) -> Self {
        let (role, tool_calls, tool_call_id) = match message {
            Message::System { .. } => ("system", Vec::new(), None),
            Message::User { .. } => ("user", Vec::new(), None),
            Message::Assistant { tool_calls, .. } => (
                "assistant",
                tool_calls.iter().map(WireToolCall::from).collect(),
                None,
            ),
            Message::Tool { tool_call_id, .. } => ("tool", Vec::new(), Some(tool_call_id.as_str())),
        };
        Self {
            role,
            content: message.text(),
            tool_calls,
            tool_call_id,
        }
    }
}

#[derive(Serialize)]
struct WireToolCall<'a> {
    id: &'a str,
    #[serde(rename = "type")]
    kind: &'static str,
    function: WireFunction<'a>,
}

impl<'a> From<&'a ToolCall> for WireToolCall<'a> {
    fn from(call: &'a ToolCall) -> Self {
        Self {
            id: &call.id,
            kind: "function",
            function: WireFunction {
                name: &call.name,
                arguments: &call.arguments,
            },
        }
    }
}

#[derive(Serialize)]
struct WireFunction<'a> {
    name: &'a str,
    arguments: &'a str,
}

#[derive(Serialize)]
struct WireTool<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    function: &'a ToolSpec,
}

impl<'a> From<&'a ToolSpec> for WireTool<'a> {
    fn from(spec: &'a ToolSpec) -> Self {
        Self {
            kind: "function",
            function: spec,
        }
    }
}

#[derive(Deserialize)]
struct WireChunk {
    #[serde(default)]
    choices: Vec<WireChoice>,
    usage: Option<WireUsage>,
}

#[derive(Deserialize)]
struct WireChoice {
    #[serde(default)]
    delta: WireDelta,
    finish_reason: Option<String>,
}

#[derive(Default, Deserialize)]
struct WireDelta {
    content: Option<String>,
    tool_calls: Option<Vec<WireToolCallDelta>>,
}

#[derive(Deserialize)]
struct WireToolCallDelta {
    index: u32,
    id: Option<String>,
    function: Option<WireFunctionDelta>,
}

#[derive(Deserialize)]
struct WireFunctionDelta {
    name: Option<String>,
    arguments: Option<String>,
}

#[derive(Deserialize)]
struct WireUsage {
    prompt_tokens: u32,
    completion_tokens: u32,
}

#[cfg(test)]
mod tests {
    use futures_util::TryStreamExt;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::model::Lane;

    async fn run(body: &str, status: u16) -> Result<Vec<ChatEvent>, ModelError> {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .respond_with(
                ResponseTemplate::new(status)
                    .insert_header("content-type", "text/event-stream")
                    .set_body_string(body),
            )
            .mount(&server)
            .await;
        let client = OpenAiClient::new(
            reqwest::Client::new(),
            format!("{}/v1", server.uri()),
            "m",
            None,
        );
        let messages = [Message::User {
            content: "hi".into(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 64,
            json: false,
            schema: None,
            lane: Lane::Background,
            label: "test",
            task: crate::model::Purpose::Other,
            pin: None,
            thinking: None,
        };
        client.chat(request).await?.try_collect().await
    }

    fn sse(chunks: &[&str]) -> String {
        chunks
            .iter()
            .map(|chunk| ["data: ", chunk, "\n\n"].concat())
            .collect()
    }

    #[tokio::test]
    async fn streams_text_then_done_with_usage() {
        let body = sse(&[
            r#"{"choices":[{"delta":{"content":"Hel"}}]}"#,
            r#"{"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}"#,
            r#"{"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}"#,
            "[DONE]",
        ]);
        let events = run(&body, 200).await.unwrap();
        assert_eq!(
            events,
            vec![
                ChatEvent::TextDelta("Hel".into()),
                ChatEvent::TextDelta("lo".into()),
                ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: Some(Usage {
                        prompt_tokens: 5,
                        completion_tokens: 2
                    }),
                },
            ]
        );
    }

    #[tokio::test]
    async fn assembles_fragmented_tool_calls() {
        let body = sse(&[
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"x_read_timeline","arguments":"{\"url\":"}}]}}]}"#,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"u\"}"}}]},"finish_reason":"tool_calls"}]}"#,
            "[DONE]",
        ]);
        let events = run(&body, 200).await.unwrap();
        assert_eq!(
            events,
            vec![
                ChatEvent::ToolCall(ToolCall {
                    id: "c1".into(),
                    name: "x_read_timeline".into(),
                    arguments: r#"{"url":"u"}"#.into(),
                }),
                ChatEvent::Done {
                    finish: FinishReason::ToolCalls,
                    usage: None
                },
            ]
        );
    }

    #[tokio::test]
    async fn reports_length_cutoff_without_done_marker() {
        let body = sse(&[r#"{"choices":[{"delta":{"content":"a"},"finish_reason":"length"}]}"#]);
        let events = run(&body, 200).await.unwrap();
        assert_eq!(
            events.last(),
            Some(&ChatEvent::Done {
                finish: FinishReason::Length,
                usage: None
            })
        );
    }

    #[tokio::test]
    async fn surfaces_http_errors_with_body() {
        let error = run("model not loaded", 503).await.unwrap_err();
        assert!(
            matches!(error, ModelError::Status { status: 503, ref body } if body == "model not loaded")
        );
    }
}
