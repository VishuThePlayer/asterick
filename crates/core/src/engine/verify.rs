//! Evidence for every factual claim, checked in code: the model must quote the source, and the
//! quote must really be in it. Numbers being present is not enough; they must be attached to the
//! right thing.

use std::fmt::Write as _;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::write::{WriteError, complete_json, complete_json_shaped};
use crate::model::{Message, ModelClient};

const VERIFY: &str = include_str!("../../prompts/verify.md");
const VERIFY_REPLIES: &str = include_str!("../../prompts/verify_replies.md");
const VOICE_PASS: &str = include_str!("../../prompts/voice_pass.md");
const VOICE_PASS_TOKENS: u32 = 300;
const WORTH: &str = include_str!("../../prompts/worth.md");
const WORTH_TOKENS: u32 = 200;
const VERIFY_TOKENS: u32 = 900;
const VERIFY_REPLIES_TOKENS: u32 = 1_200;
/// Shorter quotes ("the", "$1k") prove nothing about the claim they are attached to.
const MIN_EVIDENCE_CHARS: usize = 12;

#[derive(Debug, Clone, Deserialize)]
struct Claim {
    #[serde(rename = "claim")]
    text: String,
    #[serde(default)]
    evidence: String,
    /// `number`, `event`, `quote` or `picture`; empty when the judge gave none.
    #[serde(default, rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    claims: Vec<Claim>,
}

/// The claim check's reply (`verify.md`), for a step that takes a schema.
static CLAIMS_SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    json!({
        "type": "object",
        "required": ["claims"],
        "properties": {
            "claims": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["claim", "evidence"],
                    "properties": {
                        "claim": { "type": "string", "description": "The claim as the post makes it." },
                        "evidence": { "type": "string", "description": "Exact words copied from the source, or empty." }
                    }
                }
            }
        }
    })
});

/// The claim check's prompt, with the owner's rule on play and facts.
fn verify_prompt() -> String {
    VERIFY.replace("{{LARP_RULE}}", super::write::LARP_RULE.trim_end())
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
            content: verify_prompt(),
        },
        Message::User {
            content: format!("SOURCE\n{source}\n\nPOST\n{post}"),
        },
    ];
    let reply: Reply =
        complete_json_shaped(model, &messages, VERIFY_TOKENS, Some(&CLAIMS_SCHEMA)).await?;
    Ok(first_unsupported(&reply.claims, source))
}

#[derive(Deserialize)]
struct RepliesJudged {
    post_sensitive: Option<bool>,
    #[serde(default)]
    replies: Vec<ReplyJudged>,
}

#[derive(Deserialize)]
struct ReplyJudged {
    #[serde(default)]
    index: usize,
    #[serde(default)]
    claims: Vec<Claim>,
    fits: Option<bool>,
    noise: Option<bool>,
    /// Whether the reply shows it understood what the post means, not just its words.
    understood: Option<bool>,
    /// Whether a reader of the post would find the reply sensible and relevant.
    sensible: Option<bool>,
    /// False when the reply has a misspelt word, name or handle.
    spelling: Option<bool>,
    /// A place, event, object or experience the reply brings in that SOURCE never mentions.
    #[serde(default)]
    invents: Option<String>,
    #[serde(default)]
    why: String,
}

/// What the judge made of one reply option.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Verdict {
    /// The first checkable claim the source does not back.
    pub unsupported: Option<String>,
    /// It answers what this post says, not the post it quotes. `None`: the judge did not say.
    pub fits: Option<bool>,
    /// Readers would call it spam, self-promotion or an empty compliment.
    pub noise: Option<bool>,
    /// It shows it understood what the post means, not just its words. `None`: not judged.
    #[serde(default)]
    pub understood: Option<bool>,
    /// A reader of the post would find the reply sensible and relevant, not a random reaction.
    #[serde(default)]
    pub sensible: Option<bool>,
    /// `Some(false)`: the judge found a misspelt word, name or handle. `None`: not judged.
    #[serde(default)]
    pub spelling: Option<bool>,
    /// The judge's reason, when it gave one.
    pub why: String,
}

/// What the judge made of the post and of every option.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Judged {
    /// The post is about grief, a disaster, politics, religion, a legal fight, a giveaway or an
    /// ad. `None`: the judge did not say.
    pub post_sensitive: Option<bool>,
    /// One per option, in their order.
    pub replies: Vec<Verdict>,
}

/// The kinds of claim a source can back: a figure, something a named person or company did,
/// what someone said, what a picture shows. Anything else is opinion and is not checked.
const CHECKED: [&str; 4] = ["number", "event", "quote", "picture"];

/// The fact check and the second reader in one call, by a model that did not write the options:
/// the typed claims of each option against the source, whether it fits this post, whether it is
/// noise, and whether the post itself is one to stay away from. Options are numbered from 0. A
/// claim counts only when it is typed, is not a question, and has no exact quote in the source.
pub async fn judge_replies(
    model: &dyn ModelClient,
    source: &str,
    replies: &[&str],
    his: &[String],
) -> Result<Judged, WriteError> {
    let mut prompt = format!("SOURCE\n{source}\n");
    if !his.is_empty() {
        prompt.push_str("\nHIS OWN REPLIES (judge \"fits\" against these too)\n");
        for line in his {
            let _ = writeln!(prompt, "- {}", line.replace('\n', " / "));
        }
    }
    for (index, reply) in replies.iter().enumerate() {
        let _ = write!(prompt, "\nREPLY {index}\n{reply}\n");
    }
    let messages = [
        Message::System {
            content: VERIFY_REPLIES.to_owned(),
        },
        Message::User { content: prompt },
    ];
    let judged: RepliesJudged = complete_json(model, &messages, VERIFY_REPLIES_TOKENS).await?;
    let replies = replies
        .iter()
        .enumerate()
        .map(|(index, reply)| {
            let found = judged.replies.iter().find(|judged| judged.index == index);
            let claims: Vec<Claim> = found
                .iter()
                .flat_map(|judged| judged.claims.iter().cloned())
                .filter(|claim| {
                    CHECKED.contains(&claim.kind.trim().to_lowercase().as_str())
                        && !asked(&claim.text, reply)
                })
                .collect();
            let invented = found
                .and_then(|judged| judged.invents.as_deref())
                .map(str::trim)
                .filter(|thing| !thing.is_empty() && !thing.eq_ignore_ascii_case("null"));
            Verdict {
                // Something the post never mentions counts as unsupported, even in a reaction.
                unsupported: first_unsupported(&claims, source)
                    .or_else(|| invented.map(|thing| format!("brings in {thing}"))),
                fits: found.and_then(|judged| judged.fits),
                noise: found.and_then(|judged| judged.noise),
                understood: found.and_then(|judged| judged.understood),
                sensible: found.and_then(|judged| judged.sensible),
                spelling: found.and_then(|judged| judged.spelling),
                why: found.map(|judged| judged.why.clone()).unwrap_or_default(),
            }
        })
        .collect();
    Ok(Judged {
        post_sensitive: judged.post_sensitive,
        replies,
    })
}

#[derive(Deserialize)]
struct Voiced {
    #[serde(default)]
    text: String,
}

/// The voice pass's reply (`voice_pass.md`).
static VOICED_SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    json!({
        "type": "object",
        "required": ["text"],
        "properties": { "text": { "type": "string", "description": "The rewritten reply." } }
    })
});

/// One rewrite of `reply` to sound like him, against his own lines: same meaning and facts, his
/// words and rhythm. Returns the reply as the model gave it back; the caller checks it again.
pub async fn in_his_voice(
    model: &dyn ModelClient,
    post: &str,
    reply: &str,
    his: &[String],
) -> Result<String, WriteError> {
    let mut prompt = String::from("HIS OWN REPLIES\n");
    for line in his {
        let _ = writeln!(prompt, "- {}", line.replace('\n', " / "));
    }
    let _ = write!(prompt, "\nPOST\n{post}\n\nREPLY\n{reply}\n");
    let messages = [
        Message::System {
            content: VOICE_PASS.to_owned(),
        },
        Message::User { content: prompt },
    ];
    let voiced: Voiced =
        complete_json_shaped(model, &messages, VOICE_PASS_TOKENS, Some(&VOICED_SCHEMA)).await?;
    Ok(voiced.text.trim().to_owned())
}

/// Whether a post is worth a reply at all.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Worth {
    pub reply: bool,
    /// Why not (or the angle, when it is worth it).
    pub reason: String,
}

#[derive(Deserialize)]
struct WorthAnswer {
    #[serde(default)]
    decision: String,
    #[serde(default)]
    angle: String,
    #[serde(default)]
    reason: String,
}

/// The worth step's reply (`worth.md`).
static WORTH_SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    json!({
        "type": "object",
        "required": ["decision", "angle", "reason"],
        "properties": {
            "decision": { "type": "string", "enum": ["reply", "skip"] },
            "angle": { "type": "string", "description": "The angle in a few words, or empty." },
            "reason": { "type": "string", "description": "One short sentence." }
        }
    })
});

/// The cheap decision before anything is written: reply or skip, by a model that did not write
/// anything. Skip is the default: only an explicit "reply" with an angle counts as one.
pub async fn worth_replying(
    model: &dyn ModelClient,
    post: &str,
    quoted: Option<&str>,
) -> Result<Worth, WriteError> {
    let mut prompt = format!("POST\n{post}\n");
    if let Some(quoted) = quoted {
        let _ = write!(prompt, "\nIT QUOTES\n{quoted}\n");
    }
    let messages = [
        Message::System {
            content: WORTH.to_owned(),
        },
        Message::User { content: prompt },
    ];
    let answer: WorthAnswer =
        complete_json_shaped(model, &messages, WORTH_TOKENS, Some(&WORTH_SCHEMA)).await?;
    let reply =
        answer.decision.trim().eq_ignore_ascii_case("reply") && !answer.angle.trim().is_empty();
    let reason = if reply {
        answer.angle
    } else if answer.reason.trim().is_empty() {
        "no clear angle to reply from".to_owned()
    } else {
        answer.reason
    };
    Ok(Worth { reply, reason })
}

/// Words that start a question even when the writer left out the question mark.
const ASKING: [&str; 18] = [
    "how", "why", "what", "who", "when", "where", "which", "would", "could", "should", "does",
    "do", "did", "is", "are", "can", "will", "anyone",
];

/// A question claims nothing: the claim is one, or the sentence of the reply it comes from is.
/// The judge is told so, and does not always listen.
fn asked(claim: &str, reply: &str) -> bool {
    is_question(claim) || sentence_of(claim, reply).is_some_and(is_question)
}

/// A sentence that ends in a question mark or begins with a question word.
#[must_use]
pub fn is_question(sentence: &str) -> bool {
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

/// The first figure in `reply` that `source` does not have, whatever the judge said: "15", "29%"
/// and "200 k" must appear in the source as numbers.
#[must_use]
pub fn number_not_in_source(reply: &str, source: &str) -> Option<String> {
    let known = numbers(source);
    numbers(reply)
        .into_iter()
        .find(|number| !known.contains(number))
}

/// The numbers in a text, as their digits: "1,000" and "1000" are one number, "6.3" is "6.3".
fn numbers(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut current = String::new();
    let mut chars = text.chars().peekable();
    let mut previous = ' ';
    let mut in_name = false;
    while let Some(c) = chars.next() {
        let inside = !current.is_empty()
            && matches!(c, ',' | '.')
            && chars.peek().is_some_and(char::is_ascii_digit);
        // Digits after a letter are part of a name ("arm64", "gpt4"), not a figure.
        if c.is_ascii_digit() && current.is_empty() && previous.is_alphabetic() {
            in_name = true;
        }
        if !c.is_ascii_digit() && !inside {
            in_name = false;
        }
        previous = c;
        if in_name {
            continue;
        }
        if c.is_ascii_digit() {
            current.push(c);
        } else if inside {
            if c == '.' {
                current.push('.');
            }
        } else if !current.is_empty() {
            found.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        found.push(current);
    }
    found
}

fn first_unsupported(claims: &[Claim], source: &str) -> Option<String> {
    let source = flatten(source);
    claims
        .iter()
        .find(|claim| !quoted(&flatten(&claim.evidence), &source))
        .map(|claim| claim.text.clone())
}

/// Whether `evidence` is really in `source`. A claim that joins two facts ("got 8 commits, my
/// local endpoint") may quote both places joined by "...": each part must be there, word for word.
fn quoted(evidence: &str, source: &str) -> bool {
    let parts: Vec<&str> = evidence
        .split(['\u{2026}'])
        .flat_map(|part| part.split("..."))
        .map(|part| part.trim_matches(|c: char| c.is_whitespace() || matches!(c, '"' | '.' | ',')))
        .filter(|part| !part.is_empty())
        .collect();
    let long = parts.iter().map(|part| part.chars().count()).sum::<usize>() >= MIN_EVIDENCE_CHARS;
    long && parts.iter().all(|part| {
        // A one-word scrap between the dots proves nothing on its own.
        part.chars().count() >= 4 && source.contains(part)
    })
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
    #[test]
    fn the_fixed_shapes_keep_to_the_gemini_subset() {
        for schema in [&*super::CLAIMS_SCHEMA, &*super::VOICED_SCHEMA, &*super::WORTH_SCHEMA] {
            assert!(super::super::write::gemini_subset(schema), "{schema}");
        }
        assert!(!super::super::write::gemini_subset(&serde_json::json!({ "type": "object", "nullable": true })));
    }

    #[test]
    fn the_claim_check_reads_the_larp_rule() {
        let prompt = super::verify_prompt();
        assert!(prompt.contains("A pose is not a claim."));
        assert!(!prompt.contains("{{"));
    }

    use async_trait::async_trait;
    use futures_util::stream;

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};

    /// A judge that lists every reply's whole text as a claim with no evidence, as a weak model
    /// did on a live post, under the claim type it is given ("" for none). It calls the post
    /// sensitive when `sensitive` is in it.
    struct Suspicious {
        kind: &'static str,
    }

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
                        "claims": [{"type": self.kind, "claim": text.trim(), "evidence": ""}],
                        "fits": true, "noise": false,
                    }))
                })
                .collect();
            let sensitive = input.contains("JD Vance");
            let reply =
                serde_json::json!({ "post_sensitive": sensitive, "replies": replies }).to_string();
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
    async fn untyped_claims_pass_and_a_typed_one_without_evidence_does_not() {
        let source = "POST by @ramxcodes\nall i want now is\ni pick the harness\ni pick the model\n\
                      now i also pick whose subscription pays for it\nno account ban ofc";
        // Options a weak checker turned down on the live post: opinions, questions with and
        // without a question mark, a general remark, a reaction.
        let replies = [
            "switching between local LLMs and paid APIs just to dodge limits gets exhausting",
            "how would billing even work if you split the harness and the sub across providers",
            "api keys already let you route through any model\u{2026}",
            "Picking the harness is the easy part",
            "who pays when the harness and the sub disagree?",
            "That is the dream setup honestly",
            "Billing across three vendors sounds painful",
            "would love this for side projects",
            "The ban part is doing a lot of work here",
        ];
        let judged = judge_replies(&Suspicious { kind: "" }, source, &replies, &[])
            .await
            .unwrap();
        assert!(
            judged
                .replies
                .iter()
                .all(|verdict| verdict.unsupported.is_none())
        );
        assert_eq!(judged.post_sensitive, Some(false));
        let typed = judge_replies(
            &Suspicious { kind: "number" },
            source,
            &["anthropic banned 40% of those accounts last month"],
            &[],
        )
        .await
        .unwrap();
        assert!(typed.replies[0].unsupported.is_some());
    }

    #[tokio::test]
    async fn a_question_is_never_a_claim_even_when_typed() {
        let reply = "will the 2027 slip give rivals like anthropic a chance\u{2026}";
        let judged = judge_replies(
            &Suspicious { kind: "event" },
            "POST by @a\nGPT 6 slips to 2027",
            &[reply],
            &[],
        )
        .await
        .unwrap();
        assert_eq!(judged.replies[0].unsupported, None);
        assert!(is_question(reply));
    }

    #[tokio::test]
    async fn the_judge_says_whether_the_post_is_sensitive() {
        let calm = judge_replies(
            &Suspicious { kind: "" },
            "POST by @a\nfor God's sake ship the fix",
            &["Ship it already"],
            &[],
        )
        .await
        .unwrap();
        assert_eq!(calm.post_sensitive, Some(false));
        let politics = judge_replies(
            &Suspicious { kind: "" },
            "POST by @a\nJD Vance says UK's NHS is failing",
            &["Wild take"],
            &[],
        )
        .await
        .unwrap();
        assert_eq!(politics.post_sensitive, Some(true));
    }

    #[test]
    fn every_figure_must_be_in_the_source() {
        let source = "POST by @a\nGen Z trust in AI rose this year";
        assert_eq!(
            number_not_in_source(
                "Gen Z is 15 points higher than millennials, who sit around 29%",
                source
            )
            .as_deref(),
            Some("15")
        );
        let source = "POST by @b\nThe principal is due Dec 2: $200,000 or 200 k in total";
        assert_eq!(
            number_not_in_source("principal due dec 2, 200 k total", source),
            None
        );
        assert_eq!(number_not_in_source("Wadu heck", source), None);
        assert_eq!(
            number_not_in_source("does it build on arm64?", source),
            None
        );
    }

    const SOURCE: &str =
        "GitHub took a $60 processing fee on a $1,000 donation.  The maintainer\nreceived $940.";

    fn claim(claim: &str, evidence: &str) -> Claim {
        Claim {
            text: claim.into(),
            evidence: evidence.into(),
            kind: "number".into(),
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
    fn a_claim_quoting_two_places_of_the_facts_is_backed() {
        // The gate's clean plant, whose numbers were the facts exactly, failed claims_verified.
        let facts = "Relay is his project: a local endpoint that lets his projects use Claude and Gemini.\n\
                     That day in Relay: 8 commits, 2882 lines added and 563 removed.";
        let both = [claim(
            "Relay (my local endpoint that lets my projects use Claude) got 8 commits in a day, 2882 lines added and 563 removed",
            "a local endpoint that lets his projects use Claude ... That day in Relay: 8 commits, 2882 lines added and 563 removed.",
        )];
        assert_eq!(first_unsupported(&both, facts), None);
        let ellipsis = [claim(
            "8 commits",
            "\"8 commits, 2882 lines added\u{2026}563 removed\"",
        )];
        assert_eq!(first_unsupported(&ellipsis, facts), None);
        // Every part must be there, and dots alone are no quote.
        let half_made_up = [claim(
            "9 commits",
            "a local endpoint that lets his projects use Claude ... 9 commits",
        )];
        assert!(first_unsupported(&half_made_up, facts).is_some());
        assert!(first_unsupported(&[claim("x", "... ...")], facts).is_some());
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
