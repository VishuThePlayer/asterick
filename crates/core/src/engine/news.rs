//! The news item a story is made of (a pasted X link, a post he quotes), and deciding when two
//! items are one story. The feed and Hacker News fetchers are gone.

use std::collections::HashSet;

use chrono::{DateTime, Utc};
use url::Url;

use super::seen::Seen;
use crate::xlab::Post;

const X_TITLE_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewsItem {
    pub source: String,
    /// Canonical, see [`canonical_url`].
    pub url: String,
    pub title: String,
    pub summary: String,
    pub points: Option<i64>,
    pub published_at: Option<DateTime<Utc>>,
    pub fetched_at: DateTime<Utc>,
}

/// An X post as a news item: the post is both headline and source text. `seen` is what its
/// pictures and quote add, or admit the writer cannot see.
#[must_use]
pub fn x_item(source: &str, post: &Post, seen: &Seen, fetched_at: DateTime<Utc>) -> NewsItem {
    let first_line = post
        .text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default();
    let title: String = first_line.chars().take(X_TITLE_CHARS).collect();
    NewsItem {
        source: source.to_owned(),
        url: format!("https://x.com/{}/status/{}", post.handle, post.id),
        title: format!("@{}: {title}", post.handle),
        // The author line lets checks see who is speaking: "Anthropic: …" is a quote.
        summary: format!(
            "{} (@{}) posted:\n{}{}",
            post.author, post.handle, post.text, seen.text
        ),
        points: post.likes.and_then(|likes| i64::try_from(likes).ok()),
        published_at: post.created_at,
        fetched_at,
    }
}

/// Strips the fragment and tracking parameters so one article has one key.
pub fn canonical_url(raw: &str) -> Result<String, url::ParseError> {
    let mut url = Url::parse(raw.trim())?;
    url.set_fragment(None);
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| !key.starts_with("utm_") && key != "ref")
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    if kept.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear().extend_pairs(kept);
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

/// Two headlines are the same story when at least half of their distinct words are shared.
#[must_use]
pub fn same_story(left: &str, right: &str) -> bool {
    let (left, right) = (title_words(left), title_words(right));
    let shared = left.intersection(&right).count();
    let total = left.union(&right).count();
    total > 0 && shared * 2 >= total
}

fn title_words(title: &str) -> HashSet<String> {
    title
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.len() > 2)
        .map(str::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_url_drops_tracking_and_fragment() {
        assert_eq!(
            canonical_url("https://Example.com/a/?utm_source=x&id=7&ref=hn#c").unwrap(),
            "https://example.com/a/?id=7"
        );
        assert_eq!(
            canonical_url("https://example.com/a/").unwrap(),
            "https://example.com/a"
        );
    }

    #[test]
    fn same_story_matches_rewordings_not_unrelated_titles() {
        assert!(same_story(
            "Anthropic releases Claude Opus 5.5",
            "Claude Opus 5.5 released by Anthropic today"
        ));
        assert!(!same_story(
            "Anthropic releases Claude Opus 5.5",
            "Rust 2027 edition announced"
        ));
    }
}
