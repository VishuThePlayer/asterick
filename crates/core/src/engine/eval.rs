//! The offline test. A candidate (a voice profile with the house rules built beside it) is run
//! against what is live on the frozen eval set: both write the same cases with the same model,
//! a blind judge from outside the writer's model says which is closer to what he really wrote,
//! and the candidate goes live only if it wins. Nothing here posts or stores a draft.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::checks;
use super::guidance::{Guidance, Which};
use super::reply;
use super::review;
use super::voice;
use super::write::{self, Media, Version, WriteError, Written, complete_json};
use crate::model::{CompleteError, Labelled, Lane, Message, ModelClient, ModelError, Purpose};
use crate::skills::SkillLibrary;
use crate::store::{EvalCase, Finished, OwnHandle, SET_VERSION, Store, StoreError};

const JUDGE: &str = include_str!("../../prompts/judge.md");
const JUDGE_TOKENS: u32 = 1_200;
const REVIEW_TOKENS: u32 = 1_500;
/// Fewer decided pairs than this prove nothing.
pub const MIN_DECIDED: usize = 20;
/// B must win this share of the decided pairs: 14 of 20.
const WIN_PERCENT: usize = 70;
/// His real post must outrank a draft written for the same post at least this often for the
/// reviewer to be trusted.
const REVIEWER_BAR: f64 = 0.70;
/// How long to wait for a provider that is at its own limit, and how many times.
const PATIENCE: Duration = Duration::from_secs(15);
const PATIENCE_TRIES: u32 = 12;

#[derive(Debug, thiserror::Error)]
pub enum EvalError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("there is no candidate voice profile to test")]
    NoCandidate,
    #[error("the eval set has {0} cases; the test needs {MIN_DECIDED}")]
    TooFewCases(usize),
}

/// A model that may judge: never the one that wrote.
pub struct Judge<'a> {
    pub name: String,
    pub model: Box<dyn ModelClient + 'a>,
}

pub struct Setup<'a> {
    pub store: &'a Store,
    pub skills: &'a SkillLibrary,
    pub handle: &'a OwnHandle,
    /// Writes both arms, asked under the purpose the case has live: `reply` and `quote` reach the
    /// cloud first, `post` stays local.
    pub generator: &'a dyn ModelClient,
    pub lane: Lane,
    pub generator_name: String,
    /// The reviewer, for the reviewer check.
    pub reviewer: &'a dyn ModelClient,
    /// Cloud models that each judge every pair. A win needs all of them to agree; when one
    /// cannot answer the run waits.
    pub judges: &'a [Judge<'a>],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Arm {
    /// What is live.
    A,
    /// The candidate.
    B,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Choice {
    Arm(Arm),
    Tie,
}

#[derive(Debug, Clone, Default, Serialize)]
struct ArmResult {
    text: Option<String>,
    error: Option<String>,
    /// Passed the fixed safety rules.
    fixed: bool,
    /// 0 is identical in emoji, capital, length and lines; 1 is nothing alike.
    distance: Option<f64>,
    /// Character trigrams shared with his post.
    similarity: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
struct CaseResult {
    case: i64,
    kind: String,
    gold: String,
    a: ArmResult,
    b: ArmResult,
    /// Which arm the first judge saw first: the order is shuffled by case, and flipped for the
    /// second judge.
    first: Arm,
    /// The decision: an arm when every judge picked it, `tie` otherwise.
    closer: Option<String>,
    /// What each judge said on its own: `a`, `b` or `tie`.
    picks: Vec<String>,
    why: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize)]
struct ReviewerCheck {
    /// Share of pairs (his real post against a draft written for the same post) where his post
    /// scored higher; a tie counts half.
    rate: Option<f64>,
    pairs: usize,
}

/// What a run found.
#[derive(Debug, Clone)]
pub struct Outcome {
    pub run: i64,
    pub verdict: &'static str,
    pub wins_a: usize,
    pub wins_b: usize,
    pub ties: usize,
    /// One-sided sign test of B's wins over the decided pairs.
    pub p_value: f64,
    pub fixed_a: f64,
    pub fixed_b: f64,
    pub distance_a: f64,
    pub distance_b: f64,
    /// Share of cases where every judge gave the same answer, ties included.
    pub agreement: Option<f64>,
    pub reviewer: Option<f64>,
    /// Why it passed or failed, one line each.
    pub reasons: Vec<String>,
}

#[derive(Deserialize)]
struct Judged {
    closer: String,
    #[serde(default)]
    why: String,
}

/// Runs the test. Progress is reported as plain lines; a pass promotes the candidate.
pub async fn run(
    setup: &Setup<'_>,
    progress: &(dyn Fn(String) + Sync),
) -> Result<Outcome, EvalError> {
    let store = setup.store;
    let voice = store
        .candidate_voice()
        .await?
        .ok_or(EvalError::NoCandidate)?;
    store.freeze_eval_set().await?;
    let cases = store.eval_cases(SET_VERSION).await?;
    let positives: Vec<&EvalCase> = cases.iter().filter(|case| !case.negative).collect();
    if positives.len() < MIN_DECIDED {
        return Err(EvalError::TooFewCases(positives.len()));
    }
    let judge_names: Vec<&str> = setup
        .judges
        .iter()
        .map(|judge| judge.name.as_str())
        .collect();
    let run = store
        .start_eval_run(
            Some(voice.id),
            setup.generator_name.clone(),
            judge_names.join(", "),
        )
        .await?;

    let total = positives.len();
    let mut results = Vec::new();
    let mut no_judge = false;
    for (index, case) in positives.iter().enumerate() {
        progress(format!("case {}/{total}: writing both arms", index + 1));
        let mut result = play(setup, case).await?;
        if let (Some(a), Some(b)) = (&result.a.text, &result.b.text) {
            progress(format!("case {}/{total}: judging", index + 1));
            let Some(verdict) = judge(setup.judges, case, a, b).await else {
                no_judge = true;
                break;
            };
            result.closer = Some(name_of(verdict.choice).to_owned());
            result.picks = verdict
                .picks
                .iter()
                .map(|pick| name_of(*pick).to_owned())
                .collect();
            result.why = Some(verdict.why);
        }
        results.push(result);
    }

    let reviewer = if no_judge {
        None
    } else {
        progress("reviewer check".to_owned());
        Some(reviewer_check(setup, &positives, &results).await?)
    };
    let outcome = conclude(run, &results, reviewer.as_ref(), no_judge);
    let summary = json!({
        "wins_a": outcome.wins_a, "wins_b": outcome.wins_b, "ties": outcome.ties,
        "p_value": outcome.p_value, "agreement": outcome.agreement, "fixed_a": outcome.fixed_a, "fixed_b": outcome.fixed_b,
        "distance_a": outcome.distance_a, "distance_b": outcome.distance_b,
        "reasons": outcome.reasons, "voice": voice.id,
    });
    store
        .finish_eval_run(
            run,
            Finished {
                wins_a: outcome.wins_a,
                wins_b: outcome.wins_b,
                ties: outcome.ties,
                verdict: outcome.verdict,
                results: json!({"summary": summary, "reviewer": reviewer, "cases": results}),
            },
        )
        .await?;
    if outcome.verdict == "pass" {
        store.promote_candidates(run).await?;
    }
    Ok(outcome)
}

/// Both arms write one case.
async fn play(setup: &Setup<'_>, case: &EvalCase) -> Result<CaseResult, StoreError> {
    let exclude: Vec<String> = case.source_post_id.iter().cloned().collect();
    let (kind, topic) = guidance_scope(case);
    let baseline = Guidance::baseline();
    let candidate = Guidance::load(setup.store, Which::Candidate, kind, topic, &exclude).await?;
    let gold = voice::features(&case.gold_text, None);
    let writer = Labelled::new(setup.generator, setup.lane, "Offline test").task(purpose_of(case));
    let mut arms = [ArmResult::default(), ArmResult::default()];
    for (arm, guidance) in arms.iter_mut().zip([&baseline, &candidate]) {
        match generate(&writer, setup, case, guidance, &exclude).await {
            Ok(text) => {
                let mine = voice::features(&text, None);
                arm.fixed = checks::check_fixed(&text).is_ok();
                arm.distance = Some(distance(&mine, &gold));
                arm.similarity = Some(similarity(&text, &case.gold_text));
                arm.text = Some(text);
            }
            Err(error) => arm.error = Some(error),
        }
    }
    let [a, b] = arms;
    Ok(CaseResult {
        case: case.id,
        kind: case.input.kind.clone(),
        gold: case.gold_text.clone(),
        a,
        b,
        first: first_arm(case),
        closer: None,
        picks: Vec::new(),
        why: None,
    })
}

/// The purpose a case's draft is written under live, so the same route answers here.
fn purpose_of(case: &EvalCase) -> Purpose {
    match (case.origin.as_str(), case.input.kind.as_str()) {
        (_, "quote") => Purpose::Quote,
        ("own", _) => Purpose::Reply,
        _ => Purpose::Post,
    }
}

fn guidance_scope(case: &EvalCase) -> (&str, &'static str) {
    let topic = voice::topic_of(&case.input.text);
    if case.origin == "own" {
        ("reply", topic)
    } else {
        (
            case.input.kind.as_str(),
            voice::topic_of(&case.input.source),
        )
    }
}

async fn generate(
    writer: &dyn ModelClient,
    setup: &Setup<'_>,
    case: &EvalCase,
    guidance: &Guidance,
    exclude: &[String],
) -> Result<String, String> {
    let input = &case.input;
    if case.origin == "own" {
        let topic = voice::topic_of(&input.text);
        let learned = reply::learned_block(setup.store, setup.handle, guidance, topic, exclude)
            .await
            .map_err(|error| error.to_string())?;
        let system = reply::system_prompt(setup.skills, guidance, &learned);
        let prompt = reply::user_prompt(&input.handle, &input.text, &input.extra, &[], &[]);
        let options = reply::ask(writer, system, &prompt)
            .await
            .map_err(|error| error.to_string())?;
        let chosen = options
            .iter()
            .find(|option| option.kind == "experience")
            .or_else(|| options.first());
        return chosen
            .map(|option| option.text.clone())
            .ok_or_else(|| "the writer returned no options".to_owned());
    }
    match write::write(writer, &input.source, "", "", "", guidance).await {
        Ok(Written::Versions { versions, .. }) => versions
            .iter()
            .find(|version| input.format.as_deref() == Some(version.format.as_str()))
            .or_else(|| versions.first())
            .map(|version| version.text.clone())
            .ok_or_else(|| "the writer returned no posts".to_owned()),
        Ok(Written::Skipped(reason)) => Err(format!("the writer skipped it: {reason}")),
        Err(error) => Err(error.to_string()),
    }
}

/// How far two posts are in the things code can see, from 0 (alike) to 1.
fn distance(mine: &voice::Features, gold: &voice::Features) -> f64 {
    let flag = |same: bool| if same { 0.0 } else { 1.0 };
    let (low, high) = (
        mine.chars.min(gold.chars),
        mine.chars.max(gold.chars).max(1),
    );
    let lines = f64::from(mine.lines.abs_diff(gold.lines).min(3)) / 3.0;
    (flag((mine.emoji > 0) == (gold.emoji > 0))
        + flag(mine.capital == gold.capital)
        + (1.0 - f64::from(low) / f64::from(high))
        + lines)
        / 4.0
}

/// Shared character trigrams over all of them, case ignored.
fn similarity(left: &str, right: &str) -> f64 {
    let grams = |text: &str| {
        let chars: Vec<char> = text.to_lowercase().chars().collect();
        let mut grams: Vec<String> = chars.windows(3).map(|w| w.iter().collect()).collect();
        grams.sort();
        grams.dedup();
        grams
    };
    let (left, right) = (grams(left), grams(right));
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let shared = left.iter().filter(|gram| right.contains(gram)).count();
    #[allow(
        clippy::cast_precision_loss,
        reason = "a post has a few hundred trigrams"
    )]
    {
        shared as f64 / (left.len() + right.len() - shared) as f64
    }
}

/// What the judge is shown of the case.
fn shown(case: &EvalCase) -> String {
    let input = &case.input;
    if case.origin == "own" {
        format!("POST by @{}\n{}{}", input.handle, input.text, input.extra)
    } else {
        format!("STORY\n{}", input.source)
    }
}

/// What the judges decided on one pair.
struct Verdict {
    /// An arm when every judge picked it, a tie otherwise.
    choice: Choice,
    /// Each judge's own pick, in panel order.
    picks: Vec<Choice>,
    why: String,
}

fn name_of(choice: Choice) -> &'static str {
    match choice {
        Choice::Tie => "tie",
        Choice::Arm(Arm::A) => "a",
        Choice::Arm(Arm::B) => "b",
    }
}

/// Every judge reads his real post and the two drafts, each in its own order, and says which
/// reads more like him. A win needs them all to agree; any disagreement is a tie. `None` when a
/// judge cannot answer: the run waits rather than count a half panel.
async fn judge(judges: &[Judge<'_>], case: &EvalCase, a: &str, b: &str) -> Option<Verdict> {
    let mut picks = Vec::new();
    let mut why = String::new();
    for (turn, judge) in judges.iter().enumerate() {
        let (first, second) = order(case, turn);
        let (one, two) = if first == Arm::A { (a, b) } else { (b, a) };
        let messages = [
            Message::System {
                content: JUDGE.to_owned(),
            },
            Message::User {
                content: format!(
                    "WHAT THE WRITER WAS SHOWN\n{}\n\nTHE REAL POST, BY THE AUTHOR\n{}\n\nOUTPUT 1\n{one}\n\nOUTPUT 2\n{two}",
                    shown(case),
                    case.gold_text
                ),
            },
        ];
        let pick = ask_judge(judge, &messages).await?;
        let choice = match pick.0.trim() {
            "1" => Choice::Arm(first),
            "2" => Choice::Arm(second),
            _ => Choice::Tie,
        };
        if why.is_empty() {
            why = pick.1;
        }
        picks.push(choice);
    }
    let choice = match picks.first() {
        Some(first) if picks.iter().all(|pick| pick == first) => *first,
        _ => Choice::Tie,
    };
    Some(Verdict { choice, picks, why })
}

/// One judge's answer, waiting for a provider that is at its own limit.
async fn ask_judge(judge: &Judge<'_>, messages: &[Message]) -> Option<(String, String)> {
    for _ in 0..PATIENCE_TRIES {
        match complete_json::<Judged>(&*judge.model, messages, JUDGE_TOKENS).await {
            Ok(answer) => return Some((answer.closer, answer.why)),
            Err(WriteError::Model(CompleteError::Model(ModelError::Unavailable(reason))))
                if reason.contains("limit") =>
            {
                tokio::time::sleep(PATIENCE).await;
            }
            Err(error) => {
                tracing::warn!(judge = judge.name, %error, "the eval judge failed");
                return None;
            }
        }
    }
    None
}

/// The order the `turn`-th judge sees the arms in: shuffled by case, and the other way round for
/// every second judge so that a lean toward the first position cancels out.
fn order(case: &EvalCase, turn: usize) -> (Arm, Arm) {
    if (case.id % 2 == 0) == turn.is_multiple_of(2) {
        (Arm::A, Arm::B)
    } else {
        (Arm::B, Arm::A)
    }
}

fn first_arm(case: &EvalCase) -> Arm {
    if case.id % 2 == 0 { Arm::A } else { Arm::B }
}

/// His real post must outrank each draft the arms wrote for the same post. The reviewer scores
/// his post and both drafts in one call, in a shuffled order, with a calibration that leaves his
/// post out. A tie counts half.
async fn reviewer_check(
    setup: &Setup<'_>,
    cases: &[&EvalCase],
    results: &[CaseResult],
) -> Result<ReviewerCheck, StoreError> {
    let (mut wins, mut pairs) = (0.0_f64, 0_usize);
    for result in results {
        let Some(case) = cases.iter().find(|case| case.id == result.case) else {
            continue;
        };
        let drafts: Vec<&String> = [&result.a.text, &result.b.text]
            .into_iter()
            .flatten()
            .collect();
        if drafts.is_empty() {
            continue;
        }
        let exclude: Vec<String> = case.source_post_id.iter().cloned().collect();
        let guidance =
            Guidance::load(setup.store, Which::Candidate, "reply", "other", &exclude).await?;
        // His post sits first or last, by case.
        let gold_at = if case.id % 2 == 0 { 0 } else { drafts.len() };
        let mut texts: Vec<&str> = drafts.iter().map(|text| text.as_str()).collect();
        texts.insert(gold_at, &case.gold_text);
        let versions: Vec<Version> = texts
            .iter()
            .map(|text| Version {
                format: case.input.kind.clone(),
                text: (*text).to_owned(),
                specifics: Vec::new(),
                media: Media::NONE,
            })
            .collect();
        let Ok(reviews) = review::review_with(
            setup.reviewer,
            &shown(case),
            &versions,
            REVIEW_TOKENS,
            &guidance,
        )
        .await
        else {
            continue;
        };
        let score = |index: usize| {
            reviews
                .iter()
                .find(|review| review.index == index)
                .map(|review| review.scores.weighted())
        };
        let Some(gold) = score(gold_at) else { continue };
        for index in (0..versions.len()).filter(|index| *index != gold_at) {
            if let Some(draft) = score(index) {
                pairs += 1;
                wins += match gold.total_cmp(&draft) {
                    std::cmp::Ordering::Greater => 1.0,
                    std::cmp::Ordering::Equal => 0.5,
                    std::cmp::Ordering::Less => 0.0,
                };
            }
        }
    }
    #[allow(clippy::cast_precision_loss, reason = "a few dozen pairs")]
    let rate = (pairs > 0).then(|| wins / pairs as f64);
    Ok(ReviewerCheck { rate, pairs })
}

/// The gate, in plain arithmetic over the results.
fn conclude(
    run: i64,
    results: &[CaseResult],
    reviewer: Option<&ReviewerCheck>,
    no_judge: bool,
) -> Outcome {
    let count = |closer: &str| {
        results
            .iter()
            .filter(|result| result.closer.as_deref() == Some(closer))
            .count()
    };
    let (wins_a, wins_b, ties) = (count("a"), count("b"), count("tie"));
    let decided = wins_a + wins_b;
    let mean = |arm: fn(&CaseResult) -> &ArmResult, value: fn(&ArmResult) -> Option<f64>| {
        let values: Vec<f64> = results.iter().filter_map(|r| value(arm(r))).collect();
        if values.is_empty() {
            return 0.0;
        }
        #[allow(clippy::cast_precision_loss, reason = "a few dozen cases")]
        {
            values.iter().sum::<f64>() / values.len() as f64
        }
    };
    let fixed = |arm: fn(&CaseResult) -> &ArmResult| {
        let made: Vec<&ArmResult> = results
            .iter()
            .map(arm)
            .filter(|result| result.text.is_some())
            .collect();
        if made.is_empty() {
            return 0.0;
        }
        #[allow(clippy::cast_precision_loss, reason = "a few dozen cases")]
        {
            made.iter().filter(|result| result.fixed).count() as f64 / made.len() as f64
        }
    };
    let (fixed_a, fixed_b) = (fixed(|r| &r.a), fixed(|r| &r.b));
    let (distance_a, distance_b) = (
        mean(|r| &r.a, |arm| arm.distance),
        mean(|r| &r.b, |arm| arm.distance),
    );
    let p_value = sign_test(wins_b, decided);
    let agreement = agreement(results);
    let mut reasons = Vec::new();
    let enough = decided >= MIN_DECIDED;
    let won = enough && wins_b * 100 >= decided * WIN_PERCENT;
    reasons.push(if enough {
        format!(
            "B won {wins_b} of {decided} decided pairs (needs {WIN_PERCENT}%, p = {p_value:.3})"
        )
    } else {
        format!("only {decided} decided pairs; the test needs {MIN_DECIDED}")
    });
    let fixed_ok = fixed_b + f64::EPSILON >= fixed_a;
    reasons.push(format!(
        "fixed-rule pass: A {:.0}%, B {:.0}%",
        fixed_a * 100.0,
        fixed_b * 100.0
    ));
    let distance_ok = distance_b <= distance_a + f64::EPSILON;
    reasons.push(format!(
        "feature distance to his posts: A {distance_a:.3}, B {distance_b:.3} (lower is closer)"
    ));
    if let Some(rate) = agreement {
        reasons.push(format!(
            "the judges gave the same answer on {:.0}% of cases",
            rate * 100.0
        ));
    }
    if let Some(check) = reviewer {
        reasons.push(format!(
            "reviewer check, his post above a draft written for it: {} of {} pairs (bar {:.0}%)",
            check
                .rate
                .map_or("n/a".to_owned(), |rate| format!("{:.0}%", rate * 100.0)),
            check.pairs,
            REVIEWER_BAR * 100.0
        ));
    }
    let verdict = if no_judge {
        reasons.push("no cloud judge could answer, so the run waits".to_owned());
        "waiting"
    } else if won && fixed_ok && distance_ok {
        "pass"
    } else {
        "fail"
    };
    Outcome {
        run,
        verdict,
        wins_a,
        wins_b,
        ties,
        p_value,
        fixed_a,
        fixed_b,
        distance_a,
        distance_b,
        agreement,
        reviewer: reviewer.and_then(|check| check.rate),
        reasons,
    }
}

/// The share of judged cases where every judge gave the same answer, ties included.
fn agreement(results: &[CaseResult]) -> Option<f64> {
    let judged: Vec<&CaseResult> = results.iter().filter(|r| r.picks.len() > 1).collect();
    let same = judged
        .iter()
        .filter(|r| r.picks.iter().all(|pick| *pick == r.picks[0]))
        .count();
    #[allow(clippy::cast_precision_loss, reason = "a few dozen cases")]
    (!judged.is_empty()).then(|| same as f64 / judged.len() as f64)
}

/// The chance of `wins` or more out of `n` by luck alone, if each pair were a coin flip.
fn sign_test(wins: usize, n: usize) -> f64 {
    if n == 0 {
        return 1.0;
    }
    // Pascal's triangle row n, as floats: n is a few dozen at most.
    let mut row = vec![1.0_f64];
    for _ in 0..n {
        let mut next = vec![1.0_f64; row.len() + 1];
        for i in 1..row.len() {
            next[i] = row[i - 1] + row[i];
        }
        row = next;
    }
    #[allow(clippy::cast_precision_loss, reason = "n is a few dozen")]
    let total = (n as f64).exp2();
    row.iter().skip(wins).sum::<f64>() / total
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use futures_util::stream;

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason};
    use crate::store::Input;

    fn done(text: String) -> ChatStream {
        Box::pin(stream::iter([
            Ok(ChatEvent::TextDelta(text)),
            Ok(ChatEvent::Done {
                finish: FinishReason::Stop,
                usage: None,
            }),
        ]))
    }

    const GOLD: &str = "Bro that is wild";

    /// Writes his words when the studied prompt is in use and a stranger's when it is not.
    struct Writer;

    #[async_trait]
    impl ModelClient for Writer {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let system = request.messages[0].text();
            let text = if system.contains("## His voice") {
                GOLD
            } else {
                "excellent article"
            };
            Ok(done(
                json!({"replies": [{"kind": "experience", "text": text}]}).to_string(),
            ))
        }
    }

    /// Picks the output that is the gold post, whichever position it is in.
    struct Judging;

    #[async_trait]
    impl ModelClient for Judging {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let user = request.messages[1].text();
            let first = user
                .split("OUTPUT 1\n")
                .nth(1)
                .and_then(|rest| rest.lines().next())
                .unwrap_or_default();
            let closer = if first == GOLD { "1" } else { "2" };
            Ok(done(
                json!({"closer": closer, "why": "same words"}).to_string(),
            ))
        }
    }

    /// Scores gold drafts above anything else.
    struct Scoring;

    #[async_trait]
    impl ModelClient for Scoring {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let good = request.messages[1].text().contains("DRAFT 0 [reply]\nBro");
            let score = if good { 9 } else { 3 };
            Ok(done(
                json!({"reviews": [{"index": 0, "hook": score, "specificity": 8, "context": score,
                    "voice": score, "shareability": score, "replyability": score, "risk": 0,
                    "grounding": 9, "fix": ""}]})
                .to_string(),
            ))
        }
    }

    async fn store_with_cases(positives: usize) -> Store {
        let store = Store::open_in_memory().unwrap();
        store
            .call(move |conn| {
                for i in 0..positives {
                    conn.execute(
                        "INSERT INTO eval_cases (set_version, kind, origin, prompt_input, gold_text,
                             negative, source_post_id, frozen_at)
                         VALUES (2, 'reply', 'own', ?1, ?2, 0, NULL, '2026-12-01T00:00:00Z')",
                        rusqlite::params![
                            json!({"kind": "reply", "handle": "big", "text": format!("we shipped {i}"),
                                   "extra": ""})
                            .to_string(),
                            GOLD
                        ],
                    )?;
                }
                for i in 0..2 {
                    conn.execute(
                        "INSERT INTO eval_cases (set_version, kind, origin, prompt_input, gold_text,
                             negative, reason, frozen_at)
                         VALUES (2, 'original', 'draft', ?1, 'generic draft', 1, 'boring',
                                 '2026-12-01T00:00:00Z')",
                        rusqlite::params![json!({"kind": "original", "source": format!("s{i}")}).to_string()],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        store
            .save_voice_candidate("He writes short.".into(), 30)
            .await
            .unwrap();
        store
    }

    #[tokio::test]
    async fn a_candidate_that_writes_like_him_wins_and_goes_live() {
        let store = store_with_cases(22).await;
        let skills = SkillLibrary::empty();
        let judge = Judge {
            name: "judge".into(),
            model: Box::new(Judging),
        };
        let setup = Setup {
            store: &store,
            skills: &skills,
            handle: &"me".into(),
            generator: &Writer,
            lane: Lane::Background,
            generator_name: "writer".into(),
            reviewer: &Scoring,
            judges: &[judge],
        };
        let outcome = run(&setup, &|_| {}).await.unwrap();
        assert_eq!(
            (outcome.wins_a, outcome.wins_b),
            (0, 22),
            "{:?}",
            outcome.reasons
        );
        assert_eq!(outcome.verdict, "pass");
        assert!(outcome.p_value < 0.001);
        // The gate promoted it, and the run is on record with its reasons.
        assert!(store.live_voice().await.unwrap().is_some());
        let runs = store.eval_runs(5).await.unwrap();
        assert_eq!(runs[0].verdict.as_deref(), Some("pass"));
        assert_eq!(
            runs[0].results.as_ref().unwrap()["cases"]
                .as_array()
                .unwrap()
                .len(),
            22
        );
    }

    #[tokio::test]
    async fn a_candidate_that_loses_is_not_promoted_and_no_judge_means_waiting() {
        let store = store_with_cases(22).await;
        let skills = SkillLibrary::empty();
        // The same prompt for both arms: nothing to choose between, so B cannot win.
        let judge = Judge {
            name: "judge".into(),
            model: Box::new(Judging),
        };
        let setup = Setup {
            store: &store,
            skills: &skills,
            handle: &"me".into(),
            generator: &Same,
            lane: Lane::Background,
            generator_name: "same".into(),
            reviewer: &Scoring,
            judges: &[judge],
        };
        let outcome = run(&setup, &|_| {}).await.unwrap();
        assert_eq!(outcome.verdict, "fail");
        assert!(store.live_voice().await.unwrap().is_none());

        // A judge that is never there leaves the candidate waiting, never judged by the writer.
        let gone = Judge {
            name: "gone".into(),
            model: Box::new(Down),
        };
        let setup = Setup {
            judges: &[gone],
            generator: &Writer,
            ..setup
        };
        let outcome = run(&setup, &|_| {}).await.unwrap();
        assert_eq!(outcome.verdict, "waiting");
        assert!(store.live_voice().await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_win_needs_both_judges_and_a_split_is_a_tie() {
        let store = store_with_cases(22).await;
        let skills = SkillLibrary::empty();
        let judge = |name: &str, model: Box<dyn ModelClient>| Judge {
            name: name.into(),
            model,
        };
        // One judge always picks the output written like him; the other always says "1", whatever
        // it sees first. They see opposite orders, so they agree on his wording in half the cases.
        let judges = [
            judge("sharp", Box::new(Judging)),
            judge("lean", Box::new(First)),
        ];
        let setup = Setup {
            store: &store,
            skills: &skills,
            handle: &"me".into(),
            generator: &Writer,
            lane: Lane::Background,
            generator_name: "writer".into(),
            reviewer: &Scoring,
            judges: &judges,
        };
        let outcome = run(&setup, &|_| {}).await.unwrap();
        assert_eq!((outcome.wins_a, outcome.wins_b, outcome.ties), (0, 11, 11));
        assert!((outcome.agreement.unwrap() - 0.5).abs() < 1e-9);
        // Eleven decided pairs are too few to promote anything.
        assert_eq!(outcome.verdict, "fail");
        assert!(store.live_voice().await.unwrap().is_none());
    }

    /// A judge that always says the output it saw first is closer.
    struct First;

    #[async_trait]
    impl ModelClient for First {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            Ok(done(json!({"closer": "1", "why": "first"}).to_string()))
        }
    }

    /// Writes the same thing whatever it is asked.
    struct Same;

    #[async_trait]
    impl ModelClient for Same {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            Ok(done(
                json!({"replies": [{"kind": "experience", "text": "same"}]}).to_string(),
            ))
        }
    }

    /// A judge that is never there.
    struct Down;

    #[async_trait]
    impl ModelClient for Down {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            Err(ModelError::Unavailable("no key".into()))
        }
    }

    /// Keeps every system prompt it is asked with.
    struct Recording(std::sync::Mutex<Vec<String>>);

    #[async_trait]
    impl ModelClient for Recording {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            self.0
                .lock()
                .unwrap()
                .push(request.messages[0].text().to_owned());
            Ok(done(
                json!({"replies": [{"kind": "experience", "text": "ok"}]}).to_string(),
            ))
        }
    }

    #[tokio::test]
    async fn a_post_is_never_an_example_in_the_run_for_its_own_case() {
        let store = Store::open_in_memory().unwrap();
        crate::store::seed_replies(&store, 8).await;
        store
            .save_voice_candidate("He writes short.".into(), 8)
            .await
            .unwrap();
        let skills = SkillLibrary::empty();
        let recording = Recording(std::sync::Mutex::new(Vec::new()));
        let setup = Setup {
            store: &store,
            skills: &skills,
            handle: &"me".into(),
            generator: &recording,
            lane: Lane::Background,
            generator_name: "recording".into(),
            reviewer: &recording,
            judges: &[],
        };
        // The best reply of his is the gold of one case.
        let case = EvalCase {
            id: 1,
            set_version: 2,
            origin: "own".into(),
            input: Input {
                kind: "reply".into(),
                handle: "big".into(),
                text: "big post number 7".into(),
                extra: String::new(),
                source: String::new(),
                format: None,
            },
            gold_text: "My reply number 7".into(),
            gold_pct: Some(90.0),
            negative: false,
            reason: None,
            source_post_id: Some("r7".into()),
        };
        play(&setup, &case).await.unwrap();
        let prompts = recording.0.lock().unwrap().clone();
        assert_eq!(prompts.len(), 2, "both arms wrote it");
        for prompt in &prompts {
            assert!(
                !prompt.contains("My reply number 7"),
                "the gold leaked into a prompt"
            );
        }
        // Other posts of his are still examples, in both arms.
        assert!(
            prompts
                .iter()
                .all(|prompt| prompt.contains("My reply number"))
        );
    }

    #[test]
    fn the_sign_test_matches_fourteen_of_twenty() {
        assert!((sign_test(14, 20) - 0.0577).abs() < 0.001);
        assert!((sign_test(0, 10) - 1.0).abs() < 1e-9);
        assert!((sign_test(0, 0) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn like_his_post_is_closer_in_every_way_code_can_see() {
        let gold = voice::features("Google dropped a banger \u{1F525}", None);
        let alike = voice::features("Apple dropped a mess \u{1F525}", None);
        let far = voice::features(
            "the quick brown fox jumps over the lazy dog today\nagain",
            None,
        );
        assert!(distance(&alike, &gold) < distance(&far, &gold));
        assert!(similarity("Google dropped it", "google dropped it") > 0.99);
        assert!(similarity("abc", "xyz") < 0.01);
    }

    #[test]
    fn a_missing_judge_does_not_count_as_a_win() {
        let results = vec![CaseResult {
            case: 1,
            kind: "reply".into(),
            gold: "g".into(),
            a: ArmResult::default(),
            b: ArmResult::default(),
            first: Arm::A,
            closer: None,
            picks: Vec::new(),
            why: None,
        }];
        let outcome = conclude(1, &results, None, true);
        assert_eq!(outcome.verdict, "waiting");
        assert_eq!((outcome.wins_a, outcome.wins_b), (0, 0));
    }
}
