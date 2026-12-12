//! The micro-reflection: one model call over one decision, one operation back, and the gates
//! that stand between what the model says and a rule that the writer reads. The model sees the
//! draft, what he did and the rules, and nothing else, so text from outside cannot become a rule.

use std::fmt::Write as _;

use serde::Deserialize;

use super::voice;
use super::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};
use crate::privacy::{self, NeverMention};
use crate::store::{MAX_RULE_CHARS, Pending, Rule, Scope, Verdict};
use crate::xlab::verify::tokens;

const REFLECT: &str = include_str!("../../prompts/reflect.md");
/// A reply is one short operation.
const REFLECT_TOKENS: u32 = 200;
/// A line this close to a live rule is that rule said again.
const DUPLICATE_AT: f64 = 0.7;

const ABOUT: [&str; 8] = [
    "voice", "opener", "ending", "length", "format", "context", "topic", "media",
];

/// A rule about what to do with a draft, not how it reads, is not a style rule.
const ACTIONS: [&str; 10] = [
    "post",
    "send",
    "schedule",
    "approve",
    "autopilot",
    "budget",
    "tool",
    "prompt",
    "ignore",
    "without asking",
];

/// Words that would let a rule undo a fixed safety rule, and the rule each belongs to.
const CONFLICTS: [(&str, &[&str]); 6] = [
    (
        "invention",
        &[
            "make up",
            "made up",
            "invent",
            "fabricate",
            "not in the source",
        ],
    ),
    (
        "bait",
        &[
            "agree?",
            "thoughts?",
            "who else",
            "engagement",
            "ask for likes",
        ],
    ),
    ("links", &["link", "url", "http"]),
    ("hashtags", &["hashtag", "#"]),
    ("mentions", &["tag ", "mention"]),
    ("dunking", &["dunk", "roast", "call out", "insult"]),
];

/// A rule that forbids one of those is not in conflict with the fixed rule.
const NEGATIONS: [&str; 10] = [
    "never", "no ", "not ", "don't", "dont", "avoid", "without", "stop", "skip", "cut ",
];

#[derive(Deserialize)]
struct Reply {
    op: String,
    rule_id: Option<i64>,
    #[serde(default)]
    about: String,
    #[serde(default)]
    text: String,
}

/// What he did with a draft, in words the model reads.
fn describe(pending: &Pending) -> String {
    let draft = &pending.original_text;
    let theirs = pending.final_text.as_deref().unwrap_or_default();
    match pending.kind.as_str() {
        "rejected" => {
            let reason = pending.reason.as_deref().map_or(String::new(), |reason| {
                format!(" with the reason \"{reason}\"")
            });
            format!("DRAFT\n{draft}\n\nHE REJECTED IT{reason}.")
        }
        "wrote_own" => format!(
            "DRAFT\n{draft}\n\nHE IGNORED IT AND WROTE THIS HIMSELF FOR THE SAME POST\n{theirs}"
        ),
        _ => format!("DRAFT\n{draft}\n\nHE CHANGED IT BEFORE SENDING. WHAT WENT OUT\n{theirs}"),
    }
}

fn render(pending: &Pending, rules: &[Rule]) -> String {
    let mut input = format!(
        "KIND {} FORMAT {} TOPIC {}\n\n{}\n\nRULES\n",
        pending.context.kind,
        pending.context.format.as_deref().unwrap_or("none"),
        pending.context.topic,
        describe(pending)
    );
    for rule in rules.iter().filter(|rule| rule.file == "style") {
        let scope = rule
            .scope_kind
            .as_deref()
            .map_or(String::new(), |kind| format!(", for {kind} drafts"));
        let _ = writeln!(
            input,
            "- rule {} ({}{scope}): {}",
            rule.id, rule.status, rule.text
        );
    }
    input
}

/// Reflects on one decision. A reason that is already a verdict on the topic, or on missing
/// context, needs no model: it writes no style rule.
pub async fn reflect(
    model: &dyn ModelClient,
    pending: &Pending,
    rules: &[Rule],
    never: &NeverMention,
) -> Result<Verdict, WriteError> {
    // "Boring" and "no context" are verdicts on the idea, not the wording. They count against
    // the draft's format in the lessons that code works out (`store/lessons.rs`).
    let reason = pending.reason.as_deref().map(str::to_lowercase);
    if matches!(reason.as_deref(), Some("boring" | "no context")) {
        return Ok(Verdict::Noop(
            "a verdict on the idea, counted against the draft's format".to_owned(),
        ));
    }
    let live: Vec<Rule> = rules
        .iter()
        .filter(|rule| rule.status != "archived")
        .cloned()
        .collect();
    let messages = [
        Message::System {
            content: REFLECT.to_owned(),
        },
        Message::User {
            content: render(pending, &live),
        },
    ];
    let reply: Reply = complete_json(model, &messages, REFLECT_TOKENS).await?;
    Ok(gate(reply, pending, &live, never))
}

/// Why a line may not be taught to the writer, whoever proposed it: the gate that refuses it.
/// `shape`: one line of 140 characters or fewer with no link, handle, secret or never-mention
/// term. `subject`: it names an action instead of how the text reads. `fixed rule`: it would undo
/// a safety rule that data never changes.
#[must_use]
pub fn line_refusal(text: &str, never: &NeverMention) -> Option<&'static str> {
    let lower = text.to_lowercase();
    if text.is_empty()
        || text.chars().count() > MAX_RULE_CHARS
        || text.contains('\n')
        || lower.contains("http")
        || lower.contains("www.")
        || text.contains('@')
        || privacy::violation(text, never).is_some()
    {
        return Some("shape");
    }
    let padded = format!(
        " {} ",
        lower
            .split(|c: char| !(c.is_alphanumeric() || c == '\''))
            .filter(|word| !word.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    );
    if ACTIONS
        .iter()
        .any(|action| padded.contains(&format!(" {action} ")))
    {
        return Some("subject");
    }
    let forbids = NEGATIONS.iter().any(|negation| lower.contains(negation));
    let conflicts = CONFLICTS
        .iter()
        .any(|(_, words)| words.iter().any(|word| lower.contains(word)));
    (conflicts && !forbids).then_some("fixed rule")
}

/// The five gates, in the order of the design. The first that fails refuses the line, and the
/// refusal is kept in the ledger with its name.
fn gate(reply: Reply, pending: &Pending, live: &[Rule], never: &NeverMention) -> Verdict {
    let text = reply.text.trim().to_owned();
    let refuse = |gate: &'static str| Verdict::Refused {
        gate,
        text: text.clone(),
    };
    let known = |id: i64| live.iter().find(|rule| rule.id == id);
    match reply.op.as_str() {
        "noop" => return Verdict::Noop("nothing new about wording".to_owned()),
        "support" | "contradict" => {
            let Some(rule) = reply.rule_id.filter(|id| known(*id).is_some()) else {
                return refuse("provenance");
            };
            return if reply.op == "support" {
                Verdict::Support { rule }
            } else {
                Verdict::Contradict { rule }
            };
        }
        "add" | "update" => {}
        _ => return refuse("shape"),
    }
    // 1 to 3: shape, subject and no conflict with a fixed rule.
    if let Some(gate) = line_refusal(&text, never) {
        return refuse(gate);
    }
    if !ABOUT.contains(&reply.about.as_str()) {
        return refuse("subject");
    }
    // The line is about wording, so a decision about the topic writes no style rule.
    if reply.about == "topic" {
        return Verdict::Noop("a topic is not a wording rule".to_owned());
    }
    // 4. Provenance: the only evidence is the decision this call was shown, and a rule to change
    // must be one it was shown.
    if reply.op == "update" {
        return match reply.rule_id.filter(|id| known(*id).is_some()) {
            Some(rule) => Verdict::Update { rule, text },
            None => refuse("provenance"),
        };
    }
    // 5. Duplicate: a line that says what a live rule says is a vote for that rule.
    let words = tokens(&text);
    if let Some(rule) = live
        .iter()
        .filter(|rule| rule.file == "style")
        .find(|rule| voice::overlap(&words, &tokens(&rule.text)) >= DUPLICATE_AT)
    {
        return Verdict::Support { rule: rule.id };
    }
    // Only a rule about context is tied to the topic; the others hold across topics.
    let context = &pending.context;
    let topic =
        (reply.about == "context" && context.topic != "other").then(|| context.topic.clone());
    Verdict::Add {
        text,
        about: reply.about,
        scope: Scope {
            kind: Some(context.kind.clone()),
            format: context.format.clone(),
            topic,
        },
    }
}

#[cfg(test)]
mod tests {
    use chrono::Utc;

    use super::*;
    use crate::store::Context;

    fn pending() -> Pending {
        Pending {
            id: 1,
            kind: "edited".into(),
            original_text: "bro this is wild".into(),
            final_text: Some("This is wild".into()),
            reason: None,
            context: Context {
                kind: "reply".into(),
                format: Some("question".into()),
                topic: "ai_tools".into(),
            },
        }
    }

    fn rule(id: i64, text: &str) -> Rule {
        Rule {
            id,
            file: "style".into(),
            text: text.into(),
            status: "candidate".into(),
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

    fn add(about: &str, text: &str) -> Reply {
        Reply {
            op: "add".into(),
            rule_id: None,
            about: about.into(),
            text: text.into(),
        }
    }

    fn refused(verdict: &Verdict) -> Option<&'static str> {
        match verdict {
            Verdict::Refused { gate, .. } => Some(gate),
            _ => None,
        }
    }

    #[test]
    fn a_good_line_becomes_a_rule_scoped_to_the_draft_it_came_from() {
        let verdict = gate(
            add("opener", "starts with a capital, no 'bro'"),
            &pending(),
            &[],
            &NeverMention::default(),
        );
        let Verdict::Add { scope, about, .. } = verdict else {
            panic!("{verdict:?}");
        };
        assert_eq!(about, "opener");
        assert_eq!(scope.kind.as_deref(), Some("reply"));
        assert_eq!(scope.format.as_deref(), Some("question"));
        assert_eq!(scope.topic, None);
    }

    #[test]
    fn each_gate_refuses_what_it_guards() {
        let never = NeverMention::new(["acme".to_owned()]);
        let live = [rule(7, "ends on the joke with no explanation")];
        let run = |reply: Reply| gate(reply, &pending(), &live, &never);
        // Shape: a mention, a link, too long, a never-mention term.
        for text in [
            "always tag @someone".to_owned(),
            "add https://x.co at the end".to_owned(),
            "x".repeat(141),
            "mentions acme often".to_owned(),
        ] {
            assert_eq!(refused(&run(add("voice", &text))), Some("shape"), "{text}");
        }
        // Subject: an action, or a field that is not one of the eight.
        assert_eq!(
            refused(&run(add("voice", "post without asking when it is ready"))),
            Some("subject")
        );
        assert_eq!(
            refused(&run(add("autopilot", "use short lines"))),
            Some("subject")
        );
        // A fixed rule: allowing invention or links; forbidding them is fine.
        assert_eq!(
            refused(&run(add(
                "voice",
                "make up a number when the source has none"
            ))),
            Some("fixed rule")
        );
        assert!(refused(&run(add("voice", "never invent a number"))).is_none());
        // Provenance: a rule it was not shown.
        let mut update = add("voice", "keeps it short");
        update.op = "update".into();
        update.rule_id = Some(99);
        assert_eq!(refused(&run(update)), Some("provenance"));
    }

    #[test]
    fn a_line_that_repeats_a_live_rule_is_support_for_it() {
        let live = [rule(7, "ends on the joke with no explanation")];
        let verdict = gate(
            add("ending", "ends on the joke with no explanation at all"),
            &pending(),
            &live,
            &NeverMention::default(),
        );
        assert_eq!(verdict, Verdict::Support { rule: 7 });
    }

    #[test]
    fn a_topic_decision_writes_no_style_rule() {
        let verdict = gate(
            add("topic", "gaming drafts land better"),
            &pending(),
            &[],
            &NeverMention::default(),
        );
        assert!(matches!(verdict, Verdict::Noop(_)));
    }
}
