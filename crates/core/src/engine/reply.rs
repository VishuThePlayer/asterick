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
use crate::privacy;
use crate::skills::SkillLibrary;
use crate::store::{OwnHandle, ReadPurpose, Store, StoreError};
use crate::xlab::{Post, Timeline};

const REPLY: &str = include_str!("../../prompts/reply.md");
/// The skill the reply writer follows.
const REPLY_SKILL: &str = "reply-on-big-accounts";
const REPLY_TOKENS: u32 = 700;
const EXISTING_REPLIES: usize = 8;
const SEARCH_RESULTS: usize = 4;
/// Posts with fewer replies than this have no thread worth a tab read.
const THREAD_READ_FROM: u64 = 5;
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

/// Reply options for a pasted link. Nothing is stored: the caller keeps the options it keeps.
pub async fn suggest(
    model: &dyn ModelClient,
    bridge: &BridgeClient,
    store: &Store,
    skills: &SkillLibrary,
    handle: &OwnHandle,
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
    let others = thread_replies(&page, id);
    generate(model, bridge, store, skills, handle, post, &others).await
}

/// Replies for a post found by the reply loop. The thread is read only when the post has enough
/// replies for there to be something to avoid repeating. Nothing is stored here: the caller saves
/// the options it keeps together with the end of its task.
pub async fn suggest_for_candidate(
    model: &dyn ModelClient,
    bridge: &BridgeClient,
    store: &Store,
    skills: &SkillLibrary,
    handle: &OwnHandle,
    post_id: &str,
) -> Result<Suggestions, ReplyError> {
    let post = store
        .candidate_post(post_id.to_owned())
        .await?
        .ok_or(ReplyError::PostMissing)?;
    let others = if post
        .replies
        .is_some_and(|replies| replies >= THREAD_READ_FROM)
    {
        let url = format!("https://x.com/{}/status/{post_id}", post.handle);
        let page = bridge
            .read_timeline(XRead::by_user(ReadPurpose::ReplyThread), &url, 1, false)
            .await?;
        thread_replies(&page, post_id)
    } else {
        Vec::new()
    };
    generate(model, bridge, store, skills, handle, &post, &others).await
}

/// `(handle, text)` of the replies already under the post.
fn thread_replies(page: &Timeline, id: &str) -> Vec<(String, String)> {
    page.posts
        .iter()
        .filter(|other| other.id != id && !other.text.is_empty())
        .take(EXISTING_REPLIES)
        .map(|other| (other.handle.clone(), other.text.clone()))
        .collect()
}

async fn generate(
    model: &dyn ModelClient,
    bridge: &BridgeClient,
    store: &Store,
    skills: &SkillLibrary,
    handle: &OwnHandle,
    post: &Post,
    others: &[(String, String)],
) -> Result<Suggestions, ReplyError> {
    let id = post.id.as_str();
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
    for (other, text) in others {
        prompt.push_str(&["- @", other, ": ", text, "\n"].concat());
    }
    prompt.push_str("\nCONTEXT FROM WEB SEARCH\n");
    for result in context.iter().take(SEARCH_RESULTS) {
        prompt.push_str(&["- ", &result.title, ": ", &result.snippet, "\n"].concat());
    }
    let learned = store.reply_examples(handle.clone()).await?;
    let mut system = [REPLY, &skills.playbooks(&[REPLY_SKILL])].concat();
    if !learned.is_empty() {
        system.push_str("\n\n## What has worked for him\n");
        system.push_str(&learned);
    }
    let messages = [
        Message::System { content: system },
        Message::User { content: prompt },
    ];
    let reply: Reply = complete_json(model, &messages, REPLY_TOKENS).await?;

    let mut known = store.recent_post_texts(COPY_WINDOW).await?;
    known.push((post.id.clone(), post.text.clone()));
    let corpus = Corpus::new(known.iter().map(|(id, text)| (id.as_str(), text.as_str())));
    let never = store.never_mention().await?;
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
        let verdict = checks::check_style(&suggestion.text)
            .map_err(|reason| reason.to_string())
            .and_then(|()| privacy::violation(&suggestion.text, &never).map_or(Ok(()), Err));
        match verdict {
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
                reason,
            }),
        }
    }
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
#[must_use]
pub fn status_id(url: &str) -> Option<&str> {
    let rest = url.split("/status/").nth(1)?;
    let id = rest.split(|c: char| !c.is_ascii_digit()).next()?;
    let host_ok = url.contains("://x.com/")
        || url.contains("://twitter.com/")
        || url.contains("://www.x.com/");
    (host_ok && !id.is_empty()).then_some(id)
}

#[cfg(test)]
pub(crate) mod tests {
    use async_trait::async_trait;
    use chrono::Utc;
    use futures_util::stream;
    use serde_json::json;
    use wiremock::matchers::{body_partial_json, method};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};

    /// Answers every request with one reply option.
    pub(crate) struct Replier;

    #[async_trait]
    impl ModelClient for Replier {
        async fn chat(&self, _request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let reply = json!({"replies": [
                {"kind": "question", "text": "does it still fall over on arm64 builds?"}
            ]});
            let events = [
                Ok(ChatEvent::TextDelta(reply.to_string())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    /// A store holding one fresh post with `replies` replies, and an extension that answers
    /// searches and thread reads.
    pub(crate) async fn setup(replies: u64) -> (Store, MockServer) {
        let store = Store::open_in_memory().unwrap();
        store
            .seed_authors(vec![("xenovacom", true)], "me".into())
            .await
            .unwrap();
        candidate(&store, "77", replies).await;
        let server = MockServer::start().await;
        let thread = json!({"captured_at": Utc::now(), "profile_followers": null,
            "stopped_by_wall": false, "via": "page", "posts": []});
        Mock::given(method("POST"))
            .and(body_partial_json(json!({"tool": "x_read_timeline"})))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"text": thread.to_string(), "isError": false})),
            )
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(body_partial_json(json!({"tool": "web_search"})))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"text": "[]", "isError": false})),
            )
            .mount(&server)
            .await;
        (store, server)
    }

    /// A fresh post by `xenovacom`, found 15 minutes after it was written.
    pub(crate) async fn candidate(store: &Store, id: &str, replies: u64) {
        let post = json!({
            "id": id, "handle": "xenovacom", "author": "Xenova",
            "created_at": Utc::now() - TimeDelta::minutes(15), "text": "we shipped webgpu support",
            "replies": replies, "reposts": 0, "likes": 4, "bookmarks": null, "views": 800,
            "media_type": "none", "has_link": false, "is_repost": false, "is_reply": false,
            "quoted_id": null, "is_ad": false
        });
        let page = serde_json::from_value(json!({
            "page": "https://x.com/xenovacom", "captured_at": Utc::now(),
            "profile_followers": 4000, "stopped_by_wall": false, "posts": [post],
        }))
        .unwrap();
        store
            .record_author_page(
                "xenovacom".into(),
                page,
                "me".into(),
                TimeDelta::minutes(90),
            )
            .await
            .unwrap();
    }

    async fn thread_reads(server: &MockServer) -> usize {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|request| String::from_utf8_lossy(&request.body).contains("x_read_timeline"))
            .count()
    }

    #[tokio::test]
    async fn a_post_with_few_replies_is_suggested_for_without_reading_x() {
        let (store, server) = setup(4).await;
        let bridge =
            BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone());
        let suggestions = suggest_for_candidate(
            &Replier,
            &bridge,
            &store,
            &SkillLibrary::empty(),
            &"me".into(),
            "77",
        )
        .await
        .unwrap();
        assert_eq!(suggestions.replies.len(), 1);
        assert!(suggestions.replies[0].intent_url.contains("in_reply_to=77"));
        assert_eq!(thread_reads(&server).await, 0);
        assert_eq!(store.x_read_meter().await.unwrap().total, 0);
    }

    #[tokio::test]
    async fn a_post_with_five_replies_has_its_thread_read_once_for_the_user() {
        let (store, server) = setup(5).await;
        let bridge =
            BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone());
        suggest_for_candidate(
            &Replier,
            &bridge,
            &store,
            &SkillLibrary::empty(),
            &"me".into(),
            "77",
        )
        .await
        .unwrap();
        assert_eq!(thread_reads(&server).await, 1);
        let meter = store.x_read_meter().await.unwrap();
        assert_eq!((meter.total, meter.scheduled), (1, 0));
    }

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
