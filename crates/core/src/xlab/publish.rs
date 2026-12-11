//! Publishing approved drafts to X.
//!
//! [`ApprovedDraft`] can only be constructed by [`Store::approved_draft`], which returns one only
//! for drafts the user approved, so no code path can publish unapproved text.
//!
//! [`Store::approved_draft`]: crate::store::Store::approved_draft

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::store::DraftId;

/// X's limit for accounts without Premium. X weights URLs and some scripts differently; counting
/// characters is a close approximation for typical posts.
const MAX_CHARS: usize = 280;
const INTENT_URL: &str = "https://x.com/intent/post";

#[derive(Debug)]
pub struct ApprovedDraft {
    pub(crate) id: DraftId,
    pub(crate) text: String,
    /// The first source of the story the draft reacts to, if any.
    pub(crate) source_url: Option<String>,
}

impl ApprovedDraft {
    #[must_use]
    pub fn id(&self) -> DraftId {
        self.id
    }

    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }
}

/// How the post relates to its source. Reply and quote need the source to be an X post.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PublishMode {
    #[default]
    Post,
    Reply,
    Quote,
}

impl PublishMode {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Post => "post",
            Self::Reply => "reply",
            Self::Quote => "quote",
        }
    }

    pub(crate) fn parse(value: &str) -> Option<Self> {
        [Self::Post, Self::Reply, Self::Quote]
            .into_iter()
            .find(|mode| mode.as_str() == value)
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Published {
    /// X's own compose window, prefilled; the user presses Post there.
    AwaitingUser { intent_url: String },
}

#[derive(Debug, thiserror::Error)]
pub enum PublishError {
    #[error("post is {length} characters; the limit is {MAX_CHARS}")]
    TooLong { length: usize },
    #[error("replying or quoting needs a draft whose source is an X post")]
    NoXSource,
    #[error("cannot build the compose link: {0}")]
    Url(#[from] url::ParseError),
}

#[async_trait]
pub trait Publisher: Send + Sync {
    async fn publish(
        &self,
        draft: &ApprovedDraft,
        mode: PublishMode,
    ) -> Result<Published, PublishError>;
}

/// Publishes through X's web intent: no credentials and no automation.
pub struct IntentPublisher;

#[async_trait]
impl Publisher for IntentPublisher {
    async fn publish(
        &self,
        draft: &ApprovedDraft,
        mode: PublishMode,
    ) -> Result<Published, PublishError> {
        let length = draft.text.chars().count();
        if length > MAX_CHARS {
            return Err(PublishError::TooLong { length });
        }
        let mut params = vec![("text", draft.text.as_str())];
        if mode != PublishMode::Post {
            let source = draft.source_url.as_deref().ok_or(PublishError::NoXSource)?;
            let status = x_status_id(source).ok_or(PublishError::NoXSource)?;
            params.push(match mode {
                PublishMode::Reply => ("in_reply_to", status),
                // X renders a post link at the end of the text as a quote of that post.
                PublishMode::Quote | PublishMode::Post => ("url", source),
            });
        }
        let url = url::Url::parse_with_params(INTENT_URL, params)?;
        Ok(Published::AwaitingUser {
            intent_url: url.into(),
        })
    }
}

/// The status id in a link to an X post.
pub(crate) fn x_status_id(url: &str) -> Option<&str> {
    let is_x = url.starts_with("https://x.com/") || url.starts_with("https://twitter.com/");
    let id = url
        .split("/status/")
        .nth(1)?
        .split(|c: char| !c.is_ascii_digit())
        .next()?;
    (is_x && !id.is_empty()).then_some(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    async fn approved(text: &str) -> ApprovedDraft {
        let store = Store::open_in_memory().unwrap();
        let id = store.create_draft(text.into(), None).await.unwrap();
        store.approve_draft(id, text.into()).await.unwrap();
        store.approved_draft(id).await.unwrap()
    }

    #[tokio::test]
    async fn builds_an_encoded_compose_link() {
        let draft = approved("ship it & tell me\n#buildinpublic").await;
        let Published::AwaitingUser { intent_url } = IntentPublisher
            .publish(&draft, PublishMode::Post)
            .await
            .unwrap();
        assert_eq!(
            intent_url,
            "https://x.com/intent/post?text=ship+it+%26+tell+me%0A%23buildinpublic"
        );
    }

    #[tokio::test]
    async fn rejects_posts_over_the_limit() {
        let draft = approved(&"a".repeat(281)).await;
        assert!(matches!(
            IntentPublisher.publish(&draft, PublishMode::Post).await,
            Err(PublishError::TooLong { length: 281 })
        ));
    }

    #[tokio::test]
    async fn replies_and_quotes_target_the_source_post() {
        let store = Store::open_in_memory().unwrap();
        let item = crate::engine::news::NewsItem {
            source: "x".into(),
            url: "https://x.com/AnthropicAI/status/42".into(),
            title: "@AnthropicAI: Claude 6".into(),
            summary: "Claude 6 is here".into(),
            points: None,
            published_at: None,
            fetched_at: chrono::Utc::now(),
        };
        store.record_news(vec![item]).await.unwrap();
        let story_id = store.recent_stories(1).await.unwrap()[0].id;
        let id = store
            .save_engine_draft(crate::store::EngineDraft {
                story_id,
                text: "claude 6 writes rust now".into(),
                format: "take".into(),
                score: 8.0,
                review_note: String::new(),
                media: crate::engine::write::Media::NONE,
            })
            .await
            .unwrap();
        store
            .approve_draft(id, "claude 6 writes rust now".into())
            .await
            .unwrap();
        let draft = store.approved_draft(id).await.unwrap();

        let Published::AwaitingUser { intent_url } = IntentPublisher
            .publish(&draft, PublishMode::Reply)
            .await
            .unwrap();
        assert!(intent_url.ends_with("&in_reply_to=42"), "{intent_url}");
        let Published::AwaitingUser { intent_url } = IntentPublisher
            .publish(&draft, PublishMode::Quote)
            .await
            .unwrap();
        assert!(
            intent_url.contains("&url=https%3A%2F%2Fx.com%2FAnthropicAI%2Fstatus%2F42"),
            "{intent_url}"
        );

        let unsourced = approved("no source").await;
        assert!(matches!(
            IntentPublisher
                .publish(&unsourced, PublishMode::Reply)
                .await,
            Err(PublishError::NoXSource)
        ));
    }
}
