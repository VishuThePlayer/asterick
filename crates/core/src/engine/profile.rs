//! Building the voice profile: his numbers from code, and six to eight lines from a model that
//! reads his best posts beside his ordinary ones. Public posts only, so the model is a `Study`
//! one and may be in the cloud.

use std::fmt::Write as _;

use serde::Deserialize;

use super::checks::is_emoji;
use super::voice::{self, PROFILE_CHARS};
use super::write::{WriteError, complete_json};
use crate::model::{Message, ModelClient};
use crate::privacy::{self, NeverMention};
use crate::store::{OwnHandle, Store, StoreError};
use crate::xlab::verify::tokens;

const LINES_PROMPT: &str = include_str!("../../prompts/voice_lines.md");
const LINES_TOKENS: u32 = 900;
/// Lines longer than this are an essay; the profile has 1,200 characters for all of them.
const LINE_CHARS: usize = 110;
const MAX_LINES: usize = 8;
const MIN_LINES: usize = 3;
/// A line this close to one of his posts is a copy, not a description.
const COPY_AT: f64 = 0.8;
/// A profile needs this many measured posts: less is a guess.
const MIN_POSTS: usize = 10;

#[derive(Debug, thiserror::Error)]
pub enum ProfileError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Write(#[from] WriteError),
    #[error("only {0} of his posts are measured; a profile needs {MIN_POSTS}")]
    TooFewPosts(usize),
    #[error("the model gave fewer than {MIN_LINES} usable lines")]
    TooFewLines,
}

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    lines: Vec<String>,
}

/// What one pass over his posts did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Prepared {
    pub posts: usize,
    /// House-rule defaults filed as candidates.
    pub defaults: usize,
    /// The candidate profile built this pass, when one was due.
    pub voice: Option<i64>,
}

/// Measures his posts, files the style defaults his data supports and builds a profile when one
/// is due, or when `on_demand` asks for one. All of it waits as candidates for the offline test.
pub async fn prepare(
    model: &dyn ModelClient,
    store: &Store,
    handle: &OwnHandle,
    never: &NeverMention,
    on_demand: bool,
) -> Result<Prepared, ProfileError> {
    let refreshed = store.refresh_own_features(handle.clone()).await?;
    let defaults = store
        .file_style_defaults(voice::derive(&store.own_samples().await?))
        .await?;
    let voice = if on_demand || store.voice_due().await? {
        match build(model, store, never).await {
            Ok(id) => Some(id),
            // Too few posts or unusable lines are not an error of this pass; it tries again later.
            Err(ProfileError::TooFewPosts(_) | ProfileError::TooFewLines) => None,
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    Ok(Prepared {
        posts: refreshed.posts,
        defaults,
        voice,
    })
}

/// Builds a profile from his measured posts and stores it as the candidate. Returns its id.
pub async fn build(
    model: &dyn ModelClient,
    store: &Store,
    never: &NeverMention,
) -> Result<i64, ProfileError> {
    let (all, settled) = store.own_counts().await?;
    if all < MIN_POSTS {
        return Err(ProfileError::TooFewPosts(all));
    }
    let samples = store.own_samples().await?;
    let table = voice::feature_table(&samples);
    let mut shown = String::new();
    let mut posts = Vec::new();
    for (kind, name) in [("original", "ORIGINAL POSTS"), ("reply", "REPLIES")] {
        let exemplars = store.own_exemplars(&[kind], "other", &[]).await?;
        if !exemplars.is_empty() {
            let _ = writeln!(shown, "{name}\n{}", exemplars.render());
        }
        posts.extend(
            exemplars
                .top
                .iter()
                .chain(&exemplars.ordinary)
                .map(|e| tokens(&e.text)),
        );
    }
    let messages = [
        Message::System {
            content: LINES_PROMPT.to_owned(),
        },
        Message::User {
            content: format!("HIS NUMBERS\n{table}\nHIS POSTS\n{shown}"),
        },
    ];
    let reply: Reply = complete_json(model, &messages, LINES_TOKENS).await?;
    let lines: Vec<String> = usable(reply.lines, never, &posts)
        .into_iter()
        .filter(|line| !voice::contradicts(line, &samples))
        .collect();
    if lines.len() < MIN_LINES {
        return Err(ProfileError::TooFewLines);
    }
    let profile = voice::compose_profile(&table, &lines);
    debug_assert!(profile.chars().count() <= PROFILE_CHARS);
    Ok(store.save_voice_candidate(profile, settled).await?)
}

/// The lines that are one short line of plain description: no link, no handle, no secret and
/// nothing from the never-mention list.
fn usable(lines: Vec<String>, never: &NeverMention, posts: &[Vec<String>]) -> Vec<String> {
    lines
        .into_iter()
        .map(|line| line.trim().trim_start_matches(['-', '*', ' ']).to_owned())
        .filter(|line| {
            let lower = line.to_lowercase();
            !line.is_empty()
                && line.chars().count() <= LINE_CHARS
                && !line.contains('\n')
                && !line.contains('@')
                && !lower.contains("http")
                && !line.contains('#')
                && !line.chars().any(is_emoji)
                && privacy::violation(line, never).is_none()
                // A description is not one of his posts said again.
                && !posts
                    .iter()
                    .any(|post| voice::overlap(&tokens(line), post) >= COPY_AT)
        })
        .take(MAX_LINES)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_short_plain_lines_make_the_profile() {
        let never = NeverMention::new(["acme".to_owned()]);
        let lines = usable(
            vec![
                "- opens with the object, then a reaction".to_owned(),
                "see https://x.com/a".to_owned(),
                "thanks @sama for this".to_owned(),
                "x".repeat(111),
                "works at Acme".to_owned(),
                "Incredible support and quick action".to_owned(),
                "likes #startup tags".to_owned(),
                "ends without a full stop".to_owned(),
            ],
            &never,
            &[tokens("Incredible support and quick action")],
        );
        assert_eq!(
            lines,
            [
                "opens with the object, then a reaction",
                "ends without a full stop"
            ]
        );
    }
}
