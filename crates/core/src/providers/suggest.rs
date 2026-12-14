//! Suggestions: threshold rules over what the ledger and the router say, each with the numbers it
//! used. No model call decides anything, and nothing is applied without a click. A suggestion
//! whose change would break a rule is not made.

use std::collections::HashMap;

use chrono::NaiveDate;
use serde::Serialize;

use super::presets::{Facts, score_for};
use super::router::{StepState, StepStatus};
use super::rules::{self, LOCKED, Rule, RuleContext, title};
use crate::model::Purpose;

/// Fewer calls than this in a day are too few to call a model failing.
const FAILING_CALLS: i64 = 5;
/// A measured step this much better than one above it is worth moving up.
const BETTER_BY: f64 = 0.3;
/// Days of the last five a step ran dry before it is called one that runs dry.
const DRY_DAYS: i64 = 3;
/// Calls each before one chat model is called slower than another.
const SLOW_CALLS: i64 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SuggestionKind {
    Failing,
    NoKey,
    RunsDry,
    NoFallback,
    BetterMeasured,
    Slow,
    CheckerLeads,
}

impl SuggestionKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Failing => "failing",
            Self::NoKey => "no_key",
            Self::RunsDry => "runs_dry",
            Self::NoFallback => "no_fallback",
            Self::BetterMeasured => "better_measured",
            Self::Slow => "slow",
            Self::CheckerLeads => "checker_leads",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Evidence {
    pub label: String,
    pub value: String,
}

fn evidence(label: &str, value: impl std::fmt::Display) -> Evidence {
    Evidence {
        label: label.to_owned(),
        value: value.to_string(),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Suggestion {
    /// Kind, job, step, day and the numbers: stable for dismissal until the numbers change.
    pub id: String,
    pub job: Purpose,
    pub kind: SuggestionKind,
    pub title: String,
    pub evidence: Vec<Evidence>,
    /// What Apply would write; empty is advice only.
    pub changes: HashMap<Purpose, Vec<String>>,
}

/// One job's route now: its steps in order with their state.
pub struct JobFacts<'a> {
    pub job: Purpose,
    pub steps: &'a [StepStatus],
}

fn moved(steps: &[StepStatus], from: usize, to: usize) -> Vec<String> {
    let mut order: Vec<String> = steps.iter().map(|step| step.step.clone()).collect();
    let step = order.remove(from);
    order.insert(to.min(order.len()), step);
    order
}

fn short(step: &str) -> &str {
    step.rsplit(':').next().unwrap_or(step)
}

struct Draft {
    job: Purpose,
    kind: SuggestionKind,
    step: String,
    title: String,
    evidence: Vec<Evidence>,
    route: Option<Vec<String>>,
}

fn failing(job: Purpose, steps: &[StepStatus], out: &mut Vec<Draft>) {
    let is_failing = |step: &StepStatus| {
        step.calls_24h >= FAILING_CALLS && step.failures_24h * 2 >= step.calls_24h
    };
    for (at, step) in steps.iter().enumerate() {
        if !is_failing(step) {
            continue;
        }
        let healthy = steps
            .iter()
            .enumerate()
            .skip(at + 1)
            .find(|(_, next)| next.state.takes_work() && !is_failing(next));
        let Some((below, next)) = healthy else {
            continue;
        };
        out.push(Draft {
            job,
            kind: SuggestionKind::Failing,
            step: step.step.clone(),
            title: format!(
                "{} failed {} of {} {} calls in the last day. Move it below {}?",
                short(&step.step),
                step.failures_24h,
                step.calls_24h,
                title(job).to_lowercase(),
                short(&next.step)
            ),
            evidence: vec![
                evidence("calls, last 24 h", step.calls_24h),
                evidence("failed", step.failures_24h),
            ],
            route: Some(moved(steps, at, below)),
        });
    }
}

fn keys_and_dry(job: Purpose, steps: &[StepStatus], out: &mut Vec<Draft>) {
    for (at, step) in steps.iter().enumerate() {
        if matches!(step.state, StepState::NoKey | StepState::KeyRefused) && steps.len() > 1 {
            let words = if step.state == StepState::NoKey {
                "has no key set"
            } else {
                "had its key refused"
            };
            out.push(Draft {
                job,
                kind: SuggestionKind::NoKey,
                step: step.step.clone(),
                title: format!(
                    "{} {words}. Take it off {}, or set the key.",
                    short(&step.step),
                    title(job)
                ),
                evidence: vec![evidence("state", words)],
                route: Some(
                    steps
                        .iter()
                        .filter(|other| other.step != step.step)
                        .map(|other| other.step.clone())
                        .collect(),
                ),
            });
        }
        if step.dry_days >= DRY_DAYS {
            let last = at + 1 == steps.len();
            out.push(Draft {
                job,
                kind: SuggestionKind::RunsDry,
                step: step.step.clone(),
                title: if last {
                    format!(
                        "{} ran out on {} of the last 5 days. Add a model after it.",
                        short(&step.step),
                        step.dry_days
                    )
                } else {
                    format!(
                        "{} ran out on {} of the last 5 days. Move it one place lower?",
                        short(&step.step),
                        step.dry_days
                    )
                },
                evidence: vec![evidence("days it ran out, of 5", step.dry_days)],
                route: (!last).then(|| moved(steps, at, at + 1)),
            });
        }
    }
}

fn better_measured(job: Purpose, steps: &[StepStatus], facts: &Facts<'_>, out: &mut Vec<Draft>) {
    let measured: Vec<(usize, f64, String)> = steps
        .iter()
        .enumerate()
        .filter(|(_, step)| step.state.takes_work())
        .filter_map(|(at, step)| {
            score_for(facts, job, &step.step).map(|score| {
                (
                    at,
                    score.value,
                    format!("{:.2} on {}", score.value, score.measured_on),
                )
            })
        })
        .collect();
    for (i, (upper, upper_score, upper_said)) in measured.iter().enumerate() {
        let better = measured
            .iter()
            .skip(i + 1)
            .find(|(_, score, _)| score - upper_score >= BETTER_BY);
        let Some((lower, _, lower_said)) = better else {
            continue;
        };
        let (Some(high), Some(low)) = (steps.get(*lower), steps.get(*upper)) else {
            continue;
        };
        let mut order: Vec<String> = steps.iter().map(|step| step.step.clone()).collect();
        order.swap(*upper, *lower);
        out.push(Draft {
            job,
            kind: SuggestionKind::BetterMeasured,
            step: high.step.clone(),
            title: format!(
                "{} scored higher than {} on {}. Swap them?",
                short(&high.step),
                short(&low.step),
                title(job).to_lowercase()
            ),
            evidence: vec![
                evidence(&high.step, lower_said),
                evidence(&low.step, upper_said),
            ],
            route: Some(order),
        });
        break;
    }
}

fn slow(steps: &[StepStatus], out: &mut Vec<Draft>) {
    let (Some(first), Some(second)) = (steps.first(), steps.get(1)) else {
        return;
    };
    let (Some(first_ms), Some(second_ms)) = (first.latency_ms, second.latency_ms) else {
        return;
    };
    if first.calls_24h >= SLOW_CALLS && second.calls_24h >= SLOW_CALLS && first_ms > 3 * second_ms {
        out.push(Draft {
            job: Purpose::Chat,
            kind: SuggestionKind::Slow,
            step: first.step.clone(),
            title: format!(
                "{} takes {} ms to answer, {} takes {} ms. Swap them?",
                short(&first.step),
                first_ms,
                short(&second.step),
                second_ms
            ),
            evidence: vec![
                evidence(&first.step, format!("{first_ms} ms median")),
                evidence(&second.step, format!("{second_ms} ms median")),
            ],
            route: Some(moved(steps, 0, 1)),
        });
    }
}

/// Every suggestion for the routes as they are. `table` is the whole table in force and `ctx`
/// the rules it is held to: a suggested change that breaks one is not made.
#[must_use]
#[allow(clippy::implicit_hasher, reason = "route tables are plain HashMaps")]
pub fn suggest(
    jobs: &[JobFacts<'_>],
    facts: &Facts<'_>,
    table: &HashMap<Purpose, Vec<String>>,
    ctx: &RuleContext<'_>,
    today: NaiveDate,
) -> Vec<Suggestion> {
    let mut drafts = Vec::new();
    for facts_of in jobs.iter().filter(|job| !LOCKED.contains(&job.job)) {
        let (job, steps) = (facts_of.job, facts_of.steps);
        failing(job, steps, &mut drafts);
        keys_and_dry(job, steps, &mut drafts);
        better_measured(job, steps, facts, &mut drafts);
        if job == Purpose::Chat {
            slow(steps, &mut drafts);
        }
        let usable = steps.iter().filter(|step| step.state.takes_work()).count();
        if usable == 1 && steps.len() > 1 {
            let only = steps.iter().find(|step| step.state.takes_work());
            drafts.push(Draft {
                job,
                kind: SuggestionKind::NoFallback,
                step: only.map(|step| step.step.clone()).unwrap_or_default(),
                title: format!("Only one model on {} can take work right now.", title(job)),
                evidence: vec![evidence("models that can take work", usable)],
                route: None,
            });
        }
    }
    let warned = rules::validate(table, ctx);
    for warning in warned
        .warnings
        .iter()
        .filter(|warning| warning.rule == Rule::CheckerLeads)
    {
        let check = table.get(&Purpose::Check).cloned().unwrap_or_default();
        if check.len() > 1 {
            let mut order = check.clone();
            order.swap(0, 1);
            drafts.push(Draft {
                job: Purpose::Check,
                kind: SuggestionKind::CheckerLeads,
                step: check[0].clone(),
                title: format!("{} Move it down one place?", warning.message),
                evidence: vec![evidence("leads the second reader", &check[0])],
                route: Some(order),
            });
        }
    }
    let mut made = Vec::new();
    for draft in drafts {
        let changes: HashMap<Purpose, Vec<String>> = draft
            .route
            .map(|route| HashMap::from([(draft.job, route)]))
            .unwrap_or_default();
        if !changes.is_empty() {
            let mut proposed = table.clone();
            proposed.extend(changes.clone());
            if !rules::validate(&proposed, ctx).passes() {
                continue;
            }
        }
        let numbers: Vec<&str> = draft.evidence.iter().map(|e| e.value.as_str()).collect();
        made.push(Suggestion {
            id: format!(
                "{}:{}:{}:{today}:{}",
                draft.kind.as_str(),
                draft.job.as_str(),
                draft.step,
                numbers.join(",")
            ),
            job: draft.job,
            kind: draft.kind,
            title: draft.title,
            evidence: draft.evidence,
            changes,
        });
    }
    made
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;
    use crate::providers::PrivacyConfig;
    use crate::providers::config::RoutingConfig;
    use crate::store::Score;

    fn step(name: &str, state: StepState, calls: i64, failures: i64) -> StepStatus {
        StepStatus {
            step: name.to_owned(),
            state,
            quota: None,
            last_ok: None,
            last_error: None,
            calls_24h: calls,
            failures_24h: failures,
            latency_ms: None,
            dry_days: 0,
            skipped: None,
            score: None,
        }
    }

    fn run(
        job: Purpose,
        steps: &[StepStatus],
        scores: &HashMap<String, Vec<Score>>,
    ) -> Vec<Suggestion> {
        let mut table = RoutingConfig::default().steps();
        table.insert(job, steps.iter().map(|step| step.step.clone()).collect());
        let known: HashSet<String> = table.values().flatten().cloned().collect();
        let ctx = RuleContext {
            privacy: PrivacyConfig::default(),
            known: Some(&known),
            caps: &[],
            overridden: &[job],
        };
        suggest(
            &[JobFacts { job, steps }],
            &Facts { scores },
            &table,
            &ctx,
            NaiveDate::from_ymd_opt(2026, 12, 14).unwrap(),
        )
    }

    const FLASH: &str = "gemini:gemini-3.5-flash";
    const NEMO: &str = "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free";

    #[test]
    fn four_calls_are_too_few_to_call_a_model_failing() {
        let few = [
            step(NEMO, StepState::Ready, 4, 4),
            step(FLASH, StepState::Ready, 3, 0),
        ];
        assert!(
            run(Purpose::Reply, &few, &HashMap::new())
                .iter()
                .all(|s| s.kind != SuggestionKind::Failing)
        );
        let many = [
            step(NEMO, StepState::Ready, 9, 6),
            step(FLASH, StepState::Ready, 3, 0),
        ];
        let made = run(Purpose::Reply, &many, &HashMap::new());
        let failing = made
            .iter()
            .find(|s| s.kind == SuggestionKind::Failing)
            .unwrap();
        assert_eq!(failing.changes[&Purpose::Reply], [FLASH, NEMO]);
        assert!(failing.title.contains("6 of 9"));
    }

    #[test]
    fn better_measured_needs_both_scores_and_names_them() {
        let score = |value| {
            vec![Score {
                value,
                kind: "reply".into(),
                measured_on: NaiveDate::from_ymd_opt(2026, 12, 13).unwrap(),
                drafts: Some(3),
                source: "bake-off".into(),
            }]
        };
        let steps = [
            step(NEMO, StepState::Ready, 0, 0),
            step("relay:claude:sonnet", StepState::Ready, 0, 0),
        ];
        let one = HashMap::from([("relay:claude:sonnet".to_owned(), score(6.0))]);
        assert!(
            run(Purpose::Reply, &steps, &one)
                .iter()
                .all(|s| s.kind != SuggestionKind::BetterMeasured)
        );
        let both = HashMap::from([
            ("relay:claude:sonnet".to_owned(), score(6.0)),
            (NEMO.to_owned(), score(5.48)),
        ]);
        let made = run(Purpose::Reply, &steps, &both);
        let better = made
            .iter()
            .find(|s| s.kind == SuggestionKind::BetterMeasured)
            .unwrap();
        assert_eq!(better.evidence.len(), 2);
        assert!(
            better
                .evidence
                .iter()
                .any(|e| e.value.contains("6.00 on 2026-12-13"))
        );
        assert!(better.evidence.iter().any(|e| e.value.contains("5.48")));
    }

    #[test]
    fn a_suggestion_never_proposes_a_route_that_breaks_a_rule() {
        // A one-step route: removing its keyless step would leave it empty.
        let steps = [step(FLASH, StepState::NoKey, 0, 0)];
        assert!(
            run(Purpose::Vision, &steps, &HashMap::new())
                .iter()
                .all(|s| s.changes.is_empty())
        );
        // Removing the keyless step would leave the second reader with only the writer.
        let check = [
            step("relay:claude:sonnet", StepState::Ready, 0, 0),
            step(FLASH, StepState::NoKey, 0, 0),
        ];
        let made = run(Purpose::Check, &check, &HashMap::new());
        assert!(
            made.iter().all(|s| s.kind != SuggestionKind::NoKey),
            "{made:?}"
        );
    }
}
