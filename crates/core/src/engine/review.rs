//! The editor: one call scores a story's drafts on a rubric, names the one edit each needs and
//! judges the media. Its total orders the drafts of one story and drops clear misses. It does not
//! decide what goes out unseen: the pairwise reviewer in `reviewer.rs` does, once it is measured.

use std::fmt::Write as _;

use serde::{Deserialize, Serialize};

use super::guidance::Guidance;
use super::write::{Version, WriteError, complete_json};
use crate::model::{self, Message, ModelClient};

const REVIEWER: &str = include_str!("../../prompts/reviewer.md");
const REVIEWER_TOKENS: u32 = 1_000;
/// Gates for the queue. Invented numbers and claims are already dropped by code before review; the
/// editor's own grounding score marks his kind of personal reaction down (it scored his real posts
/// below drafts 83% of the time), so these gates only drop clear misses.
const GROUNDING_GATE: u8 = 5;
const SPECIFICITY_GATE: u8 = 4;
/// A post strangers cannot follow gets no engagement however clever it is.
const CONTEXT_GATE: u8 = 5;
/// Media is kept only when the reviewer calls it a banger; otherwise the post goes out as text.
pub const MEDIA_GATE: u8 = 8;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Scores {
    pub hook: u8,
    pub specificity: u8,
    pub context: u8,
    pub voice: u8,
    /// Would a developer send it to one specific person.
    #[serde(default)]
    pub shareability: u8,
    /// Is there something to answer or argue with.
    pub replyability: u8,
    /// Would a stranger mute it; higher is worse. Not part of the total.
    #[serde(default)]
    pub risk: u8,
    pub grounding: u8,
    #[serde(default)]
    pub media: u8,
}

impl Scores {
    /// Weighted 0–10, or `None` when a gate fails. Hook weighs most, then whichever of
    /// shareability and replyability is higher: X ranks on predicted shares, replies and quotes,
    /// and a post only has to be sendable or answerable. A reply or quote shows its source post
    /// right next to it, so `standalone` posts alone must explain themselves.
    #[must_use]
    pub fn total(self, standalone: bool) -> Option<f64> {
        if self.grounding < GROUNDING_GATE
            || self.specificity < SPECIFICITY_GATE
            || (standalone && self.context < CONTEXT_GATE)
        {
            return None;
        }
        Some(self.weighted())
    }

    /// The weighted score without the gates, for comparing drafts that a gate would drop.
    #[must_use]
    pub fn weighted(self) -> f64 {
        0.25 * f64::from(self.hook)
            + 0.25 * f64::from(self.shareability.max(self.replyability))
            + 0.20 * f64::from(self.context)
            + 0.15 * f64::from(self.voice)
            + 0.15 * f64::from(self.specificity)
    }

    fn in_range(self) -> bool {
        [
            self.hook,
            self.specificity,
            self.context,
            self.voice,
            self.shareability,
            self.replyability,
            self.risk,
            self.grounding,
            self.media,
        ]
        .into_iter()
        .all(|score| score <= 10)
    }
}

impl std::fmt::Display for Scores {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "hook {} specificity {} context {} voice {} shareability {} replyability {} grounding {}",
            self.hook,
            self.specificity,
            self.context,
            self.voice,
            self.shareability,
            self.replyability,
            self.grounding
        )
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Review {
    pub index: usize,
    #[serde(flatten)]
    pub scores: Scores,
    #[serde(default)]
    pub fix: String,
    /// Misspelt words, names or handles the reviewer found; empty when the draft is clean.
    #[serde(default)]
    pub spelling: String,
    /// Who would forward it to a friend, or "" when the reviewer could name nobody.
    #[serde(default)]
    pub sent_to: String,
    /// Which of the draft's HOOKS reads best as its first line; 0 or none keeps its own.
    #[serde(default)]
    pub best_hook: Option<usize>,
}

/// The most shareability a draft gets when the reviewer can name nobody who would send it on.
const NOBODY_TO_SEND_TO: u8 = 3;

#[derive(Deserialize)]
struct Reply {
    reviews: Vec<Review>,
}

#[derive(Debug, thiserror::Error)]
pub enum ReviewError {
    #[error(transparent)]
    Write(#[from] WriteError),
    #[error("the reviewer did not score every draft exactly once")]
    WrongDrafts,
    #[error("the reviewer gave a score outside 0-10")]
    OutOfRange,
}

impl From<model::CompleteError> for ReviewError {
    fn from(error: model::CompleteError) -> Self {
        Self::Write(WriteError::Model(error))
    }
}

/// Scores `versions` in one call: models judge relative quality better than absolute.
pub async fn review(
    model: &dyn ModelClient,
    material: &str,
    versions: &[Version],
    guidance: &Guidance,
) -> Result<Vec<Review>, ReviewError> {
    review_with(model, material, versions, REVIEWER_TOKENS, guidance).await
}

/// The same, with the first lines each draft could open with (`hooks[i][0]` is its own): the
/// reviewer names the best one in the same call.
pub async fn review_hooked(
    model: &dyn ModelClient,
    material: &str,
    versions: &[Version],
    hooks: &[Vec<String>],
    guidance: &Guidance,
) -> Result<Vec<Review>, ReviewError> {
    reviewed(model, material, versions, hooks, REVIEWER_TOKENS, guidance).await
}

/// The same, with room for more drafts than the engine ever sends at once.
pub async fn review_with(
    model: &dyn ModelClient,
    material: &str,
    versions: &[Version],
    max_tokens: u32,
    guidance: &Guidance,
) -> Result<Vec<Review>, ReviewError> {
    reviewed(model, material, versions, &[], max_tokens, guidance).await
}

async fn reviewed(
    model: &dyn ModelClient,
    material: &str,
    versions: &[Version],
    hooks: &[Vec<String>],
    max_tokens: u32,
    guidance: &Guidance,
) -> Result<Vec<Review>, ReviewError> {
    let mut prompt = format!("SOURCE\n{material}\n");
    for (index, version) in versions.iter().enumerate() {
        let media = match version.media.kind {
            super::write::MediaKind::None => "none".to_owned(),
            kind => format!(
                "{kind:?} \"{}\" ({})",
                version.media.query, version.media.why
            ),
        };
        let _ = write!(
            prompt,
            "\nDRAFT {index} [{}]\n{}\nMEDIA: {media}\n",
            version.format, version.text
        );
        if let Some(lines) = hooks.get(index).filter(|lines| lines.len() > 1) {
            prompt.push_str("HOOKS\n");
            for (number, line) in lines.iter().enumerate() {
                let _ = writeln!(prompt, "{number}. {line}");
            }
        }
    }
    let messages = [
        Message::System {
            content: reviewer_prompt(guidance),
        },
        Message::User { content: prompt },
    ];
    let reply: Reply = complete_json(model, &messages, max_tokens).await?;
    validate(reply.reviews, versions.len())
}

/// The reviewer's prompt: his voice, his moves and the owner's rule on play and facts.
fn reviewer_prompt(guidance: &Guidance) -> String {
    guidance
        .fill(REVIEWER)
        .replace("{{LARP_RULE}}", super::write::LARP_RULE.trim_end())
}

/// Keeps one in-range review per draft. Drafts the reviewer skipped are left unreviewed and
/// later dropped; the call only fails when nothing usable came back.
fn validate(reviews: Vec<Review>, expected: usize) -> Result<Vec<Review>, ReviewError> {
    let mut kept: Vec<Review> = Vec::new();
    for mut review in reviews {
        let sent_to = review.sent_to.trim().to_owned();
        review.sent_to = sent_to;
        // The cap is code, so it holds whether or not the model obeyed it.
        if review.sent_to.is_empty() {
            review.scores.shareability = review.scores.shareability.min(NOBODY_TO_SEND_TO);
        }
        if review.index < expected
            && review.scores.in_range()
            && !kept.iter().any(|other| other.index == review.index)
        {
            kept.push(review);
        }
    }
    if kept.is_empty() {
        return Err(ReviewError::WrongDrafts);
    }
    kept.sort_by_key(|review| review.index);
    Ok(kept)
}

#[cfg(test)]
mod tests {
    #[test]
    fn no_one_to_send_it_to_caps_shareability() {
        let reviews: Vec<super::Review> = serde_json::from_value(serde_json::json!([
            {"index": 0, "hook": 8, "specificity": 8, "context": 8, "voice": 8,
             "shareability": 9, "replyability": 5, "risk": 0, "grounding": 9, "media": 0,
             "sent_to": "  "},
            {"index": 1, "hook": 8, "specificity": 8, "context": 8, "voice": 8,
             "shareability": 9, "replyability": 5, "risk": 0, "grounding": 9, "media": 0,
             "sent_to": "a friend running a local model on 12 GB"}
        ]))
        .unwrap();
        let kept = super::validate(reviews, 2).unwrap();
        assert_eq!(kept[0].scores.shareability, 3);
        assert_eq!(kept[1].scores.shareability, 9);
        assert_eq!(kept[1].sent_to, "a friend running a local model on 12 GB");
    }

    #[test]
    fn the_reviewer_reads_the_larp_rule_and_his_moves() {
        let mut guidance = super::Guidance::plain();
        guidance.moves = vec![crate::engine::moves::Move {
            label: "deadpan".to_owned(),
            text: "took me three days to fix one missing comma".to_owned(),
            said: "he deflates the effort".to_owned(),
        }];
        let prompt = super::reviewer_prompt(&guidance);
        assert!(prompt.contains("A pose is not a claim."));
        assert!(prompt.contains("HOW HE MAKES A POINT"));
        assert!(prompt.contains("is a changelog: hook 5 or less"));
        assert!(!prompt.contains("28 followers") && !prompt.contains("{{"));
    }

    use super::super::write::parse;
    use super::*;

    fn scores(grounding: u8, specificity: u8) -> Scores {
        Scores {
            context: 8,
            hook: 8,
            specificity,
            voice: 8,
            shareability: 8,
            replyability: 8,
            risk: 0,
            grounding,
            media: 0,
        }
    }

    #[test]
    fn gates_drop_ungrounded_or_generic_drafts() {
        assert_eq!(scores(4, 9).total(true), None);
        assert_eq!(scores(9, 3).total(true), None);
        assert!(scores(5, 4).total(true).is_some());
        let total = scores(9, 9).total(true).unwrap();
        assert!((total - 8.15).abs() < 1e-9);
        let lost = Scores {
            context: 4,
            ..scores(9, 9)
        };
        assert_eq!(lost.total(true), None);
        assert!(lost.total(false).is_some());
    }

    #[test]
    fn sendable_and_answerable_posts_total_the_same() {
        let sendable = Scores {
            shareability: 9,
            replyability: 2,
            ..scores(9, 9)
        };
        let answerable = Scores {
            shareability: 2,
            replyability: 9,
            ..scores(9, 9)
        };
        assert_eq!(sendable.total(true), answerable.total(true));
        assert!((sendable.total(true).unwrap() - 8.4).abs() < 1e-9);
    }

    #[test]
    fn risk_is_kept_but_does_not_change_a_drafts_total() {
        let risky = Scores {
            risk: 9,
            ..scores(9, 9)
        };
        assert_eq!(risky.total(true), scores(9, 9).total(true));
    }

    #[test]
    fn reviews_must_cover_each_draft_once() {
        let reply = r#"{"reviews":[
            {"index":1,"hook":7,"specificity":8,"context":7,"voice":6,"replyability":7,"grounding":9,"fix":""},
            {"index":0,"hook":5,"specificity":6,"context":7,"voice":6,"replyability":4,"grounding":9,"fix":"x"}]}"#;
        let parsed: Reply = parse(reply).unwrap();
        let reviews = validate(parsed.reviews, 2).unwrap();
        assert_eq!(reviews[0].fix, "x");

        let parsed: Reply = parse(reply).unwrap();
        assert_eq!(validate(parsed.reviews, 1).unwrap().len(), 1);
        assert!(matches!(
            validate(Vec::new(), 2),
            Err(ReviewError::WrongDrafts)
        ));
    }
}
