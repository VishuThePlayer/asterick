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
    Ok((0..replies.len())
        .map(|index| {
            let claims: Vec<Claim> = checked
                .replies
                .iter()
                .filter(|reply| reply.index == index)
                .flat_map(|reply| reply.claims.iter().cloned())
                .collect();
            first_unsupported(&claims, source)
        })
        .collect())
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
    use super::*;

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
