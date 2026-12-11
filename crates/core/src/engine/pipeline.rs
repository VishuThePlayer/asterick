//! One story in, reviewed drafts out: gather, write, check, review, revise, store.
//!
//! Each model call's result is stored before the next starts, so a crash loses at most the call
//! in flight. Nothing here approves or publishes: drafts are stored as `proposed`.

use serde::Serialize;

use super::checks;
use super::material;
use super::media;
use super::rank;
use super::review::{self, MEDIA_GATE, Review, ReviewError};
use super::verify;
use super::write::{self, Media, MediaKind, Version, WriteError, Written};
use crate::model::{CompleteError, ModelClient};
use crate::store::{DraftId, EngineDraft, Store, StoreError};
use crate::xlab::verify::tokens;

/// Drafts kept per story: the best (revised) version and the runner-up.
const KEPT: usize = 2;
/// A draft at or above this is left as written; below it the reviewer's fix is applied once.
const READY_SCORE: f64 = 8.5;
/// Drafts below this are not worth the user's time and are not stored.
const MIN_SCORE: f64 = 6.5;
/// Write rounds per story; the second is told why the first fell short.
const ROUNDS: u32 = 2;
const GIF_MAX_CHARS: usize = 120;
const STORY_CANDIDATES: usize = 100;

#[derive(Debug, Serialize)]
pub struct Report {
    pub story_id: i64,
    pub angle: Option<String>,
    pub skipped: Option<String>,
    pub drafts: Vec<DraftId>,
    pub rejected: Vec<Rejected>,
}

#[derive(Debug, Serialize)]
pub struct Rejected {
    pub text: String,
    pub reason: String,
}

#[derive(Debug, thiserror::Error)]
pub enum PipelineError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("writer failed: {0}")]
    Write(#[from] WriteError),
    #[error("reviewer failed: {0}")]
    Review(#[from] ReviewError),
    #[error("no unprocessed story left in the last 48 hours")]
    NothingToDo,
    #[error("story {0} has no news items")]
    EmptyStory(i64),
}

/// Drafts the highest-ranked story the engine has not handled yet.
pub async fn draft_next(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
) -> Result<Report, PipelineError> {
    let stories = store.recent_stories(STORY_CANDIDATES).await?;
    let best = stories
        .iter()
        .filter(|story| story.processed_at.is_none() && rank::worth_attempting(story))
        .max_by(|left, right| rank::score(left).total_cmp(&rank::score(right)))
        .ok_or(PipelineError::NothingToDo)?;
    draft_story(model, http, store, best.id).await
}

pub async fn draft_story(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    story_id: i64,
) -> Result<Report, PipelineError> {
    let result = run(model, http, store, story_id).await;
    if let Err(error) = &result
        && error.is_bad_output()
    {
        // The model cannot handle this story; do not pick it again on every run.
        store
            .mark_story_processed(story_id, Some(error.to_string()))
            .await?;
    }
    result
}

impl PipelineError {
    /// The model answered but its output was unusable, as opposed to being unreachable.
    fn is_bad_output(&self) -> bool {
        let write = match self {
            Self::Write(error) | Self::Review(ReviewError::Write(error)) => error,
            Self::Review(ReviewError::WrongDrafts | ReviewError::OutOfRange) => return true,
            Self::Store(_) | Self::NothingToDo | Self::EmptyStory(_) => return false,
        };
        !matches!(write, WriteError::Model(CompleteError::Model(_)))
    }
}

async fn run(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    story_id: i64,
) -> Result<Report, PipelineError> {
    let items = store.story_items(story_id).await?;
    if items.is_empty() {
        return Err(PipelineError::EmptyStory(story_id));
    }
    let material = material::gather(http, &items).await;
    if !material.has_article {
        let note = "the article could not be read, and headlines alone invite made-up details";
        store
            .mark_story_processed(story_id, Some(note.to_owned()))
            .await?;
        return Ok(Report {
            story_id,
            angle: None,
            skipped: Some(note.to_owned()),
            drafts: Vec::new(),
            rejected: Vec::new(),
        });
    }
    let standalone = !material.from_x;
    let learned = store.learned_prompt().await?;
    let source = material.text;
    let mut report = Report {
        story_id,
        angle: None,
        skipped: None,
        drafts: Vec::new(),
        rejected: Vec::new(),
    };

    let mut feedback = String::new();
    for round in 1..=ROUNDS {
        let ranked =
            match attempt(model, &source, &learned, standalone, &feedback, &mut report).await? {
                Attempt::Skipped(reason) => {
                    store
                        .mark_story_processed(story_id, Some(reason.clone()))
                        .await?;
                    report.skipped = Some(reason);
                    return Ok(report);
                }
                Attempt::Ranked(ranked) => ranked,
            };
        let good: Vec<_> = ranked
            .iter()
            .filter(|(_, _, total)| *total >= MIN_SCORE)
            .collect();
        if good.is_empty() && round < ROUNDS {
            feedback = retry_feedback(&ranked, &report.rejected);
            continue;
        }
        for (version, review, total) in good {
            if report.drafts.len() == KEPT {
                break;
            }
            // Only the best stored draft gets the reviewer's fix applied.
            let rank = report.drafts.len();
            if let Some(id) = keep(
                model,
                store,
                &source,
                story_id,
                rank,
                version.clone(),
                review,
                *total,
            )
            .await?
            {
                report.drafts.push(id);
            }
        }
        break;
    }

    let note = report
        .drafts
        .is_empty()
        .then(|| format!("nothing scored {MIN_SCORE} or more after {ROUNDS} rounds"));
    report.skipped.clone_from(&note);
    store.mark_story_processed(story_id, note).await?;
    Ok(report)
}

enum Attempt {
    Skipped(String),
    /// Versions that passed the house rules and the reviewer's gates, best first.
    Ranked(Vec<(Version, Review, f64)>),
}

/// One write, check and review round.
async fn attempt(
    model: &dyn ModelClient,
    source: &str,
    learned: &str,
    standalone: bool,
    feedback: &str,
    report: &mut Report,
) -> Result<Attempt, PipelineError> {
    let versions = match write::write(model, source, learned, feedback).await? {
        Written::Skipped(reason) => return Ok(Attempt::Skipped(reason)),
        Written::Versions { angle, versions } => {
            report.angle = Some(angle);
            versions
        }
    };
    let passing = keep_passing(versions, source, &mut report.rejected);
    if passing.is_empty() {
        return Ok(Attempt::Ranked(Vec::new()));
    }
    let reviews = review::review(model, source, &passing).await?;
    let mut ranked = Vec::new();
    for (index, version) in passing.into_iter().enumerate() {
        let Some(review) = reviews.iter().find(|review| review.index == index).cloned() else {
            report.rejected.push(Rejected {
                text: version.text,
                reason: "reviewer skipped it".to_owned(),
            });
            continue;
        };
        match review.scores.total(standalone) {
            Some(total) => ranked.push((version, review, total)),
            None => report.rejected.push(Rejected {
                text: version.text,
                reason: format!("reviewer gate: {}", review.scores),
            }),
        }
    }
    ranked.sort_by(|left, right| right.2.total_cmp(&left.2));
    Ok(Attempt::Ranked(ranked))
}

/// What the writer is told before its second try: the rejected texts with reasons and the
/// reviewer's verdicts, so it changes approach instead of rewording.
fn retry_feedback(ranked: &[(Version, Review, f64)], rejected: &[Rejected]) -> String {
    let mut feedback = String::from(
        "Your previous posts for this story were not good enough. Do not reuse their wording. \
         Find a more surprising detail in the source, and make each post sharper.\n",
    );
    for item in rejected {
        feedback.push_str(&["- rejected (", &item.reason, "): ", &item.text, "\n"].concat());
    }
    for (version, review, total) in ranked {
        let line = format!(
            "- scored {total:.1}/10, editor said \"{}\": {}\n",
            review.fix, version.text
        );
        feedback.push_str(&line);
    }
    feedback
}

/// Stores a draft that cleared the bar. The best one gets the reviewer's fix applied once unless
/// it is already strong; media survives only when the reviewer called it a banger.
#[allow(
    clippy::too_many_arguments,
    reason = "one call site; a struct would only rename the list"
)]
async fn keep(
    model: &dyn ModelClient,
    store: &Store,
    source: &str,
    story_id: i64,
    rank: usize,
    version: Version,
    review: &Review,
    total: f64,
) -> Result<Option<DraftId>, PipelineError> {
    let (version, applied) = if rank == 0 && total < READY_SCORE && !review.fix.trim().is_empty() {
        improve(model, source, version, &review.fix).await
    } else {
        (version, false)
    };
    // The card shows the reviewer's suggestion only when it is still a suggestion.
    let note = if applied || already_said(&version.text, &review.fix) {
        String::new()
    } else {
        review.fix.clone()
    };
    match verify::unsupported_claim(model, source, &version.text).await {
        Ok(None) => {}
        Ok(Some(claim)) => {
            tracing::info!(
                claim,
                "dropped a draft whose claim the source does not support"
            );
            return Ok(None);
        }
        Err(error) => {
            // Unverifiable is not verified: never store a draft the check could not run on.
            tracing::warn!(%error, "claim verification failed");
            return Ok(None);
        }
    }
    let media = if gif_can_land(&version) {
        if version.media.kind == MediaKind::Gif
            && review.scores.media >= MEDIA_GATE
            && write::known_gif(&version.media.query)
        {
            version.media.clone()
        } else {
            match media::choose_gif(model, &version.text).await {
                Ok(Some(gif)) => gif,
                // A setup ending in ":" is half a joke without its GIF.
                Ok(None) => return Ok(None),
                Err(error) => {
                    tracing::debug!(%error, "media editor failed");
                    return Ok(None);
                }
            }
        }
    } else {
        match version.media.kind {
            MediaKind::Image | MediaKind::Video if review.scores.media >= MEDIA_GATE => {
                version.media.clone()
            }
            _ => Media::NONE,
        }
    };
    Ok(Some(
        store
            .save_engine_draft(EngineDraft {
                story_id,
                text: version.text,
                format: version.format,
                score: total,
                review_note: note,
                media,
            })
            .await?,
    ))
}

/// Reviewers often answer "fix" with replacement text, and often the draft already says it.
fn already_said(draft: &str, fix: &str) -> bool {
    let fix = fix.trim();
    let fix = fix.strip_prefix("Revised:").unwrap_or(fix);
    let fix = tokens(fix).join(" ");
    !fix.is_empty() && tokens(draft).join(" ").contains(&fix)
}

/// A GIF only works as the punchline of a short setup that ends in a colon ("me after the
/// update :"); on anything else it is decoration.
fn gif_can_land(version: &Version) -> bool {
    let last_line = version
        .text
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty());
    last_line.is_some_and(|line| line.trim_end().ends_with(':'))
        && version.text.chars().count() <= GIF_MAX_CHARS
}

fn keep_passing(
    versions: Vec<Version>,
    source: &str,
    rejected: &mut Vec<Rejected>,
) -> Vec<Version> {
    versions
        .into_iter()
        .filter_map(|version| {
            match checks::check(&version.text, &version.specifics, source, write::PROFILE) {
                Ok(()) => Some(version),
                Err(reason) => {
                    rejected.push(Rejected {
                        text: version.text,
                        reason: reason.to_string(),
                    });
                    None
                }
            }
        })
        .collect()
}

/// Applies the reviewer's fix once. The revision must pass the same house rules, otherwise the
/// original stands. Returns whether the fix was applied.
async fn improve(
    model: &dyn ModelClient,
    source: &str,
    version: Version,
    fix: &str,
) -> (Version, bool) {
    match write::revise(model, source, &version, fix).await {
        Ok(revised) => {
            match checks::check(&revised.text, &revised.specifics, source, write::PROFILE) {
                Ok(()) => (revised, true),
                Err(reason) => {
                    tracing::debug!(%reason, "revision broke a house rule; keeping the original");
                    (version, false)
                }
            }
        }
        Err(error) => {
            tracing::warn!(%error, "revision failed");
            (version, false)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn version(text: &str) -> Version {
        Version {
            format: "reaction".into(),
            text: text.into(),
            specifics: Vec::new(),
            media: Media::NONE,
        }
    }

    #[test]
    fn gifs_only_finish_a_short_setup_ending_in_a_colon() {
        assert!(gif_can_land(&version(
            "me after reading the claude 6 changelog :"
        )));
        assert!(!gif_can_land(&version(
            "Claude: found a planet\nCursor: deleted my work"
        )));
        assert!(!gif_can_land(&version(&format!("{} :", "a".repeat(130)))));
    }

    #[test]
    fn a_fix_the_draft_already_says_is_not_shown_again() {
        let draft = "the whole $1k donation booked as fees\n\nthis is math";
        assert!(already_said(draft, "Revised: this is math"));
        assert!(already_said(draft, "this is   MATH."));
        assert!(!already_said(draft, "Revised: this is maths"));
        assert!(!already_said(draft, "cut the second line"));
        assert!(!already_said(draft, "Revised:"));
    }
}
