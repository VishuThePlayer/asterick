//! The weekly "what I built" thread: one writer call over the week's ship log, each post through
//! the house rules and the privacy rule, the whole thread through the claim check against the
//! facts, then stored as one draft whose posts are separated by [`THREAD_BREAK`].
//!
//! Comma posts one post at a time, so a thread goes to Suggestions for him to post; the autopilot
//! never takes it.

use serde::Deserialize;

use crate::engine::checks;
use crate::engine::dedupe::Corpus;
use crate::engine::guidance::Guidance;
use crate::engine::material;
use crate::engine::review::Scores;
use crate::engine::verify;
use crate::engine::write::{self, Media, WriteError};
use crate::model::{Message, ModelClient};
use crate::privacy;
use crate::store::{DraftId, EngineDraft, Store, StoreError};
use crate::trace::{self, Kind, Line, State};

/// Between two posts of a stored thread.
pub const THREAD_BREAK: &str = "\n---\n";
const PROMPT: &str = include_str!("../../prompts/thread.md");
const MIN_POSTS: usize = 3;
const MAX_POSTS: usize = 6;
const MAX_TOKENS: u32 = 1600;
const COPY_WINDOW: chrono::TimeDelta = chrono::TimeDelta::days(30);

#[derive(Debug, thiserror::Error)]
pub enum ThreadError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("the thread writer failed: {0}")]
    Write(#[from] WriteError),
    #[error("{0}")]
    Rejected(String),
}

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    posts: Vec<String>,
}

/// Why a thread may not be kept, or `None` when every post passes.
fn rejected(posts: &[String], corpus: &Corpus, never: &privacy::NeverMention) -> Option<String> {
    if posts.len() < MIN_POSTS || posts.len() > MAX_POSTS {
        return Some(format!(
            "{} posts; a thread here is {MIN_POSTS} to {MAX_POSTS}",
            posts.len()
        ));
    }
    for (index, post) in posts.iter().enumerate() {
        if let Err(rejection) = checks::check_fixed(post) {
            return Some(format!("post {}: {rejection}", index + 1));
        }
        if let Some(why) = privacy::violation(post, never) {
            return Some(format!("post {}: {why}", index + 1));
        }
        if let Some(post_id) = corpus.copied_from(post) {
            return Some(format!("post {} copies stored post {post_id}", index + 1));
        }
    }
    None
}

/// The writer, as one step: the thread's posts, trimmed.
async fn write_posts(
    model: &dyn ModelClient,
    system: String,
    material: &str,
) -> Result<Vec<String>, ThreadError> {
    let messages = [
        Message::System { content: system },
        Message::User {
            content: material.to_owned(),
        },
    ];
    let step = trace::begin(Kind::Writer).await;
    let reply: Reply = match write::complete_json(model, &messages, MAX_TOKENS).await {
        Ok(reply) => reply,
        Err(error) => {
            step.end(
                State::Failed,
                format!("The writer could not run: {error}"),
                None,
                vec![],
            )
            .await;
            return Err(error.into());
        }
    };
    let posts: Vec<String> = reply
        .posts
        .into_iter()
        .map(|post| post.trim().to_owned())
        .filter(|post| !post.is_empty())
        .collect();
    let lines = posts
        .iter()
        .map(|post| Line::new(None, "post", post.clone()))
        .collect();
    step.end(
        State::Ok,
        format!("Wrote a thread of {} posts", posts.len()),
        None,
        lines,
    )
    .await;
    Ok(posts)
}

/// Writes the thread for a made story and keeps it as a draft, or says why it did not.
///
/// # Errors
/// The store failed, or the writer could not run.
pub async fn draft(
    model: &dyn ModelClient,
    store: &Store,
    story_id: i64,
) -> Result<Option<DraftId>, ThreadError> {
    let work = write_thread(model, store, story_id);
    trace::scope(store, format!("story:{story_id}"), work).await
}

async fn write_thread(
    model: &dyn ModelClient,
    store: &Store,
    story_id: i64,
) -> Result<Option<DraftId>, ThreadError> {
    let items = store.story_items(story_id).await?;
    let Some(item) = items.first() else {
        return Err(ThreadError::Rejected("the story has no facts".to_owned()));
    };
    let made = material::made_material(item);
    super::material_step(&made.text, &[]).await;
    let guidance = Guidance::load(store, "original", "build", &[]).await?;
    let learned = store.learned_prompt("original", "build").await?;
    let never = store.never_mention().await?;
    let known = store.recent_post_texts(COPY_WINDOW).await?;
    let corpus = Corpus::new(known.iter().map(|(id, text)| (id.as_str(), text.as_str())));
    let mut system = guidance.fill(PROMPT);
    if !learned.text.trim().is_empty() {
        system.push_str("\n\n");
        system.push_str(&learned.text);
    }
    let posts = write_posts(model, system, &made.text).await?;
    let step = trace::begin(Kind::Checks).await;
    if let Some(why) = rejected(&posts, &corpus, &never) {
        step.end(
            State::Failed,
            format!("Failed: {why}"),
            Some("house_rules"),
            vec![],
        )
        .await;
        store
            .mark_story_processed(story_id, Some(why.clone()))
            .await?;
        return Err(ThreadError::Rejected(why));
    }
    let joined = posts.join("\n\n");
    match verify::unsupported_claim(model, &made.text, &joined).await {
        Ok(None) => {
            step.end(
                State::Ok,
                "Every claim is backed by the week's facts",
                None,
                vec![],
            )
            .await;
        }
        Ok(Some(claim)) => {
            let why = format!("\"{claim}\" is not in the week's facts");
            step.end(
                State::Failed,
                format!("Failed: {why}"),
                Some("claims_verified"),
                vec![],
            )
            .await;
            store
                .mark_story_processed(story_id, Some(why.clone()))
                .await?;
            return Err(ThreadError::Rejected(why));
        }
        Err(error) => {
            step.end(State::Failed, "The claim check could not run", None, vec![])
                .await;
            return Err(error.into());
        }
    }
    let id = store
        .save_engine_draft(EngineDraft {
            story_id,
            text: posts.join(THREAD_BREAK),
            format: "thread".to_owned(),
            score: 0.0,
            scores: Scores::default(),
            review_note: String::new(),
            media: Media::NONE,
        })
        .await?;
    store.mark_story_processed(story_id, None).await?;
    Ok(Some(id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_thread_is_three_to_six_posts_that_each_pass_the_house_rules() {
        let corpus = Corpus::new([(
            "1",
            "Vider renders four seconds of animation in under a second now",
        )]);
        let never = privacy::NeverMention::new(["acme".to_owned()]);
        let good: Vec<String> = [
            "Vider, my animation engine, now exports GIFs under X's 15 MB budget.",
            "Relay rotates keys on per-minute limits.",
            "Next week: the editor.",
        ]
        .map(str::to_owned)
        .to_vec();
        assert_eq!(rejected(&good, &corpus, &never), None);
        assert!(
            rejected(&good[..2], &corpus, &never)
                .unwrap()
                .contains("2 posts")
        );
        let mut leaky = good.clone();
        leaky[1] = "Built it for Acme".to_owned();
        assert!(
            rejected(&leaky, &corpus, &never)
                .unwrap()
                .starts_with("post 2")
        );
        let mut copied = good;
        copied[0] = "Vider renders four seconds of animation in under a second now".to_owned();
        assert!(
            rejected(&copied, &corpus, &never)
                .unwrap()
                .contains("copies")
        );
    }
}
