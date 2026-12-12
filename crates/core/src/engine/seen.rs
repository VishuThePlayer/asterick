//! What a reader of a post sees that its text does not say: its pictures, and the post it quotes.
//!
//! The writer sees only text. A post of "👀👀" and a picture got invented replies because the
//! picture was never described. Here a vision model describes each picture once, the quoted post
//! comes along, and whatever still cannot be seen is said out loud, in the prompt so the writer
//! makes no claim about it, and in a note for the card so the user knows.

use std::time::Duration;

use url::Url;

use crate::model::{Image, ModelClient};
use crate::store::Store;
use crate::xlab::Post;

/// Pictures described per post, and per quoted post; X shows at most four.
const POST_IMAGES: usize = 3;
const QUOTE_IMAGES: usize = 1;
const IMAGE_HOST: &str = "pbs.twimg.com";
const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
/// Larger pictures are not worth the upload to a free tier.
const MAX_BYTES: usize = 5_000_000;

const DESCRIBE: &str = "This picture is attached to a post on X. Describe what it shows in two to \
four plain sentences, and copy any text in it exactly. Do not guess who a person is, and do not \
say what the post means.";

const DESCRIBE_FRAME: &str = "This picture is the first frame of a video or GIF attached to a post on \
X. Describe what it shows in two to four plain sentences, and copy any text in it exactly. Do not \
guess who a person is, do not guess what happens later in the video, and do not say what the post \
means.";

/// What the writer is told beyond the post's text, and what the user is told it could not see.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Seen {
    /// Lines for the prompt, each starting with a line break; empty for a plain post.
    pub text: String,
    /// "has an image I can't see", "quotes a post I couldn't read".
    pub notes: Vec<String>,
}

/// Describes the post's pictures (from the ledger when it already has them) and gathers its quote.
pub async fn look(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    post: &Post,
) -> Seen {
    let mut described = Descriptions::default();
    // A video's pictures are its poster: the frame it opens on.
    let prompt = if is_video(post) {
        DESCRIBE_FRAME
    } else {
        DESCRIBE
    };
    for url in post.images.iter().take(POST_IMAGES) {
        described
            .post
            .push(describe(model, http, store, url, prompt).await);
    }
    for url in post.quoted_images.iter().take(QUOTE_IMAGES) {
        described
            .quote
            .push(describe(model, http, store, url, DESCRIBE).await);
    }
    render(post, &described)
}

/// The descriptions found, in the order of the post's pictures; `None` where one failed.
#[derive(Default)]
pub struct Descriptions {
    pub post: Vec<Option<String>>,
    pub quote: Vec<Option<String>>,
}

/// What a post shows with nothing described: for news items, which are read in bulk and not
/// worth a vision call each.
#[must_use]
pub fn unseen(post: &Post) -> Seen {
    render(post, &Descriptions::default())
}

/// A post whose media is a video or GIF, so that its picture is only the first frame.
fn is_video(post: &Post) -> bool {
    matches!(post.media_type.as_str(), "video" | "gif")
}

impl Seen {
    fn add(&mut self, line: &str) {
        self.text.push('\n');
        self.text.push_str(line);
    }

    /// Tells the writer, and the user, that something is out of sight.
    fn blind(&mut self, what: &str, note: &str) {
        self.add(&format!(
            "NOTE: {what} you cannot see. Make no claim about what it shows."
        ));
        if !self.notes.iter().any(|known| known == note) {
            self.notes.push(note.to_owned());
        }
    }
}

/// Puts the post's pictures and quote into words.
#[must_use]
pub fn render(post: &Post, described: &Descriptions) -> Seen {
    let mut seen = Seen::default();
    let video = is_video(post);
    for text in described.post.iter().flatten() {
        if video {
            seen.add(&format!(
                "VIDEO in the post, first frame only, described: {text}\nNOTE: that is the first frame of the video and nothing more. Make no claim about what happens later in it."
            ));
        } else {
            seen.add(&format!("IMAGE in the post, described: {text}"));
        }
    }
    let blind_pictures = post
        .images
        .len()
        .saturating_sub(described.post.iter().flatten().count());
    if video && blind_pictures == post.images.len() {
        seen.blind("the post has a video or GIF", "has a video I can't see");
    } else if blind_pictures > 0 {
        seen.blind("the post has a picture", "has an image I can't see");
    } else if video && post.images.is_empty() {
        seen.blind("the post has a video or GIF", "has a video I can't see");
    }

    if post.quoted_id.is_none() {
        return seen;
    }
    let Some(quoted) = post.quoted_text.as_deref().filter(|text| !text.is_empty()) else {
        seen.blind(
            "the post quotes another post",
            "quotes a post I couldn't read",
        );
        return seen;
    };
    let who = post.quoted_handle.as_deref().unwrap_or("someone");
    seen.add(&format!("QUOTED POST by @{who}:\n{quoted}"));
    for text in described.quote.iter().flatten() {
        seen.add(&format!("IMAGE in the quoted post, described: {text}"));
    }
    let blind_quoted = post
        .quoted_images
        .len()
        .saturating_sub(described.quote.iter().flatten().count());
    if blind_quoted > 0 {
        seen.blind(
            "the quoted post has a picture",
            "its quoted post has an image I can't see",
        );
    }
    seen
}

/// The description of one picture, from the ledger or from the vision model. `None` when it could
/// not be fetched or described; the reason is logged.
async fn describe(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    url: &str,
    prompt: &str,
) -> Option<String> {
    let key = note_key(url)?;
    match store.image_note(key.clone()).await {
        Ok(Some(text)) => return Some(text),
        Ok(None) => {}
        Err(error) => tracing::warn!(%error, "cannot read the image notes"),
    }
    let image = match fetch(http, url).await {
        Ok(image) => image,
        Err(reason) => {
            tracing::info!(url, reason, "cannot fetch a post's picture");
            return None;
        }
    };
    match model.describe(&image, prompt).await {
        Ok(text) if !text.trim().is_empty() => {
            let text = text.trim().to_owned();
            if let Err(error) = store
                .save_image_note(key, text.clone(), "vision".to_owned())
                .await
            {
                tracing::warn!(%error, "cannot keep an image note");
            }
            Some(text)
        }
        Ok(_) => None,
        Err(error) => {
            tracing::info!(url, %error, "cannot describe a post's picture");
            None
        }
    }
}

/// The picture's address without its size options: the same picture at any size is one note.
fn note_key(url: &str) -> Option<String> {
    let mut parsed = Url::parse(url).ok()?;
    if parsed.scheme() != "https" || parsed.host_str() != Some(IMAGE_HOST) {
        return None;
    }
    parsed.set_query(None);
    Some(parsed.into())
}

/// The picture at a size a vision model reads well. Only X's own image host is fetched, so a
/// stored address cannot point Asterick at anything else.
async fn fetch(http: &reqwest::Client, url: &str) -> Result<Image, String> {
    let key = note_key(url).ok_or("not an image on pbs.twimg.com")?;
    let format = Url::parse(url)
        .ok()
        .and_then(|parsed| {
            parsed
                .query_pairs()
                .find(|(name, _)| name == "format")
                .map(|(_, value)| value.into_owned())
        })
        .unwrap_or_else(|| "jpg".to_owned());
    let response = http
        .get(format!("{key}?format={format}&name=medium"))
        .timeout(FETCH_TIMEOUT)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("the host answered {}", response.status()));
    }
    let mime = match response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
    {
        Some(mime) if mime.starts_with("image/") => mime.to_owned(),
        _ => return Err("the answer was not an image".to_owned()),
    };
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err(format!("{} bytes is too large", bytes.len()));
    }
    Ok(Image {
        mime,
        bytes: bytes.to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use async_trait::async_trait;
    use serde_json::json;

    use super::*;
    use crate::model::{ChatRequest, ChatStream, ModelError};

    fn post(extra: &serde_json::Value) -> Post {
        let mut value = json!({
            "id": "1", "handle": "someone", "author": "Some One", "created_at": null,
            "text": "👀👀", "replies": null, "reposts": null, "likes": null, "views": null,
            "media_type": "none", "has_link": false, "is_repost": false, "is_reply": false,
            "quoted_id": null, "is_ad": false
        });
        for (key, field) in extra.as_object().unwrap() {
            value[key] = field.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_plain_post_adds_nothing() {
        assert_eq!(unseen(&post(&json!({}))), Seen::default());
    }

    #[test]
    fn a_picture_nobody_described_is_said_out_loud() {
        let seen = unseen(&post(&json!({
            "media_type": "image",
            "images": ["https://pbs.twimg.com/media/A?format=jpg&name=large"]
        })));
        assert_eq!(seen.notes, ["has an image I can't see"]);
        assert!(
            seen.text
                .contains("NOTE: the post has a picture you cannot see")
        );
    }

    #[test]
    fn a_described_picture_is_part_of_the_post_and_needs_no_note() {
        let post = post(&json!({
            "images": ["https://pbs.twimg.com/media/A?format=jpg&name=large"]
        }));
        let described = Descriptions {
            post: vec![Some("two cartoon eyes on a red background".to_owned())],
            quote: Vec::new(),
        };
        let seen = render(&post, &described);
        assert_eq!(seen.notes.len(), 0);
        assert!(seen.text.contains("described: two cartoon eyes"));
        assert!(!seen.text.contains("NOTE"));
    }

    #[test]
    fn a_quote_that_was_read_comes_along_and_one_that_was_not_is_said_out_loud() {
        let read = unseen(&post(&json!({
            "quoted_id": "9", "quoted_handle": "earlier", "quoted_text": "i won the bet"
        })));
        assert!(
            read.text
                .contains("QUOTED POST by @earlier:\ni won the bet")
        );
        assert_eq!(read.notes.len(), 0);

        let unread = unseen(&post(&json!({ "quoted_id": "9" })));
        assert_eq!(unread.notes, ["quotes a post I couldn't read"]);
        assert!(unread.text.contains("quotes another post you cannot see"));
    }

    #[test]
    fn a_quoted_posts_picture_counts_too_and_a_video_is_owned_up_to() {
        let seen = unseen(&post(&json!({
            "quoted_id": "9", "quoted_handle": "earlier", "quoted_text": "look",
            "quoted_images": ["https://pbs.twimg.com/media/B?format=png"]
        })));
        assert_eq!(seen.notes, ["its quoted post has an image I can't see"]);
        let video = unseen(&post(&json!({ "media_type": "video" })));
        assert_eq!(video.notes, ["has a video I can't see"]);
    }

    #[test]
    fn a_video_with_a_described_poster_is_seen_as_its_first_frame_only() {
        let post = post(&json!({
            "media_type": "video",
            "images": ["https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg"]
        }));
        let described = Descriptions {
            post: vec![Some("a man at a desk".to_owned())],
            quote: Vec::new(),
        };
        let seen = render(&post, &described);
        assert_eq!(seen.notes.len(), 0);
        assert!(
            seen.text
                .contains("VIDEO in the post, first frame only, described: a man")
        );
        assert!(seen.text.contains("Make no claim about what happens later"));
        // A poster nobody could read leaves the video unseen, as before.
        let blind = render(
            &post,
            &Descriptions {
                post: vec![None],
                quote: Vec::new(),
            },
        );
        assert_eq!(blind.notes, ["has a video I can't see"]);
    }

    #[test]
    fn only_xs_own_image_host_is_ever_fetched() {
        assert_eq!(
            note_key("https://pbs.twimg.com/media/A?format=jpg&name=large").as_deref(),
            Some("https://pbs.twimg.com/media/A")
        );
        for url in [
            "http://pbs.twimg.com/media/A",
            "https://evil.example/media/A",
            "https://pbs.twimg.com.evil.example/media/A",
            "file:///etc/passwd",
            "not a url",
        ] {
            assert_eq!(note_key(url), None, "{url}");
        }
    }

    /// Describes every picture as a cat.
    struct Cats;

    #[async_trait]
    impl ModelClient for Cats {
        async fn chat(&self, _request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            Err(ModelError::Unavailable("text is not used here".into()))
        }

        async fn describe(&self, image: &Image, _prompt: &str) -> Result<String, ModelError> {
            Ok(format!("a cat ({} bytes)", image.bytes.len()))
        }
    }

    #[test]
    fn a_video_poster_is_asked_about_as_a_first_frame_and_a_picture_is_not() {
        assert!(DESCRIBE_FRAME.contains("first frame of a video"));
        assert!(DESCRIBE_FRAME.contains("do not guess what happens later"));
        assert!(!DESCRIBE.contains("first frame"));
        assert!(is_video(&post(&json!({ "media_type": "gif" }))));
        assert!(!is_video(&post(&json!({ "media_type": "image" }))));
    }

    #[tokio::test]
    async fn a_video_whose_poster_has_a_note_is_seen_and_one_without_is_not() {
        let store = Store::open_in_memory().unwrap();
        store
            .save_image_note(
                "https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg".to_owned(),
                "a man at a desk".to_owned(),
                "vision".to_owned(),
            )
            .await
            .unwrap();
        let http = reqwest::Client::new();
        let with = post(&json!({
            "media_type": "video",
            "images": ["https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg"]
        }));
        let seen = look(&Cats, &http, &store, &with).await;
        assert_eq!(seen.notes.len(), 0);
        assert!(
            seen.text
                .contains("VIDEO in the post, first frame only, described: a man")
        );
        let without = post(&json!({ "media_type": "video" }));
        let seen = look(&Cats, &http, &store, &without).await;
        assert_eq!(seen.notes, ["has a video I can't see"]);
    }

    #[tokio::test]
    async fn a_picture_already_described_is_not_fetched_again_and_other_hosts_are_refused() {
        let store = Store::open_in_memory().unwrap();
        store
            .save_image_note(
                "https://pbs.twimg.com/media/A".to_owned(),
                "a cat".to_owned(),
                "vision".to_owned(),
            )
            .await
            .unwrap();
        let post = post(&json!({
            "images": ["https://pbs.twimg.com/media/A?format=jpg&name=large"],
            "quoted_id": "9", "quoted_handle": "earlier", "quoted_text": "look",
            "quoted_images": ["https://elsewhere.example/B.png"]
        }));
        // Offline and with no vision model that can answer: the stored note is all there is.
        let seen = look(&Cats, &reqwest::Client::new(), &store, &post).await;
        assert!(seen.text.contains("IMAGE in the post, described: a cat"));
        // The quoted picture is on another host, so it is never fetched.
        assert_eq!(seen.notes, ["its quoted post has an image I can't see"]);
        assert!(
            fetch(&reqwest::Client::new(), "http://127.0.0.1:1/media/A")
                .await
                .is_err()
        );
    }
}
