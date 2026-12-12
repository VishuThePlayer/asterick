//! How his replies actually sound, read from his own replies in code: the lines shown to the
//! writer, a short card of his phrases, formats and habits, and a rough score for whether a
//! reply sounds like him. Spelling stays correct; his slang is the point. No model is called.

use std::collections::HashSet;
use std::fmt::Write as _;

/// How many of his replies open the writer's prompt, at most and at least.
pub const SHOWN: usize = 16;
pub const MIN_X_LINES: usize = 12;
/// Of the shown lines, this many are his most viewed; the rest are the shortest of the others.
const TOP_SHOWN: usize = 10;
/// A reply scoring under this sounds like an analyst, not like him.
pub const ON_VOICE: f64 = 0.5;

/// Words he uses that a commentator does not, so one of them is a sign of him wherever it comes from.
const SLANG: [&str; 14] = [
    "brah", "bro", "bruh", "lol", "lmao", "ahh", "ahhh", "tryna", "wadu", "heck", "lowkey", "tbh",
    "ngl", "uncles",
];
/// Phrases he repeats so often that two in one set of options read as a tic. An option set may
/// carry one of them at most.
pub const CATCHPHRASES: [&str; 5] = [
    "crazy thing to witness",
    "ahh moment",
    "brah",
    "wadu heck",
    "uncles who",
];

/// The catchphrases `text` carries.
#[must_use]
pub fn catchphrases_in(text: &str) -> Vec<&'static str> {
    let padded = format!(" {} ", words(text).join(" "));
    CATCHPHRASES
        .into_iter()
        .filter(|phrase| padded.contains(&format!(" {phrase} ")))
        .collect()
}

/// The words of polished commentary: an intensifier doing the work a point should do.
const INTENSIFIERS: [&str; 10] = [
    "absolutely",
    "exactly",
    "actually",
    "honestly",
    "truly",
    "incredibly",
    "definitely",
    "genuinely",
    "clearly",
    "really",
];
const STOP: [&str; 40] = [
    "the", "a", "an", "to", "of", "in", "on", "is", "are", "it", "its", "this", "that", "and",
    "or", "for", "with", "you", "i", "we", "he", "she", "they", "be", "was", "can", "so", "at",
    "as", "by", "my", "me", "do", "does", "not", "but", "if", "have", "has", "will",
];
/// Formats his replies take: the phrase to look for and how to name it.
const FORMATS: [(&str, &str); 6] = [
    (" moment", "\"<thing> ahh moment\" or \"<thing> moment\""),
    ("uncles who", "\"uncles who <do a thing>\""),
    (
        "anyone in chat",
        "\"Anyone in chat <asks a plain question>\"",
    ),
    ("what's happening", "\"What's happening brah ...\""),
    (
        "am curious",
        "asking a plain question about himself or the thing (\"am curious lol\")",
    ),
    ("pov", "\"POV: ...\""),
];

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Picks the lines to show: his most viewed replies, then the shortest of the rest, so the
/// blurts are there beside the long ones. `replies` are (text, views), any order.
#[must_use]
pub fn pick_lines(mut replies: Vec<(String, Option<i64>)>, shown: usize) -> Vec<String> {
    replies.retain(|(text, _)| !text.trim().is_empty());
    replies.sort_by_key(|(_, views)| std::cmp::Reverse(views.unwrap_or(0)));
    let mut picked: Vec<String> = Vec::new();
    for (text, _) in replies.iter().take(TOP_SHOWN.min(shown)) {
        picked.push(text.clone());
    }
    let mut rest: Vec<&String> = replies
        .iter()
        .skip(TOP_SHOWN.min(shown))
        .map(|(text, _)| text)
        .collect();
    rest.sort_by_key(|text| text.chars().count());
    for text in rest {
        if picked.len() >= shown {
            break;
        }
        if !picked.contains(text) {
            picked.push(text.clone());
        }
    }
    picked
}

/// Words and openers that two or more of his lines share, beyond the filler words.
fn reused(lines: &[String]) -> Vec<String> {
    let stop: HashSet<&str> = STOP.into_iter().collect();
    let mut seen: Vec<(String, usize)> = Vec::new();
    for line in lines {
        let unique: HashSet<String> = words(line)
            .into_iter()
            .filter(|word| !stop.contains(word.as_str()) && word.chars().count() > 1)
            .collect();
        for word in unique {
            match seen.iter_mut().find(|(known, _)| *known == word) {
                Some((_, count)) => *count += 1,
                None => seen.push((word, 1)),
            }
        }
    }
    seen.into_iter()
        .filter(|(_, count)| *count >= 2)
        .map(|(word, _)| word)
        .collect()
}

fn median(mut values: Vec<usize>) -> usize {
    values.sort_unstable();
    values.get(values.len() / 2).copied().unwrap_or(0)
}

/// A short card of how he writes, from his lines: length, phrases, formats and habits.
#[must_use]
pub fn card(lines: &[String]) -> String {
    if lines.is_empty() {
        return String::new();
    }
    let counts: Vec<usize> = lines.iter().map(|line| words(line).len()).collect();
    let lower = lines
        .iter()
        .filter(|line| line.chars().next().is_some_and(char::is_lowercase))
        .count();
    let open_end = lines
        .iter()
        .filter(|line| !line.trim_end().ends_with(['.', '!']))
        .count();
    let mut phrases: Vec<String> = SLANG
        .iter()
        .filter(|slang| {
            lines
                .iter()
                .any(|line| words(line).iter().any(|word| word == *slang))
        })
        .map(|slang| (*slang).to_owned())
        .collect();
    for word in reused(lines) {
        if !phrases.contains(&word) {
            phrases.push(word);
        }
    }
    let formats: Vec<&str> = FORMATS
        .iter()
        .filter(|(needle, _)| {
            lines
                .iter()
                .any(|line| line.to_lowercase().contains(needle))
        })
        .map(|(_, name)| *name)
        .collect();
    let mut card = String::from("His voice, read from those lines:\n");
    let _ = writeln!(
        card,
        "- Length: {} words in the middle, from {} to {}.",
        median(counts.clone()),
        counts.iter().min().copied().unwrap_or(0),
        counts.iter().max().copied().unwrap_or(0)
    );
    if !phrases.is_empty() {
        let _ = writeln!(card, "- Words he reuses: {}.", phrases.join(", "));
    }
    if !formats.is_empty() {
        let _ = writeln!(card, "- Formats: {}.", formats.join("; "));
    }
    let _ = writeln!(
        card,
        "- Habits: {lower} of {} start in lowercase; {open_end} of {} end without a full stop; \"???\" and \"lol\" are fine where they fit.",
        lines.len(),
        lines.len()
    );
    card.push_str(
        "- Spelling stays correct. Slang (brah, lol, ahh, tryna) is his and expected. Specific means pointing at the actual thing in the post in his words, not sounding like an analyst.\n",
    );
    card
}

/// How much `text` sounds like him, 0 to 1, against his own lines: a casual marker (his slang or
/// a word his lines reuse) and a question count for him; a polished intensifier counts against.
/// Rough on purpose: it decides whether a rewrite is worth a model call, and a model still has
/// the last word.
#[must_use]
pub fn fit(text: &str, his: &[String]) -> f64 {
    let own = words(text);
    let familiar: HashSet<String> = reused(his).into_iter().collect();
    let marker = text.contains("???")
        || own
            .iter()
            .any(|word| SLANG.contains(&word.as_str()) || familiar.contains(word));
    let polished = own.iter().any(|word| INTENSIFIERS.contains(&word.as_str()));
    let mut score: f64 = 0.6;
    if polished {
        score -= 0.35;
    }
    if marker {
        score += 0.3;
    }
    if text.trim_end().ends_with('?') {
        score += 0.1;
    }
    score.clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HIS: [&str; 7] = [
        "Wadu heck",
        "What's happening brah we got Claude playing gta 6 before having gta 6 on pc ???",
        "uncles who discovers AI can do anything",
        "\"new era of engineering\" ahh moment by @xQc",
        "Anyone in chat can explain what this guy is really tryna build brah",
        "Is this format working am curious lol",
        "When you start to hear such things one can say internet has become very cheap",
    ];
    const SENT: [&str; 4] = [
        "80 government sites in just hours is absolutely terrifying",
        "Post quantum upgrade is exactly what Bitcoin needs now",
        "Satoshi leaving really made Bitcoin what it is today",
        "4.5x less Frontier output is actually insane",
    ];

    fn his() -> Vec<String> {
        HIS.iter().map(|line| (*line).to_owned()).collect()
    }

    #[test]
    fn what_autopilot_sent_sounds_like_an_analyst_and_his_own_lines_sound_like_him() {
        let his = his();
        for line in SENT {
            assert!(fit(line, &his) < ON_VOICE, "{line}: {}", fit(line, &his));
        }
        for line in HIS {
            assert!(fit(line, &his) >= ON_VOICE, "{line}: {}", fit(line, &his));
        }
    }

    #[test]
    fn the_card_names_his_phrases_formats_and_habits() {
        let card = card(&his());
        for word in ["brah", "lol", "ahh", "tryna", "wadu", "uncles"] {
            assert!(card.contains(word), "{word}\n{card}");
        }
        assert!(card.contains("moment"), "{card}");
        assert!(card.contains("Anyone in chat"), "{card}");
        assert!(card.contains("Spelling stays correct"), "{card}");
        assert_eq!(super::card(&[]), "");
    }

    #[test]
    fn the_lines_shown_mix_his_most_viewed_with_his_shortest() {
        let mut replies: Vec<(String, Option<i64>)> = (0..14)
            .map(|index| {
                (
                    format!("a long reply number {index} with many many words in it"),
                    Some(1_000 - index),
                )
            })
            .collect();
        replies.push(("Wadu heck".to_owned(), Some(3)));
        replies.push(("lol".to_owned(), None));
        let picked = pick_lines(replies, 16);
        assert_eq!(picked.len(), 16);
        assert_eq!(
            picked[0],
            "a long reply number 0 with many many words in it"
        );
        assert!(picked.contains(&"Wadu heck".to_owned()));
        assert!(picked.contains(&"lol".to_owned()));
    }

    #[test]
    fn catchphrases_are_found_whole() {
        assert_eq!(catchphrases_in("Is this running locally?"), Vec::<&str>::new());
        assert_eq!(catchphrases_in("Brah, 192 cores is a crazy thing to witness").len(), 2);
        assert_eq!(catchphrases_in("a brahmin"), Vec::<&str>::new());
        assert_eq!(catchphrases_in("3 heads is some real engineering ahh moment"), ["ahh moment"]);
    }
}
