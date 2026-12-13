//! One learning pass, behind "Sync now". Most of it is code over what is already stored:
//! measure every post on his account, set the style defaults his posts support and tidy the
//! learned rules. One step asks a model, and only when something is new: his voice profile. The
//! study step, the reflection and the number-made lessons are gone; what he decides on drafts
//! still reaches the writer through the rules and `learned_prompt`.

use std::fmt::Write as _;

use serde::Serialize;

use super::moves;
use super::profile::{self, ProfileError};
use super::voice;
use crate::model::{Labelled, Lane, ModelClient, Purpose};
use crate::store::{OwnHandle, Store, StoreError};

/// What a pass works with.
pub struct Ctx<'a> {
    /// The router: each step asks under its own purpose.
    pub model: &'a dyn ModelClient,
    pub store: &'a Store,
    pub handle: &'a OwnHandle,
    pub lane: Lane,
    /// He asked for this pass: build a voice profile and compare posts even when neither is due.
    pub asked: bool,
}

/// What a pass did. Every count is a change that is also a line in the ledger.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Report {
    pub posts: usize,
    /// Posts that got a day's views since the last pass.
    pub new_outcomes: usize,
    /// Decisions his own posts revealed: a reply he wrote over a suggestion, or changed.
    pub decisions: usize,
    pub defaults: usize,
    pub voice: bool,
    pub rules_promoted: usize,
    pub rules_retired: usize,
    /// His X lines that got the move they make written down.
    pub moves: usize,
    /// Steps that could not run, in plain words. The rest of the pass still ran.
    pub failed: Vec<String>,
}

impl Report {
    /// Whether anything the writer reads changed.
    #[must_use]
    pub fn changed(&self) -> bool {
        self.defaults + self.rules_promoted + self.rules_retired + self.moves > 0 || self.voice
    }

    /// The pass in one or two plain sentences.
    #[must_use]
    pub fn summary(&self) -> String {
        let count =
            |n: usize, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
        let mut said = format!("Measured {}", count(self.posts, "post", "posts"));
        if self.new_outcomes > 0 {
            let _ = write!(
                said,
                ", {} with a day's views for the first time",
                self.new_outcomes
            );
        }
        let mut parts = Vec::new();
        if self.decisions > 0 {
            parts.push(count(
                self.decisions,
                "new decision found in your own posts",
                "new decisions found in your own posts",
            ));
        }
        if self.defaults > 0 {
            parts.push(count(
                self.defaults,
                "style default set from your posts",
                "style defaults set from your posts",
            ));
        }
        if self.voice {
            parts.push("a new description of how you write".to_owned());
        }
        if self.rules_promoted > 0 {
            parts.push(count(
                self.rules_promoted,
                "line became a standing rule",
                "lines became standing rules",
            ));
        }
        if self.moves > 0 {
            parts.push(count(
                self.moves,
                "line of yours got its move written down",
                "lines of yours got their move written down",
            ));
        }
        if self.rules_retired > 0 {
            parts.push(count(self.rules_retired, "rule retired", "rules retired"));
        }
        parts.extend(self.failed.iter().cloned());
        if parts.is_empty() {
            said.push_str(". Nothing new since the last run.");
        } else {
            let _ = write!(said, ". {}.", capitalised(&parts.join("; ")));
        }
        said
    }
}

fn capitalised(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// The most calls one pass spends writing the moves of his lines: about his 77 X lines.
const MOVE_CALLS: usize = 4;

/// Runs one pass. `on_step` is told what the pass is doing, for the screen. Only the database
/// failing ends a pass early: a model that cannot answer is noted and the pass goes on.
pub async fn run(
    ctx: &Ctx<'_>,
    on_step: &(dyn Fn(&'static str) + Sync),
) -> Result<Report, StoreError> {
    let store = ctx.store;
    let mut report = Report::default();

    on_step("Measuring your posts");
    let measured = store.measure_posts(ctx.handle.clone()).await?;
    report.posts = measured.posts;
    report.new_outcomes = measured.settled;
    report.decisions = measured.decisions;
    let derived = voice::derive(&store.own_samples().await?, store.emoji_verdicts().await?);
    report.defaults = store.file_style_defaults(derived).await?;
    let tidied = store.tidy_rules().await?;
    report.rules_promoted = tidied.promoted;
    report.rules_retired = tidied.retired;

    let never = store.never_mention().await?;
    if ctx.asked || store.voice_due().await? {
        on_step("Describing how you write");
        let model =
            Labelled::new(ctx.model, ctx.lane, "Describing how he writes").task(Purpose::Study);
        match profile::build(&model, store, &never).await {
            Ok(_) => report.voice = true,
            // Too few posts or unusable lines: the next pass tries again.
            Err(ProfileError::TooFewPosts(_) | ProfileError::TooFewLines) => {}
            Err(ProfileError::Store(error)) => return Err(error),
            Err(ProfileError::Write(error)) => {
                tracing::warn!(%error, "could not build a voice profile");
                report
                    .failed
                    .push(format!("could not describe how you write ({error})"));
            }
        }
    }
    if !store.lines_without_moves(1).await?.is_empty() {
        on_step("Writing down how you make a point");
        let model = Labelled::new(ctx.model, ctx.lane, "Writing down the move of each line")
            .task(Purpose::ShipLog);
        match moves::annotate(&model, store, MOVE_CALLS).await {
            Ok(count) => report.moves = count,
            Err(moves::AnnotateError::Store(error)) => return Err(error),
            Err(moves::AnnotateError::Write(error)) => {
                tracing::warn!(%error, "could not write down the moves of his lines");
                report
                    .failed
                    .push(format!("could not write down how you make a point ({error})"));
            }
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_summary_says_what_changed_in_plain_words() {
        let report = Report {
            posts: 61,
            new_outcomes: 3,
            defaults: 1,
            ..Report::default()
        };
        assert_eq!(
            report.summary(),
            "Measured 61 posts, 3 with a day's views for the first time. 1 style default set from \
             your posts."
        );
        assert!(report.changed());
    }

    #[test]
    fn a_pass_with_nothing_new_says_so() {
        let report = Report {
            posts: 8,
            ..Report::default()
        };
        assert!(!report.changed());
        assert_eq!(
            report.summary(),
            "Measured 8 posts. Nothing new since the last run."
        );
    }
}
