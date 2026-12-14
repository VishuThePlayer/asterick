//! What Comma says about a Gemini web answer, read the same way whether it came through Relay or
//! straight from the bridge: Canvas files as fences, notes on how it was made, typed failures.

use serde_json::Value;

use crate::model::{ChatEvent, ProviderError};

/// Comma's Canvas files as the note line and `lang file="path"` fences the chat reads back.
pub(super) fn canvas_text(artifacts: &Value) -> String {
    let Some(list) = artifacts.as_array() else {
        return String::new();
    };
    let mut out = Vec::new();
    for artifact in list {
        let title = artifact["title"]
            .as_str()
            .unwrap_or_default()
            .replace('"', "'");
        let named = if title.is_empty() {
            String::new()
        } else {
            format!(" (\"{title}\")")
        };
        out.push(format!(
            "> Made in Gemini Canvas{named}: shown here, nothing was saved to your PC."
        ));
        for file in artifact["files"].as_array().into_iter().flatten() {
            let content = file["content"].as_str().unwrap_or_default();
            let longest = content.split(|c| c != '`').map(str::len).max().unwrap_or(0);
            let fence = "`".repeat(longest.max(2) + 1);
            out.push(format!(
                "{fence}{} file=\"{}\"\n{content}\n{fence}",
                file["language"]
                    .as_str()
                    .filter(|lang| !lang.is_empty())
                    .unwrap_or("text"),
                file["path"]
                    .as_str()
                    .unwrap_or("canvas.txt")
                    .replace('"', "")
            ));
        }
    }
    out.join("\n\n")
}

/// Thinking levels Gemini's picker shows after a model's name.
const LEVEL_WORDS: [&str; 7] = [
    "low", "medium", "high", "minimal", "thinking", "standard", "extended",
];

/// A Gemini model label as a bare name to compare: no case, no "Gemini" or version in front, no
/// thinking level after it. "Neon High", "Gemini 4 Neon (Low)" and "neon" are all "neon".
pub(super) fn model_base(label: &str) -> String {
    let lower = label.to_lowercase();
    let mut words: Vec<&str> = lower
        .split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | ',' | '\u{b7}' | '-' | ':'))
        .filter(|word| !word.is_empty())
        .collect();
    while words.first().is_some_and(|word| {
        *word == "gemini" || word.chars().all(|c| c.is_ascii_digit() || c == '.')
    }) {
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
pub(super) fn gemini_notes(gemini: &Value, asked: Option<&str>) -> Vec<ChatEvent> {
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
            format!(
                "Gemini answered with {after}, not {model}; its limit for {model} may be reached."
            ),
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
            let what = if item == "media:video" {
                "a video"
            } else {
                "audio"
            };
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

/// The HTTP status a Comma failure code stands for, as Relay answers it: the router falls back
/// on 429 and 5xx, and the chat's action card reads the code.
#[must_use]
pub(super) fn status_of(code: &str) -> u16 {
    match code {
        "bad_args" | "forbidden_caller" => 400,
        "model_not_found" => 404,
        "needs_confirmation" => 409,
        "quota" | "daily_cap" | "hourly_cap" => 429,
        "refused" | "no_image" | "empty" => 422,
        "busy" | "captcha" | "captcha_paused" | "backoff" | "comma_offline" | "bridge_down"
        | "dialog" | "tab_unresponsive" => 503,
        "timeout" | "stalled" => 504,
        // `bad_json` among them (AI Studio's JSON did not parse or fit the schema): a bad
        // answer, so the route moves on.
        _ => 502,
    }
}

/// What he can do about a Comma failure; `None` when nothing helps but Retry.
fn action_of(code: &str) -> Option<&'static str> {
    Some(match code {
        "not_logged_in" | "wrong_account" => "sign_in",
        "captcha" | "captcha_paused" => "captcha",
        "site_not_allowed" => "allow_site",
        "comma_offline" | "bridge_down" => "start_comma",
        "model_not_found" => "pick_model",
        "quota" | "daily_cap" | "hourly_cap" | "backoff" | "busy" => "wait",
        "stalled" => "wait_or_switch",
        _ => return None,
    })
}

/// The chat model offered when Gemini stood still.
const STALLED_NEXT: &str = "relay:claude:sonnet";

/// The model names a `model_not_found` message lists ("... Available: Fast, Thinking.").
fn choices_of(code: &str, message: &str) -> Vec<String> {
    // Gemini stood still: the same question can go to Claude Sonnet at once.
    if code == "stalled" {
        return vec![STALLED_NEXT.to_owned()];
    }
    if code != "model_not_found" {
        return Vec::new();
    }
    message
        .split_once("Available: ")
        .map(|(_, names)| {
            names
                .trim_end_matches('.')
                .split(", ")
                .map(str::trim)
                .filter(|name| !name.is_empty() && !name.starts_with('('))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// The bridge's `{ code, message, retry_at?, chat_url?, detail? }` as a typed failure.
#[must_use]
pub(super) fn typed_error(error: &Value) -> ProviderError {
    let text = |name: &str| {
        error[name]
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    let code = text("code").unwrap_or_else(|| "failed".to_owned());
    let mut message = text("message").unwrap_or_else(|| "Gemini web failed.".to_owned());
    if matches!(code.as_str(), "captcha" | "captcha_paused") {
        message = format!(
            "Gemini web is paused for a CAPTCHA you must tick in the Gemini tab of the browser. ({message})"
        );
    }
    ProviderError {
        status: status_of(&code),
        action: action_of(&code).map(str::to_owned),
        retry_at: text("retry_at"),
        chat_url: text("chat_url"),
        detail: text("detail"),
        choices: choices_of(&code, &message),
        sent: error["sent"].as_bool(),
        code,
        message,
    }
}

/// The steps Comma timed, in the order it runs them.
const TIMED: [&str; 13] = [
    "queued",
    "open",
    "temp",
    "model",
    "thinking",
    "tools",
    "type",
    "send",
    "first_text",
    "answer",
    "read",
    "total",
    "bridge_ms",
];

/// Comma's per-step times as one line, "queued 0 ms, open 120 ms, ...": logged and kept with the
/// reply (code `timings`, which the chat does not show) for the benchmark. `None` when absent.
#[must_use]
pub(super) fn timings_line(result: &Value) -> Option<String> {
    let timings = result["timings"].as_object()?;
    let mut parts: Vec<String> = TIMED
        .iter()
        .filter_map(|name| Some(format!("{name} {} ms", timings.get(*name)?.as_u64()?)))
        .collect();
    for (name, value) in timings {
        if TIMED.contains(&name.as_str()) {
            continue;
        }
        // A number is a time; a word says how a step went (`type_via script`).
        if let Some(ms) = value.as_u64() {
            parts.push(format!("{name} {ms} ms"));
        } else if let Some(word) = value.as_str() {
            parts.push(format!("{name} {word}"));
        }
    }
    (!parts.is_empty()).then(|| parts.join(", "))
}

/// The answer text of a bridge result: Comma's text, and a Canvas it read but left out of the
/// text as named fences, so the card and the transcript both have its files.
#[must_use]
pub(super) fn answer_text(result: &Value) -> String {
    let said = result["text"].as_str().unwrap_or_default();
    let canvas = if said.contains("Made in Gemini Canvas") {
        String::new()
    } else {
        canvas_text(&result["artifacts"])
    };
    [said.trim_end(), canvas.as_str()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_stall_offers_the_next_model_and_a_word_in_timings_is_kept() {
        let stalled = typed_error(&serde_json::json!({"code": "stalled", "message": "Gemini did not start answering."}));
        assert_eq!(stalled.action.as_deref(), Some("wait_or_switch"));
        assert_eq!(stalled.choices, ["relay:claude:sonnet"]);
        let line = timings_line(&serde_json::json!({"timings": {"type": 420, "type_via": "cdp", "stalled_ms": 45000}}));
        assert_eq!(line.as_deref(), Some("type 420 ms, stalled_ms 45000 ms, type_via cdp"));
    }

    use serde_json::json;

    use super::*;

    #[test]
    fn a_comma_failure_is_typed_with_its_status_action_and_choices() {
        let typed = typed_error(
            &json!({ "code": "model_not_found", "message": "No Neon. Available: Fast, Thinking." }),
        );
        assert_eq!(
            (typed.status, typed.action.as_deref()),
            (404, Some("pick_model"))
        );
        assert_eq!(typed.choices, ["Fast", "Thinking"]);
        let cap = typed_error(
            &json!({ "code": "hourly_cap", "message": "cap", "retry_at": "2026-12-14T10:00:00Z" }),
        );
        assert_eq!(
            (cap.status, cap.action.as_deref(), cap.retry_at.as_deref()),
            (429, Some("wait"), Some("2026-12-14T10:00:00Z"))
        );
        let captcha = typed_error(&json!({ "code": "captcha", "message": "tick it" }));
        assert_eq!(captcha.status, 503);
        assert!(captcha.message.contains("CAPTCHA you must tick"));
        assert_eq!(typed_error(&json!({})).code, "failed");
    }

    #[test]
    fn timings_read_in_step_order() {
        let result = json!({ "timings": { "total": 900, "queued": 5, "send": 40, "extra": 2 } });
        assert_eq!(
            timings_line(&result).unwrap(),
            "queued 5 ms, send 40 ms, total 900 ms, extra 2 ms"
        );
        assert_eq!(timings_line(&json!({})), None);
    }
}
