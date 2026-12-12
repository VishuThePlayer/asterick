//! The strict final editor of posts about his own work: from the candidates that passed every
//! check, it picks one with edits to make, or rejects them all with reasons. Quality over volume:
//! a day with nothing good gets no post. Rules the editor holds are in `prompts/editor_rules.md`.

use std::fmt::Write as _;

use serde::Deserialize;

use super::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};

const EDITOR: &str = include_str!("../../prompts/editor.md");
const RULES: &str = include_str!("../../prompts/editor_rules.md");
const EDITOR_TOKENS: u32 = 900;

/// What the editor decided.
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    /// Candidate `index`, with the edits to make to it.
    Pick {
        index: usize,
        critique: String,
        /// Why it won, in plain words.
        reasoning: String,
    },
    /// None is good enough: the reason for each, and the editor's plain-words summary.
    Reject { why: String, reasoning: String },
}

#[derive(Deserialize)]
struct Reply {
    choice: Option<usize>,
    #[serde(default)]
    critique: String,
    #[serde(default)]
    reasoning: String,
    #[serde(default)]
    reasons: Vec<String>,
}

fn decision(reply: &Reply, candidates: usize) -> Decision {
    let reasoning = reply.reasoning.trim().to_owned();
    match reply.choice.filter(|index| *index < candidates) {
        Some(index) => Decision::Pick {
            index,
            critique: reply.critique.trim().to_owned(),
            reasoning,
        },
        None => Decision::Reject {
            why: if reply.reasons.is_empty() {
                "the editor found none good enough".to_owned()
            } else {
                reply.reasons.join("; ")
            },
            reasoning,
        },
    }
}

/// Asks the editor to pick among `candidates` (their texts) of the story `facts`. `picture` says
/// what goes with the post, if anything.
///
/// # Errors
/// The model could not answer.
pub async fn decide(
    model: &dyn ModelClient,
    facts: &str,
    candidates: &[&str],
    picture: Option<&str>,
) -> Result<Decision, WriteError> {
    let mut prompt = format!("FACTS\n{facts}\nPICTURE: {}\n", picture.unwrap_or("none"));
    for (index, text) in candidates.iter().enumerate() {
        let _ = write!(prompt, "\nCANDIDATE {index}\n{text}\n");
    }
    let messages = [
        Message::System {
            content: EDITOR.replace("{{RULES}}", RULES.trim()),
        },
        Message::User { content: prompt },
    ];
    let reply: Reply = complete_json(model, &messages, EDITOR_TOKENS).await?;
    Ok(decision(&reply, candidates.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(json: &str) -> Reply {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn the_editor_picks_one_with_edits_or_rejects_all_with_reasons() {
        assert_eq!(
            decision(
                &reply(
                    r#"{"choice": 1, "critique": "name Asterick first", "reasoning": "It has the number."}"#
                ),
                3
            ),
            Decision::Pick {
                index: 1,
                critique: "name Asterick first".to_owned(),
                reasoning: "It has the number.".to_owned()
            }
        );
        assert_eq!(
            decision(
                &reply(r#"{"choice": null, "reasons": ["bare number", "hype"]}"#),
                2
            ),
            Decision::Reject {
                why: "bare number; hype".to_owned(),
                reasoning: String::new()
            }
        );
        // A choice that is not a candidate is a rejection.
        assert!(matches!(
            decision(&reply(r#"{"choice": 7}"#), 2),
            Decision::Reject { .. }
        ));
    }
}
