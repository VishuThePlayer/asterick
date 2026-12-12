//! The spelling gate, in code: a small list of typos common in his niche, and a check that a name
//! or handle is spelt as it is in the source. Nothing is sent, scheduled or shown as ready with a
//! typo in it. A model reads spelling too (the judge and the reviewer), for what a list cannot know.

/// Typos seen on his posts and typical of developer writing, each with the right word. A word
/// matches whole, ignoring case and the punctuation around it.
const TYPOS: &[(&str, &str)] = &[
    ("protfolio", "portfolio"),
    ("portfollio", "portfolio"),
    ("porfolio", "portfolio"),
    ("recieve", "receive"),
    ("recieved", "received"),
    ("definately", "definitely"),
    ("definatly", "definitely"),
    ("seperate", "separate"),
    ("occured", "occurred"),
    ("occuring", "occurring"),
    ("becuase", "because"),
    ("beacuse", "because"),
    ("wich", "which"),
    ("teh", "the"),
    ("adn", "and"),
    ("alot", "a lot"),
    ("untill", "until"),
    ("wierd", "weird"),
    ("thier", "their"),
    ("truely", "truly"),
    ("neccessary", "necessary"),
    ("necessery", "necessary"),
    ("accomodate", "accommodate"),
    ("sucess", "success"),
    ("sucessful", "successful"),
    ("comparision", "comparison"),
    ("dependancy", "dependency"),
    ("dependancies", "dependencies"),
    ("enviroment", "environment"),
    ("enviornment", "environment"),
    ("goverment", "government"),
    ("langauge", "language"),
    ("lanugage", "language"),
    ("developement", "development"),
    ("developper", "developer"),
    ("devloper", "developer"),
    ("framwork", "framework"),
    ("databse", "database"),
    ("kubenetes", "kubernetes"),
    ("typscript", "typescript"),
    ("javascirpt", "javascript"),
    ("javscript", "javascript"),
    ("pyhton", "python"),
    ("fucntion", "function"),
    ("funtion", "function"),
    ("improvment", "improvement"),
    ("tommorow", "tomorrow"),
    ("tomorow", "tomorrow"),
    ("begining", "beginning"),
    ("refrence", "reference"),
    ("libary", "library"),
    ("calender", "calendar"),
    ("embarass", "embarrass"),
    ("existance", "existence"),
    ("independant", "independent"),
    ("priviledge", "privilege"),
    ("publically", "publicly"),
    ("recomend", "recommend"),
    ("reccomend", "recommend"),
    ("experiance", "experience"),
    ("intresting", "interesting"),
    ("benchmak", "benchmark"),
    ("benchmrk", "benchmark"),
    ("inferance", "inference"),
    ("quantisation", "quantization"),
];

/// Two-word typos, matched in the lowercase text.
const PHRASES: &[(&str, &str)] = &[
    ("sneak peak", "sneak peek"),
    ("could of", "could have"),
    ("should of", "should have"),
    ("would of", "would have"),
    ("for all intensive purposes", "for all intents and purposes"),
];

/// Names that are spelt one way, for which a near miss is a typo. The ones that are also words
/// ("relay", "comma", "vider" next to "wider") are left to the source check.
const OWN_NAMES: &[&str] = &[
    "asterick",
    "vitthal",
    "vishubissa1",
    "typescript",
    "javascript",
    "anthropic",
    "github",
    "openai",
];

/// Shortest name that is compared for a near miss; shorter ones are too often another word.
const MIN_NAME: usize = 6;

fn clean(word: &str) -> &str {
    word.trim_matches(|c: char| !c.is_alphanumeric() && c != '@')
}

/// The first typo from the list in `text`, as `"protfolio (portfolio)"`.
#[must_use]
pub fn typo(text: &str) -> Option<String> {
    let lower = text.to_lowercase().replace(['\u{2019}', '\u{2018}'], "'");
    if let Some((wrong, right)) = PHRASES.iter().find(|(wrong, _)| lower.contains(wrong)) {
        return Some(format!("{wrong} ({right})"));
    }
    lower.split_whitespace().find_map(|word| {
        let word = clean(word);
        TYPOS
            .iter()
            .find(|(wrong, _)| *wrong == word)
            .map(|(wrong, right)| format!("{wrong} ({right})"))
    })
}

/// Edit distance where swapping two neighbours counts as one edit.
fn distance(left: &str, right: &str) -> usize {
    let left: Vec<char> = left.chars().collect();
    let right: Vec<char> = right.chars().collect();
    let mut rows = vec![vec![0_usize; right.len() + 1]; left.len() + 1];
    for (i, row) in rows.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in rows[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=left.len() {
        for j in 1..=right.len() {
            let same = usize::from(left[i - 1] != right[j - 1]);
            let mut best = (rows[i - 1][j] + 1)
                .min(rows[i][j - 1] + 1)
                .min(rows[i - 1][j - 1] + same);
            if i > 1 && j > 1 && left[i - 1] == right[j - 2] && left[i - 2] == right[j - 1] {
                best = best.min(rows[i - 2][j - 2] + 1);
            }
            rows[i][j] = best;
        }
    }
    rows[left.len()][right.len()]
}

/// A name-like word of the source: a handle, a capitalised word inside a sentence, or a token with
/// a digit or a dot inside (a version, a domain).
fn name_like(word: &str, after_stop: bool) -> bool {
    let cleaned = clean(word);
    let mut chars = cleaned.chars();
    let first = chars.next();
    cleaned.starts_with('@')
        || cleaned.chars().any(|c| c.is_ascii_digit())
        || cleaned.trim_end_matches('.').contains('.')
        || (!after_stop && first.is_some_and(char::is_uppercase))
}

/// The names in `known` text: lowercase, handle sign and trailing dots removed.
fn names_in(known: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut after_stop = true;
    for word in known.split_whitespace() {
        if name_like(word, after_stop) {
            let name = clean(word).trim_start_matches('@').to_lowercase();
            if name.chars().count() >= MIN_NAME && !names.contains(&name) {
                names.push(name);
            }
        }
        after_stop =
            word.ends_with(['.', '!', '?', ':']) && !word.trim_end_matches('.').contains('.');
    }
    names
}

/// The base of a plural or possessive, so "Asterick's" and "Asterick" are the same name.
fn stem(word: &str) -> &str {
    let word = word.strip_suffix("'s").unwrap_or(word);
    word.strip_suffix('s').unwrap_or(word)
}

/// A word of `text` that is a near miss of a name in `known` (the source and the profile), or of
/// one of his own names: "Vishu.ucom" next to "Vishu.com", "Asteirck" for "Asterick". A word the
/// source itself spells that way is not a miss.
#[must_use]
pub fn misspelt_name(text: &str, known: &str) -> Option<String> {
    let mut names = names_in(known);
    names.extend(OWN_NAMES.iter().map(|name| (*name).to_owned()));
    let known_lower = known.to_lowercase();
    let known_words: Vec<&str> = known_lower.split_whitespace().map(clean).collect();
    let mut after_stop = true;
    let mut found = None;
    for word in text.split_whitespace() {
        let cleaned = clean(word);
        let lowered = cleaned.to_lowercase();
        let likely_name = name_like(word, after_stop)
            || OWN_NAMES
                .iter()
                .any(|name| distance(stem(&lowered), name) <= 1);
        after_stop =
            word.ends_with(['.', '!', '?', ':']) && !word.trim_end_matches('.').contains('.');
        if !likely_name {
            continue;
        }
        let lower = cleaned
            .trim_start_matches('@')
            .trim_end_matches('.')
            .to_lowercase();
        if lower.chars().count() < MIN_NAME || known_words.contains(&lower.as_str()) {
            continue;
        }
        let base = stem(&lower);
        let hit = names.iter().find(|name| {
            name.as_str() != lower
                && name.as_str() != base
                && distance(base, stem(name)) <= 1
                && !known_words.contains(&base)
        });
        if let Some(name) = hit {
            found = Some(format!("{cleaned} (is it {name}?)"));
            break;
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn common_typos_are_found() {
        assert_eq!(
            typo("Give me your website. protfolio below").as_deref(),
            Some("protfolio (portfolio)")
        );
        assert_eq!(
            typo("Here's a sneak peak of it").as_deref(),
            Some("sneak peak (sneak peek)")
        );
        assert_eq!(
            typo("Alot of Rust, definately."),
            Some("alot (a lot)".to_owned())
        );
        assert_eq!(typo("my portfolio, a sneak peek, a lot of Rust"), None);
    }

    #[test]
    fn a_misspelt_name_or_handle_is_found() {
        let known = "Check my site Vishu.com and the post by @xenovacom about Astra.";
        assert!(misspelt_name("go to Vishu.ucom now", known).is_some());
        assert!(misspelt_name("what @xenovcom built", known).is_some());
        assert!(misspelt_name("Asteirck runs a local model", "").is_some());
        assert_eq!(misspelt_name("Vishu.com is up", known), None);
        assert_eq!(misspelt_name("Asterick's loop is fast", ""), None);
    }

    #[test]
    fn ordinary_words_are_not_names() {
        let known = "Anthropic shipped Claude Opus.";
        assert_eq!(
            misspelt_name("the delay is fine, wider models too", known),
            None
        );
        assert_eq!(misspelt_name("github actions are slow", ""), None);
    }
}
