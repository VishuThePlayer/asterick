//! Whether a reply says anything: after the awe, agreement and hype words are taken out, and
//! the words the post itself used, something of the writer's own must be left. "111 planes is a
//! crazy number" restates the post and adds awe; "111 of roughly 800 is barely an eighth" adds
//! a view. Code only, no model.

use std::collections::HashSet;

/// Awe, agreement, hype and filler: words that carry no point of their own.
const FILLER: &[&str] = &[
    "crazy",
    "insane",
    "wild",
    "huge",
    "massive",
    "big",
    "bigger",
    "biggest",
    "nuts",
    "mad",
    "unreal",
    "incredible",
    "amazing",
    "awesome",
    "great",
    "cool",
    "nice",
    "dope",
    "sick",
    "fire",
    "goated",
    "true",
    "real",
    "so",
    "very",
    "really",
    "truly",
    "absolutely",
    "literally",
    "actually",
    "honestly",
    "love",
    "loved",
    "this",
    "that",
    "these",
    "those",
    "it",
    "its",
    "it's",
    "wow",
    "omg",
    "lol",
    "lmao",
    "bro",
    "brah",
    "bruh",
    "dude",
    "let's",
    "lets",
    "go",
    "goes",
    "if",
    "number",
    "numbers",
    "figure",
    "wadu",
    "heck",
    // His catchphrases: his, but alone they say nothing.
    "hagwerk",
    "vibes",
    "vibe",
    "ahh",
    "hell",
    "damn",
    "whoa",
    "holy",
    "such",
    "thing",
    "things",
    "stuff",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "a",
    "an",
    "the",
    "just",
    "now",
    "much",
    "too",
    "same",
    "agree",
    "facts",
    "fr",
    "ngl",
    "tbh",
    "lowkey",
    "yes",
    "yeah",
    "yep",
    "finally",
    "good",
    "bad",
    "quite",
    "pretty",
    "kinda",
    "sort",
    "kind",
    "lot",
    "lots",
    "many",
    "more",
    "small",
    "large",
    "high",
    "low",
    "of",
    "to",
    "in",
    "on",
    "for",
    "and",
    "or",
    "i",
    "you",
    "we",
    "they",
    "he",
    "she",
    "what",
    "how",
];

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .replace(['\u{2019}', '\u{2018}'], "'")
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// A word without a plural "s", so "plane" and "planes" are one.
fn stem(word: &str) -> &str {
    word.strip_suffix('s')
        .filter(|rest| rest.len() > 2)
        .unwrap_or(word)
}

/// The words of `reply` that are neither filler nor the post's own: what the writer added.
#[must_use]
pub fn added_words(reply: &str, post: &str) -> Vec<String> {
    let filler: HashSet<&str> = FILLER.iter().copied().collect();
    let used: HashSet<String> = words(post)
        .iter()
        .map(|word| stem(word).to_owned())
        .collect();
    words(reply)
        .into_iter()
        .filter(|word| !filler.contains(word.as_str()) && !used.contains(stem(word)))
        .collect()
}

/// `Some(reason)` when the reply is only awe, agreement or hype, or restates the post with
/// awe: nothing is left of it once the filler and the post's own words are removed.
#[must_use]
pub fn says_nothing(reply: &str, post: &str) -> Option<String> {
    if added_words(reply, post).is_empty() {
        Some("only awe, agreement or the post's own words, no view, fact or question".to_owned())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POST: &str =
        "JUST IN: Southwest Airlines now has 111 planes equipped with SpaceX's Starlink";

    #[test]
    fn awe_agreement_and_hype_say_nothing() {
        for reply in [
            "111 planes is a crazy number",
            "Wadu heck 111 planes is a crazy number",
            "Wadu heck",
            "this is huge",
            "so true",
            "love this",
            "big if true",
            "let's go",
            "Southwest planes with Starlink, wow",
            "that is an insane number",
        ] {
            assert!(says_nothing(reply, POST).is_some(), "{reply}");
        }
    }

    #[test]
    fn a_catchphrase_or_awe_alone_says_nothing() {
        let post = "Running a 9B model on an M5 with Metal 4: 316 tok/s";
        for empty in ["Wadu heck", "HAGWERK vibes", "316 tok/s on Metal 4 wild"] {
            assert!(says_nothing(empty, post).is_some(), "{empty}");
        }
    }

    #[test]
    fn a_view_a_fact_or_a_question_says_something() {
        for reply in [
            "111 of roughly 800 is barely an eighth, curious how long the whole fleet takes",
            "Does the wifi stay free once the rollout is done?",
            "Starlink on planes is overdue, the old satellite wifi was unusable",
        ] {
            assert!(says_nothing(reply, POST).is_none(), "{reply}");
        }
    }
}
