//! The reviewer: decides which draft is good enough to go out with nobody looking. It never gives
//! a draft a mark of its own. It is asked one kind of question only: of these two texts, which is
//! the better post for this account. The texts it learns his taste from, and the ones a draft is
//! compared with, are texts whose outcome is known: drafts he took, drafts he turned down, and
//! posts that stand high or low among his own.
//!
//! Every pair is asked twice, the second time with its two texts swapped, and an answer counts
//! only when it is the same both times.
//!
//! It is measured before it is trusted. Pairs of known texts, one known to be better, are judged
//! in the same batches a draft is judged in, with the outcome of both hidden; the reviewer is
//! right when it prefers the better one. Only a recent measurement above [`BAR`] on pairs of
//! drafts lets [`pick`] choose what goes out.

use std::fmt::Write as _;
use std::time::Duration;

use chrono::Utc;
use futures_util::{StreamExt, stream};
use serde::Deserialize;
use serde_json::json;

use super::guidance::Guidance;
use super::write::{WriteError, complete_json};
use crate::model::{CompleteError, Labelled, Lane, Message, ModelClient, ModelError, Purpose};
use crate::store::{
    DraftId, Known, NewReviewerRun, PostCandidate, Standing, Store, StoreError, Tier, about_draft,
};

const PROMPT: &str = include_str!("../../prompts/reviewer_pairs.md");
const TOKENS: u32 = 900;
/// Known texts of each tier the reviewer reads with their outcome, to learn his taste.
const EXAMPLES_PER_TIER: usize = 5;
/// Pairs in one call. No text is in two pairs of a call: a text that keeps coming back is
/// judged as "the one under test" and loses for it.
const BATCH: usize = 6;
/// A text is cut to this many characters, and what it reacts to to this many.
const TEXT_CHARS: usize = 300;
const UNDER_CHARS: usize = 160;
/// The reviewer must prefer the text known to be better this often to be trusted.
pub const BAR: f64 = 0.70;
/// Fewer comparisons than this prove nothing either way.
pub const MIN_PAIRS: usize = 24;
/// Known texts of each tier used in a measurement, the newest first.
const MEASURED_PER_TIER: usize = 12;
/// Known texts each measured text is compared with.
const OPPONENTS: usize = 6;
/// Known drafts a new draft is compared with: this many he took and as many he turned down.
const FACED_PER_TIER: usize = 3;
/// The share of them a draft must beat to go out,
pub const PASS: f64 = 0.75;
/// over at least this many steady answers: two wins out of two prove little.
const MIN_DUELS: usize = 4;
/// Pairs of known texts mixed into each call that judges drafts. When the reviewer gets fewer
/// than [`CHECKS_RIGHT`] of them right, that call's answers are not counted.
const CHECKS: usize = 3;
const CHECKS_RIGHT: usize = 2;
/// Drafts given a standing in one pick: each costs a share of four calls.
const JUDGED_PER_PICK: usize = 3;
/// A measurement waits this long, this many times, for a judge that is at its own limit.
const PATIENCE: Duration = Duration::from_secs(20);
const PATIENCE_TRIES: u32 = 9;

#[derive(Debug, thiserror::Error)]
pub enum ReviewerError {
    #[error(transparent)]
    Write(#[from] WriteError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("the reviewer answered none of the pairs")]
    NoPicks,
}

/// A text as the reviewer is shown it.
#[derive(Debug, Clone, Copy)]
struct Side<'a> {
    id: &'a str,
    text: &'a str,
    /// What it is about or what it answers.
    under: Option<&'a str>,
}

impl<'a> From<&'a Known> for Side<'a> {
    fn from(known: &'a Known) -> Self {
        Self {
            id: &known.id,
            text: &known.text,
            under: known.under.as_deref(),
        }
    }
}

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    picks: Vec<Pick>,
}

#[derive(Deserialize)]
struct Pick {
    pair: usize,
    better: String,
}

fn clip(text: &str, chars: usize) -> String {
    text.replace('\n', " / ").chars().take(chars).collect()
}

fn shown(text: &Side<'_>) -> String {
    let under = text
        .under
        .map(|under| format!("[{}] ", clip(under, UNDER_CHARS)))
        .unwrap_or_default();
    format!("{under}{}", clip(text.text, TEXT_CHARS))
}

/// Whether the first text of a pair is shown as A: fixed for the two texts, and A as often as B
/// over many pairs, so a lean toward one position cancels out. `swapped` turns it round.
fn first_is_a(first: &str, second: &str, swapped: bool) -> bool {
    let hash = super::voice::hash(&[first, "|", second].concat());
    hash.bytes().last().is_some_and(|byte| byte % 2 == 0) != swapped
}

/// The known texts the reviewer reads with their outcome: the newest of each tier that are not
/// in a pair of this call.
fn examples<'a>(known: &'a [Known], pairs: &[(Side<'_>, Side<'_>)]) -> Vec<&'a Known> {
    let in_a_pair = |id: &str| pairs.iter().any(|(a, b)| a.id == id || b.id == id);
    Tier::ALL
        .into_iter()
        .flat_map(|tier| {
            known
                .iter()
                .filter(move |text| text.tier == tier)
                .filter(|text| !in_a_pair(&text.id))
                .take(EXAMPLES_PER_TIER)
        })
        .collect()
}

/// His record with each draft format, counted over the known drafts that are not in a pair of
/// this call: "contrast: he took 0 of 7".
fn format_record(known: &[Known], pairs: &[(Side<'_>, Side<'_>)]) -> String {
    let in_a_pair = |id: &str| pairs.iter().any(|(a, b)| a.id == id || b.id == id);
    let decided: Vec<(&str, bool)> = known
        .iter()
        .filter(|text| !in_a_pair(&text.id))
        .filter_map(|text| Some((text.format.as_deref()?, text.tier == Tier::Took)))
        .collect();
    let mut formats: Vec<&str> = decided.iter().map(|(format, _)| *format).collect();
    formats.sort_unstable();
    formats.dedup();
    let mut record = String::new();
    for format in formats {
        let of_format = || decided.iter().filter(|(other, _)| *other == format);
        let _ = writeln!(
            record,
            "- {format}: he took {} of {}",
            of_format().filter(|(_, took)| *took).count(),
            of_format().count()
        );
    }
    record
}

fn render(
    known: &[Known],
    examples: &[&Known],
    pairs: &[(Side<'_>, Side<'_>)],
    replies: bool,
    swapped: bool,
) -> String {
    let mut input = String::from("WHAT IS KNOWN\n");
    for tier in Tier::ALL {
        let of_tier: Vec<&&Known> = examples.iter().filter(|text| text.tier == tier).collect();
        if of_tier.is_empty() {
            continue;
        }
        let _ = writeln!(input, "{}:", capitalised(tier.words(replies)));
        for known in of_tier {
            let _ = writeln!(input, "- ({}) {}", known.note, shown(&Side::from(*known)));
        }
    }
    let record = format_record(known, pairs);
    if !record.is_empty() {
        let _ = write!(input, "His record with each draft format:\n{record}");
    }
    input.push_str("\nPAIRS\n");
    for (index, (first, second)) in pairs.iter().enumerate() {
        let (a, b) = if first_is_a(first.id, second.id, swapped) {
            (first, second)
        } else {
            (second, first)
        };
        let _ = writeln!(
            input,
            "PAIR {}\nA: {}\nB: {}\n",
            index + 1,
            shown(a),
            shown(b)
        );
    }
    input
}

fn capitalised(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// One call about the pairs, with every pair's sides swapped when `swapped`. `Some(true)` where
/// the first text of a pair was preferred; a pair the model did not answer is `None`.
async fn ask(
    model: &dyn ModelClient,
    voice: &str,
    known: &[Known],
    pairs: &[(Side<'_>, Side<'_>)],
    (replies, swapped): (bool, bool),
) -> Result<Vec<Option<bool>>, ReviewerError> {
    let messages = [
        Message::System {
            content: PROMPT.replace("{{VOICE}}", voice),
        },
        Message::User {
            content: render(known, &examples(known, pairs), pairs, replies, swapped),
        },
    ];
    let reply: Reply = complete_json(model, &messages, TOKENS).await?;
    Ok(pairs
        .iter()
        .enumerate()
        .map(|(index, (first, second))| {
            let pick = reply.picks.iter().find(|pick| pick.pair == index + 1)?;
            let chose_a = match pick.better.trim() {
                "A" | "a" => true,
                "B" | "b" => false,
                _ => return None,
            };
            Some(chose_a == first_is_a(first.id, second.id, swapped))
        })
        .collect())
}

/// How long a judgement may wait for a judge that is at its own limit.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Wait {
    /// A draft about to go out does not wait.
    No,
    /// A measurement is in no hurry.
    Yes,
}

/// Judges the pairs twice, the second time with the two texts of every pair swapped. An answer
/// counts only when it is the same both times: a pick that follows the position is no pick, and
/// is left out as `None`. No answer at all is an error.
async fn judge(
    model: &dyn ModelClient,
    voice: &str,
    known: &[Known],
    pairs: &[(Side<'_>, Side<'_>)],
    (replies, wait): (bool, Wait),
) -> Result<Vec<Option<bool>>, ReviewerError> {
    let mut asked = Vec::new();
    for swapped in [false, true] {
        let mut tries = 0;
        asked.push(loop {
            match ask(model, voice, known, pairs, (replies, swapped)).await {
                // The judge cannot take a request this minute: its own limit, or no key is ready.
                Err(ReviewerError::Write(WriteError::Model(CompleteError::Model(
                    ModelError::Unavailable(_),
                )))) if wait == Wait::Yes && tries < PATIENCE_TRIES => {
                    tries += 1;
                    tokio::time::sleep(PATIENCE).await;
                }
                other => break other?,
            }
        });
    }
    let answers: Vec<Option<bool>> = asked[0]
        .iter()
        .zip(&asked[1])
        .map(|(plain, swapped)| plain.filter(|answer| Some(*answer) == *swapped))
        .collect();
    if answers.iter().all(Option::is_none) {
        return Err(ReviewerError::NoPicks);
    }
    Ok(answers)
}

/// Pairs of known texts with the better one first: each of the newest texts of a good tier
/// beside a few of the tier known to be worse.
fn known_pairs(known: &[Known]) -> Vec<(&Known, &Known)> {
    let mut pairs = Vec::new();
    for tier in [Tier::Took, Tier::Top] {
        let of = |tier: Tier| -> Vec<&Known> {
            known
                .iter()
                .filter(|text| text.tier == tier)
                .take(MEASURED_PER_TIER)
                .collect()
        };
        let (good, bad) = (of(tier), of(tier.opposite()));
        if bad.is_empty() {
            continue;
        }
        // Spread over the worse texts, so no one of them decides the number.
        let faced = OPPONENTS.min(bad.len());
        let stride = bad.len() / faced;
        for (index, better) in good.iter().enumerate() {
            for step in 0..faced {
                pairs.push((*better, bad[(index + step * stride) % bad.len()]));
            }
        }
    }
    pairs
}

/// Sorts pairs into calls of at most [`BATCH`] where no text appears twice.
fn batches<'a>(pairs: Vec<(Side<'a>, Side<'a>)>) -> Vec<Vec<(Side<'a>, Side<'a>)>> {
    let mut batches: Vec<Vec<(Side<'a>, Side<'a>)>> = Vec::new();
    for pair in pairs {
        let ids = [pair.0.id, pair.1.id];
        let fits = |batch: &Vec<(Side<'a>, Side<'a>)>| {
            batch.len() < BATCH
                && !batch
                    .iter()
                    .any(|(a, b)| ids.contains(&a.id) || ids.contains(&b.id))
        };
        match batches.iter_mut().find(|batch| fits(batch)) {
            Some(batch) => batch.push(pair),
            None => batches.push(vec![pair]),
        }
    }
    batches
}

fn share(part: usize, whole: usize) -> f64 {
    if whole == 0 {
        return 0.0;
    }
    #[allow(clippy::cast_precision_loss, reason = "a few dozen comparisons")]
    {
        part as f64 / whole as f64
    }
}

/// How he writes, for the reviewer's instructions.
async fn voice_of(store: &Store) -> Result<String, StoreError> {
    Ok(Guidance::load(store, "original", "other", &[])
        .await?
        .fill("{{VOICE}}"))
}

fn judge_model(model: &dyn ModelClient) -> Labelled<'_> {
    Labelled::new(model, Lane::Background, "Reviewer").task(Purpose::Judge)
}

/// One kind of comparison in a measurement, and how often the reviewer was right.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Tally {
    /// Pairs it gave the same answer to both ways round.
    pairs: usize,
    correct: usize,
    /// Pairs where its answer changed when the two texts were swapped; these count for nothing.
    unsure: usize,
}

/// Measures the reviewer and stores the result: pairs of known texts, the better one known,
/// judged with both outcomes hidden. Whether it is trusted is decided on the pairs of drafts;
/// posts and replies are measured and reported beside them. `judge_name` is the route or model,
/// for the record.
pub async fn calibrate(
    model: &dyn ModelClient,
    store: &Store,
    judge_name: &str,
    progress: &(dyn Fn(String) + Sync),
) -> Result<NewReviewerRun, ReviewerError> {
    let voice = voice_of(store).await?;
    let model = judge_model(model);
    let (mut drafts, mut posts, mut replies) =
        (Tally::default(), Tally::default(), Tally::default());
    for of_replies in [false, true] {
        let known = store.reviewer_known(of_replies).await?;
        let pairs = known_pairs(&known);
        let tier_of = |id: &str| {
            known
                .iter()
                .find(|text| text.id == id)
                .map(|text| text.tier)
        };
        let calls = batches(
            pairs
                .iter()
                .map(|(better, worse)| (Side::from(*better), Side::from(*worse)))
                .collect(),
        );
        // Several calls at once when the judge is in the cloud; read back in order.
        let (model, voice, known) = (&model, &voice, &known);
        let what = if of_replies {
            "replies, call"
        } else {
            "posts, call"
        };
        let total = calls.len();
        let asking: Vec<_> = calls
            .iter()
            .enumerate()
            .map(|(index, batch)| async move {
                progress(format!("{what} {} of {total}", index + 1));
                judge(model, voice, known, batch, (of_replies, Wait::Yes)).await
            })
            .collect();
        let answered: Vec<Result<Vec<Option<bool>>, ReviewerError>> = stream::iter(asking)
            .buffered(model.parallel(Purpose::Judge))
            .collect()
            .await;
        for (batch, asked) in calls.iter().zip(answered) {
            let answers = match asked {
                Ok(answers) => answers,
                // The judge is unreachable: a half measurement is no measurement.
                Err(error @ ReviewerError::Write(WriteError::Model(CompleteError::Model(_)))) => {
                    return Err(error);
                }
                Err(error) => {
                    tracing::warn!(%error, "the reviewer's answer was unusable");
                    continue;
                }
            };
            for ((better, _), answer) in batch.iter().zip(answers) {
                let tally = match (of_replies, tier_of(better.id)) {
                    (true, _) => &mut replies,
                    (false, Some(Tier::Took)) => &mut drafts,
                    (false, _) => &mut posts,
                };
                match answer {
                    Some(chose_better) => {
                        tally.pairs += 1;
                        tally.correct += usize::from(chose_better);
                    }
                    None => tally.unsure += 1,
                }
            }
        }
    }
    let run = conclude(judge_name, drafts, posts, replies);
    store.save_reviewer_run(run.clone()).await?;
    Ok(run)
}

/// The measurement as a row. Trust is decided on the pairs of drafts alone: choosing between
/// drafts is the reviewer's one job, and a draft is only ever compared with drafts. How well it
/// tells posts and replies that did well from ones that did not is reported beside it.
fn conclude(judge_name: &str, drafts: Tally, posts: Tally, replies: Tally) -> NewReviewerRun {
    let accuracy = share(drafts.correct, drafts.pairs);
    let trusted = drafts.pairs >= MIN_PAIRS && accuracy >= BAR;
    let verdict = if drafts.pairs < MIN_PAIRS {
        format!("Too few to trust it: it needs {MIN_PAIRS} pairs")
    } else if trusted {
        format!(
            "That clears its {:.0}% bar, so it now chooses which draft goes out",
            BAR * 100.0
        )
    } else {
        format!(
            "That is under its {:.0}% bar, so it decides nothing yet",
            BAR * 100.0
        )
    };
    let summary = format!(
        "Measured the reviewer on {} pairs of a draft you took and one you turned down, the \
         answer hidden: right on {} ({:.0}%). On {} more its answer changed when the two drafts \
         were swapped, so those count for nothing. {verdict}. Beside that, it told your best \
         posts from your weakest {} times in {}, and the replies that did best from the ones \
         that did worst {} times in {}.",
        drafts.pairs,
        drafts.correct,
        accuracy * 100.0,
        drafts.unsure,
        posts.correct,
        posts.pairs,
        replies.correct,
        replies.pairs,
    );
    let set = |name: &str, tally: Tally| {
        json!({
            "name": name, "pairs": tally.pairs, "correct": tally.correct, "unsure": tally.unsure,
        })
    };
    NewReviewerRun {
        judge: judge_name.to_owned(),
        pairs: drafts.pairs,
        correct: drafts.correct,
        bar: BAR,
        trusted,
        detail: json!({
            "sets": [
                set("Drafts you took against drafts you turned down", drafts),
                set("Your best posts against your weakest", posts),
                set("Replies that did best against replies that did worst", replies),
            ],
        }),
        summary,
    }
}

/// What a draft is known as while it is judged.
fn draft_id(draft: &PostCandidate) -> String {
    format!("draft:{}", draft.id)
}

/// Compares up to [`JUDGED_PER_PICK`] drafts that have no standing yet with known drafts, and
/// keeps the standing each gets. Each draft meets every opponent once, one per call, and each
/// call carries a few pairs of known texts whose answer is known: a call that gets those wrong
/// is not counted.
async fn give_standings(
    model: &dyn ModelClient,
    store: &Store,
    drafts: &[PostCandidate],
) -> Result<Vec<(DraftId, Standing)>, ReviewerError> {
    let known = store.reviewer_known(false).await?;
    let of = |tier: Tier| known.iter().filter(move |text| text.tier == tier);
    let faced: Vec<&Known> = of(Tier::Took)
        .take(FACED_PER_TIER)
        .chain(of(Tier::Refused).take(FACED_PER_TIER))
        .collect();
    let new: Vec<&PostCandidate> = drafts
        .iter()
        .filter(|draft| draft.reviewer.is_none())
        .take(JUDGED_PER_PICK)
        .collect();
    if faced.is_empty() || new.is_empty() {
        return Ok(Vec::new());
    }
    // Pairs with a known answer, from texts no draft faces.
    let checks: Vec<(&Known, &Known)> = known_pairs(&known)
        .into_iter()
        .filter(|(better, worse)| {
            better.tier == Tier::Took
                && !faced
                    .iter()
                    .any(|text| text.id == better.id || text.id == worse.id)
        })
        .collect();
    let voice = voice_of(store).await?;
    let ids: Vec<String> = new.iter().map(|draft| draft_id(draft)).collect();
    let abouts: Vec<Option<String>> = new
        .iter()
        .map(|draft| about_draft(draft.format.as_deref(), draft.story_title.as_deref()))
        .collect();
    // In each round every draft meets a different opponent, so no text is in two pairs. Each
    // round is one call (asked twice); several go at once when the judge is in the cloud.
    let mut rounds: Vec<(Vec<(Side<'_>, Side<'_>)>, usize)> = Vec::new();
    for round in 0..faced.len() {
        let mut pairs: Vec<(Side<'_>, Side<'_>)> = Vec::new();
        for (at, draft) in new.iter().enumerate() {
            let entrant = Side {
                id: &ids[at],
                text: &draft.text,
                under: abouts[at].as_deref(),
            };
            pairs.push((entrant, Side::from(faced[(round + at) % faced.len()])));
        }
        let asked: Vec<&(&Known, &Known)> = checks
            .iter()
            .cycle()
            .skip(round * CHECKS)
            .take(CHECKS.min(checks.len()))
            .collect();
        pairs.extend(
            asked
                .iter()
                .map(|(better, worse)| (Side::from(*better), Side::from(*worse))),
        );
        rounds.push((pairs, asked.len()));
    }
    let (voice, known) = (&voice, &known);
    let calls: Vec<_> = rounds
        .iter()
        .map(|(pairs, _)| judge(model, voice, known, pairs, (false, Wait::No)))
        .collect();
    let answered: Vec<Result<Vec<Option<bool>>, ReviewerError>> = stream::iter(calls)
        .buffered(model.parallel(Purpose::Judge))
        .collect()
        .await;
    let mut duels: Vec<Vec<(&Known, bool)>> = vec![Vec::new(); new.len()];
    for (round, ((_, asked), answers)) in rounds.iter().zip(answered).enumerate() {
        let answers = answers?;
        let right = answers[new.len()..]
            .iter()
            .filter(|answer| **answer == Some(true))
            .count();
        if *asked > 0 && right < CHECKS_RIGHT.min(*asked) {
            tracing::info!(
                round,
                right,
                "the reviewer missed its known pairs; the call is not counted"
            );
            continue;
        }
        for (at, answer) in answers[..new.len()].iter().enumerate() {
            if let Some(won) = answer {
                duels[at].push((faced[(round + at) % faced.len()], *won));
            }
        }
    }
    let mut standings = Vec::new();
    for (draft, duels) in new.iter().zip(duels) {
        if duels.is_empty() {
            continue;
        }
        let standing = standing(&duels);
        store.save_standing(draft.id, standing.clone()).await?;
        standings.push((draft.id, standing));
    }
    Ok(standings)
}

/// The duels as a standing: the share won, and the same per tier in words.
fn standing(duels: &[(&Known, bool)]) -> Standing {
    let beat = duels.iter().filter(|(_, won)| *won).count();
    let lines = [Tier::Refused, Tier::Took]
        .into_iter()
        .filter_map(|tier| {
            let faced: Vec<bool> = duels
                .iter()
                .filter(|(opponent, _)| opponent.tier == tier)
                .map(|(_, won)| *won)
                .collect();
            (!faced.is_empty()).then(|| {
                format!(
                    "beat {} of {} {}",
                    faced.iter().filter(|won| **won).count(),
                    faced.len(),
                    tier.words(false)
                )
            })
        })
        .collect();
    Standing {
        score: share(beat, duels.len()),
        beat,
        of: duels.len(),
        lines,
        judged_at: Utc::now(),
    }
}

/// Which of `drafts` he would post, with the reason in one line; `None` when none of them beats
/// enough of the known drafts ([`PASS`], over [`MIN_DUELS`] steady answers or more). Each draft keeps the standing it is given, so a draft
/// is judged once. The model is called inline, under the `judge` route.
pub async fn pick(
    model: &dyn ModelClient,
    store: &Store,
    drafts: &[PostCandidate],
) -> Result<Option<(DraftId, String)>, ReviewerError> {
    let judged = give_standings(&judge_model(model), store, drafts).await?;
    let best = drafts
        .iter()
        .filter_map(|draft| {
            let fresh = judged.iter().find(|(id, _)| *id == draft.id);
            let standing = fresh
                .map(|(_, standing)| standing)
                .or(draft.reviewer.as_ref())?;
            Some((draft.id, standing.clone()))
        })
        .max_by(|left, right| left.1.score.total_cmp(&right.1.score));
    Ok(best
        .filter(|(_, standing)| standing.score >= PASS && standing.of >= MIN_DUELS)
        .map(|(id, standing)| (id, why(&standing))))
}

/// A standing in one line: "The reviewer put it above 3 of 4 known drafts (it needs 75%): ...".
#[must_use]
pub fn why(standing: &Standing) -> String {
    format!(
        "The reviewer put it above {} of {} known drafts (it needs {:.0}%): {}",
        standing.beat,
        standing.of,
        PASS * 100.0,
        standing.lines.join(", ")
    )
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use futures_util::stream;

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason};

    fn known(id: &str, tier: Tier, text: &str) -> Known {
        Known {
            id: id.to_owned(),
            text: text.to_owned(),
            under: None,
            format: None,
            tier,
            note: "you took it".to_owned(),
        }
    }

    /// Prefers whichever text of a pair says "good", and A when neither or both do.
    struct Taste;

    #[async_trait]
    impl ModelClient for Taste {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let input = request.messages[1].text();
            let pairs = input.split("PAIR ").skip(1);
            let picks: Vec<serde_json::Value> = pairs
                .enumerate()
                .map(|(index, pair)| {
                    let line = |side: &str| pair.lines().find(|line| line.starts_with(side));
                    let good = |line: Option<&str>| line.is_some_and(|line| line.contains("good"));
                    let better = if good(line("B: ")) && !good(line("A: ")) {
                        "B"
                    } else {
                        "A"
                    };
                    json!({"pair": index + 1, "better": better})
                })
                .collect();
            Ok(Box::pin(stream::iter([
                Ok(ChatEvent::TextDelta(json!({ "picks": picks }).to_string())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ])))
        }
    }

    fn texts() -> Vec<Known> {
        let mut texts = Vec::new();
        for n in 0..6 {
            texts.push(known(
                &format!("draft:t{n}"),
                Tier::Took,
                &format!("good one {n}"),
            ));
            texts.push(known(
                &format!("draft:r{n}"),
                Tier::Refused,
                &format!("dull one {n}"),
            ));
        }
        texts
    }

    #[test]
    fn no_text_is_twice_in_a_call_or_shown_with_its_outcome_in_its_own_call() {
        let texts = texts();
        let pairs = known_pairs(&texts);
        // Six drafts he took, each beside all six he turned down.
        assert_eq!(pairs.len(), 36);
        assert!(
            pairs
                .iter()
                .all(|(better, worse)| better.tier.good() && !worse.tier.good())
        );
        let calls = batches(
            pairs
                .iter()
                .map(|(better, worse)| (Side::from(*better), Side::from(*worse)))
                .collect(),
        );
        for call in &calls {
            let mut ids: Vec<&str> = call.iter().flat_map(|(a, b)| [a.id, b.id]).collect();
            let all = ids.len();
            ids.sort_unstable();
            ids.dedup();
            assert_eq!(ids.len(), all);
            assert!(call.len() <= BATCH);
            let shown: Vec<&str> = examples(&texts, call)
                .iter()
                .map(|text| text.id.as_str())
                .collect();
            assert!(ids.iter().all(|id| !shown.contains(id)));
        }
        assert_eq!(calls.iter().map(Vec::len).sum::<usize>(), 36);
    }

    #[tokio::test]
    async fn a_judge_with_his_taste_is_right_on_every_known_pair() {
        let texts = texts();
        let pairs: Vec<(Side<'_>, Side<'_>)> = known_pairs(&texts)
            .iter()
            .take(BATCH)
            .map(|(better, worse)| (Side::from(*better), Side::from(*worse)))
            .collect();
        let call = batches(pairs).remove(0);
        let answers = judge(&Taste, "plain", &texts, &call, (false, Wait::No))
            .await
            .unwrap();
        assert!(answers.iter().all(|answer| *answer == Some(true)));
        let input = render(&texts, &examples(&texts, &call), &call, false, false);
        assert!(input.starts_with("WHAT IS KNOWN\nDrafts you took:\n- (you took it) good one"));
    }

    /// Always prefers whatever is shown as A.
    struct FirstSeen;

    #[async_trait]
    impl ModelClient for FirstSeen {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let pairs = request.messages[1].text().matches("PAIR ").count();
            let picks: Vec<serde_json::Value> = (1..=pairs)
                .map(|pair| json!({"pair": pair, "better": "A"}))
                .collect();
            Ok(Box::pin(stream::iter([
                Ok(ChatEvent::TextDelta(json!({ "picks": picks }).to_string())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ])))
        }
    }

    #[tokio::test]
    async fn a_judge_that_follows_the_position_has_no_say() {
        let texts = texts();
        let call = vec![(Side::from(&texts[0]), Side::from(&texts[1]))];
        let asked = judge(&FirstSeen, "plain", &texts, &call, (false, Wait::No)).await;
        assert!(matches!(asked, Err(ReviewerError::NoPicks)));
    }

    #[test]
    fn a_standing_counts_the_known_drafts_beaten() {
        let texts = texts();
        let duels = [
            (&texts[1], true),
            (&texts[3], true),
            (&texts[0], true),
            (&texts[2], false),
        ];
        let standing = standing(&duels);
        assert!((standing.score - 0.75).abs() < 1e-9);
        assert_eq!(
            standing.lines,
            [
                "beat 2 of 2 drafts you turned down",
                "beat 1 of 2 drafts you took"
            ]
        );
        assert_eq!(
            why(&standing),
            "The reviewer put it above 3 of 4 known drafts (it needs 75%): beat 2 of 2 drafts \
             you turned down, beat 1 of 2 drafts you took"
        );
    }

    #[test]
    fn a_measurement_is_trusted_only_above_the_bar_with_enough_pairs_of_drafts() {
        let tally = |pairs, correct| Tally {
            pairs,
            correct,
            unsure: 2,
        };
        // Posts and replies are reported, and do not decide.
        let good = conclude("judge route", tally(30, 22), tally(10, 3), tally(8, 4));
        assert!(good.trusted);
        assert_eq!((good.pairs, good.correct), (30, 22));
        assert!(good.summary.starts_with(
            "Measured the reviewer on 30 pairs of a draft you took and one you turned down, the \
             answer hidden: right on 22 (73%). On 2 more its answer changed"
        ));
        assert!(
            good.summary
                .contains("so it now chooses which draft goes out.")
        );
        assert!(
            good.summary
                .ends_with("the replies that did best from the ones that did worst 4 times in 8.")
        );
        let weak = conclude("judge route", tally(30, 19), tally(10, 10), tally(0, 0));
        assert!(!weak.trusted);
        let few = conclude("judge route", tally(23, 23), tally(0, 0), tally(0, 0));
        assert!(!few.trusted);
        assert!(few.summary.contains("Too few to trust it"));
    }
}
