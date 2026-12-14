//! Gemini's web chat straight through the jobs API's bridge to Comma (`comma:gemini-web:<name>`),
//! with no Relay in between, and AI Studio's chat the same way (`comma:aistudio:<api id>`). One
//! `POST /v1/gemini/chat` (or `/v1/aistudio/chat`) per request, streamed as server-sent events:
//! `progress` (where the request is), `delta` (text as it is written), then `done` (the whole
//! answer, authoritative) or `error`. Closing the connection cancels the request in Comma. The
//! client's [`Site`] decides the path, the model text, the thinking words and the files address;
//! the reader and the one retry are shared.
//!
//! The bridge owns turning messages into one prompt and the deadline ladder; this client sends
//! the messages and the whole budget, and waits 10 s longer than it.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use base64::Engine;
use eventsource_stream::{Event, Eventsource};
use futures_util::{Stream, StreamExt, stream};
use serde_json::{Value, json};

use super::config::{NeonConfig, Site, deadline_for};
use super::gemini_reply::{answer_text, gemini_notes, timings_line, typed_error};
use super::image::{
    Drawn, ImageAsk, ImageBytes, ImageClient, InputImage, MAX_COUNT, MAX_IMAGE_BYTES, Progress,
    checked,
};
use super::relay::wire_messages;
use crate::model::{
    ChatEvent, ChatRequest, ChatStream, FinishReason, ModelClient, ModelError, ProviderError,
    Thinking,
};

/// How one chat request is sent and read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct How {
    /// Hand the stream back at once, so progress and text show as they come. Otherwise the
    /// first text (or the failure) is waited for, so a failure before any text lets the route
    /// try its next step.
    pub live: bool,
    /// Show no text until the end: the prompt carried the tool protocol, and a final answer
    /// that differs from the streamed one must not slip a tool block past the reader.
    pub buffered: bool,
    /// `user` for a chat, `auto` for work nobody watches. Comma can only lower a caller's own.
    pub priority: &'static str,
    /// Ground the answer in Google Search. AI Studio only; nothing asks for it yet.
    pub search: bool,
}

/// One web chat model through the bridge, such as `gemini-web:Neon` or `aistudio:gemini-4-neon`.
#[derive(Clone)]
pub struct CommaClient {
    http: reqwest::Client,
    /// Gemini web or AI Studio.
    site: Site,
    /// The jobs API root, `http://127.0.0.1:8787/v1`.
    base: String,
    client: String,
    /// The name in Gemini's picker (empty leaves the bridge's default), or AI Studio's API id.
    model: String,
    /// The level sent when the chat picked none.
    thinking: Option<&'static str>,
    deadline_ms: u64,
}

/// Gemini web's levels for a configured or picked word; `None` leaves the tab's own.
fn level_word(word: &str) -> Option<&'static str> {
    match word.trim() {
        "low" | "minimal" => Some("low"),
        "medium" => Some("medium"),
        "high" | "xhigh" => Some("high"),
        _ => None,
    }
}

/// AI Studio's levels for a configured or picked word. Off is a word of its own (the model's
/// least, minimal where it cannot stop thinking): the page's default differs per model, so a
/// level is always sent.
fn aistudio_word(word: &str) -> Option<&'static str> {
    match word.trim() {
        "off" | "none" | "minimal" => Some("off"),
        "low" => Some("low"),
        "medium" => Some("medium"),
        "high" | "xhigh" => Some("high"),
        _ => None,
    }
}

/// The step's model as Gemini's picker names it: `gemini-web:Neon` is `Neon`.
fn picker_name(target: &str) -> String {
    target
        .strip_prefix("gemini-web")
        .map_or(target, |rest| rest.trim_start_matches(':'))
        .to_owned()
}

/// The model text a site's request carries: Gemini's picker name, or AI Studio's API id
/// (`aistudio:gemini-4-neon` is `gemini-4-neon`).
fn model_text(site: Site, target: &str) -> String {
    match site {
        Site::GeminiWeb => picker_name(target),
        Site::AiStudio => target.strip_prefix("aistudio:").unwrap_or(target).to_owned(),
    }
}

/// The bridge's route for one site's chat, under the API root.
fn chat_path(site: Site) -> &'static str {
    match site {
        Site::GeminiWeb => "/gemini/chat",
        Site::AiStudio => "/aistudio/chat",
    }
}

/// Where the bridge serves a picture it saved under `client`: by its file name only.
fn file_url(site: Site, base: &str, client: &str, path: &str) -> String {
    let name = Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(path);
    let files = match site {
        Site::GeminiWeb => "gemini-files",
        Site::AiStudio => "aistudio-files",
    };
    format!("{base}/comma/{files}/{client}/{name}")
}

/// A new id for one request, end to end: a repeat is answered from Comma's record, never typed
/// into Gemini twice, and the bridge cancels by it.
fn request_id(prefix: &str) -> String {
    format!("{prefix}-{}", uuid::Uuid::new_v4().simple())
}

/// The bridge not answering at all: it carries Neon to Comma, so say so.
fn bridge_down(error: &reqwest::Error, base: &str) -> ModelError {
    if error.is_timeout() {
        return ModelError::Timeout(0);
    }
    if !error.is_connect() {
        return ModelError::Stream(error.to_string());
    }
    let at = reqwest::Url::parse(base)
        .ok()
        .and_then(|url| {
            Some(format!(
                "{}:{}",
                url.host_str()?,
                url.port_or_known_default()?
            ))
        })
        .unwrap_or_else(|| base.to_owned());
    ModelError::Provider(Box::new(ProviderError {
        status: 503,
        code: "bridge_down".to_owned(),
        message: format!(
            "The jobs API is not running ({at}); it carries Neon to Comma. Start it from Settings \u{2192} System."
        ),
        action: Some("start_comma".to_owned()),
        ..ProviderError::default()
    }))
}

/// A refused request: the bridge's typed `{ ok: false, error }` body, an older bridge with no
/// such route, or the status and words.
fn refused(site: Site, status: u16, body: &str) -> ModelError {
    if let Ok(value) = serde_json::from_str::<Value>(body)
        && value["error"]["code"].is_string()
    {
        let mut typed = typed_error(&value["error"]);
        typed.status = status;
        return ModelError::Provider(Box::new(typed));
    }
    if status == 404 {
        let message = match site {
            Site::GeminiWeb => "The jobs API has no /v1/gemini/chat (an older build). Restart it on the new build, or set [neon] via = \"relay\".",
            Site::AiStudio => "The jobs API has no /v1/aistudio/chat (an older build). Restart it on the new build, or pick a Gemini web model.",
        };
        return ModelError::Provider(Box::new(ProviderError {
            status,
            code: "bridge_old".to_owned(),
            message: message.to_owned(),
            ..ProviderError::default()
        }));
    }
    ModelError::Status {
        status,
        body: body.chars().take(400).collect(),
    }
}

impl CommaClient {
    /// The client for `target` (`gemini-web:Neon`, `aistudio:gemini-4-neon`) on `site`.
    #[must_use]
    pub fn new(http: reqwest::Client, neon: &NeonConfig, site: Site, target: &str) -> Self {
        Self {
            http,
            site,
            base: neon.bridge.trim_end_matches('/').to_owned(),
            client: neon.client.clone(),
            model: model_text(site, target),
            thinking: None,
            deadline_ms: neon.deadline_ms(),
        }
    }

    /// Sends `level` when the chat picked none (`[providers.relay] gemini_thinking`).
    #[must_use]
    pub fn with_thinking(mut self, level: &str) -> Self {
        self.thinking = self.word(level);
        self
    }

    /// Waits `timeout_seconds` for one request, the bridge given 10 s less (`[aistudio]`).
    #[must_use]
    pub fn with_timeout(mut self, timeout_seconds: u64) -> Self {
        self.deadline_ms = deadline_for(timeout_seconds);
        self
    }

    /// The site's word for a level.
    fn word(&self, level: &str) -> Option<&'static str> {
        match self.site {
            Site::GeminiWeb => level_word(level),
            Site::AiStudio => aistudio_word(level),
        }
    }

    /// How long this client waits for one request: the bridge's budget and 10 s.
    #[must_use]
    pub fn wait(&self) -> Duration {
        Duration::from_millis(self.deadline_ms + 10_000)
    }

    /// The level a request carries: the chat's own, else the default. Off leaves Gemini web's
    /// tab at its own and is sent to AI Studio as `off`.
    fn level(&self, picked: Option<Thinking>) -> Option<&'static str> {
        match (self.site, picked) {
            (Site::GeminiWeb, Some(Thinking::Off)) => None,
            (_, Some(level)) => self.word(level.as_str()),
            (_, None) => self.thinking,
        }
    }

    /// A saved picture's path as the address the bridge serves it at, for this client.
    fn files(&self) -> impl Fn(&str) -> String + Send + 'static {
        let (site, base, client) = (self.site, self.base.clone(), self.client.clone());
        move |path: &str| file_url(site, &base, &client, path)
    }

    /// The request body for `/v1/gemini/chat` or `/v1/aistudio/chat`.
    fn body(&self, request: &ChatRequest<'_>, how: How, id: &str) -> Value {
        if self.site == Site::AiStudio {
            return self.aistudio_body(request, how, id);
        }
        let mut body = json!({
            "client": self.client,
            "request_id": id,
            "messages": wire_messages(request.messages),
            "mode": "text",
            "priority": how.priority,
            "deadline_ms": self.deadline_ms,
            "stream": true,
        });
        if !self.model.is_empty() {
            body["model"] = json!(self.model);
        }
        if let Some(level) = self.level(request.thinking) {
            body["thinking"] = json!(level);
        }
        body
    }

    /// The body for `/v1/aistudio/chat`: stateless (the bridge lifts the system message into
    /// System instructions and flattens the rest into one prompt in a new chat), the model always
    /// named and the level always set. A fixed JSON shape goes as `schema` with `json: true`: the
    /// bridge sets Structured outputs, checks the reply against it, and fails `bad_json`.
    /// `jobs/apps/api/test/fixtures/asterick-aistudio-chat.json` and `-schema.json` hold one
    /// each, posted by the bridge's contract test.
    fn aistudio_body(&self, request: &ChatRequest<'_>, how: How, id: &str) -> Value {
        let mut body = json!({
            "client": self.client,
            "request_id": id,
            "messages": wire_messages(request.messages),
            "mode": "text",
            "model": self.model,
            "priority": how.priority,
            "deadline_ms": self.deadline_ms,
            "stream": true,
            "search": how.search,
        });
        if let Some(level) = self.level(request.thinking) {
            body["thinking"] = json!(level);
        }
        if let Some(schema) = request.schema {
            body["json"] = json!(true);
            body["schema"] = schema.clone();
        }
        body
    }

    /// Opens the request; the response is the event stream (or the bridge's refusal).
    async fn open(&self, body: &Value) -> Result<reqwest::Response, ModelError> {
        let url = format!("{}{}", self.base, chat_path(self.site));
        // The bridge refuses a call without `x-asterick: 1` (403 MISSING_HEADER), as it does for
        // every caller.
        let response = crate::bridge::for_job_engine(self.http.post(&url))
            .header("accept", "text/event-stream")
            .timeout(self.wait())
            .json(body)
            .send()
            .await
            .map_err(|error| match bridge_down(&error, &self.base) {
                ModelError::Timeout(_) => ModelError::Timeout(self.wait().as_secs()),
                other => other,
            })?;
        let status = response.status();
        if !status.is_success() {
            let text = response.text().await.unwrap_or_default();
            return Err(refused(self.site, status.as_u16(), &text));
        }
        Ok(response)
    }

    /// One chat request, read as `how` says.
    ///
    /// # Errors
    ///
    /// The bridge's or Comma's typed failure, a timeout, or a stream that broke off.
    pub async fn chat_with(
        &self,
        request: ChatRequest<'_>,
        how: How,
    ) -> Result<ChatStream, ModelError> {
        let id = request_id("ast");
        let body = self.body(&request, how, &id);
        let asked = self.level(request.thinking).map(str::to_owned);
        let stream = self.request(&body, how, asked.clone()).await?;
        let stream = once_more(self.clone(), body, how, asked, stream);
        if how.live {
            return Ok(stream);
        }
        first_text(stream).await
    }

    /// Sends one body and reads its answer as events.
    async fn request(
        &self,
        body: &Value,
        how: How,
        asked: Option<String>,
    ) -> Result<ChatStream, ModelError> {
        let response = self.open(body).await?;
        let json_reply = !response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|kind| kind.starts_with("text/event-stream"));
        let reader = Reader {
            streamed: String::new(),
            buffered: how.buffered,
            asked,
            files: self.files(),
            ended: false,
        };
        let stream: ChatStream = if json_reply {
            // A bridge that answered in one body (stream refused): read it whole.
            let value: Value = response.json().await?;
            let events = reader.whole(&value);
            Box::pin(stream::iter(events))
        } else {
            let wait = self.wait();
            Box::pin(read_events(
                response.bytes_stream().eventsource(),
                reader,
                tokio::time::Instant::now() + wait,
                wait.as_secs(),
            ))
        };
        Ok(stream)
    }
}

/// Failures that are a refusal or a limit: the same request again would meet the same answer.
const NOT_AGAIN: [&str; 22] = [
    "bad_args",
    "forbidden_caller",
    "site_not_allowed",
    "not_logged_in",
    "wrong_account",
    "quota",
    "refused",
    "model_not_found",
    "captcha",
    "captcha_paused",
    "backoff",
    "busy",
    "hourly_cap",
    "daily_cap",
    "cancelled",
    "needs_confirmation",
    "comma_offline",
    "bridge_down",
    "chat_changed",
    "chat_gone",
    "chat_full",
    // The reply did not parse or did not fit the schema: the route's next step is asked instead.
    "bad_json",
];

/// A failure Comma raised before the prompt reached Gemini that is not a refusal: worth one
/// more try with a new request id (a repeated id is answered from its first run).
fn unsent(error: &ModelError) -> bool {
    error
        .typed()
        .is_some_and(|typed| typed.sent == Some(false) && !NOT_AGAIN.contains(&typed.code.as_str()))
}

/// `body` with a new request id.
fn renewed(body: &Value) -> Value {
    let mut body = body.clone();
    body["request_id"] = json!(request_id("ast"));
    body
}

/// The stream, tried once more in place when it fails before any text with a failure that
/// typed nothing (`sent: false`). Never after a send: the prompt is never typed twice.
fn once_more(
    client: CommaClient,
    body: Value,
    how: How,
    asked: Option<String>,
    stream: ChatStream,
) -> ChatStream {
    struct Again {
        client: CommaClient,
        body: Value,
        how: How,
        asked: Option<String>,
        stream: ChatStream,
        tried: bool,
        texted: bool,
    }
    let state = Again { client, body, how, asked, stream, tried: false, texted: false };
    Box::pin(stream::unfold(Some(state), |state| async move {
        let mut state = state?;
        loop {
            match state.stream.next().await {
                None => return None,
                Some(Err(error)) if !state.tried && !state.texted && unsent(&error) => {
                    state.tried = true;
                    tracing::warn!(%error, "neon failed before its send; trying once more");
                    let body = renewed(&state.body);
                    match state.client.request(&body, state.how, state.asked.clone()).await {
                        Ok(next) => state.stream = next,
                        Err(error) => return Some((Err(error), None)),
                    }
                }
                Some(item) => {
                    state.texted |= matches!(item, Ok(ChatEvent::TextDelta(_) | ChatEvent::TextReplace(_)));
                    let ended = item.is_err();
                    return Some((item, (!ended).then_some(state)));
                }
            }
        }
    }))
}

/// The pages Gemini's answer cites (`sources: [{ title, url }]`), http and https only, at most 12.
fn sources_of(result: &Value) -> Vec<crate::model::Source> {
    result["sources"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|item| {
                    let url = item["url"].as_str()?;
                    (url.starts_with("https://") || url.starts_with("http://")).then(|| {
                        crate::model::Source {
                            title: item["title"].as_str().unwrap_or(url).to_owned(),
                            url: url.to_owned(),
                        }
                    })
                })
                .take(12)
                .collect()
        })
        .unwrap_or_default()
}

/// The structured answer AI Studio's code viewer held (`json`, checked against the schema by the
/// bridge), as the text it stands for. It wins over the page text, which may wrap or cut it.
fn json_text(result: &Value) -> Option<String> {
    match &result["json"] {
        Value::Null => None,
        Value::String(text) if text.trim().is_empty() => None,
        Value::String(text) => Some(text.clone()),
        value => Some(value.to_string()),
    }
}

/// Waits for the first text, end or failure, dropping the progress before it: a failure before
/// any text comes back as the error, so the route can try its next step.
async fn first_text(mut stream: ChatStream) -> Result<ChatStream, ModelError> {
    // Notes (a failed first try's timings) wait for the answer they go with.
    let mut notes = Vec::new();
    loop {
        match stream.next().await {
            None => {
                return Err(ModelError::Stream(
                    "the bridge ended the stream with no answer".to_owned(),
                ));
            }
            Some(Err(error)) => return Err(error),
            Some(Ok(ChatEvent::Progress { .. })) => {}
            Some(Ok(note @ ChatEvent::Note { .. })) => notes.push(Ok(note)),
            Some(Ok(event)) => {
                notes.push(Ok(event));
                return Ok(Box::pin(stream::iter(notes).chain(stream)));
            }
        }
    }
}

/// What has been read of one answer.
struct Reader<F> {
    /// The text shown so far.
    streamed: String,
    buffered: bool,
    /// The thinking level the request named, for the "not applied" note.
    asked: Option<String>,
    /// A saved picture's path as the address to fetch it from.
    files: F,
    ended: bool,
}

impl<F: Fn(&str) -> String> Reader<F> {
    /// One server-sent event as chat events.
    fn absorb(&mut self, event: &Event) -> Vec<Result<ChatEvent, ModelError>> {
        let data: Value = serde_json::from_str(&event.data).unwrap_or(Value::Null);
        match event.event.as_str() {
            "progress" => data["stage"]
                .as_str()
                .map(|stage| {
                    Ok(ChatEvent::Progress {
                        stage: stage.to_owned(),
                        ahead: data["ahead"].as_u64().and_then(|n| u32::try_from(n).ok()),
                    })
                })
                .into_iter()
                .collect(),
            "delta" => {
                let text = data["text"].as_str().unwrap_or_default();
                if self.buffered || text.is_empty() {
                    return Vec::new();
                }
                // Gemini rewrote text already sent: the bridge sends it all again, once.
                if data["reset"] == true {
                    text.clone_into(&mut self.streamed);
                    return vec![Ok(ChatEvent::TextReplace(text.to_owned()))];
                }
                self.streamed.push_str(text);
                vec![Ok(ChatEvent::TextDelta(text.to_owned()))]
            }
            "done" => {
                self.ended = true;
                self.finish(&data)
            }
            "error" => {
                self.ended = true;
                let mut out = Vec::new();
                // A failure carries its timings too: kept with the turn, so it can be proven.
                let timings = timings_line(&data);
                tracing::warn!(
                    code = data["code"].as_str().unwrap_or_default(),
                    stage = data["stage"].as_str().unwrap_or_default(),
                    sent = ?data["sent"].as_bool(),
                    since_send_ms = ?data["since_send_ms"].as_u64(),
                    streaming = ?data["streaming"].as_bool(),
                    thinking = ?data["thinking"].as_bool(),
                    prompt_chars = ?data["prompt_chars"].as_u64(),
                    composer_chars = ?data["composer_chars"].as_u64(),
                    type_via = data["type_via"].as_str().unwrap_or_default(),
                    paths = %data["paths"],
                    timings = timings.as_deref().unwrap_or_default(),
                    "neon failed"
                );
                if let Some(line) = timings {
                    let stage = data["stage"].as_str().map_or_else(String::new, |stage| format!("failed at {stage}, "));
                    out.push(Ok(ChatEvent::Note { code: "timings".to_owned(), text: format!("{stage}{line}") }));
                }
                out.push(Err(ModelError::Provider(Box::new(typed_error(&data)))));
                out
            }
            _ => Vec::new(),
        }
    }

    /// The end of an answer from the bridge's result: the rest of the text (or all of it again
    /// when it was rewritten), the notes, the pictures, then `Done`.
    fn finish(&mut self, result: &Value) -> Vec<Result<ChatEvent, ModelError>> {
        let text = json_text(result).unwrap_or_else(|| answer_text(result));
        let pictures: Vec<String> = result["images"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(Value::as_str)
                    .map(&self.files)
                    .collect()
            })
            .unwrap_or_default();
        if text.trim().is_empty() && pictures.is_empty() {
            return vec![Err(ModelError::Stream(
                "Gemini web answered with no text".to_owned(),
            ))];
        }
        let mut out = Vec::new();
        if let Some(rest) = text.strip_prefix(self.streamed.as_str()) {
            if !rest.is_empty() {
                out.push(Ok(ChatEvent::TextDelta(rest.to_owned())));
            }
        } else {
            out.push(Ok(ChatEvent::TextReplace(text.clone())));
        }
        self.streamed = text;
        out.extend(
            gemini_notes(result, self.asked.as_deref())
                .into_iter()
                .map(Ok),
        );
        if let Some(line) = timings_line(result) {
            tracing::info!(
                timings = line,
                request = result["request_id"].as_str().unwrap_or_default(),
                "neon timings"
            );
            out.push(Ok(ChatEvent::Note {
                code: "timings".to_owned(),
                text: line,
            }));
        }
        if !pictures.is_empty() {
            out.push(Ok(ChatEvent::Images(pictures)));
        }
        let sources = sources_of(result);
        if !sources.is_empty() {
            out.push(Ok(ChatEvent::Sources(sources)));
        }
        let finish = if result["finish"] == "length" {
            FinishReason::Length
        } else {
            FinishReason::Stop
        };
        out.push(Ok(ChatEvent::Done {
            finish,
            usage: None,
        }));
        out
    }

    /// A whole `{ ok, result | error }` body.
    fn whole(mut self, value: &Value) -> Vec<Result<ChatEvent, ModelError>> {
        if value["ok"] == true && value["result"].is_object() {
            return self.finish(&value["result"]);
        }
        vec![Err(ModelError::Provider(Box::new(typed_error(
            &value["error"],
        ))))]
    }
}

/// The bridge's events as chat events, until `done` or `error`, or the client's own deadline.
fn read_events<S, E, F>(
    events: S,
    reader: Reader<F>,
    deadline: tokio::time::Instant,
    wait_secs: u64,
) -> impl Stream<Item = Result<ChatEvent, ModelError>> + Send
where
    S: Stream<Item = Result<Event, eventsource_stream::EventStreamError<E>>>
        + Send
        + Unpin
        + 'static,
    E: std::fmt::Display,
    F: Fn(&str) -> String + Send + 'static,
{
    let state = (events, reader, VecDeque::new());
    stream::unfold(Some(state), move |state| async move {
        let (mut events, mut reader, mut ready) = state?;
        loop {
            if let Some(event) = ready.pop_front() {
                return Some((event, Some((events, reader, ready))));
            }
            if reader.ended {
                return None;
            }
            match tokio::time::timeout_at(deadline, events.next()).await {
                Err(_) => return Some((Err(ModelError::Timeout(wait_secs)), None)),
                Ok(None) => {
                    return Some((
                        Err(ModelError::Stream(
                            "the bridge closed the stream before the answer ended".to_owned(),
                        )),
                        None,
                    ));
                }
                Ok(Some(Err(error))) => {
                    return Some((Err(ModelError::Stream(error.to_string())), None));
                }
                Ok(Some(Ok(event))) => ready.extend(reader.absorb(&event)),
            }
        }
    })
}

#[async_trait]
impl ModelClient for CommaClient {
    async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
        let how = How {
            live: false,
            buffered: !request.task.is_chat(),
            priority: if request.task.is_chat() {
                "user"
            } else {
                "auto"
            },
            search: false,
        };
        self.chat_with(request, how).await
    }
}

/// The site's name in a sentence about a picture.
fn site_name(site: Site) -> &'static str {
    match site {
        Site::GeminiWeb => "Gemini",
        Site::AiStudio => "AI Studio",
    }
}

/// AI Studio's picture model that has the background setting and 2K; the other draws at 1K
/// with the page's own background.
const NANO_BANANA_3: &str = "gemini-nano-banana-3";

/// Pictures through the bridge on the image route: Gemini web (`comma:gemini-web`) or AI Studio
/// (`comma:aistudio:gemini-nano-banana-3`, `comma:aistudio:gemini-3.1-flash-image`). One request
/// per picture, each `mode: "image"`; the files are read from the bridge, where Comma's pictures
/// were saved, with no copy in between. The [`Site`] decides the path, the model text, the
/// picture settings sent and the files address.
pub struct CommaImages {
    http: reqwest::Client,
    site: Site,
    base: String,
    client: String,
    /// Gemini's picker name (empty leaves the bridge's default), or AI Studio's API id.
    model: String,
    /// The last stage of each running request, by its id, from its event stream.
    stages: Arc<Mutex<HashMap<String, Progress>>>,
}

impl CommaImages {
    #[must_use]
    pub fn new(http: reqwest::Client, neon: &NeonConfig, site: Site, target: &str) -> Self {
        Self {
            http,
            site,
            base: neon.bridge.trim_end_matches('/').to_owned(),
            client: neon.client.clone(),
            model: model_text(site, target),
            stages: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn data_url(image: &InputImage) -> String {
        let data = base64::engine::general_purpose::STANDARD.encode(&image.bytes);
        format!("data:{};base64,{data}", image.mime)
    }

    /// The request body for one picture. On AI Studio the aspect ratio is a real setting (the
    /// page takes the nearest it offers), the resolution is always sent (2K only when asked, on
    /// Nano Banana 3), and the background only when asked, on Nano Banana 3.
    /// `jobs/apps/api/test/fixtures/asterick-aistudio-image.json` holds one, posted by the
    /// bridge's contract test.
    fn body(&self, ask: &ImageAsk, id: &str) -> Value {
        let images: Vec<String> = ask
            .from
            .iter()
            .chain(&ask.references)
            .map(Self::data_url)
            .collect();
        let mut body = json!({
            "client": self.client,
            "request_id": id,
            "prompt": ask.prompt,
            "mode": "image",
            "images": images,
            "priority": "user",
            "deadline_ms": ask.deadline_ms.max(40_000),
            "stream": true,
        });
        if !self.model.is_empty() {
            body["model"] = json!(self.model);
        }
        if let Some(aspect) = &ask.aspect {
            body["aspect_ratio"] = json!(aspect);
        }
        if self.site == Site::AiStudio {
            let full = self.model == NANO_BANANA_3;
            let resolution = match ask.resolution.as_deref() {
                Some("2K") if full => "2K",
                _ => "1K",
            };
            body["resolution"] = json!(resolution);
            if let Some(background) = ask.background.as_deref().filter(|_| full) {
                body["background"] = json!(background);
            }
        }
        body
    }

    /// The step that drew, as the `chat_images` row names it.
    fn step(&self) -> String {
        match (self.site, self.model.is_empty()) {
            (Site::GeminiWeb, true) => "comma:gemini-web".to_owned(),
            (Site::GeminiWeb, false) => format!("comma:gemini-web:{}", self.model),
            (Site::AiStudio, _) => format!("comma:aistudio:{}", self.model),
        }
    }

    /// One picture: its address, or why it was not made.
    async fn draw_one(&self, ask: &ImageAsk, id: String) -> Result<String, ModelError> {
        let body = self.body(ask, &id);
        let client = CommaClient {
            http: self.http.clone(),
            site: self.site,
            base: self.base.clone(),
            client: self.client.clone(),
            model: self.model.clone(),
            thinking: None,
            deadline_ms: ask.deadline_ms.max(40_000),
        };
        let response = client.open(&body).await?;
        let wait = client.wait();
        let reader = Reader {
            streamed: String::new(),
            buffered: true,
            asked: None,
            files: client.files(),
            ended: false,
        };
        let mut events = Box::pin(read_events(
            response.bytes_stream().eventsource(),
            reader,
            tokio::time::Instant::now() + wait,
            wait.as_secs(),
        ));
        let mut said = String::new();
        let mut path = None;
        while let Some(event) = events.next().await {
            match event? {
                ChatEvent::Progress { stage, ahead } => {
                    self.stages
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .insert(id.clone(), Progress { stage, ahead });
                }
                ChatEvent::TextDelta(text) | ChatEvent::TextReplace(text) => said = text,
                ChatEvent::Images(paths) => path = paths.into_iter().next(),
                _ => {}
            }
        }
        self.stages
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id);
        path.ok_or_else(|| {
            ModelError::Provider(Box::new(ProviderError {
                status: 422,
                code: "no_image".to_owned(),
                message: format!("{} made no picture.", site_name(self.site)),
                detail: Some(said.trim().to_owned()).filter(|said| !said.is_empty()),
                ..ProviderError::default()
            }))
        })
    }
}

#[async_trait]
impl ImageClient for CommaImages {
    async fn generate(&self, ask: &ImageAsk) -> Result<Drawn, ModelError> {
        let count = ask.count.clamp(1, MAX_COUNT);
        let draws = (0..count).map(|n| self.draw_one(ask, format!("{}-{n}", ask.request_id)));
        // AI Studio draws one picture a run, so n pictures are n runs, one after the other.
        let results = match self.site {
            Site::GeminiWeb => futures_util::future::join_all(draws).await,
            Site::AiStudio => {
                let mut results = Vec::new();
                for draw in draws {
                    results.push(draw.await);
                }
                results
            }
        };
        let mut urls = Vec::new();
        let mut missing = Vec::new();
        let mut first_error = None;
        for result in results {
            match result {
                Ok(url) => urls.push(url),
                Err(error) => {
                    if let Some(typed) = error.typed() {
                        missing.push(typed);
                    }
                    first_error.get_or_insert(error);
                }
            }
        }
        if urls.is_empty() {
            return Err(first_error.unwrap_or_else(|| ModelError::Stream("no picture".to_owned())));
        }
        Ok(Drawn {
            urls,
            missing,
            model: self.step(),
        })
    }

    async fn fetch(&self, url: &str) -> Result<ImageBytes, ModelError> {
        let response = crate::bridge::for_job_engine(self.http.get(url))
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|error| bridge_down(&error, &self.base))?;
        if !response.status().is_success() {
            return Err(ModelError::Provider(Box::new(ProviderError {
                status: 502,
                code: "image_unreadable".to_owned(),
                message: format!(
                    "{} drew it but the picture could not be read from the jobs API.",
                    site_name(self.site)
                ),
                ..ProviderError::default()
            })));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_IMAGE_BYTES as u64)
        {
            return Err(ModelError::Provider(Box::new(ProviderError {
                status: 502,
                code: "bad_file".to_owned(),
                message: format!(
                    "{} sent a picture over 20 MB; it was not kept.",
                    site_name(self.site)
                ),
                ..ProviderError::default()
            })));
        }
        let bytes = response.bytes().await?.to_vec();
        checked(bytes).map_err(ModelError::Provider)
    }

    async fn progress(&self, request_id: &str) -> Option<Progress> {
        self.stages
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(request_id)
            .cloned()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_sources_gemini_cites_are_read_http_only() {
        let result = serde_json::json!({"sources": [
            {"title": "Vite", "url": "https://vitejs.dev"},
            {"title": "x", "url": "javascript:alert(1)"},
            {"url": "http://example.com"}
        ]});
        let sources = super::sources_of(&result);
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[1].title, "http://example.com");
    }

    use futures_util::TryStreamExt;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    fn event(name: &str, data: &Value) -> Event {
        Event {
            event: name.to_owned(),
            data: data.to_string(),
            id: String::new(),
            retry: None,
        }
    }

    fn reader(buffered: bool) -> Reader<impl Fn(&str) -> String> {
        Reader {
            streamed: String::new(),
            buffered,
            asked: Some("high".to_owned()),
            files: |path: &str| file_url(Site::GeminiWeb, "http://b/v1", "asterick", path),
            ended: false,
        }
    }

    /// The chat events for `events`, read as the stream would.
    async fn read(events: Vec<Event>, buffered: bool) -> Result<Vec<ChatEvent>, ModelError> {
        let source = stream::iter(
            events
                .into_iter()
                .map(Ok::<_, eventsource_stream::EventStreamError<std::io::Error>>),
        );
        read_events(
            source,
            reader(buffered),
            tokio::time::Instant::now() + Duration::from_secs(5),
            5,
        )
        .try_collect()
        .await
    }

    #[tokio::test]
    async fn deltas_then_the_rest_at_done() {
        let events = vec![
            event("progress", &json!({ "stage": "queued", "ahead": 1 })),
            event("delta", &json!({ "seq": 1, "text": "Hello " })),
            event(
                "done",
                &json!({ "text": "Hello world", "model": "Neon", "model_after": "Neon", "thinking_set": false, "images": ["C:\\data\\gemini-web\\asterick\\a-1.png"], "timings": { "send": 40, "total": 900 } }),
            ),
        ];
        let got = read(events, false).await.unwrap();
        assert_eq!(
            got[0],
            ChatEvent::Progress {
                stage: "queued".into(),
                ahead: Some(1)
            }
        );
        assert_eq!(got[1], ChatEvent::TextDelta("Hello ".into()));
        assert_eq!(got[2], ChatEvent::TextDelta("world".into()));
        assert!(
            got.iter()
                .any(|e| matches!(e, ChatEvent::Note { code, .. } if code == "thinking_unset"))
        );
        assert!(got.iter().any(|e| matches!(e, ChatEvent::Note { code, text } if code == "timings" && text == "send 40 ms, total 900 ms")));
        assert!(got.contains(&ChatEvent::Images(vec![
            "http://b/v1/comma/gemini-files/asterick/a-1.png".into()
        ])));
        assert!(matches!(
            got.last(),
            Some(ChatEvent::Done {
                finish: FinishReason::Stop,
                usage: None
            })
        ));
    }

    #[tokio::test]
    async fn a_rewritten_answer_replaces_what_was_streamed() {
        let events = vec![
            event("delta", &json!({ "seq": 1, "text": "Draft one" })),
            event(
                "done",
                &json!({ "text": "Final answer", "finish": "length" }),
            ),
        ];
        let got = read(events, false).await.unwrap();
        assert_eq!(got[1], ChatEvent::TextReplace("Final answer".into()));
        assert!(matches!(
            got.last(),
            Some(ChatEvent::Done {
                finish: FinishReason::Length,
                ..
            })
        ));
    }

    #[tokio::test]
    async fn held_back_text_and_canvas_fences_come_at_the_end() {
        let events = vec![
            event("delta", &json!({ "seq": 1, "text": "```tool" })),
            event(
                "done",
                &json!({ "text": "Here.", "artifacts": [{ "title": "Hi", "files": [{ "path": "index.html", "language": "html", "content": "<p>hi</p>" }] }] }),
            ),
        ];
        let got = read(events, true).await.unwrap();
        let ChatEvent::TextDelta(text) = &got[0] else {
            panic!("{got:?}")
        };
        assert!(
            text.starts_with("Here.\n\n> Made in Gemini Canvas (\"Hi\")"),
            "{text}"
        );
        assert!(
            text.contains("```html file=\"index.html\"\n<p>hi</p>\n```"),
            "{text}"
        );
        assert!(
            !got.iter()
                .any(|e| matches!(e, ChatEvent::TextDelta(t) if t == "```tool"))
        );
    }

    #[tokio::test]
    async fn an_error_event_is_typed_and_a_cut_stream_is_said() {
        let failed = read(
            vec![event(
                "error",
                &json!({ "code": "captcha", "message": "tick" }),
            )],
            false,
        )
        .await;
        assert!(
            matches!(&failed, Err(ModelError::Provider(typed)) if typed.code == "captcha" && typed.action.as_deref() == Some("captcha")),
            "{failed:?}"
        );
        let cut = read(vec![event("delta", &json!({ "text": "half" }))], false).await;
        assert!(matches!(cut, Err(ModelError::Stream(_))));
        let empty = read(vec![event("done", &json!({ "text": "  " }))], false).await;
        assert!(matches!(empty, Err(ModelError::Stream(words)) if words.contains("no text")));
    }

    #[tokio::test]
    async fn on_a_route_a_failure_before_text_is_the_call_s_error() {
        let failing: ChatStream = Box::pin(stream::iter([
            Ok(ChatEvent::Progress {
                stage: "queued".into(),
                ahead: None,
            }),
            Err(ModelError::Provider(Box::new(typed_error(
                &json!({ "code": "busy", "message": "busy" }),
            )))),
        ]));
        assert!(
            matches!(first_text(failing).await, Err(ModelError::Provider(typed)) if typed.status == 503)
        );
        let fine: ChatStream = Box::pin(stream::iter([
            Ok(ChatEvent::Progress {
                stage: "typing".into(),
                ahead: None,
            }),
            Ok(ChatEvent::TextDelta("hi".into())),
            Ok(ChatEvent::Done {
                finish: FinishReason::Stop,
                usage: None,
            }),
        ]));
        let events: Vec<_> = first_text(fine).await.unwrap().try_collect().await.unwrap();
        assert_eq!(
            events[0],
            ChatEvent::TextDelta("hi".into()),
            "progress before it is dropped"
        );
        assert_eq!(events.len(), 2);
    }

    #[test]
    fn refusals_read_as_typed_failures() {
        let typed = refused(
            Site::GeminiWeb,
            403,
            r#"{"ok":false,"error":{"code":"forbidden_caller","message":"gemini_web is only for Asterick and Relay."}}"#,
        );
        assert!(
            matches!(typed, ModelError::Provider(error) if error.code == "forbidden_caller" && error.status == 403)
        );
        assert!(
            matches!(refused(Site::GeminiWeb, 404, "404 Not Found"), ModelError::Provider(error) if error.code == "bridge_old" && error.message.contains("/v1/gemini/chat"))
        );
        assert!(matches!(
            refused(Site::GeminiWeb, 500, "boom"),
            ModelError::Status { status: 500, .. }
        ));
        assert_eq!(picker_name("gemini-web:Neon"), "Neon");
        assert_eq!(picker_name("gemini-web"), "");
        assert_eq!(
            (level_word("xhigh"), level_word("none")),
            (Some("high"), None)
        );
        assert_eq!(
            NeonConfig::bridge_of("http://127.0.0.1:8787/v1/comma/call"),
            "http://127.0.0.1:8787/v1"
        );
        assert_eq!(NeonConfig::default().deadline_ms(), 320_000);
    }

    #[tokio::test]
    async fn dropping_the_stream_closes_the_connection() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (closed_tx, closed_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = vec![0u8; 16 * 1024];
            let _ = socket.read(&mut buffer).await.unwrap();
            let head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n";
            socket.write_all(head.as_bytes()).await.unwrap();
            let chunk = "event: delta\ndata: {\"seq\":1,\"text\":\"hi\"}\n\n";
            socket
                .write_all(format!("{:x}\r\n{chunk}\r\n", chunk.len()).as_bytes())
                .await
                .unwrap();
            // Wait for the client to hang up: a read of 0 bytes (or an error) is the close.
            let gone = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    match socket.read(&mut buffer).await {
                        Ok(0) | Err(_) => return true,
                        Ok(_) => {}
                    }
                }
            })
            .await
            .unwrap_or(false);
            let _ = closed_tx.send(gone);
        });
        let neon = NeonConfig {
            bridge: format!("http://127.0.0.1:{port}/v1"),
            ..NeonConfig::default()
        };
        let client = CommaClient::new(reqwest::Client::new(), &neon, Site::GeminiWeb, "gemini-web:Neon");
        let messages = [crate::model::Message::User {
            content: "hi".into(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 10,
            json: false,
            schema: None,
            lane: crate::model::Lane::Interactive,
            label: "test",
            task: crate::model::Purpose::Chat,
            pin: None,
            thinking: None,
        };
        let mut stream = client
            .chat_with(
                request,
                How {
                    live: true,
                    buffered: false,
                    priority: "user",
                    search: false,
                },
            )
            .await
            .unwrap();
        assert_eq!(
            stream.next().await.unwrap().unwrap(),
            ChatEvent::TextDelta("hi".into())
        );
        drop(stream);
        assert!(
            closed_rx.await.unwrap(),
            "the bridge saw the connection close, and cancels"
        );
    }

    /// A bridge that answers only calls carrying `x-asterick: 1`, as the live one does (anything
    /// else gets its 403 `MISSING_HEADER`). Live 2026-12-14: the direct step sent none and every Neon
    /// chat failed after the deploy.
    #[tokio::test]
    async fn a_reset_delta_replaces_the_text_and_a_failure_keeps_its_timings() {
        let events = vec![
            event("delta", &json!({ "seq": 1, "text": "1. one" })),
            event("delta", &json!({ "seq": 2, "text": "- one", "reset": true })),
            event("delta", &json!({ "seq": 3, "text": " two" })),
            event("done", &json!({ "text": "- one two" })),
        ];
        let got = read(events, false).await.unwrap();
        assert_eq!(got[0], ChatEvent::TextDelta("1. one".into()));
        assert_eq!(got[1], ChatEvent::TextReplace("- one".into()));
        assert_eq!(got[2], ChatEvent::TextDelta(" two".into()));
        assert!(matches!(got[3], ChatEvent::Done { .. }), "{got:?}");

        let source = stream::iter([Ok::<_, eventsource_stream::EventStreamError<std::io::Error>>(event(
            "error",
            &json!({ "code": "stalled", "message": "no start", "sent": true, "stage": "answering", "timings": { "type": 900, "send": 40 } }),
        ))]);
        let got: Vec<_> = read_events(source, reader(false), tokio::time::Instant::now() + Duration::from_secs(5), 5)
            .collect()
            .await;
        assert!(
            matches!(&got[0], Ok(ChatEvent::Note { code, text }) if code == "timings" && text == "failed at answering, type 900 ms, send 40 ms"),
            "{got:?}"
        );
        let Err(ModelError::Provider(typed)) = &got[1] else { panic!("{got:?}") };
        assert_eq!((typed.code.as_str(), typed.sent), ("stalled", Some(true)));
    }

    /// A bridge whose first answer is `first` (an error event) and every later one a plain answer.
    async fn failing_once(first: Value) -> wiremock::MockServer {
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};
        let server = MockServer::start().await;
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        Mock::given(method("POST"))
            .and(path("/v1/gemini/chat"))
            .respond_with(move |_: &wiremock::Request| {
                let body = if calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    format!("event: error\ndata: {first}\n\n")
                } else {
                    "event: done\ndata: {\"text\":\"second try\"}\n\n".to_owned()
                };
                ResponseTemplate::new(200).set_body_raw(body, "text/event-stream")
            })
            .mount(&server)
            .await;
        server
    }

    async fn ask(server: &wiremock::MockServer) -> Result<Vec<ChatEvent>, ModelError> {
        let neon = NeonConfig { bridge: format!("{}/v1", server.uri()), ..NeonConfig::default() };
        let client = CommaClient::new(reqwest::Client::new(), &neon, Site::GeminiWeb, "gemini-web:Neon");
        let messages = [crate::model::Message::User { content: "hi".into() }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 10,
            json: false,
            schema: None,
            lane: crate::model::Lane::Interactive,
            label: "test",
            task: crate::model::Purpose::Chat,
            pin: None,
            thinking: None,
        };
        let how = How { live: true, buffered: false, priority: "user", search: false };
        client.chat_with(request, how).await?.try_collect().await
    }

    #[tokio::test]
    async fn a_failure_before_the_send_is_tried_once_more_with_a_new_id_and_never_after() {
        let server = failing_once(json!({ "code": "failed", "message": "the prompt could not be typed", "sent": false })).await;
        let got = ask(&server).await.unwrap();
        assert!(got.contains(&ChatEvent::TextDelta("second try".into())), "{got:?}");
        let asked = server.received_requests().await.unwrap();
        let ids: Vec<Value> = asked.iter().map(|request| serde_json::from_slice::<Value>(&request.body).unwrap()["request_id"].clone()).collect();
        assert_eq!(ids.len(), 2);
        assert_ne!(ids[0], ids[1]);

        // Typed into Gemini: never again. A refusal: never again either.
        for first in [
            json!({ "code": "stalled", "message": "no start", "sent": true }),
            json!({ "code": "failed", "message": "lost" }),
            json!({ "code": "busy", "message": "queue full", "sent": false }),
        ] {
            let server = failing_once(first.clone()).await;
            assert!(ask(&server).await.is_err(), "{first}");
            assert_eq!(server.received_requests().await.unwrap().len(), 1, "{first}");
        }
    }

    async fn strict_bridge() -> wiremock::MockServer {
        use wiremock::matchers::{header, method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};
        let server = MockServer::start().await;
        let sse = |mode: &str| {
            let done = if mode == "image" {
                json!({ "text": "", "images": ["C:\\data\\gemini-web\\asterick\\pic-1.png"] })
            } else {
                json!({ "text": "hi there" })
            };
            format!("event: delta\ndata: {{\"seq\":1,\"text\":\"hi \"}}\n\nevent: done\ndata: {done}\n\n")
        };
        Mock::given(method("POST"))
            .and(path("/v1/gemini/chat"))
            .and(header("x-asterick", "1"))
            .and(wiremock::matchers::body_partial_json(json!({ "mode": "image" })))
            .respond_with(ResponseTemplate::new(200).set_body_raw(sse("image"), "text/event-stream"))
            .with_priority(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/v1/gemini/chat"))
            .and(header("x-asterick", "1"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(sse("text"), "text/event-stream"))
            .with_priority(2)
            .mount(&server)
            .await;
        let png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")
            .unwrap();
        Mock::given(method("GET"))
            .and(path("/v1/comma/gemini-files/asterick/pic-1.png"))
            .and(header("x-asterick", "1"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(png, "image/png"))
            .with_priority(2)
            .mount(&server)
            .await;
        Mock::given(wiremock::matchers::any())
            .respond_with(ResponseTemplate::new(403).set_body_json(
                json!({ "code": "MISSING_HEADER", "message": "Send x-asterick: 1" }),
            ))
            .with_priority(10)
            .mount(&server)
            .await;
        server
    }

    #[tokio::test]
    async fn every_bridge_request_carries_x_asterick() {
        let server = strict_bridge().await;
        let neon = NeonConfig {
            bridge: format!("{}/v1", server.uri()),
            ..NeonConfig::default()
        };
        let messages = [crate::model::Message::User {
            content: "hi".into(),
        }];
        let request = ChatRequest {
            messages: &messages,
            tools: &[],
            max_tokens: 10,
            json: false,
            schema: None,
            lane: crate::model::Lane::Interactive,
            label: "test",
            task: crate::model::Purpose::Chat,
            pin: None,
            thinking: None,
        };
        let client = CommaClient::new(reqwest::Client::new(), &neon, Site::GeminiWeb, "gemini-web:Neon");
        let events: Vec<ChatEvent> = client.chat(request).await.unwrap().try_collect().await.unwrap();
        assert!(matches!(events.last(), Some(ChatEvent::Done { .. })), "{events:?}");
        let images = CommaImages::new(reqwest::Client::new(), &neon, Site::GeminiWeb, "gemini-web:Neon");
        let ask = ImageAsk {
            prompt: "a fox".into(),
            aspect: None,
            count: 1,
            from: None,
            references: Vec::new(),
            request_id: "ast-img".into(),
            deadline_ms: 60_000,
            background: None,
            resolution: None,
        };
        let drawn = images.generate(&ask).await.unwrap();
        let picture = images.fetch(&drawn.urls[0]).await.unwrap();
        assert_eq!(picture.mime, "image/png");
        // Every request the bridge saw had the header (the strict bridge would have refused it).
        let seen = server.received_requests().await.unwrap();
        assert_eq!(seen.len(), 3);
        assert!(seen.iter().all(|request| request.headers.get("x-asterick").is_some_and(|value| value == "1")));
    }

    fn chat_request(
        messages: &[crate::model::Message],
        thinking: Option<Thinking>,
    ) -> ChatRequest<'_> {
        ChatRequest {
            messages,
            tools: &[],
            max_tokens: 10,
            json: false,
            schema: None,
            lane: crate::model::Lane::Interactive,
            label: "test",
            task: crate::model::Purpose::Chat,
            pin: None,
            thinking,
        }
    }

    const USER_HOW: How = How { live: true, buffered: false, priority: "user", search: false };

    /// The body the bridge's contract test posts (plan 6.4 item 4): a field added on one side
    /// fails on the other.
    #[test]
    fn the_aistudio_body_is_the_contract_fixture() {
        let client = CommaClient::new(
            reqwest::Client::new(),
            &NeonConfig::default(),
            Site::AiStudio,
            "aistudio:gemini-4-neon",
        );
        let messages = [
            crate::model::Message::System { content: "Answer in one short sentence.".into() },
            crate::model::Message::User { content: "What is the capital of France?".into() },
        ];
        let body = client.body(&chat_request(&messages, Some(Thinking::Medium)), USER_HOW, "ast-fixture");
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../jobs/apps/api/test/fixtures/asterick-aistudio-chat.json"
        ))
        .unwrap();
        assert_eq!(body, fixture);
        // Search goes only when asked.
        let searched = client.body(&chat_request(&messages, None), How { search: true, ..USER_HOW }, "x");
        assert_eq!(searched["search"], true);
        // No schema, no `json` and no `schema` (a plain JSON job asks in the prompt).
        assert!(body.get("json").is_none() && body.get("schema").is_none());
    }

    /// A JSON job with a fixed shape: the schema and `json: true` ride along (the second
    /// fixture, posted by the contract test too). Gemini web never gets them.
    #[test]
    fn a_schema_job_s_body_is_its_contract_fixture() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../jobs/apps/api/test/fixtures/asterick-aistudio-schema.json"
        ))
        .unwrap();
        let client = CommaClient::new(
            reqwest::Client::new(),
            &NeonConfig::default(),
            Site::AiStudio,
            "aistudio:gemini-3.5-flash-lite",
        );
        let messages = [
            crate::model::Message::System { content: fixture["messages"][0]["content"].as_str().unwrap().into() },
            crate::model::Message::User { content: fixture["messages"][1]["content"].as_str().unwrap().into() },
        ];
        let schema = fixture["schema"].clone();
        let request = ChatRequest {
            json: true,
            schema: Some(&schema),
            task: crate::model::Purpose::Check,
            lane: crate::model::Lane::Background,
            ..chat_request(&messages, Some(Thinking::Off))
        };
        let job = How { live: false, buffered: true, priority: "auto", search: false };
        assert_eq!(client.body(&request, job, "ast-fixture-schema"), fixture);
        let web = CommaClient::new(reqwest::Client::new(), &NeonConfig::default(), Site::GeminiWeb, "gemini-web:Neon");
        let body = web.body(&request, job, "id");
        assert!(body.get("schema").is_none() && body.get("json").is_none(), "{body}");
    }

    /// The done event's `json` wins over the page text; `bad_json` is a typed failure that is
    /// never tried again in place (the route's next step gets it: the router's test).
    #[tokio::test]
    async fn the_json_field_wins_and_bad_json_is_not_tried_again() {
        let done = json!({ "text": "```json\n{\"decision\": \"sk", "json": { "decision": "skip" } });
        let events = read(vec![event("done", &done)], true).await.unwrap();
        assert_eq!(events[0], ChatEvent::TextDelta("{\"decision\":\"skip\"}".into()));
        let as_text = json!({ "text": "ignored", "json": "{\"a\":1}" });
        let events = read(vec![event("done", &as_text)], true).await.unwrap();
        assert_eq!(events[0], ChatEvent::TextDelta("{\"a\":1}".into()));
        let failed = json!({ "code": "bad_json", "message": "The reply did not fit the schema.", "sent": false });
        let error = read(vec![event("error", &failed)], true).await.unwrap_err();
        let typed = error.typed().unwrap();
        assert_eq!((typed.code.as_str(), typed.status), ("bad_json", 502));
        assert!(!unsent(&error), "bad_json is not tried again in place");
    }

    #[test]
    fn ai_studio_is_sent_off_and_gemini_web_is_not() {
        let neon = NeonConfig::default();
        let studio = CommaClient::new(reqwest::Client::new(), &neon, Site::AiStudio, "aistudio:gemini-3.5-flash-lite")
            .with_thinking("high");
        assert_eq!(studio.model, "gemini-3.5-flash-lite");
        assert_eq!(studio.level(Some(Thinking::Off)), Some("off"));
        assert_eq!(studio.level(Some(Thinking::Low)), Some("low"));
        assert_eq!(studio.level(Some(Thinking::Medium)), Some("medium"));
        assert_eq!(studio.level(Some(Thinking::High)), Some("high"));
        assert_eq!(studio.level(None), Some("high"), "the default is always sent");
        assert_eq!(studio.clone().with_thinking("minimal").level(None), Some("off"));
        assert_eq!(studio.clone().with_timeout(120).deadline_ms, 110_000);
        let web = CommaClient::new(reqwest::Client::new(), &neon, Site::GeminiWeb, "gemini-web:Neon")
            .with_thinking("high");
        assert_eq!(web.model, "Neon");
        assert_eq!(web.level(Some(Thinking::Off)), None, "off leaves the tab's own");
        assert_eq!(web.level(Some(Thinking::Medium)), Some("medium"));
        assert_eq!(web.level(None), Some("high"));
        // Gemini web's body is as it was: no search, no thinking for Off.
        let messages = [crate::model::Message::User { content: "hi".into() }];
        let body = web.body(&chat_request(&messages, Some(Thinking::Off)), USER_HOW, "id");
        assert!(body.get("search").is_none() && body.get("thinking").is_none(), "{body}");
        assert_eq!(
            file_url(Site::AiStudio, "http://b/v1", "asterick", "C:\\data\\aistudio\\asterick\\a.png"),
            "http://b/v1/comma/aistudio-files/asterick/a.png"
        );
        let old = refused(Site::AiStudio, 404, "Not Found");
        assert!(
            matches!(&old, ModelError::Provider(error) if error.code == "bridge_old" && error.message.contains("/v1/aistudio/chat")),
            "{old:?}"
        );
    }

    #[tokio::test]
    async fn an_aistudio_step_posts_to_its_own_route() {
        use wiremock::matchers::{header, method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};
        let server = MockServer::start().await;
        let done = json!({ "text": "Paris.", "images": ["C:\\data\\aistudio\\asterick\\p-1.png"] });
        Mock::given(method("POST"))
            .and(path("/v1/aistudio/chat"))
            .and(header("x-asterick", "1"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(format!("event: done\ndata: {done}\n\n"), "text/event-stream"))
            .mount(&server)
            .await;
        let neon = NeonConfig { bridge: format!("{}/v1", server.uri()), ..NeonConfig::default() };
        let client = CommaClient::new(reqwest::Client::new(), &neon, Site::AiStudio, "aistudio:gemini-4-neon");
        let messages = [crate::model::Message::User { content: "hi".into() }];
        let events: Vec<ChatEvent> = client
            .chat_with(chat_request(&messages, Some(Thinking::Off)), USER_HOW)
            .await
            .unwrap()
            .try_collect()
            .await
            .unwrap();
        assert_eq!(events[0], ChatEvent::TextDelta("Paris.".into()));
        assert!(events.contains(&ChatEvent::Images(vec![format!("{}/v1/comma/aistudio-files/asterick/p-1.png", server.uri())])));
        let sent: Value = serde_json::from_slice(&server.received_requests().await.unwrap()[0].body).unwrap();
        assert_eq!((&sent["model"], &sent["thinking"], &sent["search"]), (&json!("gemini-4-neon"), &json!("off"), &json!(false)));
    }

    fn picture_ask(background: Option<&str>, resolution: Option<&str>) -> ImageAsk {
        ImageAsk {
            prompt: "A paper fox sticker, flat colours, no background".into(),
            aspect: Some("16:9".into()),
            count: 1,
            from: None,
            references: Vec::new(),
            request_id: "ast-img-fixture".into(),
            deadline_ms: crate::images::DEADLINE_MS,
            background: background.map(str::to_owned),
            resolution: resolution.map(str::to_owned),
        }
    }

    /// The picture body the bridge's contract test posts (plan 6.4 item 4): 16:9, transparent,
    /// at the default 1K on Nano Banana 3.
    #[test]
    fn the_aistudio_picture_body_is_the_contract_fixture() {
        let neon = NeonConfig::default();
        let images = CommaImages::new(reqwest::Client::new(), &neon, Site::AiStudio, "aistudio:gemini-nano-banana-3");
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../jobs/apps/api/test/fixtures/asterick-aistudio-image.json"
        ))
        .unwrap();
        assert_eq!(images.body(&picture_ask(Some("transparent"), None), "ast-img-fixture-0"), fixture);
        assert_eq!(images.step(), "comma:aistudio:gemini-nano-banana-3");
        // 2K goes only when asked, and only on Nano Banana 3.
        assert_eq!(images.body(&picture_ask(None, Some("2K")), "x")["resolution"], "2K");
        assert!(images.body(&picture_ask(None, None), "x").get("background").is_none(), "no background asked, none sent");
        let flash = CommaImages::new(reqwest::Client::new(), &neon, Site::AiStudio, "aistudio:gemini-3.1-flash-image");
        let body = flash.body(&picture_ask(Some("transparent"), Some("2K")), "x");
        assert_eq!((&body["model"], &body["resolution"]), (&json!("gemini-3.1-flash-image"), &json!("1K")));
        assert!(body.get("background").is_none(), "{body}");
        // Gemini web's picture body is as it was: no resolution, no background.
        let web = CommaImages::new(reqwest::Client::new(), &neon, Site::GeminiWeb, "gemini-web");
        let body = web.body(&picture_ask(Some("transparent"), Some("2K")), "x");
        assert!(body.get("resolution").is_none() && body.get("background").is_none() && body.get("model").is_none(), "{body}");
        assert_eq!((body["aspect_ratio"].as_str(), web.step().as_str()), (Some("16:9"), "comma:gemini-web"));
    }

    /// A 2K transparent PNG: the bridge allows 20 MB, and so does Asterick, all the way.
    fn big_transparent_png(total: usize) -> Vec<u8> {
        let picture = image::RgbaImage::from_fn(2048, 2048, |x, y| {
            image::Rgba([u8::try_from(x % 256).unwrap(), u8::try_from(y % 256).unwrap(), 120, if (x / 64 + y / 64) % 2 == 0 { 0 } else { 255 }])
        });
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(picture).write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        let mut bytes = bytes.into_inner();
        // Bytes after IEND are read past by every decoder: the file is as big as one can be.
        assert!(bytes.len() <= total);
        bytes.resize(total, 0);
        bytes
    }

    #[tokio::test]
    async fn an_aistudio_picture_posts_to_its_route_and_a_20_mb_png_is_kept() {
        use wiremock::matchers::{header, method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};
        let server = MockServer::start().await;
        let done = json!({ "text": "", "images": ["C:\\data\\aistudio\\asterick\\fox-1.png"] });
        Mock::given(method("POST"))
            .and(path("/v1/aistudio/chat"))
            .and(header("x-asterick", "1"))
            .and(wiremock::matchers::body_partial_json(json!({ "mode": "image", "model": "gemini-nano-banana-3" })))
            .respond_with(ResponseTemplate::new(200).set_body_raw(format!("event: done\ndata: {done}\n\n"), "text/event-stream"))
            .mount(&server)
            .await;
        let png = big_transparent_png(MAX_IMAGE_BYTES);
        Mock::given(method("GET"))
            .and(path("/v1/comma/aistudio-files/asterick/fox-1.png"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(png.clone(), "image/png"))
            .mount(&server)
            .await;
        let mut over = png;
        over.push(0);
        Mock::given(method("GET"))
            .and(path("/v1/comma/aistudio-files/asterick/too-big.png"))
            .respond_with(ResponseTemplate::new(200).set_body_raw(over, "image/png"))
            .mount(&server)
            .await;
        let neon = NeonConfig { bridge: format!("{}/v1", server.uri()), ..NeonConfig::default() };
        let images = CommaImages::new(reqwest::Client::new(), &neon, Site::AiStudio, "aistudio:gemini-nano-banana-3");
        let drawn = images.generate(&picture_ask(Some("transparent"), Some("2K"))).await.unwrap();
        assert_eq!(drawn.urls, [format!("{}/v1/comma/aistudio-files/asterick/fox-1.png", server.uri())]);
        assert_eq!(drawn.model, "comma:aistudio:gemini-nano-banana-3");
        let picture = images.fetch(&drawn.urls[0]).await.unwrap();
        assert_eq!((picture.mime, picture.bytes.len()), ("image/png", MAX_IMAGE_BYTES));
        let decoded = image::load_from_memory(&picture.bytes).unwrap();
        assert_eq!((decoded.width(), decoded.height(), decoded.color().has_alpha()), (2048, 2048, true));
        let refused = images.fetch(&format!("{}/v1/comma/aistudio-files/asterick/too-big.png", server.uri())).await.unwrap_err();
        assert!(matches!(&refused, ModelError::Provider(error) if error.code == "bad_file" && error.message.starts_with("AI Studio")), "{refused:?}");
        let sent: Value = serde_json::from_slice(&server.received_requests().await.unwrap()[0].body).unwrap();
        assert_eq!((&sent["resolution"], &sent["background"], &sent["request_id"]), (&json!("2K"), &json!("transparent"), &json!("ast-img-fixture-0")));
    }
}
