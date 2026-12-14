//! Presets: pure reorderings of a route. Every preset reorders or removes steps already on the
//! route and never adds one; the result goes through the rules like any edit, and is previewed
//! before it is applied. No model call decides anything here.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::config::{HopSpec, Provider, Site};
use super::rules::LOCKED;
use crate::model::Purpose;
use crate::store::Score;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresetId {
    NoLocal,
    FreeFirst,
    BestQuality,
    ClaudeSaver,
}

impl PresetId {
    pub const ALL: [Self; 4] = [
        Self::NoLocal,
        Self::FreeFirst,
        Self::BestQuality,
        Self::ClaudeSaver,
    ];

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NoLocal => "no_local",
            Self::FreeFirst => "free_first",
            Self::BestQuality => "best_quality",
            Self::ClaudeSaver => "claude_saver",
        }
    }

    #[must_use]
    pub fn title(self) -> &'static str {
        match self {
            Self::NoLocal => "No local model",
            Self::FreeFirst => "Free first",
            Self::BestQuality => "Best quality",
            Self::ClaudeSaver => "Claude saver",
        }
    }

    /// What it does, in one line.
    #[must_use]
    pub fn line(self) -> &'static str {
        match self {
            Self::NoLocal => {
                "Takes the local model off this job. For every job it turns the local-model switch off instead."
            }
            Self::FreeFirst => {
                "Free cloud models first, then Gemini web, then Claude, then the local model."
            }
            Self::BestQuality => {
                "Measured models first, best score first. Unmeasured ones keep their place after them."
            }
            Self::ClaudeSaver => {
                "Claude after every other cloud model, so it is kept for when they are out."
            }
        }
    }
}

/// What a step costs, a fact per provider and not a score.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CostClass {
    /// Gemini, Groq and `OpenRouter`'s free models.
    Free,
    /// Gemini's web chat (through Relay or direct) or AI Studio's, paced by Comma.
    Paced,
    /// Claude through Relay, which shares his Claude plan.
    Plan,
    /// The local model.
    Local,
}

#[must_use]
pub fn cost_class(spec: &HopSpec) -> CostClass {
    match spec.provider {
        Provider::Glm => CostClass::Local,
        Provider::Relay | Provider::Comma if spec.model.starts_with("gemini-web") => {
            CostClass::Paced
        }
        // AI Studio's chat is paced by Comma, as Gemini web is.
        Provider::Comma if spec.site() == Some(Site::AiStudio) => CostClass::Paced,
        Provider::Relay => CostClass::Plan,
        Provider::Comma => CostClass::Paced,
        Provider::Gemini | Provider::Groq | Provider::OpenRouter => CostClass::Free,
    }
}

fn class_of(step: &str) -> CostClass {
    step.parse::<HopSpec>()
        .map_or(CostClass::Free, |spec| cost_class(&spec))
}

/// What a preset may read: the measured scores, by step.
pub struct Facts<'a> {
    pub scores: &'a HashMap<String, Vec<Score>>,
}

/// The kind of measured work that ranks a job: reply scores rank replies and quotes, post scores
/// posts and project posts, judge scores the reviewer. A writing score never ranks `check`.
#[must_use]
pub fn score_kind(job: Purpose) -> Option<&'static str> {
    match job {
        // A quote is not a reply: it is measured only by its own bake-off ("quote" scores).
        Purpose::Reply => Some("reply"),
        Purpose::Quote => Some("quote"),
        Purpose::Post | Purpose::ShipLog => Some("post"),
        Purpose::Judge => Some("judge"),
        _ => None,
    }
}

/// The step's score for this job's kind of work, if one was measured.
#[must_use]
pub fn score_for<'a>(facts: &'a Facts<'_>, job: Purpose, step: &str) -> Option<&'a Score> {
    let kind = score_kind(job)?;
    facts
        .scores
        .get(step)?
        .iter()
        .find(|score| score.kind == kind)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PresetOutcome {
    Changed { steps: Vec<String> },
    Unchanged { why: String },
}

fn changed_or(steps: &[String], next: Vec<String>, why: &str) -> PresetOutcome {
    if next == steps {
        PresetOutcome::Unchanged {
            why: why.to_owned(),
        }
    } else {
        PresetOutcome::Changed { steps: next }
    }
}

/// The preset applied to one job's route.
#[must_use]
pub fn apply(preset: PresetId, job: Purpose, steps: &[String], facts: &Facts<'_>) -> PresetOutcome {
    if LOCKED.contains(&job) {
        return PresetOutcome::Unchanged {
            why: "stays on this machine".to_owned(),
        };
    }
    match preset {
        PresetId::NoLocal => {
            let next: Vec<String> = steps
                .iter()
                .filter(|step| *step != "glm")
                .cloned()
                .collect();
            if next.is_empty() {
                PresetOutcome::Unchanged {
                    why: "the local model is all this job has".to_owned(),
                }
            } else {
                changed_or(steps, next, "the local model is not on this route")
            }
        }
        PresetId::FreeFirst => {
            let mut next = steps.to_vec();
            next.sort_by_key(|step| class_of(step));
            changed_or(steps, next, "already in that order")
        }
        PresetId::BestQuality => best_quality(job, steps, facts),
        PresetId::ClaudeSaver => {
            let (claude, rest): (Vec<String>, Vec<String>) = steps
                .iter()
                .cloned()
                .partition(|step| class_of(step) == CostClass::Plan);
            let (local, cloud): (Vec<String>, Vec<String>) = rest
                .into_iter()
                .partition(|step| class_of(step) == CostClass::Local);
            if cloud.is_empty() {
                return PresetOutcome::Unchanged {
                    why: "Claude is the only cloud model here".to_owned(),
                };
            }
            let next = cloud.into_iter().chain(claude).chain(local).collect();
            changed_or(
                steps,
                next,
                "Claude is already after the other cloud models",
            )
        }
    }
}

fn best_quality(job: Purpose, steps: &[String], facts: &Facts<'_>) -> PresetOutcome {
    if job == Purpose::Check {
        return PresetOutcome::Unchanged {
            why: "the scores measure writing, not checking".to_owned(),
        };
    }
    let measured: Vec<(&String, f64)> = steps
        .iter()
        .filter_map(|step| score_for(facts, job, step).map(|score| (step, score.value)))
        .collect();
    if measured.len() < 2 {
        let why = if matches!(job, Purpose::Post | Purpose::ShipLog) {
            "no post bake-off yet, so these models are unmeasured"
        } else if job == Purpose::Quote {
            "no quote bake-off yet, so these models are unmeasured"
        } else {
            "no measurements for this job"
        };
        return PresetOutcome::Unchanged {
            why: why.to_owned(),
        };
    }
    let mut ranked = measured;
    // Stable: equal scores keep their order.
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    let next: Vec<String> = ranked
        .into_iter()
        .map(|(step, _)| step.clone())
        .chain(
            steps
                .iter()
                .filter(|step| score_for(facts, job, step).is_none())
                .cloned(),
        )
        .collect();
    changed_or(steps, next, "already in score order")
}

#[cfg(test)]
mod tests {
    use chrono::NaiveDate;

    use super::*;
    use crate::providers::config::RoutingConfig;
    use crate::providers::rules::{self, RuleContext};

    fn owned(steps: &[&str]) -> Vec<String> {
        steps.iter().map(|&step| step.to_owned()).collect()
    }

    #[test]
    fn ai_studio_is_paced_like_gemini_web() {
        for step in ["comma:aistudio:gemini-4-neon", "comma:gemini-web:Neon", "relay:gemini-web:Neon"] {
            assert_eq!(class_of(step), CostClass::Paced, "{step}");
        }
        assert_eq!(class_of("relay:claude:sonnet"), CostClass::Plan);
    }

    fn reply_scores() -> HashMap<String, Vec<Score>> {
        [
            ("relay:claude:sonnet", 6.0),
            ("relay:gemini-web:Neon", 5.92),
            ("groq:openai/gpt-oss-120b", 3.35),
        ]
        .into_iter()
        .map(|(step, value)| {
            (
                step.to_owned(),
                vec![Score {
                    value,
                    kind: "reply".into(),
                    measured_on: NaiveDate::from_ymd_opt(2026, 12, 13).unwrap(),
                    drafts: Some(3),
                    source: "bake-off".into(),
                }],
            )
        })
        .collect()
    }

    fn changed(outcome: PresetOutcome) -> Vec<String> {
        match outcome {
            PresetOutcome::Changed { steps } => steps,
            PresetOutcome::Unchanged { why } => panic!("unchanged: {why}"),
        }
    }

    #[test]
    fn free_first_keeps_the_order_within_a_class() {
        let scores = HashMap::new();
        let facts = Facts { scores: &scores };
        let steps = owned(&[
            "glm",
            "relay:claude:sonnet",
            "gemini:gemini-3.5-flash",
            "relay:gemini-web:Neon",
            "groq:openai/gpt-oss-120b",
        ]);
        assert_eq!(
            changed(apply(PresetId::FreeFirst, Purpose::Reply, &steps, &facts)),
            owned(&[
                "gemini:gemini-3.5-flash",
                "groq:openai/gpt-oss-120b",
                "relay:gemini-web:Neon",
                "relay:claude:sonnet",
                "glm"
            ])
        );
    }

    #[test]
    fn best_quality_leaves_unmeasured_models_after_measured_ones_in_place() {
        let scores = reply_scores();
        let facts = Facts { scores: &scores };
        let steps = owned(&[
            "gemini:gemini-3.5-flash",
            "groq:openai/gpt-oss-120b",
            "gemini:gemini-3.1-flash-lite",
            "relay:claude:sonnet",
        ]);
        assert_eq!(
            changed(apply(PresetId::BestQuality, Purpose::Reply, &steps, &facts)),
            owned(&[
                "relay:claude:sonnet",
                "groq:openai/gpt-oss-120b",
                "gemini:gemini-3.5-flash",
                "gemini:gemini-3.1-flash-lite"
            ])
        );
    }

    #[test]
    fn best_quality_does_nothing_with_fewer_than_two_measured() {
        let scores = reply_scores();
        let facts = Facts { scores: &scores };
        let steps = owned(&["gemini:gemini-3.5-flash", "relay:claude:sonnet"]);
        assert!(matches!(
            apply(PresetId::BestQuality, Purpose::Reply, &steps, &facts),
            PresetOutcome::Unchanged { .. }
        ));
        // Posts have no bake-off yet: their reply scores do not count.
        let post = owned(&["relay:gemini-web:Neon", "relay:claude:sonnet"]);
        let PresetOutcome::Unchanged { why } =
            apply(PresetId::BestQuality, Purpose::ShipLog, &post, &facts)
        else {
            panic!("posts were ranked by reply scores");
        };
        assert!(why.contains("unmeasured"));
    }

    #[test]
    fn quotes_stay_unmeasured_by_reply_scores_and_use_their_own() {
        let mut scores = reply_scores();
        let facts = Facts { scores: &scores };
        let steps = owned(&["groq:openai/gpt-oss-120b", "relay:claude:sonnet"]);
        let PresetOutcome::Unchanged { why } =
            apply(PresetId::BestQuality, Purpose::Quote, &steps, &facts)
        else {
            panic!("quotes were ranked by reply scores");
        };
        assert!(why.contains("quote bake-off"), "{why}");
        for (step, value) in [
            ("groq:openai/gpt-oss-120b", 4.0),
            ("relay:claude:sonnet", 5.0),
        ] {
            scores.get_mut(step).unwrap().push(Score {
                value,
                kind: "quote".into(),
                measured_on: NaiveDate::from_ymd_opt(2026, 12, 14).unwrap(),
                drafts: Some(3),
                source: "bake-off".into(),
            });
        }
        let facts = Facts { scores: &scores };
        assert_eq!(
            changed(apply(PresetId::BestQuality, Purpose::Quote, &steps, &facts)),
            owned(&["relay:claude:sonnet", "groq:openai/gpt-oss-120b"])
        );
    }

    #[test]
    fn a_reply_score_never_orders_the_check_route() {
        let scores = reply_scores();
        let facts = Facts { scores: &scores };
        let steps = owned(&["groq:openai/gpt-oss-120b", "relay:claude:sonnet"]);
        for job in [Purpose::Check, Purpose::Judge] {
            assert!(
                matches!(
                    apply(PresetId::BestQuality, job, &steps, &facts),
                    PresetOutcome::Unchanged { .. }
                ),
                "{job:?}"
            );
        }
    }

    #[test]
    fn claude_saver_leaves_a_claude_only_route() {
        let scores = HashMap::new();
        let facts = Facts { scores: &scores };
        let shiplog = owned(&["relay:claude:sonnet", "relay:claude:opus"]);
        assert!(matches!(
            apply(PresetId::ClaudeSaver, Purpose::ShipLog, &shiplog, &facts),
            PresetOutcome::Unchanged { .. }
        ));
        let reply = owned(&["relay:claude:sonnet", "glm", "gemini:gemini-3.5-flash"]);
        assert_eq!(
            changed(apply(PresetId::ClaudeSaver, Purpose::Reply, &reply, &facts)),
            owned(&["gemini:gemini-3.5-flash", "relay:claude:sonnet", "glm"])
        );
    }

    #[test]
    fn no_preset_adds_a_model() {
        let scores = reply_scores();
        let facts = Facts { scores: &scores };
        for (job, steps) in RoutingConfig::default().steps() {
            for preset in PresetId::ALL {
                if let PresetOutcome::Changed { steps: next } = apply(preset, job, &steps, &facts) {
                    assert!(
                        next.iter().all(|step| steps.contains(step)),
                        "{preset:?} {job:?}"
                    );
                    assert!(next.len() <= steps.len());
                }
            }
        }
    }

    #[test]
    fn every_preset_result_passes_validation() {
        let scores = reply_scores();
        let facts = Facts { scores: &scores };
        let file = RoutingConfig::default().steps();
        let known = file.values().flatten().cloned().collect();
        for preset in PresetId::ALL {
            let mut table = file.clone();
            let mut changed = Vec::new();
            for (job, steps) in &file {
                if let PresetOutcome::Changed { steps: next } = apply(preset, *job, steps, &facts) {
                    table.insert(*job, next);
                    changed.push(*job);
                }
            }
            let report = rules::validate(
                &table,
                &RuleContext {
                    privacy: crate::providers::PrivacyConfig::default(),
                    known: Some(&known),
                    caps: &[],
                    overridden: &changed,
                },
            );
            assert!(report.passes(), "{preset:?}: {:?}", report.violations);
        }
    }
}
