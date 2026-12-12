//! The voice check: a judge is shown his real line beside a line Asterick wrote and must say
//! which one a person typed. A judge that can do no better than chance means the drafts sound
//! like him. Only public X text goes to the judge.

use std::fmt::Write as _;

use serde::{Deserialize, Serialize};

use super::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};
use crate::store::{Store, StoreError};

const PROMPT: &str = include_str!("../../prompts/voice_check.md");
/// Pairs asked in one call.
const BATCH: usize = 6;
/// Pairs in a check, at most.
const PAIRS: usize = 24;
/// Fewer pairs than this prove nothing.
pub const MIN_PAIRS: usize = 8;
const TEXT_CHARS: usize = 280;
const TOKENS: u32 = 400;

#[derive(Debug, thiserror::Error)]
pub enum CheckError {
    #[error(transparent)]
    Write(#[from] WriteError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(
        "needs at least {MIN_PAIRS} of his lines and {MIN_PAIRS} lines Asterick wrote; there are {0} pairs"
    )]
    TooFew(usize),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Outcome {
    pub pairs: usize,
    pub correct: usize,
    /// Share the judge got right; 0.5 is chance.
    pub accuracy: f64,
    /// Whether the distance from chance is within what luck explains (95%).
    pub near_chance: bool,
    pub note: String,
}

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    picks: Vec<Pick>,
}

#[derive(Deserialize)]
struct Pick {
    pair: usize,
    human: String,
}

fn clip(text: &str) -> String {
    text.replace('\n', " / ").chars().take(TEXT_CHARS).collect()
}

/// Whether his line is shown as A: fixed per pair and even over many.
fn his_is_a(his: &str, draft: &str) -> bool {
    super::voice::hash(&[his, "|", draft].concat())
        .bytes()
        .last()
        .is_some_and(|byte| byte % 2 == 0)
}

/// Scores `answers` (pair index, "A" or "B") against the pairs.
#[must_use]
pub fn score(pairs: &[(String, String)], answers: &[(usize, String)]) -> Outcome {
    let mut asked = 0;
    let mut correct = 0;
    for (index, answer) in answers {
        let Some((his, draft)) = index.checked_sub(1).and_then(|at| pairs.get(at)) else {
            continue;
        };
        let picked_a = match answer.trim() {
            "A" | "a" => true,
            "B" | "b" => false,
            _ => continue,
        };
        asked += 1;
        if picked_a == his_is_a(his, draft) {
            correct += 1;
        }
    }
    #[allow(clippy::cast_precision_loss, reason = "a few dozen pairs")]
    let accuracy = if asked == 0 {
        0.5
    } else {
        correct as f64 / asked as f64
    };
    #[allow(clippy::cast_precision_loss, reason = "a few dozen pairs")]
    let margin = if asked == 0 {
        1.0
    } else {
        1.96 * (0.25 / asked as f64).sqrt()
    };
    let near_chance = (accuracy - 0.5).abs() <= margin;
    let note = format!(
        "The judge told his line from a draft in {correct} of {asked} pairs ({:.0}%; chance is 50%, \
         luck alone stays within +-{:.0} points). {}",
        accuracy * 100.0,
        margin * 100.0,
        if near_chance {
            "That is chance: the drafts read like him."
        } else if accuracy > 0.5 {
            "Better than chance: the drafts still sound unlike him."
        } else {
            "Worse than chance: the judge took his lines for the model's."
        }
    );
    Outcome {
        pairs: asked,
        correct,
        accuracy,
        near_chance,
        note,
    }
}

/// Runs the check on his X public lines against the posts Asterick wrote, and records it.
pub async fn run(model: &dyn ModelClient, store: &Store) -> Result<Outcome, CheckError> {
    let mine = store
        .voice_lines_of(super::corpus::X_TONE, PAIRS * 2)
        .await?;
    let drafts: Vec<String> = store
        .asterick_lines(PAIRS * 2)
        .await?
        .into_iter()
        .filter(|draft| !mine.contains(draft))
        .collect();
    let pairs: Vec<(String, String)> = mine.into_iter().zip(drafts).take(PAIRS).collect();
    if pairs.len() < MIN_PAIRS {
        return Err(CheckError::TooFew(pairs.len()));
    }
    let mut answers: Vec<(usize, String)> = Vec::new();
    for (batch_index, batch) in pairs.chunks(BATCH).enumerate() {
        let mut input = String::new();
        for (index, (his, draft)) in batch.iter().enumerate() {
            let (a, b) = if his_is_a(his, draft) {
                (his, draft)
            } else {
                (draft, his)
            };
            let _ = write!(
                input,
                "Pair {}\nA: {}\nB: {}\n\n",
                index + 1,
                clip(a),
                clip(b)
            );
        }
        let messages = [
            Message::System {
                content: PROMPT.to_owned(),
            },
            Message::User { content: input },
        ];
        let reply: Reply = complete_json(model, &messages, TOKENS).await?;
        let base = batch_index * BATCH;
        answers.extend(
            reply
                .picks
                .into_iter()
                .map(|pick| (base + pick.pair, pick.human)),
        );
    }
    let outcome = score(&pairs, &answers);
    store
        .record_voice_check(
            super::corpus::X_TONE.to_owned(),
            outcome.pairs,
            outcome.correct,
            outcome.note.clone(),
        )
        .await?;
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(n: usize) -> Vec<(String, String)> {
        (0..n)
            .map(|i| (format!("real {i}"), format!("draft {i}")))
            .collect()
    }

    fn answers_for(
        pairs: &[(String, String)],
        right: impl Fn(usize) -> bool,
    ) -> Vec<(usize, String)> {
        pairs
            .iter()
            .enumerate()
            .map(|(index, (his, draft))| {
                let human_a = his_is_a(his, draft);
                let says_a = if right(index) { human_a } else { !human_a };
                (index + 1, if says_a { "A" } else { "B" }.to_owned())
            })
            .collect()
    }

    #[test]
    fn a_judge_that_is_right_half_the_time_is_at_chance() {
        let pairs = pairs(24);
        let outcome = score(&pairs, &answers_for(&pairs, |i| i % 2 == 0));
        assert_eq!((outcome.pairs, outcome.correct), (24, 12));
        assert!(outcome.near_chance);
    }

    #[test]
    fn a_judge_that_is_nearly_always_right_is_not() {
        let pairs = pairs(24);
        let outcome = score(&pairs, &answers_for(&pairs, |i| i != 3));
        assert_eq!(outcome.correct, 23);
        assert!(!outcome.near_chance);
        assert!(outcome.note.contains("still sound unlike him"));
    }

    #[test]
    fn unanswered_and_unknown_pairs_are_left_out() {
        let pairs = pairs(3);
        let outcome = score(
            &pairs,
            &[(1, "A".into()), (9, "A".into()), (2, "maybe".into())],
        );
        assert_eq!(outcome.pairs, 1);
    }
}
