//! The voice corpus in code: which lines may be kept, how near a line is to a post he is about to
//! answer, and the style numbers of each tone. Only his own messages are kept. Names, numbers,
//! links and the like are left as he wrote them (his decision, 2026-12-12); what is never kept is
//! a password, key, token, one-time or verification code, anything the secret filter catches, and
//! any line that mentions a term on the never-mention list. No model is called here.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

use super::voice::{self, Features};
use crate::privacy::{self, NeverMention};

/// The places his lines come from.
pub const SOURCES: [&str; 5] = ["x_post", "x_reply", "x_dm", "linkedin", "whatsapp"];
/// The tone whose lines an X draft reads first.
pub const X_TONE: &str = "x_public";
/// Longest line kept; a longer message is an essay or a paste, not how he talks.
const MAX_CHARS: usize = 600;
/// What he was answering is kept this short.
pub const CONTEXT_CHARS: usize = 160;
/// Lines a writer is shown, at most; fewer when the corpus has fewer.
pub const MAX_SHOWN: usize = 6;
/// A line this long is cut when it is shown to a writer.
const SHOWN_CHARS: usize = 220;
/// X public lines win a tie against the other tones by this much.
const X_BONUS: f64 = 0.15;

/// Which tone a source belongs to.
#[must_use]
pub fn tone_of(source: &str) -> &'static str {
    match source {
        "x_dm" => "x_dm",
        "linkedin" => "work",
        "whatsapp" => "casual",
        _ => X_TONE,
    }
}

#[must_use]
pub fn is_source(source: &str) -> bool {
    SOURCES.contains(&source)
}

/// Words that say a message is about a credential.
static CREDENTIAL_WORD: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:otp|one[- ]time|verification|verify code|passcode|password|passwd|pwd|pin|cvv|2fa|security code|login code|auth code|recovery code|backup code|api key|secret key|access key|token)\b",
    )
    .ok()
});
/// A token that looks like a code: digits, or letters mixed with digits, 4 to 16 long.
static CODE_LIKE: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(r"\b(?:\d{4,10}|[A-Za-z]{0,6}\d[A-Za-z0-9]{3,15})\b").ok());
/// "password is hunter2", "pass: abc".
static CREDENTIAL_VALUE: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:password|passwd|pwd|pass|passcode)\b\s*(?:is|was|=|:|-)\s*\S{4,}").ok()
});

/// Whether `text` holds a credential or a code: dropped whole rather than edited.
fn has_credential(text: &str) -> bool {
    let named = CREDENTIAL_WORD
        .as_ref()
        .is_some_and(|word| word.is_match(text));
    let valued = CREDENTIAL_VALUE
        .as_ref()
        .is_some_and(|value| value.is_match(text));
    let code = CODE_LIKE.as_ref().is_some_and(|code| code.is_match(text));
    valued || (named && code)
}

/// The line as it may be stored, or `None` when it must not be kept.
#[must_use]
pub fn clean_line(text: &str, never: &NeverMention) -> Option<String> {
    let text = text.trim();
    if text.chars().count() < 2 || text.chars().count() > MAX_CHARS {
        return None;
    }
    if has_credential(text) || never.find(text).is_some() {
        return None;
    }
    // The secret filter's own patterns (keys, tokens, e-mail addresses, local paths) are cut out
    // of what is kept, as in every other text that may reach a cloud request.
    let kept = privacy::scrub(text);
    let removed = kept.matches(privacy::REMOVED).count();
    // A line that was mostly a secret is not a line of his.
    (removed == 0 || kept.replace(privacy::REMOVED, "").trim().chars().count() >= 8).then_some(kept)
}

/// What he answered, shortened, or `None` when it holds anything that must not be kept.
#[must_use]
pub fn clean_context(text: &str, never: &NeverMention) -> Option<String> {
    let cut: String = text.trim().chars().take(CONTEXT_CHARS).collect();
    if cut.chars().count() < 2 || has_credential(&cut) || never.find(&cut).is_some() {
        return None;
    }
    Some(privacy::scrub(&cut))
}

/// One line as it is stored.
#[derive(Debug, Clone, PartialEq)]
pub struct Stored {
    pub source: String,
    pub tone: String,
    pub text: String,
    pub context: Option<String>,
    pub features: Features,
}

const STOPWORDS: [&str; 48] = [
    "the", "a", "an", "and", "or", "but", "is", "are", "was", "were", "to", "of", "in", "on", "it",
    "this", "that", "for", "with", "as", "at", "be", "i", "you", "he", "she", "we", "they", "my",
    "me", "so", "do", "not", "no", "yes", "if", "have", "has", "just", "its", "im", "ill", "from",
    "by", "can", "will", "what", "about",
];

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .filter(|word| word.len() > 1 && !STOPWORDS.contains(word))
        .map(str::to_owned)
        .collect()
}

/// Word-count cosine of two texts: 0 when they share nothing, 1 for the same words.
#[must_use]
pub fn similarity(left: &str, right: &str) -> f64 {
    let count = |text: &str| {
        let mut counts: HashMap<String, f64> = HashMap::new();
        for word in words(text) {
            *counts.entry(word).or_default() += 1.0;
        }
        counts
    };
    let (left, right) = (count(left), count(right));
    let dot: f64 = left
        .iter()
        .filter_map(|(word, a)| right.get(word).map(|b| a * b))
        .sum();
    let norm = |counts: &HashMap<String, f64>| counts.values().map(|n| n * n).sum::<f64>().sqrt();
    let (a, b) = (norm(&left), norm(&right));
    if a == 0.0 || b == 0.0 {
        0.0
    } else {
        dot / (a * b)
    }
}

/// A line kept in the corpus, as the closest-lines search reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub tone: String,
    pub text: String,
    pub context: Option<String>,
}

/// Up to `MAX_SHOWN` (six) lines of his nearest to `query` (the post he is answering, or
/// the story being written about). X public lines come first; the other tones fill in when X has
/// too few near ones. A line is judged by its own words and by what it answered.
#[must_use]
pub fn closest<'a>(lines: &'a [Candidate], query: &str) -> Vec<&'a Candidate> {
    let mut scored: Vec<(f64, usize, &Candidate)> = lines
        .iter()
        .enumerate()
        .map(|(index, line)| {
            let own = similarity(query, &line.text) * 0.7;
            let answered = line
                .context
                .as_deref()
                .map_or(0.0, |context| similarity(query, context));
            let bonus = if line.tone == X_TONE { X_BONUS } else { 0.0 };
            (own.max(answered) + bonus, index, line)
        })
        .collect();
    // Higher score first; among equals the later (newer) line.
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)));
    let mut picked: Vec<&Candidate> = scored
        .iter()
        .take(MAX_SHOWN)
        .map(|(_, _, line)| *line)
        .collect();
    // X first in the order shown.
    picked.sort_by_key(|line| line.tone != X_TONE);
    picked
}

/// The block a writer reads: short lines of his, each with what it answered when that is known.
#[must_use]
pub fn render(lines: &[&Candidate]) -> String {
    if lines.is_empty() {
        return String::new();
    }
    let mut block = String::from(
        "More real lines of his, from his own posts and messages (his X lines show the rhythm; the \
         others, marked casual or work, show word choice only and are never a template; never \
         copy):\n",
    );
    for line in lines {
        let text: String = line
            .text
            .replace('\n', " / ")
            .chars()
            .take(SHOWN_CHARS)
            .collect();
        let _ = match &line.context {
            Some(context) => writeln!(
                block,
                "- ({}) answering \"{}\": \"{text}\"",
                line.tone,
                context.replace('\n', " / ")
            ),
            None => writeln!(block, "- ({}) \"{text}\"", line.tone),
        };
    }
    block
}

/// The style numbers of one tone, and a readable summary of them.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ToneProfile {
    pub tone: String,
    pub lines: usize,
    pub median_chars: u32,
    /// Percentages of lines.
    pub lowercase_start: u32,
    pub with_emoji: u32,
    pub questions: u32,
    pub full_stop_end: u32,
    pub several_lines: u32,
    pub favourite_words: Vec<String>,
    pub summary: String,
}

fn percent(part: usize, whole: usize) -> u32 {
    if whole == 0 {
        return 0;
    }
    u32::try_from(part * 100 / whole).unwrap_or(100)
}

/// The profile of `lines` (text and features) in `tone`; `None` for no lines.
#[must_use]
pub fn tone_profile(tone: &str, lines: &[(String, Features)]) -> Option<ToneProfile> {
    if lines.is_empty() {
        return None;
    }
    let total = lines.len();
    let count = |test: &dyn Fn(&Features) -> bool| lines.iter().filter(|(_, f)| test(f)).count();
    let mut sizes: Vec<u32> = lines.iter().map(|(_, f)| f.chars).collect();
    sizes.sort_unstable();
    let median_chars = sizes.get(total / 2).copied().unwrap_or_default();
    let lowercase_start = percent(count(&|f| !f.capital), total);
    let with_emoji = percent(count(&|f| f.emoji > 0), total);
    let questions = percent(count(&|f| f.question), total);
    let full_stop_end = percent(count(&|f| f.full_stop), total);
    let several_lines = percent(count(&|f| f.lines > 1), total);

    let mut seen: HashMap<String, usize> = HashMap::new();
    for (text, _) in lines {
        let unique: HashSet<String> = words(text).into_iter().filter(|w| w.len() > 2).collect();
        for word in unique {
            *seen.entry(word).or_default() += 1;
        }
    }
    let mut common: Vec<(String, usize)> = seen.into_iter().filter(|(_, n)| *n >= 3).collect();
    common.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let favourite_words: Vec<String> = common.into_iter().take(8).map(|(w, _)| w).collect();

    let mut summary = format!(
        "{total} lines. Median {median_chars} characters. {lowercase_start}% start lowercase, \
         {full_stop_end}% end with a full stop, {questions}% ask something, {with_emoji}% have \
         an emoji, {several_lines}% run over several lines."
    );
    if !favourite_words.is_empty() {
        let _ = write!(
            summary,
            " Words he leans on: {}.",
            favourite_words.join(", ")
        );
    }
    Some(ToneProfile {
        tone: tone.to_owned(),
        lines: total,
        median_chars,
        lowercase_start,
        with_emoji,
        questions,
        full_stop_end,
        several_lines,
        favourite_words,
        summary,
    })
}

/// A stored line as the store builds it: tone and features from the text.
#[must_use]
pub fn stored(source: &str, text: String, context: Option<String>) -> Stored {
    Stored {
        source: source.to_owned(),
        tone: tone_of(source).to_owned(),
        features: voice::features(&text, None),
        text,
        context,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn never() -> NeverMention {
        NeverMention::new(["secretproject".to_owned()])
    }

    #[test]
    fn otp_and_verification_codes_are_never_kept() {
        for text in [
            "your otp is 482913",
            "the verification code: 90210 expires soon",
            "login code G7K2-9XQ4 do not share",
            "password is hunter2x",
            "pin 4821",
            "cvv 123 4567",
        ] {
            assert_eq!(clean_line(text, &never()), None, "{text}");
        }
    }

    #[test]
    fn keys_and_tokens_are_cut_out_and_a_line_that_was_only_one_is_dropped() {
        let kept = clean_line(
            "ok so i pasted the sk-abcdefghijklmnopqrstuvwx thing and it works lol",
            &never(),
        )
        .unwrap();
        assert!(kept.contains("[removed]") && !kept.contains("sk-abcdef"));
        assert_eq!(
            clean_line("ghp_abcdefghijklmnopqrstuvwxyz0123", &never()),
            None
        );
    }

    #[test]
    fn names_numbers_and_links_are_left_as_he_wrote_them() {
        let text = "call Rahul on 98765 43210, it was 5000 rupees, see https://example.com/x";
        assert_eq!(clean_line(text, &never()).as_deref(), Some(text));
    }

    #[test]
    fn the_never_mention_list_drops_a_line_and_its_context() {
        assert_eq!(clean_line("working on SecretProject today", &never()), None);
        assert_eq!(clean_context("is secretproject done?", &never()), None);
        assert_eq!(
            clean_context("what are you up to", &never()).as_deref(),
            Some("what are you up to")
        );
    }

    #[test]
    fn context_is_cut_short() {
        let long = "word ".repeat(100);
        let kept = clean_context(&long, &never()).unwrap();
        assert!(kept.chars().count() <= CONTEXT_CHARS);
    }

    #[test]
    fn the_nearest_lines_come_from_x_first_and_use_what_they_answered() {
        let line = |tone: &str, text: &str, context: Option<&str>| Candidate {
            tone: tone.to_owned(),
            text: text.to_owned(),
            context: context.map(str::to_owned),
        };
        let lines = vec![
            line("casual", "bhai the rust borrow checker is wild", None),
            line("x_public", "rust lifetimes took me a week", None),
            line("x_public", "lunch was good", None),
            line("x_public", "agree", Some("rust compile times keep growing")),
            line("work", "happy to connect", None),
        ];
        let picked = closest(&lines, "why is rust compile slow");
        assert!(picked.len() <= MAX_SHOWN);
        assert_eq!(picked[0].tone, X_TONE);
        assert!(picked.iter().any(|l| l.text == "agree"));
        assert!(render(&picked).contains("answering \"rust compile times"));
    }

    #[test]
    fn a_tone_profile_counts_what_code_can_count() {
        let lines: Vec<(String, Features)> = ["lol yes", "nah not really?", "Rust is fine."]
            .iter()
            .map(|t| ((*t).to_owned(), voice::features(t, None)))
            .collect();
        let profile = tone_profile("casual", &lines).unwrap();
        assert_eq!(profile.lines, 3);
        assert_eq!(profile.lowercase_start, 66);
        assert_eq!(profile.questions, 33);
        assert!(tone_profile("casual", &[]).is_none());
    }
}
