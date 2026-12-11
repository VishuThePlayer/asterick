//! The second reader: a model that did not write the text reads it once more, with the source,
//! and answers yes or no questions. A missing answer counts against the text: the autopilot only
//! acts when every answer is the one it needs.

use serde::Deserialize;

use super::Check;
use crate::engine::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};

const POST_PROMPT: &str = include_str!("../../prompts/autopilot_post.md");
const REPLY_PROMPT: &str = include_str!("../../prompts/autopilot_reply.md");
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

#[derive(Deserialize)]
struct ReplyAnswers {
    makes_sense: Option<bool>,
    adds_something: Option<bool>,
    spam: Option<bool>,
    sensitive: Option<bool>,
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
            content: POST_PROMPT.to_owned(),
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

/// Reads a reply with the post it answers.
///
/// # Errors
/// The model could not answer.
pub async fn read_reply(
    model: &dyn ModelClient,
    post: &str,
    reply: &str,
) -> Result<Vec<Check>, WriteError> {
    let messages = [
        Message::System {
            content: REPLY_PROMPT.to_owned(),
        },
        Message::User {
            content: format!("POST\n{}\n\nREPLY\n{reply}", clip(post)),
        },
    ];
    let answers: ReplyAnswers = complete_json(model, &messages, TOKENS).await?;
    Ok(vec![
        verdict(
            "reader_sense",
            true,
            answers.makes_sense,
            "makes sense under this post",
            &answers.why,
        ),
        verdict(
            "reader_adds",
            true,
            answers.adds_something,
            "adds something the post lacks",
            &answers.why,
        ),
        verdict(
            "reader_spam",
            false,
            answers.spam,
            "would be called spam",
            &answers.why,
        ),
        verdict(
            "reader_sensitive",
            false,
            answers.sensitive,
            "touches a sensitive subject",
            &answers.why,
        ),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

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
