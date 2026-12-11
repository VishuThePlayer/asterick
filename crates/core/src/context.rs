//! Renders the context sent to a model from a session's append-only log.
//!
//! The log is never edited; each request gets a fresh view that fits the window. The system
//! prompt and the first user message are always kept. Older tool results shrink to one-line
//! stubs, then whole exchanges are dropped oldest-first. An assistant message and the tool
//! results answering it are kept or dropped together so the provider never sees an orphan.
//! The newest skill read with `read_skill` is the exception: it stays whole however many tool
//! calls follow, because a playbook is no use as a stub.

use std::collections::HashSet;

use crate::model::Message;
use crate::skills::READ_SKILL;

/// Tool results newer than this many are sent in full.
const FULL_TOOL_RESULTS: usize = 3;
const STUB_PREVIEW_CHARS: usize = 120;
/// Per-message overhead of chat templates (role markers, separators).
const MESSAGE_OVERHEAD_TOKENS: u32 = 4;

#[derive(Debug, Clone, Copy)]
pub struct Budget {
    /// The model's context window in tokens.
    pub window: u32,
    /// Tokens reserved for the reply.
    pub output: u32,
}

impl Budget {
    fn input(self) -> u32 {
        self.window.saturating_sub(self.output)
    }
}

/// Conservative token estimate (about 3.6 characters per token for English and code).
#[must_use]
pub fn estimate_tokens(message: &Message) -> u32 {
    let chars = message.text().chars().count()
        + match message {
            Message::Assistant { tool_calls, .. } => tool_calls
                .iter()
                .map(|call| call.name.len() + call.arguments.len())
                .sum(),
            _ => 0,
        };
    estimate_chars(chars).saturating_add(MESSAGE_OVERHEAD_TOKENS)
}

/// The same estimate for text alone: 5 tokens per 18 characters.
#[must_use]
pub fn estimate_chars(chars: usize) -> u32 {
    u32::try_from(chars)
        .unwrap_or(u32::MAX)
        .div_ceil(18)
        .saturating_mul(5)
}

#[must_use]
pub fn render(system: &str, log: &[Message], budget: Budget) -> Vec<Message> {
    let system = Message::System {
        content: system.to_owned(),
    };
    let log = stub_old_tool_results(&close_interrupted_calls(log));
    let units = exchanges(&log);

    let Some((first, rest)) = units.split_first() else {
        return vec![system];
    };
    let pinned_first = matches!(first.first(), Some(Message::User { .. }));
    let (pinned, candidates) = if pinned_first {
        (*first, rest)
    } else {
        (&[][..], &units[..])
    };

    let mut remaining = budget
        .input()
        .saturating_sub(estimate_tokens(&system))
        .saturating_sub(cost(pinned));
    let mut kept = 0;
    for unit in candidates.iter().rev() {
        let unit_cost = cost(unit);
        // The newest exchange is always sent, even alone over budget: dropping it would hide
        // the message being answered.
        if unit_cost > remaining && kept > 0 {
            break;
        }
        remaining = remaining.saturating_sub(unit_cost);
        kept += 1;
    }

    let recent = candidates[candidates.len() - kept..]
        .iter()
        .flat_map(|unit| unit.iter());
    std::iter::once(system)
        .chain(pinned.iter().cloned())
        .chain(recent.cloned())
        .collect()
}

/// Like [`render`], with `note` (context that changes every run, such as a state brief with
/// the time) sent last. The model server reuses its cache for the longest unchanged prefix,
/// so a note at the front would make it re-read the whole conversation on every turn.
#[must_use]
pub fn render_with_note(system: &str, log: &[Message], note: &str, budget: Budget) -> Vec<Message> {
    if note.is_empty() {
        return render(system, log, budget);
    }
    let note = Message::System {
        content: note.to_owned(),
    };
    let budget = Budget {
        window: budget.window.saturating_sub(estimate_tokens(&note)),
        ..budget
    };
    let mut messages = render(system, log, budget);
    messages.push(note);
    messages
}

fn cost(messages: &[Message]) -> u32 {
    messages.iter().map(estimate_tokens).sum()
}

/// What a tool call says when its run stopped (a crash, a restart) before it answered.
const INTERRUPTED: &str = "Not done: this call was interrupted before it returned. Nothing it would have \
                           produced exists; run it again if it is still wanted.";

/// Gives every tool call without a result a stand-in one. Without it the model reads its own
/// promise ("I'll draft it") as done, and some providers reject a call with no answer.
fn close_interrupted_calls(log: &[Message]) -> Vec<Message> {
    let mut out = Vec::with_capacity(log.len());
    let mut index = 0;
    while index < log.len() {
        let message = &log[index];
        out.push(message.clone());
        index += 1;
        let Message::Assistant { tool_calls, .. } = message else {
            continue;
        };
        let mut answered = Vec::new();
        while let Some(Message::Tool { tool_call_id, .. }) = log.get(index) {
            answered.push(tool_call_id.as_str());
            out.push(log[index].clone());
            index += 1;
        }
        out.extend(
            tool_calls
                .iter()
                .filter(|call| !answered.contains(&call.id.as_str()))
                .map(|call| Message::Tool {
                    tool_call_id: call.id.clone(),
                    content: INTERRUPTED.to_owned(),
                    sources: Vec::new(),
                }),
        );
    }
    out
}

fn stub_old_tool_results(log: &[Message]) -> Vec<Message> {
    let skill_calls: HashSet<&str> = log
        .iter()
        .filter_map(|message| match message {
            Message::Assistant { tool_calls, .. } => Some(tool_calls),
            _ => None,
        })
        .flatten()
        .filter(|call| call.name == READ_SKILL)
        .map(|call| call.id.as_str())
        .collect();
    let is_skill = |message: &Message| matches!(message, Message::Tool { tool_call_id, .. } if skill_calls.contains(tool_call_id.as_str()));
    let newest_skill = log.iter().rposition(is_skill);
    let ordinary = log
        .iter()
        .filter(|message| matches!(message, Message::Tool { .. }) && !is_skill(message))
        .count();
    let mut to_stub = ordinary.saturating_sub(FULL_TOOL_RESULTS);
    log.iter()
        .enumerate()
        .map(|(index, message)| match message {
            Message::Tool {
                tool_call_id,
                content,
                sources,
            } => {
                let skill = is_skill(message);
                if skill && Some(index) == newest_skill {
                    return message.clone();
                }
                if !skill {
                    if to_stub == 0 {
                        return message.clone();
                    }
                    to_stub -= 1;
                }
                Message::Tool {
                    tool_call_id: tool_call_id.clone(),
                    content: stub(content, skill),
                    sources: sources.clone(),
                }
            }
            other => other.clone(),
        })
        .collect()
}

fn stub(content: &str, skill: bool) -> String {
    let first_line = content.lines().next().unwrap_or_default();
    let preview: String = first_line.chars().take(STUB_PREVIEW_CHARS).collect();
    let kind = if skill {
        "older skill"
    } else {
        "older tool result"
    };
    let advice = if skill {
        "; read again with read_skill"
    } else {
        ""
    };
    format!(
        "[{kind}, {} chars, omitted{advice}] {preview}",
        content.chars().count()
    )
}

/// Splits the log into exchanges: each starts at a non-tool message and absorbs the tool
/// results that follow it.
fn exchanges(log: &[Message]) -> Vec<&[Message]> {
    let mut units = Vec::new();
    let mut start = 0;
    for (index, message) in log.iter().enumerate().skip(1) {
        if !matches!(message, Message::Tool { .. }) {
            units.push(&log[start..index]);
            start = index;
        }
    }
    if start < log.len() {
        units.push(&log[start..]);
    }
    units
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::ToolCall;

    fn user(text: &str) -> Message {
        Message::User {
            content: text.into(),
        }
    }

    fn assistant(text: &str) -> Message {
        Message::Assistant {
            content: text.into(),
            tool_calls: Vec::new(),
        }
    }

    fn calling(id: &str) -> Message {
        Message::Assistant {
            content: String::new(),
            tool_calls: vec![ToolCall {
                id: id.into(),
                name: "t".into(),
                arguments: "{}".into(),
            }],
        }
    }

    fn result(id: &str, text: &str) -> Message {
        Message::Tool {
            tool_call_id: id.into(),
            content: text.into(),
            sources: Vec::new(),
        }
    }

    #[test]
    fn a_changing_note_leaves_the_prefix_unchanged() {
        let log = vec![user("task"), assistant("done"), user("next")];
        let budget = Budget {
            window: 4_000,
            output: 400,
        };
        let first = render_with_note("system", &log, "state at 10:00", budget);
        let second = render_with_note("system", &log, "state at 10:01", budget);
        assert_eq!(first[..first.len() - 1], second[..second.len() - 1]);
        assert_eq!(first[..first.len() - 1], render("system", &log, budget)[..]);
        assert_eq!(
            second.last(),
            Some(&Message::System {
                content: "state at 10:01".into()
            })
        );
    }

    #[test]
    fn an_unanswered_call_reads_as_interrupted() {
        let log = vec![user("draft it"), calling("c1"), user("so?")];
        let budget = Budget {
            window: 4_000,
            output: 400,
        };
        let rendered = render("system", &log, budget);
        assert_eq!(rendered[2], calling("c1"));
        assert_eq!(rendered[3], result("c1", INTERRUPTED));
        assert_eq!(rendered[4], user("so?"));
    }

    #[test]
    fn long_chat_stays_within_budget_and_keeps_the_task() {
        let budget = Budget {
            window: 2_000,
            output: 400,
        };
        let mut log = vec![user("original task")];
        for turn in 0..200 {
            log.push(assistant(&format!("reply {turn} {}", "x".repeat(200))));
            log.push(user(&format!("follow-up {turn}")));
        }
        let rendered = render("system", &log, budget);
        assert!(cost(&rendered) <= budget.input());
        assert_eq!(rendered[1], user("original task"));
        assert_eq!(rendered.last(), log.last());
    }

    #[test]
    fn only_the_newest_tool_results_stay_full() {
        let mut log = vec![user("task")];
        for index in 0..5 {
            let id = index.to_string();
            log.push(calling(&id));
            log.push(result(&id, &format!("full output {index}\nsecond line")));
        }
        let rendered = render(
            "s",
            &log,
            Budget {
                window: 100_000,
                output: 1_000,
            },
        );
        let tool_texts: Vec<&str> = rendered
            .iter()
            .filter(|message| matches!(message, Message::Tool { .. }))
            .map(Message::text)
            .collect();
        assert!(
            tool_texts[..2]
                .iter()
                .all(|text| text.starts_with("[older tool result"))
        );
        assert!(
            tool_texts[2..]
                .iter()
                .all(|text| text.starts_with("full output"))
        );
    }

    #[test]
    fn the_newest_skill_stays_whole_after_more_tool_calls() {
        let named = |id: &str, name: &str| Message::Assistant {
            content: String::new(),
            tool_calls: vec![ToolCall {
                id: id.into(),
                name: name.into(),
                arguments: "{}".into(),
            }],
        };
        let mut log = vec![
            user("task"),
            named("s1", READ_SKILL),
            result("s1", "skill one v1\nplaybook one"),
            named("s2", READ_SKILL),
            result("s2", "skill two v1\nplaybook two"),
        ];
        for index in 0..4 {
            let id = format!("t{index}");
            log.push(named(&id, "web_search"));
            log.push(result(&id, "found something"));
        }
        let rendered = render(
            "s",
            &log,
            Budget {
                window: 100_000,
                output: 1_000,
            },
        );
        let text = |id: &str| {
            rendered
                .iter()
                .find_map(|message| match message {
                    Message::Tool {
                        tool_call_id,
                        content,
                        ..
                    } if tool_call_id == id => Some(content.as_str()),
                    _ => None,
                })
                .unwrap()
        };
        assert!(text("s1").starts_with("[older skill, "));
        assert!(text("s1").contains("read again with read_skill"));
        assert_eq!(text("s2"), "skill two v1\nplaybook two");
        assert!(text("t0").starts_with("[older tool result"));
        assert_eq!(text("t1"), "found something");
    }

    #[test]
    fn never_separates_a_tool_call_from_its_result() {
        let mut log = vec![user("task")];
        for index in 0..50 {
            let id = index.to_string();
            log.push(calling(&id));
            log.push(result(&id, &"y".repeat(300)));
        }
        let rendered = render(
            "s",
            &log,
            Budget {
                window: 1_500,
                output: 300,
            },
        );
        assert!(matches!(rendered[2], Message::Assistant { .. }));
        for pair in rendered[2..].chunks(2) {
            assert!(matches!(
                pair,
                [Message::Assistant { .. }, Message::Tool { .. }]
            ));
        }
    }

    #[test]
    fn empty_log_renders_only_the_system_prompt() {
        let rendered = render(
            "s",
            &[],
            Budget {
                window: 100,
                output: 10,
            },
        );
        assert_eq!(
            rendered,
            vec![Message::System {
                content: "s".into()
            }]
        );
    }
}
