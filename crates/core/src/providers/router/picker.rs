//! What the chat picker shows for each model: its name and group, the thinking levels and tools
//! it takes, its cap, and whether it can answer now.

use serde::Serialize;

use super::{CapLine, HopSpec, Provider, Purpose, Router, Site, hop_spec, spec_text};
use crate::model::Thinking;

pub use super::super::config::ToolUse;

/// One row of the model picker.
#[derive(Debug, Clone, Serialize)]
pub struct ChatModel {
    /// The route step, such as `relay:gemini-web:Neon`.
    pub id: String,
    pub label: String,
    /// Claude, Gemini web, AI Studio (beta), Gemini API, Groq, `OpenRouter` or Local.
    pub group: &'static str,
    /// The levels it takes; empty shows no thinking control.
    pub thinking: Vec<Thinking>,
    pub tools: ToolUse,
    /// The tightest cap on its chat calls; `None` is unlimited here.
    pub cap: Option<CapLine>,
    pub available: bool,
    pub why_not: Option<String>,
    /// A line about how the provider paces it, shown under the row.
    pub hint: Option<&'static str>,
}

/// AI Studio's chat models, by API id, offered in the picker while it is in beta (pinned by
/// hand; no route names them yet).
pub const AISTUDIO_MODELS: [&str; 5] = [
    "comma:aistudio:gemini-4-neon",
    "comma:aistudio:gemini-4-hydrogen",
    "comma:aistudio:gemini-pro-latest",
    "comma:aistudio:gemini-3.8-flash",
    "comma:aistudio:gemini-3.5-flash-lite",
];

const AISTUDIO_GROUP: &str = "AI Studio (beta)";

fn group(spec: &HopSpec) -> &'static str {
    match spec.provider {
        Provider::Relay | Provider::Comma if spec.model.starts_with("gemini-web") => "Gemini web",
        Provider::Comma if spec.site() == Some(Site::AiStudio) => AISTUDIO_GROUP,
        Provider::Comma => "Gemini web",
        Provider::Relay => "Claude",
        Provider::Gemini => "Gemini API",
        Provider::Groq => "Groq",
        Provider::OpenRouter => "OpenRouter",
        Provider::Glm => "Local",
    }
}

/// An AI Studio API id as people read it: `gemini-4-neon` is "Gemini 4 Neon",
/// `gemini-3.5-flash-lite` "Gemini 3.5 Flash-Lite", `gemini-pro-latest` "Gemini Pro (latest)".
fn aistudio_label(id: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    let mut parts = id.split('-').peekable();
    while let Some(part) = parts.next() {
        if part == "lite"
            && let Some(last) = words.last_mut()
        {
            last.push_str("-Lite");
        } else if part == "latest" && parts.peek().is_none() {
            words.push("(latest)".to_owned());
        } else {
            let mut letters = part.chars();
            let first = letters.next().map(|c| c.to_uppercase().collect::<String>());
            words.push(format!("{}{}", first.unwrap_or_default(), letters.as_str()));
        }
    }
    words.join(" ")
}

/// "Claude Sonnet", "Neon", "Gemini 4 Neon", "gemini-3.5-flash", "nemotron-3-ultra-550b-a55b",
/// "GLM".
fn label(spec: &HopSpec) -> String {
    let model = spec.model.as_str();
    match spec.provider {
        Provider::Glm => "GLM (this machine)".to_owned(),
        Provider::Comma if spec.site() == Some(Site::AiStudio) => {
            aistudio_label(model.strip_prefix("aistudio:").unwrap_or(model))
        }
        Provider::Relay | Provider::Comma => match model.split_once(':') {
            Some(("claude", name)) => {
                let mut letters = name.chars();
                let first = letters.next().map(|c| c.to_uppercase().collect::<String>());
                format!("Claude {}{}", first.unwrap_or_default(), letters.as_str())
            }
            Some((_, name)) => name.to_owned(),
            None => model.to_owned(),
        },
        _ => {
            let name = model.rsplit('/').next().unwrap_or(model);
            name.strip_suffix(":free").unwrap_or(name).to_owned()
        }
    }
}

/// The steps the picker offers: those in `[chat] models`, then every other model on a route,
/// then AI Studio's (beta), once each. An AI Studio picture model (on the image route) is no
/// chat model, so it is never offered.
#[must_use]
pub fn offered(configured: &[String], router: &Router) -> Vec<String> {
    let mut steps: Vec<String> = Vec::new();
    let on_routes = router.hops().into_iter().map(|hop| spec_text(&hop_spec(&hop)));
    let aistudio = AISTUDIO_MODELS.iter().map(|&step| step.to_owned());
    let draws_only = |step: &str| step.parse::<HopSpec>().is_ok_and(|spec| spec.is_aistudio_picture());
    for step in configured.iter().cloned().chain(on_routes).chain(aistudio) {
        if !steps.contains(&step) && !draws_only(&step) {
            steps.push(step);
        }
    }
    steps
}

impl Router {
    /// The picker's rows for `configured` (`[chat] models`) and every routed model.
    pub async fn chat_models(&self, configured: &[String]) -> Vec<ChatModel> {
        let mut rows = Vec::new();
        for step in offered(configured, self) {
            rows.push(self.chat_model(&step).await);
        }
        rows
    }

    /// One row: what the step is and whether a chat pinned to it can be answered now.
    pub async fn chat_model(&self, step: &str) -> ChatModel {
        let Ok(spec) = step.parse::<HopSpec>() else {
            return ChatModel {
                id: step.to_owned(),
                label: step.to_owned(),
                group: "Other",
                thinking: Vec::new(),
                tools: ToolUse::None,
                cap: None,
                available: false,
                why_not: Some("not a route step".to_owned()),
                hint: None,
            };
        };
        let mut row = ChatModel {
            id: spec_text(&spec),
            label: label(&spec),
            group: group(&spec),
            thinking: spec.thinking_levels().to_vec(),
            tools: spec.provider.tool_use(),
            cap: None,
            available: true,
            why_not: None,
            hint: match group(&spec) {
                "Gemini web" => Some("Paced by Comma's own limit on Gemini's web chat; no cap here"),
                AISTUDIO_GROUP => Some("Paced by Comma's own limit on AI Studio; no cap here"),
                _ => None,
            },
        };
        let Some(hop) = self.step_hop(&spec) else {
            row.available = false;
            row.why_not = Some("on no route in [routing]".to_owned());
            return row;
        };
        let lines = self.cap_lines(&hop, Purpose::Chat).await;
        // The cap with the largest share used: a/b against c/d, compared as a*d against c*b.
        row.cap = lines.iter().copied().max_by(|a, b| {
            let share = |line: &CapLine, other: &CapLine| {
                u128::from(line.used) * u128::from(other.limit.max(1))
            };
            share(a, b).cmp(&share(b, a))
        });
        let why_not = if spec.provider == Provider::Glm && self.local_off() {
            Some("the local model is off in Settings, Routing".to_owned())
        } else if spec.provider.is_cloud() && !Purpose::Chat.may_leave(self.privacy) {
            Some("chat may not leave this machine ([providers.privacy])".to_owned())
        } else if hop.slots.is_empty() {
            Some(format!("{} has no API key", spec.provider.as_str()))
        } else if let Some(reason) = self.capped(&hop, Purpose::Chat).await {
            Some(reason)
        } else if self.ready(&hop, 2_000).await.is_empty() {
            Some("every key is at its limit or resting after a refusal".to_owned())
        } else {
            None
        };
        row.available = why_not.is_none();
        row.why_not = why_not;
        row
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_are_named_and_grouped_as_the_picker_shows_them() {
        let named = |step: &str| {
            let spec: HopSpec = step.parse().unwrap();
            (label(&spec), group(&spec), spec.thinking_levels().len())
        };
        assert_eq!(named("relay:claude:sonnet"), ("Claude Sonnet".into(), "Claude", 3));
        assert_eq!(named("relay:gemini-web:Neon"), ("Neon".into(), "Gemini web", 3));
        assert_eq!(
            named("openrouter:nvidia/nemotron-3-ultra-550b-a55b:free"),
            ("nemotron-3-ultra-550b-a55b".into(), "OpenRouter", 0)
        );
        assert_eq!(named("glm"), ("GLM (this machine)".into(), "Local", 2));
        let labels: Vec<(String, &str, usize)> =
            AISTUDIO_MODELS.iter().map(|step| named(step)).collect();
        assert_eq!(
            labels,
            [
                ("Gemini 4 Neon".into(), "AI Studio (beta)", 4),
                ("Gemini 4 Hydrogen".into(), "AI Studio (beta)", 4),
                ("Gemini Pro (latest)".into(), "AI Studio (beta)", 4),
                ("Gemini 3.8 Flash".into(), "AI Studio (beta)", 4),
                ("Gemini 3.5 Flash-Lite".into(), "AI Studio (beta)", 4),
            ]
        );
        // The Gemini web group stays as it was.
        assert_eq!(named("comma:gemini-web:Neon"), ("Neon".into(), "Gemini web", 3));
    }
}
