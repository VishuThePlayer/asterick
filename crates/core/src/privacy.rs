//! What must never leave the machine in a post or a tool answer: secrets, e-mail addresses and
//! absolute local paths always, and any term on the user's never-mention list.

use std::sync::LazyLock;

use regex::Regex;

/// What replaces text that is removed.
pub const REMOVED: &str = "[removed]";

/// Patterns that are always blocked, with what they are called in a rejection.
static ALWAYS: LazyLock<Vec<(&'static str, Regex)>> = LazyLock::new(|| {
    let patterns: [(&str, &str); 6] = [
        (
            "an e-mail address",
            r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}",
        ),
        (
            "a local path",
            r#"(?i)\b[a-z]:[\\/][^\s"'<>|]+|(?:/home|/Users|/root)/[^\s"'<>|),]+"#,
        ),
        ("a URL with a query string", r"https?://[^\s?]+\?\S+"),
        (
            "a secret token",
            r"\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})",
        ),
        ("a private key", r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
        (
            "a credential assignment",
            r"(?i)\b(?:api[_-]?key|secret|token|passw(?:or)?d)\b\s*[:=]\s*\S{8,}",
        ),
    ];
    patterns
        .into_iter()
        .filter_map(|(label, pattern)| Regex::new(pattern).ok().map(|regex| (label, regex)))
        .collect()
});

/// Replaces every always-blocked pattern with [`REMOVED`].
#[must_use]
pub fn scrub(text: &str) -> String {
    ALWAYS.iter().fold(text.to_owned(), |text, (_, pattern)| {
        pattern.replace_all(&text, REMOVED).into_owned()
    })
}

/// What is identifying but not secret: fine in the owner's own chat, never in a post.
const PERSONAL: [&str; 3] = [
    "an e-mail address",
    "a local path",
    "a URL with a query string",
];

/// Replaces only the secrets (tokens, keys, credentials) with [`REMOVED`], keeping paths,
/// addresses and links. For the owner's own chat with a cloud model he chose.
#[must_use]
pub fn scrub_secrets(text: &str) -> String {
    ALWAYS
        .iter()
        .filter(|(label, _)| !PERSONAL.contains(label))
        .fold(text.to_owned(), |text, (_, pattern)| {
            pattern.replace_all(&text, REMOVED).into_owned()
        })
}

/// The kind of text that must not be posted, when `text` holds one.
#[must_use]
pub fn leak(text: &str) -> Option<&'static str> {
    ALWAYS
        .iter()
        .find(|(_, pattern)| pattern.is_match(text))
        .map(|(label, _)| *label)
}

/// The user's never-mention terms, matched case-insensitively on word boundaries.
#[derive(Debug, Clone, Default)]
pub struct NeverMention {
    terms: Vec<(String, Regex)>,
}

impl NeverMention {
    #[must_use]
    pub fn new(terms: impl IntoIterator<Item = String>) -> Self {
        let terms = terms
            .into_iter()
            .filter(|term| !term.trim().is_empty())
            .filter_map(|term| {
                let pattern = format!(
                    r"(?i)(?:^|[^\p{{L}}\p{{N}}_]){}(?:$|[^\p{{L}}\p{{N}}_])",
                    regex::escape(term.trim())
                );
                Regex::new(&pattern).ok().map(|regex| (term, regex))
            })
            .collect();
        Self { terms }
    }

    /// The first listed term `text` contains.
    #[must_use]
    pub fn find(&self, text: &str) -> Option<&str> {
        self.terms
            .iter()
            .find(|(_, pattern)| pattern.is_match(text))
            .map(|(term, _)| term.as_str())
    }
}

/// Why a draft or a reply may not be shown to the user, when it may not. Secrets, e-mail
/// addresses and local paths are refused whatever the list holds.
#[must_use]
pub fn violation(text: &str, never: &NeverMention) -> Option<String> {
    if let Some(term) = never.find(text) {
        return Some(format!(
            "mentions \"{term}\", which is on the never-mention list"
        ));
    }
    leak(text).map(|what| format!("contains {what}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_paths_and_addresses_are_removed() {
        assert_eq!(
            scrub(r"fix C:\Users\name\x and /home/dev/app, mail me@example.com"),
            "fix [removed] and [removed], mail [removed]"
        );
        assert_eq!(scrub("see https://a.com/p?token=abc"), "see [removed]");
        assert_eq!(
            scrub("https://github.com/a/b is fine"),
            "https://github.com/a/b is fine"
        );
        assert_eq!(
            scrub("the @vishubissa1 handle stays"),
            "the @vishubissa1 handle stays"
        );
    }

    #[test]
    fn secret_shapes_are_found() {
        for text in [
            "key sk-abcdefghijklmnop1234",
            "ghp_abcdefghijklmnopqrstuvwx",
            "token = abcd1234efgh",
            "AKIAABCDEFGHIJKLMNOP",
        ] {
            assert!(leak(text).is_some(), "{text}");
        }
        assert_eq!(leak("427 to 656 tok/s on a 12 GB laptop GPU"), None);
        assert_eq!(leak("commit 24600a0 fixed it"), None);
    }

    #[test]
    fn never_mention_matches_whole_words_in_any_case() {
        let never = NeverMention::new(["Acme Corp".to_owned(), "bob".to_owned()]);
        assert_eq!(
            never.find("worked at ACME corp last year"),
            Some("Acme Corp")
        );
        assert_eq!(never.find("Bob, hello"), Some("bob"));
        assert_eq!(never.find("a bobcat"), None);
        assert!(violation("a bobcat", &never).is_none());
        assert!(violation("mail a@b.io", &never).unwrap().contains("e-mail"));
    }
}
