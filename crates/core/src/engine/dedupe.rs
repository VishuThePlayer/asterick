//! Copy protection: a draft that repeats a run of words from a stored post is dropped.

use std::collections::HashMap;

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
}
