//! Evidence for every factual claim, checked in code: the model must quote the source, and the
//! quote must really be in it. Numbers being present is not enough; they must be attached to the
//! right thing.

use serde::Deserialize;

use super::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};

const VERIFY: &str = include_str!("../../prompts/verify.md");
const VERIFY_TOKENS: u32 = 900;
/// Shorter quotes ("the", "$1k") prove nothing about the claim they are attached to.
const MIN_EVIDENCE_CHARS: usize = 12;

#[derive(Debug, Deserialize)]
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
}
