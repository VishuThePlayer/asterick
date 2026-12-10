//! Which story the engine should write about next. Plain arithmetic, no model.

use chrono::Utc;

use crate::store::StorySummary;

/// Words that mark a story as being for a developer / AI audience.
const NICHE: &[&str] = &[
    "ai",
    "llm",
    "model",
    "agent",
    "claude",
    "anthropic",
    "openai",
    "gpt",
    "gemini",
    "deepseek",
    "mistral",
    "llama",
    "nvidia",
    "copilot",
    "github",
    "open source",
    "open-source",
    "python",
    "linux",
    "api",
    "developer",
    "developers",
    "coding",
    "programming",
    "compiler",
    "database",
    "startup",
    "browser",
    "chrome",
    "apple",
    "google",
    "microsoft",
];

/// The user's own tools: releases, prices, limits and outages here are his best material.
const HIS_TOOLS: &[&str] = &[
    "cursor",
    "claude code",
    "claude",
    "typescript",
    "javascript",
    "node",
    "rust",
    "postgres",
    "react",
    "next.js",
    "vercel",
    "bun",
    "github",
    "glm",
    "ollama",
    "llama.cpp",
];

/// Headline shapes of essays, opinion pieces and threads: nothing concrete to react to.
const ESSAY_OPENERS: &[&str] = &[
    "why ",
    "how i ",
    "how we ",
    "on ",
    "the case for",
    "what i learned",
    "ask hn",
    "tell hn",
    "i'm ",
    "i am ",
    "my ",
    "in defense of",
    "thoughts on",
    "against ",
];

/// A news joke is stale after half a day; X stops ranking a post after about two.
const HALF_LIFE_HOURS: f64 = 12.0;

/// Whether the story has something concrete to react to: a number, a version, a named product
/// or company, or a launch.
#[must_use]
pub fn worth_attempting(story: &StorySummary) -> bool {
    let title = story.title.trim();
    let lower = title.to_lowercase();
    if ESSAY_OPENERS.iter().any(|opener| lower.starts_with(opener)) || title.ends_with('?') {
        return false;
    }
    let has_number = title.chars().any(|c| c.is_ascii_digit());
    let has_name = title
        .split_whitespace()
        .skip(1)
        .any(|word| word.chars().next().is_some_and(char::is_uppercase));
    has_number || has_name || lower.starts_with("show hn")
}

/// Higher is better. Coverage counts most: several sources on one story means it is news.
#[must_use]
pub fn score(story: &StorySummary) -> f64 {
    let title = format!(" {} ", story.title.to_lowercase());
    let mentions = |words: &[&str]| {
        words
            .iter()
            .filter(|word| {
                title.contains(&format!(" {word} ")) || title.contains(&format!(" {word}:"))
            })
            .count()
    };
    let points = story.top_points.unwrap_or(0).max(0);
    #[allow(clippy::cast_precision_loss, reason = "counts are far below 2^52")]
    let (coverage, points, niche, tools) = (
        story.coverage as f64,
        points as f64,
        mentions(NICHE) as f64,
        mentions(HIS_TOOLS) as f64,
    );
    #[allow(
        clippy::cast_precision_loss,
        reason = "ages are far below 2^52 seconds"
    )]
    let age_hours = (Utc::now() - story.first_seen_at).num_seconds().max(0) as f64 / 3600.0;
    let freshness = 0.5_f64.powf(age_hours / HALF_LIFE_HOURS);
    (3.0 * coverage + 2.0 * (points + 1.0).log10() + 2.5 * niche.min(3.0) + 5.0 * tools.min(2.0))
        * freshness
}

#[cfg(test)]
mod tests {
    use super::*;

    fn story(title: &str) -> StorySummary {
        StorySummary {
            id: 1,
            title: title.into(),
            first_seen_at: Utc::now(),
            coverage: 1,
            top_points: None,
            url: String::new(),
            processed_at: None,
            engine_note: None,
        }
    }

    #[test]
    fn essays_and_questions_are_skipped_launches_are_not() {
        assert!(!worth_attempting(&story(
            "Why are we taking AI executives seriously?"
        )));
        assert!(!worth_attempting(&story("Ask HN: I'm burned out")));
        assert!(!worth_attempting(&story("On Donald Knuth's lecture")));
        assert!(worth_attempting(&story(
            "Google unveils Nano Banana 3 image model"
        )));
        assert!(worth_attempting(&story(
            "Show HN: a harness for local models"
        )));
        assert!(!worth_attempting(&story("something happened today")));
    }

    #[test]
    fn his_tools_outrank_general_ai_news() {
        assert!(
            score(&story("Cursor raises prices for Claude Code users"))
                > score(&story("Gemini adds a feature"))
        );
    }
}
