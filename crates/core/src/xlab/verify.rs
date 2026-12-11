//! Deciding whether a stored post is the one a draft became. Pure functions: the store supplies
//! the candidates and applies the verdict.
//!
//! Posts go through X's composer, so the text that arrives is the draft after the user's edits,
//! X's link shortening and, rarely, truncation. Comparing words, not characters, absorbs all of
//! that without a threshold that depends on punctuation.

use serde::Serialize;

use super::publish::PublishMode;

/// How much of the two texts is the same.
const SAME: f64 = 0.80;
/// A draft that was added to in the composer: nearly all of it is in the post.
const KEPT: f64 = 0.90;
const KEPT_MIN_DRAFT_TOKENS: usize = 5;
/// A post X cut short, or the user trimmed: nearly all of it comes from the draft.
const SHOWN: f64 = 0.90;
const SHOWN_MIN_POST_TOKENS: usize = 8;
/// Reply or quote to the right post, heavily edited.
const STRUCTURED: f64 = 0.50;
/// The best candidate must lead the second by this much to be trusted.
const LEAD: f64 = 0.15;
/// Shorter drafts say too little for a likeness score to mean anything.
const SHORT_DRAFT_TOKENS: usize = 4;

/// X status ids are snowflakes: the top bits are milliseconds since this epoch.
const X_EPOCH_MS: i64 = 1_288_834_974_657;

/// When a status was posted, from its id alone.
#[must_use]
pub fn posted_at(status_id: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    let id: i64 = status_id.parse().ok()?;
    chrono::DateTime::from_timestamp_millis((id >> 22) + X_EPOCH_MS)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Scores {
    /// Overall likeness of the two texts.
    pub sim: f64,
    /// How much of the draft is in the post.
    pub kept: f64,
    /// How much of the post comes from the draft.
    pub shown: f64,
}

/// What the draft asked of X, beyond its text.
#[derive(Debug, Clone, Copy)]
pub struct Structure<'a> {
    pub mode: PublishMode,
    pub target_id: Option<&'a str>,
}

#[derive(Debug, Clone)]
pub struct Candidate {
    pub id: String,
    pub text: String,
    pub quoted_id: Option<String>,
    pub reply_to_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Confirmed,
    /// Alike but not enough to act on: the user is asked.
    Possible,
    NoMatch,
}

#[derive(Debug, Clone, Serialize)]
pub struct Verdict {
    pub outcome: Outcome,
    /// The best candidate, when there is one worth naming.
    pub post_id: Option<String>,
    pub scores: Scores,
}

const NONE: Scores = Scores {
    sim: 0.0,
    kept: 0.0,
    shown: 0.0,
};

/// Lowercase words of a post, without links, ellipses, whitespace, emoji or punctuation.
#[must_use]
pub fn tokens(text: &str) -> Vec<String> {
    let text: String = text
        .chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' => '\'',
            '\u{201c}' | '\u{201d}' => '"',
            c => c,
        })
        .collect::<String>()
        .to_lowercase();
    text.split_whitespace()
        .filter(|word| !is_link(word))
        .flat_map(|word| {
            word.split(|c: char| !(c.is_alphanumeric() || "$%#@'".contains(c)))
                .filter(|token| !token.is_empty())
        })
        .map(str::to_owned)
        .collect()
}

/// `https://…`, `t.co/…` or a bare `host.tld/path`, which X shows without a scheme and often cuts
/// with an ellipsis.
fn is_link(word: &str) -> bool {
    if word.starts_with("http://") || word.starts_with("https://") {
        return true;
    }
    let Some((host, _)) = word.split_once('/') else {
        return false;
    };
    let Some((_, tld)) = host.rsplit_once('.') else {
        return false;
    };
    tld.len() >= 2
        && tld.chars().all(|c| c.is_ascii_alphabetic())
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

fn common_subsequence(a: &[String], b: &[String]) -> usize {
    let mut row = vec![0; b.len() + 1];
    for left in a {
        let mut diagonal = 0;
        for (j, right) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = if left == right {
                diagonal + 1
            } else {
                above.max(row[j])
            };
            diagonal = above;
        }
    }
    row[b.len()]
}

#[allow(
    clippy::cast_precision_loss,
    reason = "token counts are tiny next to f64's 52 bits"
)]
fn scores(draft: &[String], post: &[String]) -> Scores {
    if draft.is_empty() || post.is_empty() {
        return NONE;
    }
    let common = common_subsequence(draft, post) as f64;
    let (draft_len, post_len) = (draft.len() as f64, post.len() as f64);
    Scores {
        sim: 2.0 * common / (draft_len + post_len),
        kept: common / draft_len,
        shown: common / post_len,
    }
}

fn structured(structure: Structure<'_>, candidate: &Candidate) -> bool {
    let Some(target) = structure.target_id else {
        return false;
    };
    match structure.mode {
        PublishMode::Post => false,
        PublishMode::Quote => candidate.quoted_id.as_deref() == Some(target),
        PublishMode::Reply => candidate.reply_to_id.as_deref() == Some(target),
    }
}

/// A reply to the very post the draft answered. Short replies repeat across threads, so a reply
/// elsewhere is never a match; one here is at least worth asking about.
fn on_target(structure: Structure<'_>, candidate: &Candidate) -> bool {
    structure.mode == PublishMode::Reply && structured(structure, candidate)
}

fn decide(
    draft: &[String],
    post: &[String],
    scores: Scores,
    structure: bool,
    ask_anyway: bool,
) -> Outcome {
    if draft.len() < SHORT_DRAFT_TOKENS {
        return if draft == post || (structure && scores.sim >= STRUCTURED) {
            Outcome::Confirmed
        } else if ask_anyway {
            Outcome::Possible
        } else {
            Outcome::NoMatch
        };
    }
    let confirmed = scores.sim >= SAME
        || (scores.kept >= KEPT && draft.len() >= KEPT_MIN_DRAFT_TOKENS)
        || (scores.shown >= SHOWN && post.len() >= SHOWN_MIN_POST_TOKENS)
        || (structure && scores.sim >= STRUCTURED);
    if confirmed {
        Outcome::Confirmed
    } else if scores.sim >= STRUCTURED || ask_anyway {
        Outcome::Possible
    } else {
        Outcome::NoMatch
    }
}

/// A reply to some other post than the one being answered.
fn answers_another(structure: Structure<'_>, candidate: &Candidate) -> bool {
    structure.mode == PublishMode::Reply
        && structure.target_id.is_some()
        && candidate
            .reply_to_id
            .as_deref()
            .is_some_and(|parent| Some(parent) != structure.target_id)
}

/// The best candidate for `draft_text`, and whether to trust it.
#[must_use]
pub fn judge(draft_text: &str, structure: Structure<'_>, candidates: &[Candidate]) -> Verdict {
    let draft = tokens(draft_text);
    let mut ranked: Vec<_> = candidates
        .iter()
        .filter(|candidate| !answers_another(structure, candidate))
        .map(|candidate| {
            let post = tokens(&candidate.text);
            let scores = scores(&draft, &post);
            let outcome = decide(
                &draft,
                &post,
                scores,
                structured(structure, candidate),
                on_target(structure, candidate),
            );
            (candidate, scores, outcome)
        })
        .collect();
    ranked.sort_by(|a, b| b.1.sim.total_cmp(&a.1.sim));
    let Some(&(best, scores, mut outcome)) = ranked.first() else {
        return Verdict {
            outcome: Outcome::NoMatch,
            post_id: None,
            scores: NONE,
        };
    };
    let runner_up = ranked.get(1).map_or(0.0, |(_, scores, _)| scores.sim);
    if outcome == Outcome::Confirmed && scores.sim - runner_up < LEAD {
        outcome = Outcome::Possible;
    }
    Verdict {
        outcome,
        post_id: (outcome != Outcome::NoMatch).then(|| best.id.clone()),
        scores,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POST: Structure<'static> = Structure {
        mode: PublishMode::Post,
        target_id: None,
    };

    fn candidate(id: &str, text: &str) -> Candidate {
        Candidate {
            id: id.into(),
            text: text.into(),
            quoted_id: None,
            reply_to_id: None,
        }
    }

    fn verdict(draft: &str, post: &str) -> Verdict {
        judge(draft, POST, &[candidate("1", post)])
    }

    const MATH: &str = "github charged sponsors $1,060 for a $1k donation and paid the dev $60 as the fee. they booked the whole $1k donation as fees\n\nthis is math";

    #[test]
    fn identical_text_is_confirmed() {
        let found = verdict(MATH, MATH);
        assert_eq!(found.outcome, Outcome::Confirmed);
        assert!((found.scores.sim - 1.0).abs() < f64::EPSILON);
        assert_eq!(found.post_id.as_deref(), Some("1"));
    }

    #[test]
    fn an_appended_shortened_link_does_not_count() {
        let draft = "the arstechnica piece on the new exploit is worse than the headline says, it works on every default install";
        let post = format!("{draft}\n\nsource: arstechnica.com/security/2026/…");
        let found = verdict(draft, &post);
        assert_eq!(found.outcome, Outcome::Confirmed);
        assert!(found.scores.sim >= 0.95, "{:?}", found.scores);
    }

    #[test]
    fn line_breaks_and_curly_quotes_do_not_count() {
        let found = verdict(
            "it's not a bug, it's \"a feature\" now\nship it anyway",
            "it\u{2019}s not a bug,\n\nit\u{2019}s \u{201c}a feature\u{201d} now ship it anyway",
        );
        assert_eq!(found.outcome, Outcome::Confirmed);
    }

    #[test]
    fn a_post_cut_short_is_confirmed_by_how_much_of_it_is_the_draft() {
        let draft = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty";
        let post = "one two three four five six seven eight nine ten eleven twelve";
        let found = verdict(draft, post);
        assert!((found.scores.sim - 0.75).abs() < 0.01, "{:?}", found.scores);
        assert_eq!(found.outcome, Outcome::Confirmed);
    }

    #[test]
    fn a_short_draft_needs_the_same_words() {
        assert_eq!(
            verdict("this is math", "this is maths").outcome,
            Outcome::NoMatch
        );
        assert_eq!(
            verdict("this is math", "This is math!").outcome,
            Outcome::Confirmed
        );
    }

    #[test]
    fn two_close_candidates_are_left_to_the_user() {
        let draft = "ship the small thing today and tell nobody about it until it works";
        let found = judge(
            draft,
            POST,
            &[
                candidate("1", draft),
                candidate(
                    "2",
                    "ship the small thing today and tell nobody until it works",
                ),
            ],
        );
        assert_eq!(found.outcome, Outcome::Possible);
    }

    #[test]
    fn a_heavily_edited_quote_of_the_right_post_is_confirmed() {
        let draft =
            "the demo looked great but the pricing page is where this company will win or lose";
        let post = "the demo was great but pricing page is where this company wins or loses";
        let mut quoting = candidate("7", post);
        quoting.quoted_id = Some("42".into());
        let structure = Structure {
            mode: PublishMode::Quote,
            target_id: Some("42"),
        };
        let found = judge(draft, structure, &[quoting.clone()]);
        assert!((0.5..0.8).contains(&found.scores.sim), "{:?}", found.scores);
        assert_eq!(found.outcome, Outcome::Confirmed);

        quoting.quoted_id = None;
        assert_eq!(
            judge(draft, structure, &[quoting]).outcome,
            Outcome::Possible
        );
    }

    #[test]
    fn unrelated_posts_never_match() {
        let found = verdict(MATH, "my agent after reading 400 dubai chocolate tiktoks");
        assert_eq!(found.outcome, Outcome::NoMatch);
        assert_eq!(found.post_id, None);
        assert_eq!(judge(MATH, POST, &[]).outcome, Outcome::NoMatch);
    }

    const ASKED: Structure<'static> = Structure {
        mode: PublishMode::Reply,
        target_id: Some("42"),
    };

    /// `n` words that share nothing with each other or with words of another prefix.
    fn words(prefix: &str, range: std::ops::Range<usize>) -> String {
        range
            .map(|index| format!("{prefix}{index}"))
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// A ten-word reply and a post that keeps `common` of its words and adds `extra` others.
    fn reply_and_post(common: usize, extra: usize) -> (String, String) {
        let draft = words("w", 0..10);
        let post = format!("{} {}", words("w", 0..common), words("x", 0..extra));
        (draft, post)
    }

    fn reply_under(parent: Option<&str>, text: &str) -> Candidate {
        Candidate {
            reply_to_id: parent.map(str::to_owned),
            ..candidate("7", text)
        }
    }

    #[test]
    fn the_same_reply_under_another_post_is_no_match() {
        let (draft, _) = reply_and_post(10, 0);
        let found = judge(&draft, ASKED, &[reply_under(Some("99"), &draft)]);
        assert_eq!((found.outcome, found.post_id), (Outcome::NoMatch, None));
    }

    #[test]
    fn an_edited_reply_to_the_right_post_is_confirmed_from_half_up_and_asked_about_below() {
        let (draft, post) = reply_and_post(6, 6);
        let found = judge(&draft, ASKED, &[reply_under(Some("42"), &post)]);
        assert!(
            (found.scores.sim - 0.545).abs() < 0.01,
            "{:?}",
            found.scores
        );
        assert_eq!(found.outcome, Outcome::Confirmed);

        let (draft, post) = reply_and_post(3, 7);
        let found = judge(&draft, ASKED, &[reply_under(Some("42"), &post)]);
        assert!((found.scores.sim - 0.30).abs() < 0.01, "{:?}", found.scores);
        assert_eq!(found.outcome, Outcome::Possible);
        assert_eq!(found.post_id.as_deref(), Some("7"));
    }

    #[test]
    fn a_reply_whose_parent_is_unknown_needs_the_words_to_agree() {
        let (draft, post) = reply_and_post(9, 2);
        let found = judge(&draft, ASKED, &[reply_under(None, &post)]);
        assert!(
            (found.scores.sim - 0.857).abs() < 0.01,
            "{:?}",
            found.scores
        );
        assert_eq!(found.outcome, Outcome::Confirmed);

        let (draft, post) = reply_and_post(6, 4);
        let found = judge(&draft, ASKED, &[reply_under(None, &post)]);
        assert!((found.scores.sim - 0.60).abs() < 0.01, "{:?}", found.scores);
        assert_eq!(found.outcome, Outcome::Possible);
    }

    #[test]
    fn status_ids_carry_their_time() {
        let at = posted_at("2131038395342409907").unwrap();
        assert_eq!(at.format("%Y-%m-%d").to_string(), "2026-12-10");
    }
}
