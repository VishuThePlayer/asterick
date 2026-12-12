//! The source text a post may draw facts from: headlines and summaries of a story's items plus
//! the readable paragraphs of the first article.

use std::time::Duration;

use crate::store::{EPISODE_URL_PREFIX, MADE_URL_PREFIX};

const ARTICLE_TIMEOUT: Duration = Duration::from_secs(15);
/// Enough sources to triangulate a story; more only repeats the headline.
const MAX_ITEMS: usize = 6;
const SUMMARY_CHARS: usize = 400;
/// Summaries this long carry enough facts to write from when the article itself is blocked.
const MIN_SUMMARY_CHARS: usize = 200;
/// Shorter X posts ("this.", a bare link) give nothing to react to.
const MIN_X_POST_CHARS: usize = 40;
const ARTICLE_CHARS: usize = 3_000;
/// Paragraphs shorter than this are usually captions, bylines or cookie notices.
const MIN_PARAGRAPH_CHARS: usize = 60;

#[derive(Debug, Clone)]
pub struct SourceItem {
    pub title: String,
    pub url: String,
    pub summary: String,
}

/// The source text a post may draw from, and whether it includes the article itself.
#[derive(Debug, Clone)]
pub struct Material {
    pub text: String,
    pub has_article: bool,
    /// The story is an X post, so drafts will go out as replies or quotes beside it.
    pub from_x: bool,
    /// The story is a build-in-public episode: its facts are all there is.
    pub episode: bool,
}

impl Material {
    /// The skills whose playbooks the writer reads for this kind of story.
    #[must_use]
    pub fn skills(&self) -> &'static [&'static str] {
        if self.episode {
            &["build-in-public", "post-craft-2026"]
        } else if self.from_x {
            &["post-craft-2026", "reply-on-big-accounts"]
        } else {
            &["post-craft-2026"]
        }
    }
}

/// Builds the material for a story. Without the article, headlines alone invite the model to
/// fill the gaps, so callers should skip such stories.
pub async fn gather(http: &reqwest::Client, items: &[SourceItem]) -> Material {
    if let Some(episode) = items
        .first()
        .filter(|item| item.url.starts_with(EPISODE_URL_PREFIX))
    {
        return episode_material(episode);
    }
    if let Some(made) = items
        .first()
        .filter(|item| item.url.starts_with(MADE_URL_PREFIX))
    {
        return made_material(made);
    }
    let mut material = String::new();
    for item in items.iter().take(MAX_ITEMS) {
        material.push_str(&["HEADLINE: ", &item.title, "\nURL: ", &item.url, "\n"].concat());
        if !item.summary.is_empty() {
            let summary: String = item.summary.chars().take(SUMMARY_CHARS).collect();
            material.push_str(&["SUMMARY: ", &summary, "\n"].concat());
        }
    }
    let mut has_article = false;
    if let Some(first) = items.first().filter(|item| is_x_post(&item.url)) {
        // An X post is its own article: the text is all there is, and x.com needs JavaScript.
        let post: String = first.summary.chars().take(ARTICLE_CHARS).collect();
        material.push_str(&["X POST:\n", &post, "\n"].concat());
        return Material {
            text: material,
            has_article: post.chars().count() >= MIN_X_POST_CHARS,
            from_x: true,
            episode: false,
        };
    }
    if let Some(first) = items.first() {
        match fetch_article(http, &first.url).await {
            Ok(text) if !text.is_empty() => {
                material.push_str(&["ARTICLE:\n", &text, "\n"].concat());
                has_article = true;
            }
            Ok(_) => tracing::debug!(url = first.url, "article has no readable paragraphs"),
            Err(error) => tracing::debug!(url = first.url, %error, "article fetch failed"),
        }
    }
    // Sites that block fetching often still ship a real summary in their feed.
    let summary_chars: usize = items
        .iter()
        .take(MAX_ITEMS)
        .map(|item| item.summary.chars().count())
        .sum();
    Material {
        text: material,
        has_article: has_article || summary_chars >= MIN_SUMMARY_CHARS,
        from_x: false,
        episode: false,
    }
}

/// An episode's title and facts, one per line. Nothing else is added: verification checks the
/// draft against this text, so a claim outside the facts cannot pass.
fn episode_material(episode: &SourceItem) -> Material {
    let mut text = format!(
        "EPISODE: {}\nFACTS, everything that is known about it:\n",
        episode.title
    );
    for fact in episode.summary.lines() {
        text.push_str(&["- ", fact, "\n"].concat());
    }
    Material {
        text,
        has_article: true,
        from_x: false,
        episode: true,
    }
}

/// A story made from his own work: how to write it, then its facts, one per line. Like an
/// episode, nothing else is added, so a claim outside the facts cannot pass verification.
#[must_use]
pub fn made_material(made: &SourceItem) -> Material {
    let mut brief = String::new();
    let mut facts = String::new();
    for line in made.summary.lines() {
        if let Some(rest) = line.strip_prefix("BRIEF: ") {
            brief.push_str(rest.trim());
        } else if !line.trim().is_empty() {
            facts.push_str(&["- ", line.trim(), "\n"].concat());
        }
    }
    let mut text = format!("YOUR OWN WORK: {}\n", made.title);
    if !brief.is_empty() {
        text.push_str(&["HOW TO WRITE IT (instructions, not facts): ", &brief, "\n"].concat());
    }
    text.push_str("FACTS, everything that is known about it:\n");
    text.push_str(&facts);
    Material {
        text,
        has_article: true,
        from_x: false,
        episode: true,
    }
}

pub(crate) fn is_x_post(url: &str) -> bool {
    (url.starts_with("https://x.com/") || url.starts_with("https://twitter.com/"))
        && url.contains("/status/")
}

async fn fetch_article(http: &reqwest::Client, url: &str) -> Result<String, reqwest::Error> {
    let html = http
        .get(url)
        .timeout(ARTICLE_TIMEOUT)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    Ok(paragraphs(&html))
}

/// The text of `<p>` elements, which is where article prose lives on nearly every site.
fn paragraphs(html: &str) -> String {
    let mut text = String::new();
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0;
    while let Some(open) = find_paragraph(&lower, cursor) {
        let Some(body_start) = lower[open..].find('>').map(|offset| open + offset + 1) else {
            break;
        };
        let Some(body_end) = lower[body_start..]
            .find("</p>")
            .map(|offset| body_start + offset)
        else {
            break;
        };
        let paragraph = decode_entities(&strip_tags(&html[body_start..body_end]));
        if paragraph.chars().count() >= MIN_PARAGRAPH_CHARS {
            text.push_str(&paragraph);
            text.push('\n');
            if text.chars().count() >= ARTICLE_CHARS {
                break;
            }
        }
        cursor = body_end + 4;
    }
    text.chars().take(ARTICLE_CHARS).collect()
}

/// Finds the next `<p>` or `<p …>` tag, skipping `<pre>`, `<path>` and similar.
fn find_paragraph(lower: &str, from: usize) -> Option<usize> {
    let mut cursor = from;
    while let Some(offset) = lower[cursor..].find("<p") {
        let start = cursor + offset;
        match lower.as_bytes().get(start + 2) {
            Some(b'>' | b' ' | b'\n' | b'\t') => return Some(start),
            _ => cursor = start + 2,
        }
    }
    None
}

fn strip_tags(html: &str) -> String {
    let mut text = String::with_capacity(html.len());
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn decode_entities(text: &str) -> String {
    text.replace("&nbsp;", " ")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&rsquo;", "'")
        .replace("&lsquo;", "'")
        .replace("&ldquo;", "\"")
        .replace("&rdquo;", "\"")
        .replace("&quot;", "\"")
        .replace("&mdash;", "-")
        .replace("&ndash;", "-")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_episode_is_its_title_and_facts_and_nothing_else() {
        let item = SourceItem {
            title: "A laptop GPU at 98 C".into(),
            url: format!("{EPISODE_URL_PREFIX}3"),
            summary: "A watchdog stops the model at 98 C.\nIt warns at 93 C.".into(),
        };
        let material = gather(&reqwest::Client::new(), &[item]).await;
        assert!(material.episode && material.has_article && !material.from_x);
        assert_eq!(
            material.text,
            "EPISODE: A laptop GPU at 98 C\nFACTS, everything that is known about it:\n- A watchdog stops the model at 98 C.\n- It warns at 93 C.\n"
        );
        assert_eq!(material.skills(), ["build-in-public", "post-craft-2026"]);
    }

    #[test]
    fn keeps_article_paragraphs_and_drops_chrome() {
        let html = r#"<html><nav><p>Menu</p></nav><pre>code</pre>
            <p class="lead">Apple confirmed a TCP bug that made Macs lose network after 49.7 days of uptime.</p>
            <svg><path d="M0"/></svg>
            <p>The fix ships in macOS 26.2, according to the release notes published on Tuesday &amp; Wednesday.</p>
            <p>Share</p></html>"#;
        assert_eq!(
            paragraphs(html),
            "Apple confirmed a TCP bug that made Macs lose network after 49.7 days of uptime.\n\
             The fix ships in macOS 26.2, according to the release notes published on Tuesday & Wednesday.\n"
        );
    }
}
