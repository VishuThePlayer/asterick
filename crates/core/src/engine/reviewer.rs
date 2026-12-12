//! The reviewer: decides which draft is good enough to go out with nobody looking. It never gives
//! a draft a mark of its own. One call compares the draft, pair by pair, with texts whose outcome
//! is known (drafts he took, drafts he turned down, posts that stand high or low among his own),
//! and the draft's score is the share of them it beat.
//!
//! It is measured before it is trusted: every known text is held out in turn and compared the
//! same way, and the reviewer is right when it prefers the text known to be better. Only a recent
//! measurement above [`BAR`] lets [`pick`] choose what goes out.

use std::fmt::Write as _;

use chrono::Utc;
use serde::Deserialize;
use serde_json::json;

use super::guidance::Guidance;
use super::write::{WriteError, complete_json};
use crate::model::{CompleteError, Labelled, Lane, Message, ModelClient, Purpose};
use crate::store::{
    DraftId, Known, NewReviewerRun, PostCandidate, Standing, Store, StoreError, Tier,
};

const PROMPT: &str = include_str!("../../prompts/reviewer_pairs.md");
const TOKENS: u32 = 500;
/// Known texts of each tier the reviewer reads with their outcome, to learn his taste.
const EXAMPLES_PER_TIER: usize = 2;
/// Known texts of each tier the draft is compared with, their outcome hidden.
const OPPONENTS_PER_TIER: usize = 3;
/// A known text or a post answered is cut to this many characters.
const TEXT_CHARS: usize = 300;
const UNDER_CHARS: usize = 160;
/// The reviewer must prefer the text known to be better this often to be trusted.
pub const BAR: f64 = 0.70;
/// Fewer comparisons than this prove nothing either way.
pub const MIN_PAIRS: usize = 24;
/// Known texts of each tier held out in a measurement, the newest first: each costs a call.
const MEASURED_PER_TIER: usize = 8;
/// The score a draft needs while too few drafts are decided to set it from his decisions.
const DEFAULT_PASS: f64 = 0.6;
/// The pass mark is set from his decisions, but never outside these.
const PASS_RANGE: (f64, f64) = (0.4, 0.8);
/// Drafts given a standing in one pick: each costs a call.
const JUDGED_PER_PICK: usize = 3;

#[derive(Debug, thiserror::Error)]
pub enum ReviewerError {
    #[error(transparent)]
    Write(#[from] WriteError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("the reviewer answered none of the pairs")]
    NoPicks,
}

/// A text to be judged: a draft, or a known text held out for a measurement.
struct Entrant<'a> {
    /// Never used as an example or an opponent for itself.
    id: &'a str,
    text: &'a str,
    under: Option<&'a str>,
}

/// One comparison's result: the opponent, and whether the entrant was preferred.
struct Duel<'a> {
    opponent: &'a Known,
    won: bool,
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

/// The known texts split in two: the ones shown with their outcome, and the ones compared
/// against. Both take the newest of each tier in turn, so each spans what is recent.
fn bench<'a>(known: &'a [Known], held_out: &str) -> (Vec<&'a Known>, Vec<&'a Known>) {
    let (mut examples, mut opponents) = (Vec::new(), Vec::new());
    for tier in Tier::ALL {
        let of_tier = known
            .iter()
            .filter(|text| text.tier == tier && text.id != held_out);
        let (mut shown, mut faced) = (0, 0);
        for (index, text) in of_tier.enumerate() {
            if index % 2 == 0 && faced < OPPONENTS_PER_TIER {
                opponents.push(text);
                faced += 1;
            } else if shown < EXAMPLES_PER_TIER {
                examples.push(text);
                shown += 1;
            }
        }
    }
    (examples, opponents)
}

fn clip(text: &str, chars: usize) -> String {
    text.replace('\n', " / ").chars().take(chars).collect()
}

fn shown(text: &str, under: Option<&str>) -> String {
    let under = under
        .map(|under| format!("[{}] ", clip(under, UNDER_CHARS)))
        .unwrap_or_default();
    format!("{under}{}", clip(text, TEXT_CHARS))
}

/// Whether the entrant is shown as A in its pair with `opponent`: fixed for the two texts, and
/// A as often as B over many pairs, so a lean toward one position cancels out.
fn entrant_first(entrant: &str, opponent: &str) -> bool {
    let hash = super::voice::hash(&[entrant, "|", opponent].concat());
    hash.bytes().last().is_some_and(|byte| byte % 2 == 0)
}

fn render(examples: &[&Known], entrant: &Entrant<'_>, opponents: &[&Known]) -> String {
    let mut input = String::from("WHAT IS KNOWN\n");
    for known in examples {
        let _ = writeln!(
            input,
            "- ({}) {}",
            known.note,
            shown(&known.text, known.under.as_deref())
        );
    }
    input.push_str("\nPAIRS\n");
    for (index, opponent) in opponents.iter().enumerate() {
        let mine = shown(entrant.text, entrant.under);
        let theirs = shown(&opponent.text, opponent.under.as_deref());
        let (a, b) = if entrant_first(entrant.id, &opponent.id) {
            (mine, theirs)
        } else {
            (theirs, mine)
        };
        let _ = writeln!(input, "PAIR {}\nA: {a}\nB: {b}\n", index + 1);
    }
    input
}

/// Compares `entrant` with the known texts in one call. A pair the model did not answer is left
/// out; no answer at all is an error.
async fn compare<'a>(
    model: &dyn ModelClient,
    voice: &str,
    known: &'a [Known],
    entrant: &Entrant<'_>,
) -> Result<Vec<Duel<'a>>, ReviewerError> {
    let (examples, opponents) = bench(known, entrant.id);
    if opponents.is_empty() {
        return Ok(Vec::new());
    }
    let messages = [
        Message::System {
            content: PROMPT.replace("{{VOICE}}", voice),
        },
        Message::User {
            content: render(&examples, entrant, &opponents),
        },
    ];
    let reply: Reply = complete_json(model, &messages, TOKENS).await?;
    let mut duels = Vec::new();
    for (index, opponent) in opponents.into_iter().enumerate() {
        let Some(pick) = reply.picks.iter().find(|pick| pick.pair == index + 1) else {
            continue;
        };
        let first = match pick.better.trim() {
            "A" | "a" => true,
            "B" | "b" => false,
            _ => continue,
        };
        duels.push(Duel {
            opponent,
            won: first == entrant_first(entrant.id, &opponent.id),
        });
    }
    if duels.is_empty() {
        return Err(ReviewerError::NoPicks);
    }
    Ok(duels)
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

/// The duels as a standing: the share won, and the same per tier in words.
fn standing(duels: &[Duel<'_>], replies: bool) -> Standing {
    let beat = duels.iter().filter(|duel| duel.won).count();
    let lines = Tier::ALL
        .into_iter()
        .filter_map(|tier| {
            let faced: Vec<&Duel<'_>> = duels
                .iter()
                .filter(|duel| duel.opponent.tier == tier)
                .collect();
            (!faced.is_empty()).then(|| {
                format!(
                    "beat {} of {} {}",
                    faced.iter().filter(|duel| duel.won).count(),
                    faced.len(),
                    tier.words(replies)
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

/// How he writes, for the reviewer's instructions.
async fn voice_of(store: &Store) -> Result<String, StoreError> {
    Ok(Guidance::load(store, "original", "other", &[])
        .await?
        .fill("{{VOICE}}"))
}

fn judge_model(model: &dyn ModelClient) -> Labelled<'_> {
    Labelled::new(model, Lane::Background, "Reviewer").task(Purpose::Judge)
}

/// Which of `drafts` he would post, with the reason in one line; `None` when none of them clears
/// the pass mark. Each draft keeps the standing it is given, so a draft is judged once. The model
/// is called inline, under the `judge` route.
pub async fn pick(
    model: &dyn ModelClient,
    store: &Store,
    drafts: &[PostCandidate],
) -> Result<Option<(DraftId, String)>, ReviewerError> {
    let pass = store
        .reviewer_runs(1)
        .await?
        .first()
        .map_or(DEFAULT_PASS, |run| run.pass_score);
    let known = store.reviewer_known(false).await?;
    let voice = voice_of(store).await?;
    let judge = judge_model(model);
    let mut judged = 0;
    let mut best: Option<(DraftId, Standing)> = None;
    for draft in drafts {
        let standing = match &draft.reviewer {
            Some(standing) => standing.clone(),
            None if judged < JUDGED_PER_PICK => {
                judged += 1;
                let id = format!("draft:{}", draft.id);
                let under = draft
                    .story_title
                    .as_deref()
                    .map(|title| format!("story: {title}"));
                let entrant = Entrant {
                    id: &id,
                    text: &draft.text,
                    under: under.as_deref(),
                };
                let duels = compare(&judge, &voice, &known, &entrant).await?;
                if duels.is_empty() {
                    continue;
                }
                let standing = standing(&duels, false);
                store.save_standing(draft.id, standing.clone()).await?;
                standing
            }
            None => continue,
        };
        if best
            .as_ref()
            .is_none_or(|(_, top)| standing.score > top.score)
        {
            best = Some((draft.id, standing));
        }
    }
    Ok(best
        .filter(|(_, standing)| standing.score >= pass)
        .map(|(id, standing)| (id, why(&standing, pass))))
}

/// A standing in one line: "The reviewer put it above 8 of 12 known posts (it needs 60%): ...".
#[must_use]
pub fn why(standing: &Standing, pass: f64) -> String {
    format!(
        "The reviewer put it above {} of {} known posts (it needs {:.0}%): {}",
        standing.beat,
        standing.of,
        pass * 100.0,
        standing.lines.join(", ")
    )
}

/// One kind of comparison in a measurement, and how often the reviewer was right.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Tally {
    pairs: usize,
    correct: usize,
}

/// A known text's own score when it was held out.
struct Scored {
    id: String,
    tier: Tier,
    score: f64,
}

/// The score that best splits the drafts he took from the ones he turned down: the mark where
/// the share of taken drafts at or above it, less the share of refused ones, is largest.
fn pass_mark(scored: &[Scored]) -> f64 {
    let of = |tier: Tier| -> Vec<f64> {
        scored
            .iter()
            .filter(|item| item.tier == tier)
            .map(|item| item.score)
            .collect()
    };
    let (took, refused) = (of(Tier::Took), of(Tier::Refused));
    if took.len() < 3 || refused.len() < 3 {
        return DEFAULT_PASS;
    }
    let passing = |scores: &[f64], mark: f64| {
        share(
            scores.iter().filter(|score| **score >= mark).count(),
            scores.len(),
        )
    };
    let mut best = (DEFAULT_PASS, f64::MIN);
    for mark in took.iter().copied() {
        let gap = passing(&took, mark) - passing(&refused, mark);
        if gap > best.1 {
            best = (mark, gap);
        }
    }
    best.0.clamp(PASS_RANGE.0, PASS_RANGE.1)
}

/// Measures the reviewer and stores the result. Every known text is held out in turn and compared
/// with the rest; a comparison counts when the two texts are known to differ (a draft he took
/// against one he turned down, a post that did well against one that did not). Whether it is
/// trusted is decided on posts and drafts, the texts it chooses between; replies are measured
/// and reported beside them. `judge` names the route or model for the record.
pub async fn calibrate(
    model: &dyn ModelClient,
    store: &Store,
    judge: &str,
    progress: &(dyn Fn(String) + Sync),
) -> Result<NewReviewerRun, ReviewerError> {
    let voice = voice_of(store).await?;
    let model = judge_model(model);
    let (mut drafts, mut posts, mut replies) =
        (Tally::default(), Tally::default(), Tally::default());
    let mut scored = Vec::new();
    for of_replies in [false, true] {
        let known = store.reviewer_known(of_replies).await?;
        let mut held: Vec<&Known> = Vec::new();
        for tier in Tier::ALL {
            held.extend(
                known
                    .iter()
                    .filter(|text| text.tier == tier)
                    .take(MEASURED_PER_TIER),
            );
        }
        for (index, text) in held.iter().enumerate() {
            progress(format!(
                "{} {} of {}",
                if of_replies { "reply" } else { "post" },
                index + 1,
                held.len()
            ));
            let entrant = Entrant {
                id: &text.id,
                text: &text.text,
                under: text.under.as_deref(),
            };
            let duels = match compare(&model, &voice, &known, &entrant).await {
                Ok(duels) => duels,
                // The judge is unreachable: a half measurement is no measurement.
                Err(error @ ReviewerError::Write(WriteError::Model(CompleteError::Model(_)))) => {
                    return Err(error);
                }
                Err(error) => {
                    tracing::warn!(%error, text = text.id, "the reviewer's answer was unusable");
                    continue;
                }
            };
            let tally = match (of_replies, text.tier) {
                (true, _) => &mut replies,
                (false, Tier::Took | Tier::Refused) => &mut drafts,
                (false, Tier::Top | Tier::Low) => &mut posts,
            };
            for duel in duels
                .iter()
                .filter(|duel| duel.opponent.tier == text.tier.opposite())
            {
                tally.pairs += 1;
                tally.correct += usize::from(duel.won == text.tier.good());
            }
            if !of_replies {
                scored.push(Scored {
                    id: text.id.clone(),
                    tier: text.tier,
                    score: standing(&duels, false).score,
                });
            }
        }
    }
    let run = conclude(judge, drafts, posts, replies, &scored);
    store.save_reviewer_run(run.clone()).await?;
    Ok(run)
}

/// The measurement as a row: the totals the trust is decided on, the pass mark and the sentence
/// the ledger shows.
fn conclude(
    judge: &str,
    drafts: Tally,
    posts: Tally,
    replies: Tally,
    scored: &[Scored],
) -> NewReviewerRun {
    let pairs = drafts.pairs + posts.pairs;
    let correct = drafts.correct + posts.correct;
    let accuracy = share(correct, pairs);
    let trusted = pairs >= MIN_PAIRS && accuracy >= BAR;
    let pass_score = pass_mark(scored);
    let passing = |tier: Tier| {
        let of_tier: Vec<&Scored> = scored.iter().filter(|item| item.tier == tier).collect();
        let passed = of_tier
            .iter()
            .filter(|item| item.score >= pass_score)
            .count();
        (passed, of_tier.len())
    };
    let (took, refused) = (passing(Tier::Took), passing(Tier::Refused));
    let verdict = if pairs < MIN_PAIRS {
        format!("Too few to trust it: it needs {MIN_PAIRS} comparisons")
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
        "Measured the reviewer on {pairs} comparisons it was not shown the answer to: right on \
         {correct} ({:.0}%). Drafts you took against ones you turned down: {} of {}. Your best \
         posts against your weakest: {} of {}. Replies, measured beside them: {} of {}. {verdict}.",
        accuracy * 100.0,
        drafts.correct,
        drafts.pairs,
        posts.correct,
        posts.pairs,
        replies.correct,
        replies.pairs,
    );
    let set = |name: &str, tally: Tally| json!({ "name": name, "pairs": tally.pairs, "correct": tally.correct });
    NewReviewerRun {
        judge: judge.to_owned(),
        pairs,
        correct,
        bar: BAR,
        trusted,
        pass_score,
        detail: json!({
            "sets": [
                set("Drafts you took against drafts you turned down", drafts),
                set("Your best posts against your weakest", posts),
                set("Replies that did best against replies that did worst", replies),
            ],
            "pass": {
                "score": pass_score,
                "took_passing": took.0, "took": took.1,
                "refused_passing": refused.0, "refused": refused.1,
            },
            "items": scored.iter().map(|item| json!({
                "id": item.id, "tier": item.tier, "score": item.score,
            })).collect::<Vec<_>>(),
        }),
        summary,
    }
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use futures_util::stream;

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};

    fn known(id: &str, tier: Tier, text: &str) -> Known {
        Known {
            id: id.to_owned(),
            text: text.to_owned(),
            under: None,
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
                    let b = pair.lines().find(|line| line.starts_with("B: "));
                    let a = pair.lines().find(|line| line.starts_with("A: "));
                    let good = |line: Option<&str>| line.is_some_and(|line| line.contains("good"));
                    let better = if good(b) && !good(a) { "B" } else { "A" };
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
    fn a_held_out_text_is_neither_an_example_nor_its_own_opponent() {
        let texts = texts();
        let (examples, opponents) = bench(&texts, "draft:t0");
        assert_eq!((examples.len(), opponents.len()), (4, 6));
        let ids = |group: &[&Known]| -> Vec<String> {
            group.iter().map(|text| text.id.clone()).collect()
        };
        assert!(!ids(&examples).contains(&"draft:t0".to_owned()));
        assert!(!ids(&opponents).contains(&"draft:t0".to_owned()));
        // No text is both shown with its outcome and compared against.
        assert!(
            ids(&examples)
                .iter()
                .all(|id| !ids(&opponents).contains(id))
        );
    }

    #[tokio::test]
    async fn a_draft_is_scored_by_the_known_texts_it_beats() {
        let texts = texts();
        let entrant = |text: &'static str| Entrant {
            id: "draft:new",
            text,
            under: Some("story: a launch"),
        };
        let good = compare(&Taste, "plain", &texts, &entrant("a good new draft"))
            .await
            .unwrap();
        let standing_good = standing(&good, false);
        // It beats every dull draft, and the good ones only where it happens to be shown first.
        assert!(standing_good.score >= 0.5);
        assert!(
            standing_good
                .lines
                .contains(&"beat 3 of 3 drafts you turned down".to_owned())
        );
        let dull = compare(&Taste, "plain", &texts, &entrant("a dull new draft"))
            .await
            .unwrap();
        let standing_dull = standing(&dull, false);
        assert!(standing_dull.score <= 0.5);
        assert!(
            standing_dull
                .lines
                .contains(&"beat 0 of 3 drafts you took".to_owned())
        );
        assert!(why(&standing_good, 0.6).starts_with("The reviewer put it above "));
    }

    #[test]
    fn the_pass_mark_sits_where_it_best_splits_what_he_took_from_what_he_refused() {
        let scored = |tier: Tier, scores: &[f64]| -> Vec<Scored> {
            scores
                .iter()
                .map(|score| Scored {
                    id: String::new(),
                    tier,
                    score: *score,
                })
                .collect()
        };
        let mut items = scored(Tier::Took, &[0.75, 0.7, 0.9, 0.5]);
        items.extend(scored(Tier::Refused, &[0.3, 0.6, 0.2, 0.4]));
        assert!((pass_mark(&items) - 0.7).abs() < 1e-9);
        // Too few decided drafts: the default.
        assert!((pass_mark(&items[..2]) - DEFAULT_PASS).abs() < 1e-9);
    }

    #[test]
    fn a_measurement_is_trusted_only_above_the_bar_with_enough_comparisons() {
        let tally = |pairs, correct| Tally { pairs, correct };
        let good = conclude("judge route", tally(20, 16), tally(10, 6), tally(8, 4), &[]);
        assert!(good.trusted);
        assert_eq!((good.pairs, good.correct), (30, 22));
        assert!(good.summary.starts_with(
            "Measured the reviewer on 30 comparisons it was not shown the answer to: right on 22 (73%)."
        ));
        assert!(
            good.summary
                .ends_with("so it now chooses which draft goes out.")
        );
        let weak = conclude("judge route", tally(20, 11), tally(10, 5), tally(0, 0), &[]);
        assert!(!weak.trusted);
        let few = conclude("judge route", tally(10, 10), tally(0, 0), tally(0, 0), &[]);
        assert!(!few.trusted);
        assert!(few.summary.contains("Too few to trust it"));
    }
}
