//! Copy protection: a draft that repeats a run of words from a stored post is dropped.

use std::collections::{HashMap, HashSet};

use crate::xlab::verify::tokens;

/// Consecutive words shared with one post that make a draft a copy.
const RUN: usize = 6;

/// Every run of [`RUN`] words in a set of posts, each pointing at the post it came from.
pub struct Corpus {
    runs: HashMap<String, String>,
}

impl Corpus {
    /// `posts` are `(label, text)` pairs; the label names the post in logs.
    pub fn new<'a>(posts: impl IntoIterator<Item = (&'a str, &'a str)>) -> Self {
        let mut runs = HashMap::new();
        for (label, text) in posts {
            for run in tokens(text).windows(RUN) {
                runs.entry(run.join(" "))
                    .or_insert_with(|| label.to_owned());
            }
        }
        Self { runs }
    }

    /// The label of a post that `draft` shares a run of words with.
    #[must_use]
    pub fn copied_from(&self, draft: &str) -> Option<&str> {
        tokens(draft)
            .windows(RUN)
            .find_map(|run| self.runs.get(&run.join(" ")))
            .map(String::as_str)
    }
}

/// Consecutive words shared with one of his lines that make an option a copy of it.
const LINE_RUN: usize = 8;
/// A line of fewer words than this is a blurt ("How", "sure") that may be said again whole.
const SHORT_LINE: usize = 3;

/// His own lines (replies, posts, corpus): an option may take their style, never their text.
pub struct Lines {
    whole: HashSet<String>,
    runs: HashSet<String>,
}

impl Lines {
    pub fn new<'a>(lines: impl IntoIterator<Item = &'a str>) -> Self {
        let mut whole = HashSet::new();
        let mut runs = HashSet::new();
        for line in lines {
            let words = tokens(line);
            if words.len() >= SHORT_LINE {
                whole.insert(words.join(" "));
            }
            for run in words.windows(LINE_RUN) {
                runs.insert(run.join(" "));
            }
        }
        Self { whole, runs }
    }

    /// Whether `draft` is one of his lines (ignoring case and punctuation) or shares a run of
    /// eight words with one.
    #[must_use]
    pub fn repeated_by(&self, draft: &str) -> bool {
        let words = tokens(draft);
        self.whole.contains(&words.join(" "))
            || words
                .windows(LINE_RUN)
                .any(|run| self.runs.contains(&run.join(" ")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POST: &str = "Apple had a TCP bug that broke Macs after 50 days of uptime. 50 days!";

    #[test]
    fn six_words_in_a_row_make_a_copy() {
        let corpus = Corpus::new([("123", POST)]);
        assert_eq!(
            corpus.copied_from("lol, apple had a TCP bug that broke macs. real"),
            Some("123")
        );
        assert_eq!(
            corpus.copied_from("\"Apple had a tcp bug that broke\" is my villain origin"),
            Some("123")
        );
    }

    #[test]
    fn five_words_or_a_reordering_are_not() {
        let corpus = Corpus::new([("123", POST)]);
        assert_eq!(corpus.copied_from("apple had a tcp bug"), None);
        assert_eq!(
            corpus.copied_from("macs broke after 50 days, a tcp bug"),
            None
        );
        assert_eq!(corpus.copied_from(""), None);
    }

    #[test]
    fn his_own_lines_are_not_repeated_whole_or_in_a_long_run() {
        let lines = Lines::new([
            "Uncles who discovers AI can do anything",
            "Is this the new era of engineering ahh moment lol",
            "sure",
        ]);
        assert!(lines.repeated_by("uncles who discovers ai can do anything!"));
        assert!(lines.repeated_by("honestly is this the new era of engineering ahh moment"));
        assert!(!lines.repeated_by("Uncles who discover things"));
        assert!(!lines.repeated_by("a whole new era of engineering"));
        assert!(!lines.repeated_by("sure"));
    }
}
