use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::bridge::{BridgeClient, BridgeError};
use crate::engine::reply::{self, SearchResult};
use crate::model::{Source, ToolSpec};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    query: String,
}

/// Searches the web in the user's browser (a background tab) for context on a topic.
pub struct WebSearch {
    bridge: BridgeClient,
}

impl WebSearch {
    #[must_use]
    pub fn new(bridge: BridgeClient) -> Self {
        Self { bridge }
    }
}

#[async_trait]
impl Tool for WebSearch {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "web_search",
            description: "Search the web for current context on a topic, launch or person. \
                          Returns titles, links and snippets.",
            parameters: json!({
                "type": "object",
                "properties": { "query": { "type": "string" } },
                "required": ["query"]
            }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let Arguments { query } = serde_json::from_value(arguments)?;
        match reply::web_search(&self.bridge, &query).await {
            Ok(results) => Ok(render(&query, results)),
            // Comma says itself that no engine gave anything relevant; that is an answer, not a failure.
            Err(BridgeError::Tool(said)) if said.starts_with("No relevant results") => Ok(ToolOutput {
                text: said,
                ..ToolOutput::default()
            }),
            Err(other) => Err(other.into()),
        }
    }
}

/// Words that say nothing about what a page is about.
const STOP_WORDS: [&str; 24] = [
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "in", "is", "it", "of",
    "on", "or", "style", "that", "the", "to", "what", "with", "vs",
];

/// The query's words worth finding in a result, lowercase, each once.
fn terms(query: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.chars().count() >= 2 && !STOP_WORDS.contains(word))
    {
        if !out.iter().any(|seen| seen == word) {
            out.push(word.to_owned());
        }
    }
    out
}

fn is_latin(c: char) -> bool {
    c.is_ascii_alphabetic() || ('\u{00C0}'..='\u{024F}').contains(&c) || ('\u{1E00}'..='\u{1EFF}').contains(&c)
}

/// The share of letters in `text` that are not Latin (Hangul, Cyrillic, CJK ...); 0 with no letters.
fn non_latin_share(text: &str) -> f64 {
    let (mut letters, mut other) = (0_u32, 0_u32);
    for c in text.chars().filter(|c| c.is_alphabetic()) {
        letters += 1;
        if !is_latin(c) {
            other += 1;
        }
    }
    if letters == 0 {
        0.0
    } else {
        f64::from(other) / f64::from(letters)
    }
}

/// Does a result share enough of the query's words to be about it? One word for a query of one or
/// two, else a quarter of them (at least two). A word of up to three letters must stand alone
/// ("js" is not found in "json"); a longer one may sit inside another ("bloom" in
/// `UnrealBloomPass`). An English query takes no result written mostly in another script.
fn relevant(terms: &[String], latin_query: bool, result: &SearchResult) -> bool {
    let shown = format!("{} {}", result.title, result.snippet);
    if latin_query && non_latin_share(&shown) > 0.3 {
        return false;
    }
    let text = format!("{shown} {}", result.url).to_lowercase();
    let words: Vec<&str> = text.split(|c: char| !c.is_alphanumeric()).collect();
    let found = terms
        .iter()
        .filter(|term| {
            if term.chars().count() <= 3 {
                words.contains(&term.as_str())
            } else {
                text.contains(term.as_str())
            }
        })
        .count();
    let need = if terms.len() <= 2 {
        1
    } else {
        terms.len().div_ceil(4).max(2)
    };
    found >= need.min(terms.len())
}

/// The results worth passing on, as the tool's answer: off-topic pages are dropped, and a search
/// that found only those says so instead of passing junk on.
fn render(query: &str, results: Vec<SearchResult>) -> ToolOutput {
    let found = results.len();
    let results_engine = results
        .first()
        .map(|result| result.engine.clone())
        .filter(|engine| !engine.is_empty());
    let wanted = terms(query);
    let latin_query = query.chars().all(|c| !c.is_alphabetic() || is_latin(c));
    let kept: Vec<SearchResult> = results
        .into_iter()
        .filter(|result| wanted.is_empty() || relevant(&wanted, latin_query, result))
        .collect();
    let text = if found == 0 {
        "no results".to_owned()
    } else if kept.is_empty() {
        let engine = results_engine.as_deref().unwrap_or("the search engine");
        format!(
            "No relevant results for \"{query}\" (engines tried: {engine}; the {found} pages found are not about it). Try fewer or other words."
        )
    } else {
        kept.iter()
            .map(|result| format!("- {} ({}): {}", result.title, result.url, result.snippet))
            .collect::<Vec<_>>()
            .join("\n")
    };
    ToolOutput {
        text,
        sources: kept
            .into_iter()
            .map(|result| Source {
                title: result.title,
                url: result.url,
            })
            .collect(),
        ..ToolOutput::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const QUERY: &str = "three.js glowing globe shader UnrealBloomPass Stripe style cinematic intro animation";

    fn hit(title: &str, url: &str, snippet: &str) -> SearchResult {
        SearchResult {
            title: title.to_owned(),
            url: url.to_owned(),
            snippet: snippet.to_owned(),
            engine: String::new(),
        }
    }

    /// What the search really returned for the owner's Three.js question (chat 26).
    fn digwow() -> SearchResult {
        hit(
            "디그와우 - 게임 쿠폰 모음 | 최신 쿠폰 코드",
            "https://digwow.net/coupon",
            "최신 모바일 게임 쿠폰 코드와 이벤트 보상을 한곳에서 확인하세요. 매일 업데이트되는 쿠폰 목록.",
        )
    }

    #[test]
    fn the_korean_coupon_page_is_dropped_and_said_to_be_irrelevant() {
        let out = render(QUERY, vec![digwow()]);
        assert!(out.text.starts_with("No relevant results for"), "{}", out.text);
        assert!(!out.text.contains("digwow"), "{}", out.text);
        assert_eq!(out.sources.len(), 0, "{:?}", out.text);
    }

    #[test]
    fn junk_in_latin_script_is_dropped_by_word_overlap_and_real_pages_stay() {
        let docs = hit(
            "UnrealBloomPass - three.js docs",
            "https://threejs.org/docs/#examples/en/postprocessing/UnrealBloomPass",
            "A bloom pass for glowing scenes.",
        );
        let globe = hit(
            "How we built the Stripe globe",
            "https://stripe.com/blog/globe",
            "A WebGL globe with a glowing atmosphere shader.",
        );
        let coupons = hit(
            "Game coupon codes December 2026",
            "https://digwow.net/en",
            "Redeem the latest coupon codes for your favourite games.",
        );
        let out = render(QUERY, vec![digwow(), docs, coupons, globe]);
        assert_eq!(
            out.sources.iter().map(|source| source.url.as_str()).collect::<Vec<_>>(),
            ["https://threejs.org/docs/#examples/en/postprocessing/UnrealBloomPass", "https://stripe.com/blog/globe"]
        );
        assert!(!out.text.contains("coupon"), "{}", out.text);
    }

    #[test]
    fn short_queries_need_one_word_and_short_words_stand_alone() {
        assert!(relevant(&terms("rust"), true, &hit("The Rust book", "https://doc.rust-lang.org/book", "")));
        assert!(!relevant(&terms("js"), true, &hit("JSON tips", "https://example.com/json", "")));
        // A query in another script keeps results in it.
        let korean = render("게임 쿠폰", vec![digwow()]);
        assert_eq!(korean.sources.len(), 1);
    }

    #[test]
    fn nothing_relevant_names_the_query_and_the_engine_that_answered() {
        let mut junk = digwow();
        junk.engine = "bing".to_owned();
        let out = render(QUERY, vec![junk]);
        assert!(out.text.starts_with(&format!("No relevant results for \"{QUERY}\" (engines tried: bing")), "{}", out.text);
    }

    #[test]
    fn an_empty_search_still_says_no_results() {
        assert_eq!(render(QUERY, Vec::new()).text, "no results");
    }
}
