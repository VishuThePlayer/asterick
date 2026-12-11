//! Reply suggestions for someone else's post. The user picks one and sends it from X's own
//! compose window; nothing here posts.

use chrono::TimeDelta;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::checks;
use super::dedupe::Corpus;
use super::write::{WriteError, complete_json};
use crate::bridge::{BridgeClient, BridgeError, XRead};
use crate::model::{Message, ModelClient};
use crate::store::{ReadPurpose, Store, StoreError};
use crate::xlab::Post;

const REPLY: &str = include_str!("../../prompts/reply.md");
const REPLY_TOKENS: u32 = 700;
const EXISTING_REPLIES: usize = 8;
const SEARCH_RESULTS: usize = 4;
const INTENT_URL: &str = "https://x.com/intent/post";
/// Stored posts a suggestion is compared with for copied wording.
const COPY_WINDOW: TimeDelta = TimeDelta::days(30);

#[derive(Debug, Clone, Deserialize)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Debug, Serialize)]
pub struct Suggestions {
    pub post: PostPreview,
    pub replies: Vec<Suggestion>,
    pub rejected: Vec<RejectedReply>,
}

#[derive(Debug, Serialize)]
pub struct PostPreview {
    pub id: String,
    pub handle: String,
    pub text: String,
    pub views: Option<u64>,
    pub replies: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Suggestion {
    pub kind: String,
    pub text: String,
    /// X's reply composer, prefilled; filled in after the checks pass.
    #[serde(default)]
    pub intent_url: String,
}

#[derive(Debug, Serialize)]
pub struct RejectedReply {
    pub text: String,
    pub reason: String,
}

#[derive(Deserialize)]
struct Reply {
    replies: Vec<Suggestion>,
}

#[derive(Debug, thiserror::Error)]
pub enum ReplyError {
    #[error("not an X post link: {0}")]
    NotAPost(String),
    #[error(transparent)]
    Bridge(#[from] BridgeError),
    #[error("the post was not found on the page; it may be deleted or private")]
    PostMissing,
    #[error(transparent)]
    Write(#[from] WriteError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("cannot build the reply link: {0}")]
    Url(#[from] url::ParseError),
}

/// Runs a web search in the user's browser through the extension.
pub async fn web_search(
    bridge: &BridgeClient,
    query: &str,
) -> Result<Vec<SearchResult>, BridgeError> {
    bridge.call("web_search", json!({ "query": query })).await
}

pub async fn suggest(
    model: &dyn ModelClient,
    bridge: &BridgeClient,
    store: &Store,
    handle: &str,
    post_url: &str,
) -> Result<Suggestions, ReplyError> {
    let id = status_id(post_url).ok_or_else(|| ReplyError::NotAPost(post_url.to_owned()))?;
    let page = bridge
        .read_timeline(XRead::by_user(ReadPurpose::ReplyThread), post_url, 1, false)
        .await?;
    let post = page
        .posts
        .iter()
        .find(|post| post.id == id)
        .ok_or(ReplyError::PostMissing)?;
    let others: Vec<&Post> = page
        .posts
        .iter()
        .filter(|other| other.id != id && !other.text.is_empty())
        .take(EXISTING_REPLIES)
        .collect();

    // Context is a bonus: a failed search still leaves the post itself to reply to.
    let query: String = post
        .text
        .split_whitespace()
        .take(12)
        .collect::<Vec<_>>()
        .join(" ");
    let context = match web_search(bridge, &query).await {
        Ok(results) => results,
        Err(error) => {
            tracing::debug!(%error, "reply context search failed");
            Vec::new()
        }
    };

    let mut prompt = format!(
        "POST by @{}\n{}\n\nEXISTING REPLIES\n",
        post.handle, post.text
    );
    for other in &others {
        prompt.push_str(&["- @", &other.handle, ": ", &other.text, "\n"].concat());
    }
    prompt.push_str("\nCONTEXT FROM WEB SEARCH\n");
    for result in context.iter().take(SEARCH_RESULTS) {
        prompt.push_str(&["- ", &result.title, ": ", &result.snippet, "\n"].concat());
    }
    let learned = store.reply_examples(handle.to_owned()).await?;
    let system = if learned.is_empty() {
        REPLY.to_owned()
    } else {
        [REPLY, "\n\n## What has worked for him\n", &learned].concat()
    };
    let messages = [
        Message::System { content: system },
        Message::User { content: prompt },
    ];
    let reply: Reply = complete_json(model, &messages, REPLY_TOKENS).await?;

    let mut known = store.recent_post_texts(COPY_WINDOW).await?;
    known.push((post.id.clone(), post.text.clone()));
    let corpus = Corpus::new(known.iter().map(|(id, text)| (id.as_str(), text.as_str())));
    let mut replies = Vec::new();
    let mut rejected = Vec::new();
    for mut suggestion in reply.replies {
        if let Some(copied) = corpus.copied_from(&suggestion.text) {
            tracing::info!(post = copied, "dropped a reply that copies a stored post");
            rejected.push(RejectedReply {
                text: suggestion.text,
                reason: "copies wording from an existing post".to_owned(),
            });
            continue;
        }
        match checks::check_style(&suggestion.text) {
            Ok(()) => {
                suggestion.intent_url = url::Url::parse_with_params(
                    INTENT_URL,
                    [("in_reply_to", id), ("text", suggestion.text.as_str())],
                )?
                .into();
                replies.push(suggestion);
            }
            Err(reason) => rejected.push(RejectedReply {
                text: suggestion.text,
                reason: reason.to_string(),
            }),
        }
    }
    let kept = replies
        .iter()
        .map(|reply| (reply.kind.clone(), reply.text.clone()))
        .collect();
    store.save_reply_suggestions(post.id.clone(), kept).await?;
    Ok(Suggestions {
        post: PostPreview {
            id: post.id.clone(),
            handle: post.handle.clone(),
            text: post.text.clone(),
            views: post.views,
            replies: post.replies,
        },
        replies,
        rejected,
    })
}

/// The numeric status ID of an x.com or twitter.com post URL.
fn status_id(url: &str) -> Option<&str> {
    let rest = url.split("/status/").nth(1)?;
    let id = rest.split(|c: char| !c.is_ascii_digit()).next()?;
    let host_ok = url.contains("://x.com/")
        || url.contains("://twitter.com/")
        || url.contains("://www.x.com/");
    (host_ok && !id.is_empty()).then_some(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_status_ids_from_post_links() {
        assert_eq!(
            status_id("https://x.com/_igmoni/status/2130492126245118110"),
            Some("2130492126245118110")
        );
        assert_eq!(status_id("https://x.com/a/status/123?s=20"), Some("123"));
        assert_eq!(status_id("https://example.com/a/status/123"), None);
        assert_eq!(status_id("https://x.com/_igmoni"), None);
    }
}
