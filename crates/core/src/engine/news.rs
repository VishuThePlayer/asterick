//! Fetching news from feeds and Hacker News, and deciding when two items are one story.

use std::collections::HashSet;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Deserialize;
use url::Url;

use super::seen::{self, Seen};
use crate::bridge::{BridgeClient, BridgeError, XRead};
use crate::store::ReadPurpose;
use crate::xlab::{Post, Timeline};

const SUMMARY_CHARS: usize = 500;
const HACKER_NEWS_FRONT_PAGE: &str = "https://hn.algolia.com/api/v1/search?tags=front_page";
const X_TITLE_CHARS: usize = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceKind {
    /// RSS or Atom, including company blogs and GitHub `releases.atom` feeds.
    Feed,
    /// The Hacker News front page; `url` is ignored.
    HackerNews,
    /// An X profile or list page, read through the browser extension.
    X,
}

#[derive(Debug, Clone)]
pub struct Source {
    pub kind: SourceKind,
    pub url: String,
    pub every: Duration,
}

impl Source {
    #[must_use]
    pub fn label(&self) -> &str {
        match self.kind {
            SourceKind::Feed | SourceKind::X => &self.url,
            SourceKind::HackerNews => "hacker_news",
        }
    }
}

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

#[derive(Debug, thiserror::Error)]
pub enum FetchError {
    #[error("request failed: {0}")]
    Http(#[from] reqwest::Error),
    #[error("not a valid feed: {0}")]
    Feed(#[from] feed_rs::parser::ParseFeedError),
    #[error("unexpected Hacker News response: {0}")]
    HackerNews(#[from] serde_json::Error),
    #[error(transparent)]
    Bridge(#[from] BridgeError),
    #[error("X showed a login wall or rate-limit notice")]
    XWall,
}

/// What one fetch of a source brought back.
#[derive(Debug)]
pub struct Fetched {
    pub items: Vec<NewsItem>,
    /// Accounts an X source reposted: candidates for the user to start watching.
    pub reposted: Vec<String>,
}

impl From<Vec<NewsItem>> for Fetched {
    fn from(items: Vec<NewsItem>) -> Self {
        Self {
            items,
            reposted: Vec::new(),
        }
    }
}

pub async fn fetch(
    http: &reqwest::Client,
    bridge: &BridgeClient,
    source: &Source,
) -> Result<Fetched, FetchError> {
    let now = Utc::now();
    Ok(match source.kind {
        SourceKind::Feed => parse_feed(source.label(), &get(http, &source.url).await?, now)?.into(),
        SourceKind::HackerNews => {
            parse_hacker_news(&get(http, HACKER_NEWS_FRONT_PAGE).await?, now)?.into()
        }
        SourceKind::X => fetch_x(bridge, source).await?,
    })
}

async fn get(http: &reqwest::Client, url: &str) -> Result<Vec<u8>, reqwest::Error> {
    Ok(http
        .get(url)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?
        .to_vec())
}

/// Original posts from an X page become news items: the post is both headline and source text.
async fn fetch_x(bridge: &BridgeClient, source: &Source) -> Result<Fetched, FetchError> {
    // Only the newest posts matter for news, so the page is read without a tab or scrolling. A
    // source with no tab-free read is skipped, not opened in a tab.
    let timeline = bridge
        .read_timeline(XRead::scheduled(ReadPurpose::News), &source.url, 0, true)
        .await?;
    if timeline.stopped_by_wall {
        return Err(FetchError::XWall);
    }
    let mut reposted: Vec<String> = Vec::new();
    for post in timeline
        .posts
        .iter()
        .filter(|post| post.is_repost && !post.is_ad)
    {
        if !reposted
            .iter()
            .any(|seen| seen.eq_ignore_ascii_case(&post.handle))
        {
            reposted.push(post.handle.clone());
        }
    }
    Ok(Fetched {
        items: x_items(source.label(), timeline),
        reposted,
    })
}

fn x_items(source: &str, timeline: Timeline) -> Vec<NewsItem> {
    timeline
        .posts
        .into_iter()
        .filter(|post| {
            !post.is_reply && !post.is_repost && !post.is_ad && !post.text.trim().is_empty()
        })
        .map(|post| x_item(source, &post, &seen::unseen(&post), timeline.captured_at))
        .collect()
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

fn parse_feed(source: &str, body: &[u8], now: DateTime<Utc>) -> Result<Vec<NewsItem>, FetchError> {
    let feed = feed_rs::parser::parse(body)?;
    Ok(feed
        .entries
        .into_iter()
        .filter_map(|entry| {
            let url = entry
                .links
                .first()
                .and_then(|link| canonical_url(&link.href).ok())?;
            let title = entry.title.map(|title| plain_text(&title.content))?;
            let summary = entry
                .summary
                .map(|text| text.content)
                .or_else(|| entry.content.and_then(|content| content.body))
                .map(|html| plain_text(&html))
                .unwrap_or_default();
            Some(NewsItem {
                source: source.to_owned(),
                url,
                title,
                summary,
                points: None,
                published_at: entry
                    .published
                    .or(entry.updated)
                    .and_then(|time| DateTime::from_timestamp(time.timestamp().as_second(), 0)),
                fetched_at: now,
            })
        })
        .collect())
}

#[derive(Deserialize)]
struct HackerNewsPage {
    hits: Vec<HackerNewsHit>,
}

#[derive(Deserialize)]
struct HackerNewsHit {
    #[serde(rename = "objectID")]
    id: String,
    title: Option<String>,
    url: Option<String>,
    points: Option<i64>,
    created_at: Option<DateTime<Utc>>,
}

fn parse_hacker_news(body: &[u8], now: DateTime<Utc>) -> Result<Vec<NewsItem>, FetchError> {
    let page: HackerNewsPage = serde_json::from_slice(body)?;
    Ok(page
        .hits
        .into_iter()
        .filter_map(|hit| {
            let discussion = format!("https://news.ycombinator.com/item?id={}", hit.id);
            let url = hit
                .url
                .and_then(|url| canonical_url(&url).ok())
                .unwrap_or(discussion);
            Some(NewsItem {
                source: "hacker_news".to_owned(),
                url,
                title: hit.title?,
                summary: String::new(),
                points: hit.points,
                published_at: hit.created_at,
                fetched_at: now,
            })
        })
        .collect())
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

/// Feed summaries are HTML; keep the readable text, capped in length.
fn plain_text(html: &str) -> String {
    let mut text = String::with_capacity(html.len());
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => {
                in_tag = false;
                text.push(' ');
            }
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ").chars().take(SUMMARY_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use wiremock::matchers::method;
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;

    const RSS: &str = r#"<?xml version="1.0"?>
        <rss version="2.0"><channel><title>Blog</title>
          <item>
            <title>Claude gets a new tool</title>
            <link>https://example.com/post/?utm_source=rss#top</link>
            <description>&lt;p&gt;It can &lt;b&gt;now&lt;/b&gt; browse.&lt;/p&gt;</description>
            <pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate>
          </item>
          <item><description>no title, skipped</description><link>https://example.com/x</link></item>
        </channel></rss>"#;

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

    #[tokio::test]
    async fn fetches_and_parses_a_feed() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_body_string(RSS))
            .mount(&server)
            .await;
        let source = Source {
            kind: SourceKind::Feed,
            url: server.uri(),
            every: Duration::from_secs(60),
        };
        let bridge = BridgeClient::new(reqwest::Client::new(), server.uri());
        let items = fetch(&reqwest::Client::new(), &bridge, &source)
            .await
            .unwrap()
            .items;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].url, "https://example.com/post");
        assert_eq!(items[0].title, "Claude gets a new tool");
        assert_eq!(items[0].summary, "It can now browse.");
        assert!(items[0].published_at.is_some());
    }

    #[test]
    fn hacker_news_falls_back_to_the_discussion_link() {
        let body = br#"{"hits":[
            {"objectID":"1","title":"Show HN: a harness","url":null,"points":120,
             "created_at":"2026-12-09T10:00:00Z"},
            {"objectID":"2","title":"Rust 2027","url":"https://blog.rust-lang.org/x","points":300,
             "created_at":"2026-12-09T09:00:00Z"},
            {"objectID":"3","title":null,"url":null,"points":1,"created_at":null}
        ]}"#;
        let items = parse_hacker_news(body, Utc::now()).unwrap();
        let urls: Vec<&str> = items.iter().map(|item| item.url.as_str()).collect();
        assert_eq!(
            urls,
            [
                "https://news.ycombinator.com/item?id=1",
                "https://blog.rust-lang.org/x"
            ]
        );
        assert_eq!(items[1].points, Some(300));
    }

    #[test]
    fn x_posts_become_news_items_without_replies_or_reposts() {
        let timeline: Timeline = serde_json::from_str(
            r#"{"captured_at":"2026-12-10T08:00:00Z","profile_followers":100,"stopped_by_wall":false,
                "posts":[
                  {"id":"1","handle":"AnthropicAI","created_at":"2026-12-10T07:00:00Z",
                   "author":"Anthropic","text":"Claude 6 is here.\nIt writes Rust.","replies":1,"reposts":2,"likes":300,
                   "bookmarks":null,"views":9000,"media_type":"none","has_link":false,
                   "is_repost":false,"is_reply":false,"quoted_id":null,"is_ad":false},
                  {"id":"2","handle":"AnthropicAI","created_at":null,"text":"thanks!","replies":null,
                   "reposts":null,"likes":null,"bookmarks":null,"views":null,"media_type":"none",
                   "has_link":false,"is_repost":false,"is_reply":true,"quoted_id":null,"is_ad":false}]}"#,
        )
        .unwrap();
        let items = x_items("https://x.com/AnthropicAI", timeline);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "@AnthropicAI: Claude 6 is here.");
        assert!(
            items[0]
                .summary
                .starts_with("Anthropic (@AnthropicAI) posted:")
        );
        assert_eq!(items[0].url, "https://x.com/AnthropicAI/status/1");
        assert_eq!(items[0].points, Some(300));
    }

    #[tokio::test]
    async fn an_x_source_is_read_without_a_tab_and_its_reposts_name_accounts_to_suggest() {
        let timeline = serde_json::json!({
            "captured_at": "2026-12-10T08:00:00Z", "profile_followers": 100,
            "stopped_by_wall": false, "via": "html",
            "posts": [
                {"id":"1","handle":"AnthropicAI","author":"Anthropic","created_at":null,"text":"Own news",
                 "replies":null,"reposts":null,"likes":null,"bookmarks":null,"views":null,
                 "media_type":"none","has_link":false,"is_repost":false,"is_reply":false,
                 "quoted_id":null,"is_ad":false},
                {"id":"2","handle":"BigLab","author":"Big Lab","created_at":null,"text":"Theirs",
                 "replies":null,"reposts":null,"likes":null,"bookmarks":null,"views":null,
                 "media_type":"none","has_link":false,"is_repost":true,"is_reply":false,
                 "quoted_id":null,"is_ad":false},
                {"id":"3","handle":"biglab","author":"Big Lab","created_at":null,"text":"Again",
                 "replies":null,"reposts":null,"likes":null,"bookmarks":null,"views":null,
                 "media_type":"none","has_link":false,"is_repost":true,"is_reply":false,
                 "quoted_id":null,"is_ad":false}
            ]
        });
        let server = MockServer::start().await;
        Mock::given(wiremock::matchers::body_partial_json(
            serde_json::json!({"tool": "x_read_timeline", "args": {"fast_only": true, "scrolls": 0}}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            serde_json::json!({"text": timeline.to_string(), "isError": false}),
        ))
        .expect(1)
        .mount(&server)
        .await;
        let source = Source {
            kind: SourceKind::X,
            url: "https://x.com/AnthropicAI".into(),
            every: Duration::from_secs(14_400),
        };
        let bridge = BridgeClient::new(reqwest::Client::new(), server.uri());
        let fetched = fetch(&reqwest::Client::new(), &bridge, &source)
            .await
            .unwrap();
        assert_eq!(fetched.items.len(), 1);
        assert_eq!(fetched.reposted, ["BigLab"]);
    }
}
