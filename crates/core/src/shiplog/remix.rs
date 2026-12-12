//! The viral remix beta: an outlier post (5x or more its author's median views) is broken down
//! into its format by a model that reads its pictures too, and rebuilt around his own ship log in
//! his voice. Its words and pictures are never reused: the copy guard checks the draft against the
//! original, and a picture can only be one of his own files. Remixes go to Suggestions only, with
//! the source shown beside them, and are tagged `remix` so the learner tracks how they do.

use chrono::{DateTime, TimeDelta, Utc};
use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::collect;
use super::formats;
use super::make::week_facts;
use crate::engine::seen;
use crate::engine::write::{self, WriteError};
use crate::model::{Labelled, Lane, Message, ModelClient, Purpose};
use crate::store::{NewMade, Outlier, OwnHandle, Store, StoreError};
use crate::trace::{self, Kind, Line, State};

pub const OUTLIER_RATIO: f64 = 5.0;
const LOOK_BACK: TimeDelta = TimeDelta::days(3);
const PROMPT: &str = include_str!("../../prompts/remix_breakdown.md");
const MAX_TOKENS: u32 = 700;
/// Topics his account posts in: a format is only borrowed from posts like his.
const HIS_TOPICS: [&str; 2] = ["ai", "tech"];

/// What a model said an outlier's format is.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Breakdown {
    #[serde(default)]
    pub hook: String,
    #[serde(default)]
    pub structure: String,
    #[serde(default)]
    pub length: String,
    #[serde(default)]
    pub images: String,
    #[serde(default)]
    pub why: String,
    #[serde(default)]
    pub fits_builder: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum RemixError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("breaking the post down failed: {0}")]
    Write(#[from] WriteError),
}

/// The breakdown of one outlier, with what its pictures show.
async fn break_down(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    outlier: &Outlier,
) -> Result<Breakdown, RemixError> {
    let post = &outlier.post;
    let seen = seen::look(model, http, store, post).await;
    let study =
        Labelled::new(model, Lane::Background, "Breaking down a viral post").task(Purpose::Study);
    let views = post.views.unwrap_or(0);
    let messages = [
        Message::System {
            content: PROMPT.to_owned(),
        },
        Message::User {
            content: format!(
                "POST by @{} ({views} views; the author's median is {:.0}; media: {}):\n{}{}",
                post.handle, outlier.author_median, post.media_type, post.text, seen.text
            ),
        },
    ];
    let step = trace::begin(Kind::Reader).await;
    match write::complete_json::<Breakdown>(&study, &messages, MAX_TOKENS).await {
        Ok(breakdown) => {
            let lines = vec![
                Line::new(None, "hook", breakdown.hook.clone()),
                Line::new(None, "structure", breakdown.structure.clone()),
                Line::new(None, "length", breakdown.length.clone()),
                Line::new(None, "images", breakdown.images.clone()),
                Line::new(
                    Some(breakdown.fits_builder),
                    "fits his work",
                    breakdown.why.clone(),
                ),
            ];
            step.end(State::Ok, "Broke the format down", None, lines)
                .await;
            Ok(breakdown)
        }
        Err(error) => {
            step.end(
                State::Failed,
                format!("Could not break it down: {error}"),
                None,
                vec![],
            )
            .await;
            Err(error.into())
        }
    }
}

/// The brief a remix is written from: the format only.
fn remix_brief(outlier: &Outlier, breakdown: &Breakdown) -> String {
    format!(
        "A remix (beta): borrow ONLY the format of a post by @{} that reached {:.0}x its author's \
         median views, and write it about his own work below, in his voice. Format: hook = {}; \
         structure = {}; length = {}. Its media did this: {}. Never reuse a phrase of the \
         original (it will be checked) and never describe or reuse its pictures; the facts below \
         are his and the only facts.",
        outlier.post.handle,
        outlier.post.views.map_or(0.0, |views| {
            f64::from(u32::try_from(views).unwrap_or(u32::MAX))
        }) / outlier.author_median,
        breakdown.hook,
        breakdown.structure,
        breakdown.length,
        if breakdown.images.trim().is_empty() {
            "none"
        } else {
            breakdown.images.trim()
        }
    )
}

/// Finds fresh outliers in his niche, breaks them down a few at once, and makes a remix story for
/// each one whose format fits his work. Returns the stories to draft.
///
/// # Errors
/// The store failed.
pub async fn run(
    model: &dyn ModelClient,
    http: &reqwest::Client,
    store: &Store,
    own: &OwnHandle,
    now: DateTime<Utc>,
    limit: usize,
) -> Result<Vec<i64>, StoreError> {
    let outliers: Vec<Outlier> = store
        .outliers(own.clone(), now - LOOK_BACK, OUTLIER_RATIO, limit * 3)
        .await?
        .into_iter()
        .filter(|outlier| HIS_TOPICS.contains(&formats::topic_of(&outlier.post.text)))
        .take(limit)
        .collect();
    if outliers.is_empty() {
        return Ok(Vec::new());
    }
    let projects = store.projects().await?;
    let never = store.never_mention().await?;
    let today = now - TimeDelta::days(7);
    let works = collect::work(&projects, today, now, &never).await;
    let (facts, real) = week_facts(&works);
    let at_once = model.parallel(Purpose::Study);
    let broken: Vec<(Outlier, Result<Breakdown, RemixError>)> =
        stream::iter(outliers.into_iter().map(|outlier| async move {
            let id = format!("remix:{}", outlier.post.id);
            let result = trace::scope(store, id, break_down(model, http, store, &outlier)).await;
            (outlier, result)
        }))
        .buffer_unordered(at_once.max(1))
        .collect()
        .await;
    let mut made = Vec::new();
    for (outlier, result) in broken {
        let breakdown = match result {
            Ok(breakdown) => breakdown,
            Err(error) => {
                tracing::warn!(post = outlier.post.id, %error, "remix: breakdown failed");
                continue;
            }
        };
        store
            .record_remix_format(&outlier, json!(breakdown), None)
            .await?;
        if !breakdown.fits_builder || real == 0 {
            continue;
        }
        let key = format!("remix:{}", outlier.post.id);
        if store.made_exists(key.clone()).await? {
            continue;
        }
        // A picture only from his own work, and only when the original's picture was the point.
        let media = if breakdown.images.trim().is_empty()
            || breakdown.images.eq_ignore_ascii_case("none")
        {
            Vec::new()
        } else {
            works
                .iter()
                .flat_map(|work| work.media.iter().cloned())
                .take(2)
                .collect()
        };
        let id = store
            .record_made(NewMade {
                kind: "remix",
                key,
                title: format!(
                    "Remix of @{}'s format: {}",
                    outlier.post.handle, breakdown.hook
                ),
                brief: remix_brief(&outlier, &breakdown),
                facts: facts.clone(),
                not_before: None,
                source_post_id: Some(outlier.post.id.clone()),
                media,
                project: None,
                thinking: format!(
                    "A post of @{} did far better than that author's usual ones (median {:.0} views): its format is worth trying on his work.",
                    outlier.post.handle, outlier.author_median
                ),
            })
            .await?;
        made.push(id);
    }
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xlab::Post;

    #[test]
    fn the_brief_carries_the_format_and_never_the_words() {
        let outlier = Outlier {
            post: Post {
                id: "1".into(),
                handle: "someone".into(),
                text: "Me buying a MacBook with 128GB of RAM just to run AI models locally :"
                    .into(),
                views: Some(462_000),
                media_type: "video".into(),
                ..Post::default()
            },
            author_median: 4_620.0,
        };
        let breakdown = Breakdown {
            hook: "a relatable setup ending in ':'".into(),
            structure: "one sentence, ':', then a clip".into(),
            length: "short, one line".into(),
            images: "the clip is the punchline".into(),
            why: "the reader sees himself".into(),
            fits_builder: true,
        };
        let brief = remix_brief(&outlier, &breakdown);
        assert!(brief.contains("100x its author's median"));
        assert!(brief.contains("one sentence, ':', then a clip"));
        assert!(!brief.contains("MacBook"));
    }
}
