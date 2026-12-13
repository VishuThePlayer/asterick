//! The second reader of a post draft: a model that did not write it reads it once more, with
//! the source, and answers yes or no questions. A missing answer counts against the draft: the
//! autopilot only acts when every answer is the one it needs. Replies have the judge instead
//! (`engine::verify::judge_replies`).

use serde::Deserialize;

use super::Check;
use crate::engine::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};

const POST_PROMPT: &str = include_str!("../../prompts/autopilot_post.md");
const TOKENS: u32 = 400;
/// The source is cut so one long article cannot crowd out the question.
const SOURCE_CHARS: usize = 6_000;

#[derive(Deserialize)]
struct PostAnswers {
    unsupported: Option<bool>,
    would_mute: Option<bool>,
    could_embarrass: Option<bool>,
    #[serde(default)]
    why: String,
}

fn verdict(name: &str, wanted: bool, answer: Option<bool>, question: &str, why: &str) -> Check {
    match answer {
        Some(answer) if answer == wanted => {
            Check::new(name, true, format!("{question}: {}", yes_no(answer)))
        }
        Some(answer) => Check::new(
            name,
            false,
            format!("{question}: {}{}", yes_no(answer), reason(why)),
        ),
        None => Check::new(
            name,
            false,
            format!("{question}: the second reader did not answer"),
        ),
    }
}

fn yes_no(answer: bool) -> &'static str {
    if answer { "yes" } else { "no" }
}

fn reason(why: &str) -> String {
    let why = why.trim();
    if why.is_empty() {
        String::new()
    } else {
        format!(" ({why})")
    }
}

fn clip(text: &str) -> String {
    text.chars().take(SOURCE_CHARS).collect()
}

/// The second reader's prompt for a post, with the owner's rule on play and facts.
fn post_prompt() -> String {
    POST_PROMPT.replace("{{LARP_RULE}}", crate::engine::write::LARP_RULE.trim_end())
}

/// Reads a post draft with its source: anything unsupported, mutable or embarrassing stops it.
///
/// # Errors
/// The model could not answer.
pub async fn read_post(
    model: &dyn ModelClient,
    source: &str,
    draft: &str,
) -> Result<Vec<Check>, WriteError> {
    let messages = [
        Message::System {
            content: post_prompt(),
        },
        Message::User {
            content: format!("SOURCE\n{}\n\nDRAFT\n{draft}", clip(source)),
        },
    ];
    let answers: PostAnswers = complete_json(model, &messages, TOKENS).await?;
    Ok(vec![
        verdict(
            "reader_supported",
            false,
            answers.unsupported,
            "anything unsupported",
            &answers.why,
        ),
        verdict(
            "reader_mute",
            false,
            answers.would_mute,
            "a stranger would mute it",
            &answers.why,
        ),
        verdict(
            "reader_embarrass",
            false,
            answers.could_embarrass,
            "could embarrass him",
            &answers.why,
        ),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_second_reader_reads_the_larp_rule() {
        let prompt = post_prompt();
        assert!(prompt.contains("A pose is not a claim."));
        assert!(!prompt.contains("{{"));
    }

    #[test]
    fn a_missing_answer_counts_against_the_text() {
        let check = verdict("x", false, None, "question", "");
        assert!(!check.passed);
        let check = verdict("x", false, Some(false), "question", "");
        assert!(check.passed);
        let check = verdict("x", false, Some(true), "question", "made-up number");
        assert!(!check.passed);
        assert!(check.detail.contains("made-up number"));
    }
}
