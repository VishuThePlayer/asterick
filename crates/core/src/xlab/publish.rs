//! Publishing approved drafts to X.
//!
//! [`ApprovedDraft`] can only be constructed by [`Store::approved_draft`], which returns one only
//! for drafts the user approved, so no code path can publish unapproved text.
//!
//! [`Store::approved_draft`]: crate::store::Store::approved_draft

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::bridge::BridgeClient;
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
    /// What to search for in X's GIF picker, when the draft carries a GIF.
    pub(crate) gif_query: Option<String>,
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
    /// Comma already opened the composer in the user's browser with the post written in it; the
    /// user presses Post there. `note` says why a GIF the draft asked for is missing.
    OpenedOnX { gif_attached: bool, note: String },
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

/// What a post answers or quotes.
enum Target<'a> {
    Own,
    Reply { status: &'a str },
    Quote { url: &'a str },
}

/// X's length limit, checked at approval and again when the draft is sent.
pub fn check_length(text: &str) -> Result<(), PublishError> {
    let length = text.chars().count();
    if length > MAX_CHARS {
        return Err(PublishError::TooLong { length });
    }
    Ok(())
}

fn target(draft: &ApprovedDraft, mode: PublishMode) -> Result<Target<'_>, PublishError> {
    check_length(&draft.text)?;
    if mode == PublishMode::Post {
        return Ok(Target::Own);
    }
    let source = draft.source_url.as_deref().ok_or(PublishError::NoXSource)?;
    let status = x_status_id(source).ok_or(PublishError::NoXSource)?;
    Ok(match mode {
        PublishMode::Reply => Target::Reply { status },
        // X renders a post link at the end of the text as a quote of that post.
        PublishMode::Quote | PublishMode::Post => Target::Quote { url: source },
    })
}

/// Whether the draft can be sent in this mode, before anything is opened.
pub fn validate(draft: &ApprovedDraft, mode: PublishMode) -> Result<(), PublishError> {
    target(draft, mode).map(drop)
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
        let mut params = vec![("text", draft.text.as_str())];
        match target(draft, mode)? {
            Target::Own => {}
            Target::Reply { status } => params.push(("in_reply_to", status)),
            Target::Quote { url } => params.push(("url", url)),
        }
        let url = url::Url::parse_with_params(INTENT_URL, params)?;
        Ok(Published::AwaitingUser {
            intent_url: url.into(),
        })
    }
}

/// What Comma reports after filling X's composer. It never presses Post.
#[derive(Debug, Deserialize)]
pub struct Composed {
    pub ok: bool,
    pub gif_attached: bool,
    pub note: String,
}

/// Opens X's composer, written and ready, in the user's browser.
#[async_trait]
pub trait Composer: Send + Sync {
    /// `None` when there is no browser to do it in, so the caller falls back to the intent link.
    async fn compose(&self, request: Value) -> Option<Composed>;
}

#[async_trait]
impl Composer for BridgeClient {
    async fn compose(&self, request: Value) -> Option<Composed> {
        if !self.is_connected().await {
            return None;
        }
        self.call("x_compose", request).await.ok()
    }
}

#[async_trait]
impl Composer for std::sync::Arc<dyn Composer> {
    async fn compose(&self, request: Value) -> Option<Composed> {
        (**self).compose(request).await
    }
}

/// Has Comma write the post, and attach its GIF, in X's composer, where the user presses Post.
/// An intent link cannot carry a GIF, so it is the fallback when Comma is not there or cannot open
/// the composer.
pub struct ComposerPublisher<C> {
    composer: C,
}

impl<C: Composer> ComposerPublisher<C> {
    pub fn new(composer: C) -> Self {
        Self { composer }
    }
}

#[async_trait]
impl<C: Composer> Publisher for ComposerPublisher<C> {
    async fn publish(
        &self,
        draft: &ApprovedDraft,
        mode: PublishMode,
    ) -> Result<Published, PublishError> {
        let fallback = IntentPublisher.publish(draft, mode).await?;
        let mut request = json!({ "text": draft.text, "mode": mode.as_str() });
        match target(draft, mode)? {
            Target::Own => {}
            Target::Reply { status } => request["in_reply_to"] = status.into(),
            Target::Quote { url } => request["quote_url"] = url.into(),
        }
        if let Some(query) = &draft.gif_query {
            request["gif_query"] = query.as_str().into();
        }
        Ok(match self.composer.compose(request).await {
            Some(composed) if composed.ok => Published::OpenedOnX {
                gif_attached: composed.gif_attached,
                note: composed.note,
            },
            _ => fallback,
        })
    }
}

/// Opens X's composer with a reply to `status` written in it, for text the user picked from
/// reply suggestions. They press Post there; falls back to the intent link like a draft does.
pub async fn compose_reply<C: Composer>(
    composer: &C,
    status: &str,
    text: &str,
) -> Result<Published, PublishError> {
    check_length(text)?;
    let intent_url =
        url::Url::parse_with_params(INTENT_URL, [("text", text), ("in_reply_to", status)])?.into();
    let request = json!({ "text": text, "mode": "reply", "in_reply_to": status });
    Ok(match composer.compose(request).await {
        Some(opened) if opened.ok => Published::OpenedOnX {
            gif_attached: opened.gif_attached,
            note: opened.note,
        },
        _ => Published::AwaitingUser { intent_url },
    })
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
    use std::sync::Mutex;

    use super::*;
    use crate::engine::review::Scores;
    use crate::store::Store;

    fn intent(published: Published) -> String {
        match published {
            Published::AwaitingUser { intent_url } => intent_url,
            Published::OpenedOnX { .. } => panic!("expected the intent link"),
        }
    }

    async fn approved(text: &str) -> ApprovedDraft {
        let store = Store::open_in_memory().unwrap();
        let id = store.create_draft(text.into(), None).await.unwrap();
        store.approve_draft(id, text.into()).await.unwrap();
        store.approved_draft(id).await.unwrap()
    }

    #[tokio::test]
    async fn builds_an_encoded_compose_link() {
        let draft = approved("ship it & tell me\n#buildinpublic").await;
        let intent_url = intent(
            IntentPublisher
                .publish(&draft, PublishMode::Post)
                .await
                .unwrap(),
        );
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
                scores: Scores::default(),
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

        let intent_url = intent(
            IntentPublisher
                .publish(&draft, PublishMode::Reply)
                .await
                .unwrap(),
        );
        assert!(intent_url.ends_with("&in_reply_to=42"), "{intent_url}");
        let intent_url = intent(
            IntentPublisher
                .publish(&draft, PublishMode::Quote)
                .await
                .unwrap(),
        );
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

    struct FakeComposer {
        answer: Option<Composed>,
        asked: Mutex<Vec<Value>>,
    }

    impl FakeComposer {
        fn new(answer: Option<Composed>) -> Self {
            Self {
                answer,
                asked: Mutex::new(Vec::new()),
            }
        }
    }

    #[async_trait]
    impl Composer for &FakeComposer {
        async fn compose(&self, request: Value) -> Option<Composed> {
            self.asked.lock().unwrap().push(request);
            self.answer.as_ref().map(|composed| Composed {
                ok: composed.ok,
                gif_attached: composed.gif_attached,
                note: composed.note.clone(),
            })
        }
    }

    async fn gif_draft() -> ApprovedDraft {
        let mut draft = approved("this is fine").await;
        draft.gif_query = Some("This Is Fine".into());
        draft
    }

    fn composed(ok: bool, gif_attached: bool) -> Composed {
        Composed {
            ok,
            gif_attached,
            note: "note".into(),
        }
    }

    #[tokio::test]
    async fn comma_gets_the_text_and_the_gif() {
        let comma = FakeComposer::new(Some(composed(true, true)));
        let published = ComposerPublisher::new(&comma)
            .publish(&gif_draft().await, PublishMode::Post)
            .await
            .unwrap();
        assert!(matches!(
            published,
            Published::OpenedOnX {
                gif_attached: true,
                ..
            }
        ));
        assert_eq!(
            comma.asked.lock().unwrap()[0],
            json!({ "text": "this is fine", "mode": "post", "gif_query": "This Is Fine" })
        );
    }

    #[tokio::test]
    async fn a_draft_without_a_gif_asks_for_none() {
        let comma = FakeComposer::new(Some(composed(true, false)));
        ComposerPublisher::new(&comma)
            .publish(&approved("plain").await, PublishMode::Post)
            .await
            .unwrap();
        assert_eq!(
            comma.asked.lock().unwrap()[0],
            json!({ "text": "plain", "mode": "post" })
        );
    }

    #[tokio::test]
    async fn a_missing_gif_still_counts_as_opened() {
        let comma = FakeComposer::new(Some(composed(true, false)));
        let published = ComposerPublisher::new(&comma)
            .publish(&gif_draft().await, PublishMode::Post)
            .await
            .unwrap();
        assert!(matches!(
            published,
            Published::OpenedOnX {
                gif_attached: false,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn without_comma_the_intent_link_is_used() {
        let comma = FakeComposer::new(None);
        let published = ComposerPublisher::new(&comma)
            .publish(&gif_draft().await, PublishMode::Post)
            .await
            .unwrap();
        assert_eq!(
            intent(published),
            "https://x.com/intent/post?text=this+is+fine"
        );
    }

    #[tokio::test]
    async fn a_composer_that_failed_falls_back_to_the_intent_link() {
        let comma = FakeComposer::new(Some(composed(false, false)));
        let published = ComposerPublisher::new(&comma)
            .publish(&approved("hi").await, PublishMode::Post)
            .await
            .unwrap();
        assert_eq!(intent(published), "https://x.com/intent/post?text=hi");
    }

    #[tokio::test]
    async fn comma_is_never_asked_for_an_invalid_post() {
        let comma = FakeComposer::new(Some(composed(true, true)));
        let publisher = ComposerPublisher::new(&comma);
        assert!(matches!(
            publisher
                .publish(&approved(&"a".repeat(281)).await, PublishMode::Post)
                .await,
            Err(PublishError::TooLong { .. })
        ));
        assert!(matches!(
            publisher
                .publish(&approved("no source").await, PublishMode::Reply)
                .await,
            Err(PublishError::NoXSource)
        ));
        assert!(comma.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn only_a_gif_draft_carries_a_gif_query() {
        use crate::engine::write::{Media, MediaKind};

        let store = Store::open_in_memory().unwrap();
        let item = crate::engine::news::NewsItem {
            source: "x".into(),
            url: "https://example.com/story".into(),
            title: "story".into(),
            summary: String::new(),
            points: None,
            published_at: None,
            fetched_at: chrono::Utc::now(),
        };
        store.record_news(vec![item]).await.unwrap();
        let story_id = store.recent_stories(1).await.unwrap()[0].id;
        for (kind, query, expected) in [
            (MediaKind::Gif, "This Is Fine", Some("This Is Fine")),
            (MediaKind::Image, "a chart", None),
            (MediaKind::None, "", None),
        ] {
            let id = store
                .save_engine_draft(crate::store::EngineDraft {
                    story_id,
                    text: "text".into(),
                    format: "take".into(),
                    score: 8.0,
                    scores: Scores::default(),
                    review_note: String::new(),
                    media: Media {
                        kind,
                        query: query.into(),
                        why: String::new(),
                    },
                })
                .await
                .unwrap();
            store.approve_draft(id, "text".into()).await.unwrap();
            let draft = store.approved_draft(id).await.unwrap();
            assert_eq!(draft.gif_query.as_deref(), expected);
        }
    }
}
