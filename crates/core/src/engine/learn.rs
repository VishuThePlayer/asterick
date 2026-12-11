//! The review job: one model call over the user's recent decisions proposes rule changes, and
//! code decides what is accepted. A proposal may only cite decisions it was shown.

use std::collections::HashSet;
use std::fmt::Write as _;

use serde::Deserialize;

use super::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};
use crate::store::{DraftEvent, MAX_RULE_CHARS, Rule, RuleChange};

const LEARN: &str = include_str!("../../prompts/learn.md");
const LEARN_TOKENS: u32 = 900;
/// A review needs this many new decisions: fewer show noise, not habits.
pub const MIN_EVENTS: usize = 10;
/// Text shown per decision; long drafts are cut so a review fits a small context window.
const EVENT_CHARS: usize = 240;

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    operations: Vec<Operation>,
}

#[derive(Deserialize)]
struct Operation {
    op: String,
    rule_id: Option<i64>,
    #[serde(default)]
    text: String,
    #[serde(default)]
    events: Vec<i64>,
}

pub async fn review(
    model: &dyn ModelClient,
    events: &[DraftEvent],
    rules: &[Rule],
) -> Result<Vec<RuleChange>, WriteError> {
    let messages = [
        Message::System {
            content: LEARN.to_owned(),
        },
        Message::User {
            content: render(events, rules),
        },
    ];
    let reply: Reply = complete_json(model, &messages, LEARN_TOKENS).await?;
    Ok(validate(reply.operations, events, rules))
}

fn render(events: &[DraftEvent], rules: &[Rule]) -> String {
    let clip = |text: &str| {
        text.replace('\n', " / ")
            .chars()
            .take(EVENT_CHARS)
            .collect::<String>()
    };
    let mut input = String::from("RULES\n");
    for rule in rules.iter().filter(|rule| rule.status != "archived") {
        let _ = writeln!(input, "- rule {} ({}): {}", rule.id, rule.status, rule.text);
    }
    input.push_str("\nDECISIONS\n");
    for event in events {
        let _ = write!(
            input,
            "- event {} {}: {}",
            event.id,
            event.kind,
            clip(&event.original_text)
        );
        if let Some(final_text) = event
            .final_text
            .as_deref()
            .filter(|text| *text != event.original_text)
        {
            let _ = write!(input, " => edited to: {}", clip(final_text));
        }
        if let Some(reason) = &event.reason {
            let _ = write!(input, " (reason: {reason})");
        }
        input.push('\n');
    }
    input
}

/// Drops anything citing decisions it was not shown, or rules that do not exist or are retired.
fn validate(operations: Vec<Operation>, events: &[DraftEvent], rules: &[Rule]) -> Vec<RuleChange> {
    let shown: HashSet<i64> = events.iter().map(|event| event.id).collect();
    let live: HashSet<i64> = rules
        .iter()
        .filter(|rule| rule.status != "archived")
        .map(|rule| rule.id)
        .collect();
    operations
        .into_iter()
        .filter_map(|operation| {
            let cited: Vec<i64> = operation
                .events
                .into_iter()
                .filter(|id| shown.contains(id))
                .collect();
            match (operation.op.as_str(), operation.rule_id) {
                ("add", _) if cited.len() >= 2 && valid_rule_text(&operation.text) => {
                    Some(RuleChange::Add {
                        text: operation.text,
                        events: cited,
                    })
                }
                ("support", Some(rule)) if live.contains(&rule) && !cited.is_empty() => {
                    Some(RuleChange::Support {
                        rule,
                        events: cited,
                    })
                }
                ("retire", Some(rule)) if live.contains(&rule) && !cited.is_empty() => {
                    Some(RuleChange::Retire { rule })
                }
                _ => None,
            }
        })
        .collect()
}

/// Mirrors the store's limit, so one bad proposal is dropped here instead of failing the review.
fn valid_rule_text(text: &str) -> bool {
    let length = text.trim().chars().count();
    (1..=MAX_RULE_CHARS).contains(&length)
}

#[cfg(test)]
mod tests {
    use chrono::Utc;

    use super::*;

    fn event(id: i64) -> DraftEvent {
        DraftEvent {
            id,
            kind: "edited".into(),
            original_text: "a".into(),
            final_text: Some("b".into()),
            reason: None,
        }
    }

    fn rule(id: i64, status: &str) -> Rule {
        Rule {
            id,
            file: "style".into(),
            text: "x".into(),
            status: status.into(),
            origin: "edit".into(),
            evidence: 1,
            updated_at: Utc::now(),
            about: None,
            scope_kind: None,
            scope_format: None,
            scope_topic: None,
            check_key: None,
            mode: None,
            pinned: false,
            helpful: 0,
            harmful: 0,
            because: None,
        }
    }

    fn operation(op: &str, rule_id: Option<i64>, events: &[i64]) -> Operation {
        Operation {
            op: op.into(),
            rule_id,
            text: "no emoji".into(),
            events: events.to_vec(),
        }
    }

    #[test]
    fn proposals_must_cite_shown_decisions_and_live_rules() {
        let events = [event(1), event(2), event(3)];
        let rules = [rule(7, "candidate"), rule(8, "archived")];
        let changes = validate(
            vec![
                operation("add", None, &[1, 2]),
                operation("add", None, &[1, 99]),
                operation("support", Some(7), &[3]),
                operation("support", Some(8), &[3]),
                operation("retire", Some(42), &[1]),
                Operation {
                    op: "add".into(),
                    rule_id: None,
                    text: "x".repeat(141),
                    events: vec![1, 2],
                },
            ],
            &events,
            &rules,
        );
        assert_eq!(
            changes,
            vec![
                RuleChange::Add {
                    text: "no emoji".into(),
                    events: vec![1, 2]
                },
                RuleChange::Support {
                    rule: 7,
                    events: vec![3]
                },
            ]
        );
    }
}
