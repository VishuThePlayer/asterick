//! Relay, the local endpoint in front of Claude (Gemini, Groq and `OpenRouter` are called directly). One plain request, one
//! whole answer (Relay does not stream); the `provider` it reports is who actually answered.

use async_trait::async_trait;
use base64::Engine;
use futures_util::{StreamExt, stream};
use serde_json::{Value, json};

use crate::model::{
    ChatEvent, ChatRequest, ChatStream, FinishReason, Image, Message, ModelClient, ModelError,
    ProviderError, Thinking, Usage,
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
        // A chat pinned to Gemini web gets Gemini web's own failure, never a silent stand-in by
        // the Gemini API; on a route the next step is the stand-in, and the footer says who.
        let pinned = request.pin.is_some();
        self.send(messages, request.max_tokens, request.json, thinking, pinned)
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
            .send(vec![message], max_tokens, false, self.thinking.clone(), false)
            .await?;
        Ok((text_of(stream).await, served))
    }

    async fn send(
        &self,
        messages: Vec<Value>,
        max_tokens: u32,
        json_reply: bool,
        thinking: Option<String>,
        pinned: bool,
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
        if pinned && self.target.starts_with("gemini-web") {
            body["fallback"] = json!(false);
        }
        let asked = body["thinking"].as_str().map(str::to_owned);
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
            if let Some(typed) = ProviderError::from_body(status.as_u16(), &body) {
                return Err(ModelError::Provider(Box::new(typed)));
            }
            return Err(ModelError::Status {
                status: status.as_u16(),
                body: error_words(&body),
            });
        }
        let reply: Value = response.json().await?;
        parse_asked(&reply, asked.as_deref())
    }
}

/// Comma's Canvas files as the note line and `lang file="path"` fences the chat reads back.
fn canvas_text(artifacts: &Value) -> String {
    let Some(list) = artifacts.as_array() else {
        return String::new();
    };
    let mut out = Vec::new();
    for artifact in list {
        let title = artifact["title"].as_str().unwrap_or_default().replace('"', "'");
        let named = if title.is_empty() { String::new() } else { format!(" (\"{title}\")") };
        out.push(format!("> Made in Gemini Canvas{named}: shown here, nothing was saved to your PC."));
        for file in artifact["files"].as_array().into_iter().flatten() {
            let content = file["content"].as_str().unwrap_or_default();
            let longest = content
                .split(|c| c != '`')
                .map(str::len)
                .max()
                .unwrap_or(0);
            let fence = "`".repeat(longest.max(2) + 1);
            out.push(format!(
                "{fence}{} file=\"{}\"\n{content}\n{fence}",
                file["language"].as_str().filter(|lang| !lang.is_empty()).unwrap_or("text"),
                file["path"].as_str().unwrap_or("canvas.txt").replace('"', "")
            ));
        }
    }
    out.join("\n\n")
}

/// Thinking levels Gemini's picker shows after a model's name.
const LEVEL_WORDS: [&str; 7] = ["low", "medium", "high", "minimal", "thinking", "standard", "extended"];

/// A Gemini model label as a bare name to compare: no case, no "Gemini" or version in front, no
/// thinking level after it. "Neon High", "Gemini 4 Neon (Low)" and "neon" are all "neon".
fn model_base(label: &str) -> String {
    let lower = label.to_lowercase();
    let mut words: Vec<&str> = lower
        .split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | ',' | '\u{b7}' | '-' | ':'))
        .filter(|word| !word.is_empty())
        .collect();
    while words
        .first()
        .is_some_and(|word| *word == "gemini" || word.chars().all(|c| c.is_ascii_digit() || c == '.'))
    {
        words.remove(0);
    }
    while words.len() > 1 && words.last().is_some_and(|word| LEVEL_WORDS.contains(word)) {
        words.pop();
    }
    words.join(" ")
}

/// What Comma said about how a Gemini web answer was made, as notes for the chat: another
/// model answered, the thinking level was not applied, the page looked degraded, it queued.
/// `asked` is the thinking level the request named.
fn gemini_notes(gemini: &Value, asked: Option<&str>) -> Vec<ChatEvent> {
    let note = |code: &str, text: String| ChatEvent::Note {
        code: code.to_owned(),
        text,
    };
    let mut notes = Vec::new();
    if !gemini.is_object() {
        return notes;
    }
    let (model, after) = (
        gemini["model"].as_str().unwrap_or_default(),
        gemini["model_after"].as_str().unwrap_or_default(),
    );
    // The picker names the model with its thinking level ("Neon High"): only another model is a
    // downgrade. The level in the label is not compared: `thinking_set` says whether it was set.
    let (model_base, after_base) = (model_base(model), model_base(after));
    if !model_base.is_empty() && !after_base.is_empty() && model_base != after_base {
        notes.push(note(
            "model_downgraded",
            format!("Gemini answered with {after}, not {model}; its limit for {model} may be reached."),
        ));
    }
    if let Some(level) = asked.filter(|level| !matches!(*level, "none" | "off"))
        && gemini["thinking_set"].as_bool() == Some(false)
    {
        let mut word = level.to_owned();
        if let Some(first) = word.get_mut(..1) {
            first.make_ascii_uppercase();
        }
        notes.push(note(
            "thinking_unset",
            format!("Thinking: {word} was not available; Gemini used its default."),
        ));
    }
    let said: Vec<&str> = gemini["notes"]
        .as_array()
        .map(|list| list.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    for item in said {
        if item == "stream-indicator:absent" {
            notes.push(note(
                "stream_indicator_absent",
                "Gemini's page showed no answer-in-progress sign, so Neon waited for a long pause before reading it.".to_owned(),
            ));
        } else if item == "canvas:unread" {
            notes.push(note(
                "canvas_unread",
                "Gemini made a Canvas that could not be read from the page.".to_owned(),
            ));
        } else if let Some(tool) = item.strip_prefix("tool-chip:off:") {
            notes.push(note(
                "tool_off",
                format!("Gemini had {tool} switched on; Neon switched it off and asked again."),
            ));
        } else if let Some(tool) = item.strip_prefix("tool-chip:stuck:") {
            notes.push(note(
                "tool_stuck",
                format!("Gemini had {tool} switched on and Neon could not switch it off."),
            ));
        } else if item == "media:video" || item == "media:audio" {
            let what = if item == "media:video" { "a video" } else { "audio" };
            notes.push(note(
                "media",
                format!("Gemini made {what}, which is not brought here. Open the chat in Gemini to see it."),
            ));
        } else if item == "dialog:closed" {
            notes.push(note(
                "dialog_closed",
                "Gemini showed a notice over the page; Neon closed it.".to_owned(),
            ));
        }
    }
    let queued = gemini["queued_ms"].as_u64().unwrap_or(0);
    if queued >= 5_000 {
        notes.push(note(
            "queued",
            format!("Neon waited {} s for a free Gemini tab.", queued / 1_000),
        ));
    }
    notes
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
#[cfg(test)]
fn parse(reply: &Value) -> Result<(ChatStream, String), ModelError> {
    parse_asked(reply, None)
}

/// The text, usage, notes, pictures and serving target of an `OpenAI`-shaped reply to a
/// request that asked for thinking level `asked`.
fn parse_asked(reply: &Value, asked: Option<&str>) -> Result<(ChatStream, String), ModelError> {
    let message = &reply["choices"][0]["message"];
    let pictures: Vec<String> = message["images"]
        .as_array()
        .map(|list| list.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    let said = message["content"].as_str().unwrap_or_default();
    // A Canvas Comma read but left out of the text is added as named fences, so the card and
    // the transcript both have its files.
    let canvas = if said.contains("Made in Gemini Canvas") {
        String::new()
    } else {
        canvas_text(&message["artifacts"])
    };
    let joined = [said.trim_end(), canvas.as_str()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let text = Some(joined.as_str())
        .filter(|text| !text.trim().is_empty() || !pictures.is_empty())
        .ok_or_else(|| ModelError::Stream("relay answered with no text".to_owned()))?;
    // Claude replies name a `provider`; a Gemini web reply's `model` says who answered, which is
    // the Gemini API ("gemini-api:...") when it stood in.
    let served = reply["provider"]
        .as_str()
        .or_else(|| reply["model"].as_str().filter(|model| model.starts_with("gemini-api:")))
        .unwrap_or("unknown")
        .to_owned();
    let mut extra = gemini_notes(&reply["gemini"], asked);
    if !pictures.is_empty() {
        extra.push(ChatEvent::Images(pictures));
    }
    if extra.is_empty() {
        return Ok((answer(reply, text), served));
    }
    // The notes and pictures go just before the end, after the text.
    let [words, done] = answer_events(reply, text);
    let all: Vec<Result<ChatEvent, ModelError>> = std::iter::once(words)
        .chain(extra.into_iter().map(Ok))
        .chain(std::iter::once(done))
        .collect();
    Ok((Box::pin(stream::iter(all)), served))
}

/// An `OpenAI`-shaped reply's usage and finish reason around its text.
pub(super) fn answer(reply: &Value, text: &str) -> ChatStream {
    Box::pin(stream::iter(answer_events(reply, text)))
}

/// The text and the end of an `OpenAI`-shaped reply, as events.
fn answer_events(reply: &Value, text: &str) -> [Result<ChatEvent, ModelError>; 2] {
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
    [
        Ok(ChatEvent::TextDelta(text.to_owned())),
        Ok(ChatEvent::Done { finish, usage }),
    ]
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
        let Err(error) = client.send(Vec::new(), 10, false, None, false).await else {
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

    #[tokio::test]
    async fn what_gemini_did_becomes_notes_and_pictures_before_the_end() {
        let reply = json!({
            "choices": [{ "message": { "content": "", "images": ["http://127.0.0.1:8799/files/a.png"] }, "finish_reason": "stop" }],
            "gemini": { "model": "Neon", "model_after": "Fast", "thinking_set": false, "notes": ["stream-indicator:absent", "tool-chip:off:Deep Research"], "queued_ms": 12_000 },
        });
        let (stream, _) = parse_asked(&reply, Some("high")).unwrap();
        let events: Vec<_> = stream.try_collect().await.unwrap();
        let codes: Vec<&str> = events
            .iter()
            .filter_map(|event| match event {
                ChatEvent::Note { code, .. } => Some(code.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(codes, ["model_downgraded", "thinking_unset", "stream_indicator_absent", "tool_off", "queued"]);
        assert!(events.iter().any(|event| matches!(event, ChatEvent::Note { text, .. } if text == "Thinking: High was not available; Gemini used its default.")));
        assert!(matches!(&events[events.len() - 2], ChatEvent::Images(urls) if urls.len() == 1));
        assert!(matches!(events.last(), Some(ChatEvent::Done { .. })));
        // The live case (2026-12-14): Neon at Low, the picker showing "Neon High", is no downgrade.
        for after in ["Neon High", "Neon Low", "neon", "Gemini 4 Neon (High)", "4 Neon"] {
            let same = json!({ "choices": [{ "message": { "content": "hi" } }], "gemini": { "model": "Neon", "model_after": after, "thinking": "low", "thinking_set": true } });
            let events: Vec<_> = parse_asked(&same, Some("low")).unwrap().0.try_collect().await.unwrap();
            assert!(!events.iter().any(|event| matches!(event, ChatEvent::Note { .. })), "{after}: {events:?}");
        }
        let other = json!({ "choices": [{ "message": { "content": "hi" } }], "gemini": { "model": "Neon", "model_after": "Hydrogen High", "thinking_set": true } });
        let events: Vec<_> = parse_asked(&other, Some("low")).unwrap().0.try_collect().await.unwrap();
        assert!(events.iter().any(|event| matches!(event, ChatEvent::Note { code, text } if code == "model_downgraded" && text.contains("Hydrogen High, not Neon"))));
        assert_eq!(model_base("Fast"), "fast");
        assert_eq!(model_base("High"), "high");
        // Nothing to say: just the text and the end.
        let plain = json!({ "choices": [{ "message": { "content": "hi" } }], "gemini": { "model": "Neon", "model_after": "neon", "thinking_set": true } });
        let events: Vec<_> = parse_asked(&plain, Some("low")).unwrap().0.try_collect().await.unwrap();
        assert_eq!(events.len(), 2);
    }

    #[tokio::test]
    async fn canvas_files_outside_the_text_become_named_fences() {
        let reply = json!({ "choices": [{ "message": { "content": "", "artifacts": [{ "title": "Hello", "files": [{ "path": "index.html", "language": "html", "content": "<p>```</p>" }] }] } }] });
        let (stream, _) = parse(&reply).unwrap();
        let events: Vec<_> = stream.try_collect().await.unwrap();
        let ChatEvent::TextDelta(text) = &events[0] else { panic!("{events:?}") };
        assert!(text.starts_with("> Made in Gemini Canvas (\"Hello\"):"), "{text}");
        assert!(text.contains("````html file=\"index.html\"\n<p>```</p>\n````"), "{text}");
    }

    #[test]
    fn a_typed_relay_failure_keeps_its_code_action_and_choices() {
        let body = r#"{"error":{"message":"Gemini has no model \"Neon\". Available: Fast, Thinking.","code":"model_not_found","action":"pick_model","choices":["Fast","Thinking"]}}"#;
        let typed = ProviderError::from_body(404, body).unwrap();
        assert_eq!((typed.code.as_str(), typed.action.as_deref()), ("model_not_found", Some("pick_model")));
        assert_eq!(typed.choices, ["Fast", "Thinking"]);
        assert!(ProviderError::from_body(500, "plain words").is_none());
        let error = ModelError::Provider(Box::new(typed));
        assert!(error.to_string().starts_with("Gemini has no model"));
        assert_eq!(error.typed().unwrap().status, 404);
    }
}
