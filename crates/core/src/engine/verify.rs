//! Evidence for every factual claim, checked in code: the model must quote the source, and the
//! quote must really be in it. Numbers being present is not enough; they must be attached to the
//! right thing.

use std::fmt::Write as _;

use serde::Deserialize;

use super::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};

const VERIFY: &str = include_str!("../../prompts/verify.md");
const VERIFY_REPLIES: &str = include_str!("../../prompts/verify_replies.md");
const VERIFY_TOKENS: u32 = 900;
const VERIFY_REPLIES_TOKENS: u32 = 1_200;
/// Shorter quotes ("the", "$1k") prove nothing about the claim they are attached to.
const MIN_EVIDENCE_CHARS: usize = 12;

#[derive(Debug, Clone, Deserialize)]
struct Claim {
    claim: String,
    #[serde(default)]
    evidence: String,
}

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    claims: Vec<Claim>,
}

/// `Ok(None)` when every claim is backed by a real quote, `Ok(Some(claim))` naming the first
/// claim that is not.
pub async fn unsupported_claim(
    model: &dyn ModelClient,
    source: &str,
    post: &str,
) -> Result<Option<String>, WriteError> {
    let messages = [
        Message::System {
            content: VERIFY.to_owned(),
        },
        Message::User {
            content: format!("SOURCE\n{source}\n\nPOST\n{post}"),
        },
    ];
    let reply: Reply = complete_json(model, &messages, VERIFY_TOKENS).await?;
    Ok(first_unsupported(&reply.claims, source))
}

#[derive(Deserialize)]
struct RepliesChecked {
    #[serde(default)]
    replies: Vec<ReplyClaims>,
}

#[derive(Deserialize)]
struct ReplyClaims {
    #[serde(default)]
    index: usize,
    #[serde(default)]
    claims: Vec<Claim>,
}

/// For each reply, `None` when every claim it makes is backed by a real quote from `source`, or
/// the first claim that is not. Replies are numbered from 0 and checked in one call. A reply the
/// checker did not list made no claim.
pub async fn unsupported_in_replies(
    model: &dyn ModelClient,
    source: &str,
    replies: &[&str],
) -> Result<Vec<Option<String>>, WriteError> {
    let mut prompt = format!("SOURCE\n{source}\n");
    for (index, reply) in replies.iter().enumerate() {
        let _ = write!(prompt, "\nREPLY {index}\n{reply}\n");
    }
    let messages = [
        Message::System {
            content: VERIFY_REPLIES.to_owned(),
        },
        Message::User { content: prompt },
    ];
    let checked: RepliesChecked = complete_json(model, &messages, VERIFY_REPLIES_TOKENS).await?;
    Ok(replies
        .iter()
        .enumerate()
        .map(|(index, reply)| {
            let claims: Vec<Claim> = checked
                .replies
                .iter()
                .filter(|checked| checked.index == index)
                .flat_map(|checked| checked.claims.iter().cloned())
                .filter(|claim| checkable(&claim.claim, reply))
                .collect();
            first_unsupported(&claims, source)
        })
        .collect())
}

/// Words that start a question even when the writer left out the question mark.
const ASKING: [&str; 18] = [
    "how", "why", "what", "who", "when", "where", "which", "would", "could", "should", "does",
    "do", "did", "is", "are", "can", "will", "anyone",
];

/// Words that make a claim checkable against the source: something someone did or said, or
/// what a picture shows. A claim with none of them, no number and no quote is an opinion or a
/// general remark, which the source cannot back or refute.
const EVENT_WORDS: [&str; 28] = [
    "said",
    "says",
    "announced",
    "released",
    "launched",
    "shipped",
    "posted",
    "wrote",
    "tweeted",
    "confirmed",
    "reported",
    "acquired",
    "raised",
    "banned",
    "fired",
    "hired",
    "leaked",
    "sued",
    "called",
    "named",
    "shows",
    "showed",
    "pictured",
    "picture",
    "image",
    "photo",
    "video",
    "screenshot",
];

/// Whether a claim the checker listed is one the source could back: a number, a quote, an event
/// or what a picture shows. Opinions, experiences and questions are not claims, and a question
/// is spotted in code too, as the checking model does not always listen.
fn checkable(claim: &str, reply: &str) -> bool {
    if is_question(claim) || sentence_of(claim, reply).is_some_and(is_question) {
        return false;
    }
    let flat = flatten(claim);
    flat.chars().any(|c| c.is_ascii_digit() || c == '"')
        || words(&flat).any(|word| EVENT_WORDS.contains(&word))
}

fn is_question(sentence: &str) -> bool {
    let flat = flatten(sentence);
    let flat = flat.trim_end_matches(['.', '!', '\u{2026}', ' ']);
    flat.ends_with('?')
        || words(flat)
            .next()
            .is_some_and(|first| ASKING.contains(&first))
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.is_empty())
}

/// The sentence of the reply that shares the most words with the claim.
fn sentence_of<'a>(claim: &str, reply: &'a str) -> Option<&'a str> {
    let claim = flatten(claim);
    let claimed: Vec<&str> = words(&claim).collect();
    reply
        .split_inclusive(['.', '!', '?', '\n'])
        .map(str::trim)
        .filter(|sentence| !sentence.is_empty())
        .max_by_key(|sentence| {
            let flat = flatten(sentence);
            words(&flat).filter(|word| claimed.contains(word)).count()
        })
}

fn first_unsupported(claims: &[Claim], source: &str) -> Option<String> {
    let source = flatten(source);
    claims
        .iter()
        .find(|claim| {
            let evidence = flatten(&claim.evidence);
            evidence.chars().count() < MIN_EVIDENCE_CHARS || !source.contains(&evidence)
        })
        .map(|claim| claim.claim.clone())
}

/// Lowercase, single-spaced, straight quotes: quotes and HTML text differ in these.
fn flatten(text: &str) -> String {
    text.to_lowercase()
        .replace(['\u{2019}', '\u{2018}'], "'")
        .replace(['\u{201c}', '\u{201d}'], "\"")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use futures_util::stream;

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};

    /// A checker that lists every reply's whole text as a claim with no evidence, as a weak model
    /// did on a live post.
    struct Suspicious;

    #[async_trait]
    impl ModelClient for Suspicious {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let input = request.messages[1].text();
            let replies: Vec<serde_json::Value> = input
                .split("\nREPLY ")
                .skip(1)
                .filter_map(|block| {
                    let (index, text) = block.split_once('\n')?;
                    Some(serde_json::json!({
                        "index": index.trim().parse::<usize>().ok()?,
                        "claims": [{"claim": text.trim(), "evidence": ""}],
                    }))
                })
                .collect();
            let reply = serde_json::json!({ "replies": replies }).to_string();
            Ok(Box::pin(stream::iter([
                Ok(ChatEvent::TextDelta(reply)),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ])))
        }
    }

    #[tokio::test]
    async fn opinions_and_a_question_survive_a_suspicious_checker_and_a_made_up_number_does_not() {
        let source = "POST by @ramxcodes\nall i want now is\ni pick the harness\ni pick the model\n\
                      now i also pick whose subscription pays for it\nno account ban ofc";
        let replies = [
            "switching between local LLMs and paid APIs just to dodge limits gets exhausting",
            "how would billing even work if you split the harness and the sub across providers",
            "api keys already let you route through any model\u{2026}",
            "anthropic banned 40% of those accounts last month",
        ];
        let verdicts = unsupported_in_replies(&Suspicious, source, &replies)
            .await
            .unwrap();
        assert_eq!(verdicts[..3], [None, None, None]);
        assert!(verdicts[3].is_some());
    }

    const SOURCE: &str =
        "GitHub took a $60 processing fee on a $1,000 donation.  The maintainer\nreceived $940.";

    fn claim(claim: &str, evidence: &str) -> Claim {
        Claim {
            claim: claim.into(),
            evidence: evidence.into(),
        }
    }

    #[test]
    fn claims_need_real_quotes_from_the_source() {
        let backed = [claim(
            "github kept $60",
            "took a $60 processing fee on a $1,000 donation",
        )];
        assert_eq!(first_unsupported(&backed, SOURCE), None);

        let invented = [claim("github kept the whole $1k", "")];
        assert_eq!(
            first_unsupported(&invented, SOURCE).as_deref(),
            Some("github kept the whole $1k")
        );

        let fake_quote = [claim(
            "github kept $1k",
            "GitHub kept the entire $1,000 donation",
        )];
        assert!(first_unsupported(&fake_quote, SOURCE).is_some());

        let line_break = [claim("dev got $940", "The maintainer received $940.")];
        assert_eq!(first_unsupported(&line_break, SOURCE), None);
    }

    #[test]
    fn opinions_and_questions_are_not_claims_and_invented_facts_are() {
        // Three options a weak checker turned down on a live post: an opinion, a question with
        // no question mark, and a general remark about the world.
        let opinion =
            "switching between local LLMs and paid APIs just to dodge limits gets exhausting";
        let question =
            "how would billing even work if you split the harness and the sub across providers";
        let remark = "api keys already let you route through any model\u{2026}";
        assert!(!checkable(opinion, opinion));
        assert!(!checkable("billing works across providers", question));
        assert!(!checkable(remark, remark));
        assert!(!checkable("does it work?", "fair. does it work?"));
        // A number, an event or a quote the source does not have is still a claim.
        assert!(checkable(
            "github kept $60",
            "github kept $60. why would they?"
        ));
        assert!(checkable(
            "anthropic banned accounts for this",
            "anthropic banned accounts for this"
        ));
        assert!(checkable(
            "he said \"never again\"",
            "he said \"never again\" last week"
        ));
    }

    #[test]
    fn a_reply_with_no_listed_claims_passes_and_one_with_a_made_up_claim_does_not() {
        let source = "POST by @a\n👀👀\nIMAGE in the post, described: two cartoon eyes";
        let invented = [claim("the eyes combo is called the stare of death", "")];
        assert!(first_unsupported(&invented, source).is_some());
        let seen = [claim(
            "the picture shows cartoon eyes",
            "described: two cartoon eyes",
        )];
        assert_eq!(first_unsupported(&seen, source), None);
        assert_eq!(first_unsupported(&[], source), None);
    }
}
