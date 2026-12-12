//! xAI's X Search tool: the second way to find recent posts for a saved search. The query goes to
//! `api.x.ai/v1/responses` with the `x_search` tool on, and the model answers with the posts it
//! found as a JSON list. xAI bills per post fetched, so the call reports how many it fetched and
//! the search watch keeps a daily cap on that (see `engine::search`).
//!
//! The key is read from `XAI_API_KEY` and is never printed, logged or stored.

use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, Utc};
use serde_json::{Value, json};

use crate::providers::read_key;
use crate::xlab::Post;

pub const KEY_ENV: &str = "XAI_API_KEY";
const ENDPOINT: &str = "https://api.x.ai/v1/responses";
const TIMEOUT: Duration = Duration::from_secs(120);
const TWITTER_EPOCH_MS: i64 = 1_288_834_974_657;

/// Which posts of a search to ask for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Newest first.
    Latest,
    /// What X ranks highest.
    Top,
}

#[derive(Debug, thiserror::Error)]
pub enum XaiError {
    #[error("xAI unreachable: {0}")]
    Transport(#[from] reqwest::Error),
    #[error("xAI answered {status}: {body}")]
    Status { status: u16, body: String },
    #[error("unexpected xAI answer: {0}")]
    Decode(String),
}

/// What one call found and what it cost.
#[derive(Debug, Default)]
pub struct Found {
    pub posts: Vec<Post>,
    /// From the response's usage: what xAI bills the call on.
    pub posts_fetched: u32,
    pub profiles_fetched: u32,
}

/// Builds the request. The query keeps X's own operators (`min_faves:20 lang:en`), which the
/// tool's keyword search understands; `since` keeps the search to today's posts.
#[must_use]
pub fn request(model: &str, query: &str, mode: Mode, limit: u32, since: NaiveDate) -> Value {
    let order = match mode {
        Mode::Latest => "Latest",
        Mode::Top => "Top",
    };
    let input = format!(
        "Search X with this exact query, keeping its operators as written: {query}\n\
         Use the {order} tab and return at most {limit} posts that match. Skip replies, reposts \
         and ads. Answer with only a JSON array and no other text. Each item has: \"id\" (the \
         post's status id as a string), \"handle\" (without @), \"name\", \"text\" (the full \
         text), \"created_at\" (ISO 8601), \"likes\", \"replies\", \"reposts\", \"views\" \
         (numbers, or null when unknown), \"followers\" (the author's followers, or null) and \
         \"url\". Never invent a post: if nothing matches, answer []."
    );
    json!({
        "model": model,
        "input": input,
        "tools": [{ "type": "x_search", "from_date": since.to_string() }],
        "max_turns": 2,
        "store": false,
    })
}

/// A post's creation time, which is in its id.
#[must_use]
pub fn created_at_of(id: &str) -> Option<DateTime<Utc>> {
    let id: i64 = id.parse().ok()?;
    DateTime::from_timestamp_millis((id >> 22) + TWITTER_EPOCH_MS)
}

fn number(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.replace(',', "").trim().parse().ok(),
        _ => None,
    }
}

/// The text of the message the model wrote.
fn answer_text(response: &Value) -> String {
    response["output"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["type"] == "message")
        .flat_map(|item| item["content"].as_array().into_iter().flatten())
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

/// The JSON array in an answer, which may sit inside a code fence or after a sentence.
fn list_in(text: &str) -> Option<Vec<Value>> {
    let (start, end) = (text.find('[')?, text.rfind(']')?);
    serde_json::from_str(text.get(start..=end)?).ok()
}

fn post_from(item: &Value) -> Option<Post> {
    let id = item["id"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| item["id"].as_u64().map(|id| id.to_string()))?;
    // A real status id is a long number; anything else is the model's invention.
    let created_at =
        created_at_of(&id).filter(|_| id.len() >= 15 && id.chars().all(|c| c.is_ascii_digit()))?;
    let handle = item["handle"]
        .as_str()?
        .trim()
        .trim_start_matches('@')
        .to_owned();
    let text = item["text"].as_str()?.trim().to_owned();
    if handle.is_empty() || text.is_empty() {
        return None;
    }
    Some(Post {
        id,
        author: item["name"].as_str().unwrap_or_default().trim().to_owned(),
        handle,
        // The id says when the post was made; the model's own time is not trusted over it.
        created_at: Some(created_at),
        text,
        replies: number(item.get("replies")),
        reposts: number(item.get("reposts")),
        likes: number(item.get("likes")),
        views: number(item.get("views")),
        media_type: "none".to_owned(),
        author_followers: number(item.get("followers")),
        ..Post::default()
    })
}

/// Reads the answer: the posts it lists and what the call fetched.
///
/// # Errors
/// The answer holds no JSON list.
pub fn parse(response: &Value) -> Result<Found, XaiError> {
    let text = answer_text(response);
    let items = list_in(&text).ok_or_else(|| {
        XaiError::Decode(format!(
            "no list of posts in the answer ({} characters)",
            text.len()
        ))
    })?;
    let mut posts: Vec<Post> = Vec::new();
    for post in items.iter().filter_map(post_from) {
        if !posts.iter().any(|seen| seen.id == post.id) {
            posts.push(post);
        }
    }
    let usage = &response["usage"]["server_side_tool_usage_details"];
    let fetched = |name| u32::try_from(number(usage.get(name)).unwrap_or(0)).unwrap_or(u32::MAX);
    Ok(Found {
        // A call that reports no usage is still counted for what it returned.
        posts_fetched: fetched("x_posts_fetched")
            .max(u32::try_from(posts.len()).unwrap_or(u32::MAX)),
        profiles_fetched: fetched("x_users_fetched"),
        posts,
    })
}

/// The client for xAI's responses endpoint. It has no `Debug`, so the key cannot reach a log.
#[derive(Clone)]
pub struct XaiClient {
    http: reqwest::Client,
    endpoint: Arc<str>,
    key: Arc<str>,
    model: Arc<str>,
}

impl XaiClient {
    /// The client for the key in `XAI_API_KEY`, or `None` when it is not set.
    #[must_use]
    pub fn from_env(http: reqwest::Client, model: &str) -> Option<Self> {
        let key = read_key(KEY_ENV)?;
        let key = key.trim();
        (!key.is_empty()).then(|| Self::new(http, ENDPOINT, key, model))
    }

    #[must_use]
    pub fn new(http: reqwest::Client, endpoint: &str, key: &str, model: &str) -> Self {
        Self {
            http,
            endpoint: endpoint.into(),
            key: key.into(),
            model: model.into(),
        }
    }

    #[must_use]
    pub fn model(&self) -> &str {
        &self.model
    }

    /// Runs one search.
    ///
    /// # Errors
    /// The call failed, xAI refused it, or its answer held no list of posts.
    pub async fn search(
        &self,
        query: &str,
        mode: Mode,
        limit: u32,
        now: DateTime<Utc>,
    ) -> Result<Found, XaiError> {
        // The posts of the last hours may belong to yesterday's UTC date.
        let since = (now - chrono::TimeDelta::hours(3)).date_naive();
        let response = self
            .http
            .post(&*self.endpoint)
            .timeout(TIMEOUT)
            .bearer_auth(&*self.key)
            .json(&request(&self.model, query, mode, limit, since))
            .send()
            .await?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(XaiError::Status {
                status: status.as_u16(),
                body: body.chars().take(300).collect(),
            });
        }
        let body: Value = response.json().await?;
        parse(&body)
    }
}

#[cfg(test)]
mod tests {
    use wiremock::matchers::{bearer_token, body_partial_json, method};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;

    /// A status id as long and as plausible as a real one.
    const FRESH: &str = "2000000000000000000";

    fn answer(text: &str, posts: u64, users: u64) -> Value {
        json!({
            "output": [
                { "type": "custom_tool_call", "name": "x_keyword_search" },
                { "type": "message", "content": [{ "type": "output_text", "text": text }] }
            ],
            "usage": { "server_side_tool_usage_details": {
                "x_search_calls": 1, "x_posts_fetched": posts, "x_users_fetched": users
            } }
        })
    }

    #[test]
    fn the_request_asks_for_the_query_as_written_with_the_x_search_tool() {
        let since = NaiveDate::from_ymd_opt(2026, 12, 12).unwrap();
        let body = request(
            "grok-4.7",
            "local llm min_faves:20 lang:en",
            Mode::Latest,
            15,
            since,
        );
        assert_eq!(body["model"], "grok-4.7");
        assert_eq!(body["tools"][0]["type"], "x_search");
        assert_eq!(body["tools"][0]["from_date"], "2026-12-12");
        let input = body["input"].as_str().unwrap();
        assert!(input.contains("local llm min_faves:20 lang:en"));
        assert!(input.contains("Latest") && input.contains("at most 15"));
        let top = request("m", "q", Mode::Top, 5, since);
        assert!(top["input"].as_str().unwrap().contains("Top tab"));
    }

    #[test]
    fn the_answer_becomes_posts_with_their_counts_and_the_call_its_cost() {
        let text = format!(
            "```json\n[{{\"id\":\"{FRESH}\",\"handle\":\"@alice\",\"name\":\"Alice\",\"text\":\"Qwen runs on my laptop\",\
             \"created_at\":\"1999-01-01T00:00:00Z\",\"likes\":\"1,204\",\"replies\":12,\"reposts\":null,\
             \"views\":50000,\"followers\":8000,\"url\":\"https://x.com/alice/status/{FRESH}\"}},\
             {{\"id\":\"{FRESH}\",\"handle\":\"alice\",\"text\":\"a repeat\"}},\
             {{\"id\":\"12\",\"handle\":\"bob\",\"text\":\"an invented id\"}},\
             {{\"id\":\"2000000000000000001\",\"handle\":\"carol\",\"text\":\"\"}}]\n```"
        );
        let found = parse(&answer(&text, 44, 3)).unwrap();
        assert_eq!((found.posts_fetched, found.profiles_fetched), (44, 3));
        let [post] = found.posts.as_slice() else {
            panic!("{:?}", found.posts);
        };
        assert_eq!(
            (post.handle.as_str(), post.author.as_str()),
            ("alice", "Alice")
        );
        assert_eq!(
            (post.likes, post.replies, post.reposts),
            (Some(1204), Some(12), None)
        );
        assert_eq!(
            (post.views, post.author_followers),
            (Some(50_000), Some(8000))
        );
        // The time comes from the id, not from what the model wrote.
        assert_eq!(post.created_at, created_at_of(FRESH));
        assert!(post.created_at.unwrap().timestamp() > 1_600_000_000);
    }

    #[test]
    fn an_empty_list_is_no_posts_and_prose_is_an_error() {
        let found = parse(&answer("Nothing matched. []", 0, 0)).unwrap();
        assert!(found.posts.is_empty());
        assert!(matches!(
            parse(&answer("I could not search X.", 0, 0)),
            Err(XaiError::Decode(_))
        ));
        // With no usage in the answer the posts returned are what is counted.
        let text = format!("[{{\"id\":\"{FRESH}\",\"handle\":\"a\",\"text\":\"t\"}}]");
        let bare = json!({ "output": [{ "type": "message", "content": [{ "text": text }] }] });
        assert_eq!(parse(&bare).unwrap().posts_fetched, 1);
    }

    #[tokio::test]
    async fn a_search_sends_the_key_as_a_bearer_token_and_reports_a_refusal() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(bearer_token("secret"))
            .and(body_partial_json(
                json!({ "tools": [{ "type": "x_search" }] }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(answer("[]", 2, 0)))
            .mount(&server)
            .await;
        let client = XaiClient::new(reqwest::Client::new(), &server.uri(), "secret", "grok-4.7");
        let found = client
            .search("rust", Mode::Latest, 10, Utc::now())
            .await
            .unwrap();
        assert_eq!(found.posts_fetched, 2);

        let wrong = XaiClient::new(reqwest::Client::new(), &server.uri(), "other", "grok-4.7");
        let refused = wrong.search("rust", Mode::Latest, 10, Utc::now()).await;
        assert!(matches!(refused, Err(XaiError::Status { status: 404, .. })));
    }
}
