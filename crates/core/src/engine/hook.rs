//! The first line of a project post: the writer offers five, code drops the ones that cannot be
//! used, and the reviewer picks the best of the rest in the call it already makes.

use std::sync::LazyLock;

use regex::Regex;

/// The most first lines a version is offered with: its own and four others.
pub const MAX_HOOKS: usize = 5;
const MAX_WORDS: usize = 14;
const MAX_CHARS: usize = 90;
/// Longer words than this, on average, and the line is too heavy to read at a glance.
const MAX_AVERAGE_WORD: f64 = 5.5;
const LONG_WORD: usize = 11;

/// A rounded number: a hedge before a digit, or a "1k+".
static ROUNDED: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(about|around|roughly|nearly|almost|over|approximately)\s+~?\d|~\s*\d|\d\s*k\+",
    )
    .ok()
});
/// A number as written: "1,155", "6.3", "40".
static NUMBER: LazyLock<Option<Regex>> = LazyLock::new(|| Regex::new(r"\d+(?:[.,]\d+)*").ok());

/// Why a first line cannot be used, or None. `facts` is what every number must come from.
#[must_use]
pub fn fails(line: &str, facts: &str) -> Option<&'static str> {
    let words: Vec<&str> = line.split_whitespace().collect();
    if words.is_empty() {
        return Some("empty");
    }
    if words.len() > MAX_WORDS || line.chars().count() > MAX_CHARS {
        return Some("longer than one breath");
    }
    if line.contains(['(', ')', '[', ']', ';']) || pauses(line) > 1 {
        return Some("not one breath");
    }
    if ROUNDED
        .as_ref()
        .is_some_and(|rounded| rounded.is_match(line))
    {
        return Some("a rounded number");
    }
    if NUMBER.as_ref().is_some_and(|number| {
        number
            .find_iter(line)
            .any(|found| !facts.contains(found.as_str()))
    }) {
        return Some("a number that is not in the facts");
    }
    let lengths: Vec<usize> = words
        .iter()
        .map(|word| word.chars().filter(|c| c.is_alphanumeric()).count())
        .collect();
    #[allow(clippy::cast_precision_loss, reason = "a line has 14 words at most")]
    let average = lengths.iter().sum::<usize>() as f64 / lengths.len() as f64;
    if average > MAX_AVERAGE_WORD || lengths.iter().filter(|len| **len > LONG_WORD).count() > 1 {
        return Some("too heavy to read at a glance");
    }
    None
}

/// The commas a reader pauses at: not the ones inside a number ("1,155").
fn pauses(line: &str) -> usize {
    let chars: Vec<char> = line.chars().collect();
    (0..chars.len())
        .filter(|&at| {
            chars[at] == ','
                && !(at > 0
                    && chars[at - 1].is_ascii_digit()
                    && chars.get(at + 1).is_some_and(char::is_ascii_digit))
        })
        .count()
}

/// The post's first line.
#[must_use]
pub fn first_line(text: &str) -> &str {
    text.split_once('\n').map_or(text, |(first, _)| first)
}

/// The post with its first line replaced.
#[must_use]
pub fn with_first_line(text: &str, line: &str) -> String {
    match text.split_once('\n') {
        Some((_, rest)) => format!("{line}\n{rest}"),
        None => line.to_owned(),
    }
}

/// The first lines a version is offered with, and the ones the checks dropped with why.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Hooks {
    /// The version's own first line first, then the others that passed.
    pub lines: Vec<String>,
    pub dropped: Vec<(String, &'static str)>,
}

impl Hooks {
    /// The version's own line stays at 0 whatever the checks say: it is the post as written.
    /// The writer's others are kept only when they pass and differ from one already kept.
    #[must_use]
    pub fn of(text: &str, others: &[String], facts: &str) -> Self {
        let mut hooks = Self {
            lines: vec![first_line(text).trim().to_owned()],
            dropped: Vec::new(),
        };
        for other in others.iter().take(MAX_HOOKS - 1) {
            let other = other.trim();
            if other.is_empty() || other.contains('\n') {
                continue;
            }
            if hooks
                .lines
                .iter()
                .any(|kept| kept.eq_ignore_ascii_case(other))
            {
                continue;
            }
            match fails(other, facts) {
                Some(why) => hooks.dropped.push((other.to_owned(), why)),
                None => hooks.lines.push(other.to_owned()),
            }
        }
        hooks
    }

    /// How many first lines the writer offered in all.
    #[must_use]
    pub fn offered(&self) -> usize {
        self.lines.len() + self.dropped.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FACTS: &str = "Shipped: cut the system prompt from 4,000 to 1,155 tokens";

    #[test]
    fn a_line_longer_than_one_breath_fails() {
        let long = "the system prompt in my app was so long that every single draft had to wait";
        assert_eq!(fails(long, FACTS), Some("longer than one breath"));
        assert_eq!(
            fails("my app (a local one) cut its prompt", FACTS),
            Some("not one breath")
        );
        assert_eq!(
            fails("cut it, then cut it, then cut it", FACTS),
            Some("not one breath")
        );
        assert_eq!(fails("my prompt was the slow part", FACTS), None);
    }

    #[test]
    fn about_a_thousand_fails_and_1155_passes() {
        assert_eq!(
            fails("my prompt is about 1,000 tokens now", FACTS),
            Some("a rounded number")
        );
        assert_eq!(
            fails("my prompt went over 1k+ tokens", FACTS),
            Some("a rounded number")
        );
        assert_eq!(fails("my prompt is 1,155 tokens now", FACTS), None);
        assert_eq!(fails("cut it, from 4,000 to 1,155 tokens", FACTS), None);
    }

    #[test]
    fn a_number_not_in_the_facts_fails() {
        assert_eq!(
            fails("my prompt is 900 tokens now", FACTS),
            Some("a number that is not in the facts")
        );
    }

    #[test]
    fn a_heavy_line_fails() {
        assert_eq!(
            fails(
                "incomprehensible configuration abstractions everywhere",
                FACTS
            ),
            Some("too heavy to read at a glance")
        );
    }

    #[test]
    fn the_first_line_is_swapped_and_the_rest_kept() {
        let text = "cut my prompt to 1,155 tokens\n\ndrafts went from 40 s to 12 s";
        assert_eq!(
            with_first_line(text, "my prompt was the slow part"),
            "my prompt was the slow part\n\ndrafts went from 40 s to 12 s"
        );
        assert_eq!(with_first_line("one line", "another"), "another");
        assert_eq!(first_line(text), "cut my prompt to 1,155 tokens");
    }

    #[test]
    fn the_own_line_stays_first_and_failing_others_are_dropped() {
        let text = "Cut my prompt (all of it), to 1,155 tokens, today\nmore";
        let others = [
            "my prompt is about 1,000 tokens".to_owned(),
            "my prompt was the slow part".to_owned(),
            "MY PROMPT WAS THE SLOW PART".to_owned(),
            String::new(),
        ];
        let hooks = Hooks::of(text, &others, FACTS);
        assert_eq!(
            hooks.lines,
            [
                "Cut my prompt (all of it), to 1,155 tokens, today",
                "my prompt was the slow part"
            ]
        );
        assert_eq!(hooks.dropped.len(), 1);
        assert_eq!(hooks.offered(), 3);
    }
}
