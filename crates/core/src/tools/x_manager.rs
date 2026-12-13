//! Tools for the X Manager conversation. None of them approves or publishes: drafts still go
//! through the user's swipe.

use std::sync::Arc;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Effect, Tool, ToolError, ToolOutput};
use crate::engine::{pipeline, rank};
use crate::model::{Labelled, Lane, ModelClient, Purpose, ToolSpec};
use crate::skills::SkillLibrary;
use crate::store::{DraftStatus, OwnHandle, Store};

const LISTED: usize = 8;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArguments {}

/// The best stories the engine has not handled yet.
pub struct NewsTop {
    store: Store,
}

impl NewsTop {
    #[must_use]
    pub fn new(store: Store) -> Self {
        Self { store }
    }
}

#[async_trait]
impl Tool for NewsTop {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "x_news_top",
            description: "List the best fresh news stories not drafted yet, with their ids.",
            parameters: json!({ "type": "object", "properties": {} }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let NoArguments {} = serde_json::from_value(arguments)?;
        let mut stories: Vec<_> = self
            .store
            .recent_stories(100)
            .await?
            .into_iter()
            .filter(|story| story.processed_at.is_none() && rank::worth_attempting(story))
            .collect();
        stories.sort_by(|left, right| rank::score(right).total_cmp(&rank::score(left)));
        let lines: Vec<String> = stories
            .iter()
            .take(LISTED)
            .map(|story| {
                let points = story
                    .top_points
                    .map(|points| format!(", {points} pts"))
                    .unwrap_or_default();
                format!(
                    "- story {}: {} ({} sources{points})",
                    story.id, story.title, story.coverage
                )
            })
            .collect();
        Ok(if lines.is_empty() {
            "no fresh stories".to_owned()
        } else {
            lines.join("\n")
        }
        .into())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StoryArguments {
    story_id: i64,
}

/// Runs the full drafting pipeline on one story. Takes a few minutes on a local model.
pub struct DraftStory {
    model: Arc<dyn ModelClient>,
    http: reqwest::Client,
    store: Store,
    skills: Arc<SkillLibrary>,
}

impl DraftStory {
    #[must_use]
    pub fn new(
        model: Arc<dyn ModelClient>,
        http: reqwest::Client,
        store: Store,
        skills: Arc<SkillLibrary>,
    ) -> Self {
        Self {
            model,
            http,
            store,
            skills,
        }
    }
}

#[async_trait]
impl Tool for DraftStory {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "x_draft_story",
            description: "Write, check and review post drafts for one story id (from x_news_top). \
                          The drafts appear as cards for the user to swipe.",
            parameters: json!({
                "type": "object",
                "properties": { "story_id": { "type": "integer" } },
                "required": ["story_id"]
            }),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Change
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let StoryArguments { story_id } = serde_json::from_value(arguments)?;
        let report = pipeline::draft_story(
            &Labelled::new(&*self.model, Lane::User, "Drafting a story").task(Purpose::Post),
            &self.http,
            &self.store,
            &self.skills,
            story_id,
        )
        .await?;
        Ok(match report.skipped {
            Some(reason) if report.drafts.is_empty() => format!("no drafts: {reason}"),
            _ => format!(
                "{} drafts are waiting as cards for the user",
                report.drafts.len()
            ),
        }
        .into())
    }
}

/// Drafts waiting for the user's decision.
pub struct Drafts {
    store: Store,
}

impl Drafts {
    #[must_use]
    pub fn new(store: Store) -> Self {
        Self { store }
    }
}

#[async_trait]
impl Tool for Drafts {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "x_drafts",
            description: "List the drafts waiting for the user to approve or discard.",
            parameters: json!({ "type": "object", "properties": {} }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let NoArguments {} = serde_json::from_value(arguments)?;
        let lines: Vec<String> = self
            .store
            .open_drafts()
            .await?
            .into_iter()
            .filter(|draft| draft.status == DraftStatus::Proposed)
            .take(LISTED)
            .map(|draft| {
                let score = draft
                    .score
                    .map(|score| format!(" ({score:.1})"))
                    .unwrap_or_default();
                format!(
                    "- draft {}{score}: {}",
                    draft.id,
                    draft.text.replace('\n', " / ")
                )
            })
            .collect();
        Ok(if lines.is_empty() {
            "no drafts waiting".to_owned()
        } else {
            lines.join("\n")
        }
        .into())
    }
}

/// How the user's own recent posts did, from the stored snapshots.
pub struct PostStats {
    store: Store,
    handle: OwnHandle,
}

impl PostStats {
    #[must_use]
    pub fn new(store: Store, handle: OwnHandle) -> Self {
        Self { store, handle }
    }
}

#[async_trait]
impl Tool for PostStats {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "x_post_stats",
            description: "Views, likes and replies of the user's recent posts, newest first.",
            parameters: json!({ "type": "object", "properties": {} }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let NoArguments {} = serde_json::from_value(arguments)?;
        let posts = self.store.own_posts(self.handle.clone(), LISTED).await?;
        let lines: Vec<String> = posts
            .iter()
            .map(|post| {
                let when = post
                    .created_at
                    .map(|at| at.format("%b %d").to_string())
                    .unwrap_or_default();
                let first_line = post.text.lines().next().unwrap_or_default();
                format!(
                    "- {when}: {} views, {} likes, {} replies: {first_line}",
                    post.views.unwrap_or(0),
                    post.likes.unwrap_or(0),
                    post.replies.unwrap_or(0)
                )
            })
            .collect();
        Ok(if lines.is_empty() {
            "no posts tracked yet".to_owned()
        } else {
            lines.join("\n")
        }
        .into())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuleArguments {
    text: String,
}

/// Saves a style rule the user states ("never use emoji"), active at once.
pub struct RememberRule {
    store: Store,
}

impl RememberRule {
    #[must_use]
    pub fn new(store: Store) -> Self {
        Self { store }
    }
}

#[async_trait]
impl Tool for RememberRule {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "x_remember_rule",
            description: "Save a writing rule the user just stated, in under 140 characters. \
                          Only for rules the user said, never ones you infer.",
            parameters: json!({
                "type": "object",
                "properties": { "text": { "type": "string", "maxLength": 140 } },
                "required": ["text"]
            }),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Change
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let RuleArguments { text } = serde_json::from_value(arguments)?;
        let id = self.store.add_user_rule("style".to_owned(), text).await?;
        Ok(format!("saved rule {id}; drafts follow it from now on").into())
    }
}
