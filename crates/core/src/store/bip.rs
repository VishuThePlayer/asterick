//! What the Build in public tab reads: the stories made from his projects with the drafts written
//! for them, what became of each draft, and Claude's reasoning at each step (the pick, the
//! writer, the strict editor).

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::Serialize;

use super::retries::{ScheduledOnX, StoryRetry, retries_and_stage};
use super::versions::{plan_of, versions_of};
use super::{DraftId, MediaFile, Store, StoreError, StoryPlan, StoryVersion};

/// One decision of the strict editor on a story.
#[derive(Debug, Clone, Serialize)]
pub struct StoryVerdict {
    /// `picked` or `rejected`.
    pub outcome: String,
    pub reasoning: String,
    /// The edits asked for when picked, the reason for each candidate when rejected.
    pub detail: String,
    pub created_at: DateTime<Utc>,
}

/// A draft written for a story, with its fate and its views.
#[derive(Debug, Clone, Serialize)]
pub struct BipDraft {
    pub id: DraftId,
    pub text: String,
    /// `proposed`, `approved`, `rejected` or `posted`.
    pub status: String,
    /// What the autopilot did with it: `scheduled`, `sent`, `posted`, `failed` and so on.
    pub autopilot: Option<String>,
    pub score: Option<f64>,
    pub created_at: DateTime<Utc>,
    pub posted_at: Option<DateTime<Utc>>,
    pub closed_reason: Option<String>,
    pub reviewer_note: Option<String>,
    pub media_kind: Option<String>,
    pub media_query: Option<String>,
    pub post_id: Option<String>,
    pub views: Option<i64>,
    /// The writer's own words: why this story, the angle, what it cut.
    pub reasoning: String,
    pub editor_reasoning: String,
    pub editor_critique: String,
    /// He held it, or changed its words: the autopilot leaves it alone.
    pub held: bool,
}

/// A story made from a project's work, everything about it in one place.
#[derive(Debug, Clone, Serialize)]
pub struct BipStory {
    pub story_id: Option<i64>,
    pub kind: String,
    pub key: String,
    pub project: Option<String>,
    pub title: String,
    pub created_at: DateTime<Utc>,
    /// Why nothing was made, when nothing was.
    pub skipped: Option<String>,
    /// Why this story was picked and what it left out.
    pub thinking: String,
    pub facts: Vec<String>,
    pub media: Vec<MediaFile>,
    /// Why the engine wrote nothing, when it did not.
    pub engine_note: Option<String>,
    pub verdicts: Vec<StoryVerdict>,
    pub drafts: Vec<BipDraft>,
    /// What was decided before writing: the story's thinking.
    pub plan: Option<StoryPlan>,
    /// Every version written, oldest round first.
    pub versions: Vec<StoryVersion>,
    /// The times he asked for it again, with his reasons.
    pub retries: Vec<StoryRetry>,
    /// The post X still holds scheduled for this story, which a retry leaves alone.
    pub scheduled_on_x: Option<ScheduledOnX>,
    /// Why it cannot be retried, when it cannot.
    pub retry_blocked: Option<String>,
}

/// What a project's posts came to.
#[derive(Debug, Clone, Default, Serialize)]
pub struct ProjectPosts {
    pub posts: i64,
    pub views: i64,
    pub last_posted_at: Option<DateTime<Utc>>,
}

const DRAFTS_OF_STORY: &str = "SELECT d.id, d.text, d.status, l.status, d.score, d.created_at,
        d.posted_at, d.closed_reason, d.review_note, d.media_kind, d.media_query,
        COALESCE(d.post_id, l.post_id), d.reasoning, d.editor_reasoning, d.editor_critique,
        (SELECT MAX(views) FROM metric_snapshots WHERE post_id = COALESCE(d.post_id, l.post_id)),
        d.held_at IS NOT NULL
     FROM drafts d
     LEFT JOIN autopilot_log l ON l.id =
        (SELECT MAX(id) FROM autopilot_log WHERE draft_id = d.id AND channel = 'posts')
     WHERE d.story_id = ?1 ORDER BY d.id";

impl Store {
    /// Keeps the strict editor's decision on a story.
    pub async fn record_verdict(
        &self,
        story_id: i64,
        picked: bool,
        reasoning: String,
        detail: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO story_verdicts (story_id, outcome, reasoning, detail, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    story_id,
                    if picked { "picked" } else { "rejected" },
                    reasoning,
                    detail,
                    Utc::now()
                ],
            )?;
            Ok(())
        })
        .await
    }

    /// Keeps what the writer and the editor said about a draft.
    pub async fn set_draft_thinking(
        &self,
        draft: DraftId,
        reasoning: String,
        editor_reasoning: String,
        editor_critique: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE drafts SET reasoning = ?2, editor_reasoning = ?3, editor_critique = ?4
                 WHERE id = ?1",
                params![draft.0, reasoning, editor_reasoning, editor_critique],
            )?;
            Ok(())
        })
        .await
    }

    /// Stories made from his projects since `since`, newest first, each with its drafts.
    pub async fn bip_stories(
        &self,
        since: DateTime<Utc>,
        limit: usize,
    ) -> Result<Vec<BipStory>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT m.story_id, m.kind, m.key, m.project, COALESCE(s.title, m.key),
                        m.created_at, m.skipped, m.thinking, m.media, s.engine_note,
                        (SELECT summary FROM news_items WHERE story_id = m.story_id
                         ORDER BY id LIMIT 1)
                 FROM made_stories m LEFT JOIN stories s ON s.id = m.story_id
                 WHERE m.created_at >= ?1 AND m.kind IN ('shiplog', 'weekly', 'thread', 'week', 'encore')
                 ORDER BY m.created_at DESC, m.id DESC LIMIT ?2",
            )?;
            let rows = statement.query_map(params![since, limit], |row| {
                let media: String = row.get(8)?;
                let summary: Option<String> = row.get(10)?;
                Ok(BipStory {
                    story_id: row.get(0)?,
                    kind: row.get(1)?,
                    key: row.get(2)?,
                    project: row.get(3)?,
                    title: row.get(4)?,
                    created_at: row.get(5)?,
                    skipped: row.get(6)?,
                    thinking: row.get(7)?,
                    media: serde_json::from_str(&media).unwrap_or_default(),
                    engine_note: row.get(9)?,
                    // The first line is the brief to the writer, not a fact.
                    facts: summary
                        .unwrap_or_default()
                        .lines()
                        .filter(|line| !line.starts_with("BRIEF:") && !line.trim().is_empty())
                        .map(str::to_owned)
                        .collect(),
                    verdicts: Vec::new(),
                    drafts: Vec::new(),
                    plan: None,
                    versions: Vec::new(),
                    retries: Vec::new(),
                    scheduled_on_x: None,
                    retry_blocked: Some("nothing was written to retry".to_owned()),
                })
            })?;
            let mut stories = rows.collect::<rusqlite::Result<Vec<_>>>()?;
            let mut verdicts = conn.prepare_cached(
                "SELECT outcome, reasoning, detail, created_at FROM story_verdicts
                 WHERE story_id = ?1 ORDER BY id",
            )?;
            let mut drafts = conn.prepare_cached(DRAFTS_OF_STORY)?;
            for story in &mut stories {
                let Some(id) = story.story_id else {
                    continue;
                };
                story.verdicts = verdicts
                    .query_map([id], |row| {
                        Ok(StoryVerdict {
                            outcome: row.get(0)?,
                            reasoning: row.get(1)?,
                            detail: row.get(2)?,
                            created_at: row.get(3)?,
                        })
                    })?
                    .collect::<rusqlite::Result<_>>()?;
                story.drafts = drafts
                    .query_map([id], |row| {
                        Ok(BipDraft {
                            id: DraftId(row.get(0)?),
                            text: row.get(1)?,
                            status: row.get(2)?,
                            autopilot: row.get(3)?,
                            score: row.get(4)?,
                            created_at: row.get(5)?,
                            posted_at: row.get(6)?,
                            closed_reason: row.get(7)?,
                            reviewer_note: row.get(8)?,
                            media_kind: row.get(9)?,
                            media_query: row.get(10)?,
                            post_id: row.get(11)?,
                            reasoning: row.get(12)?,
                            editor_reasoning: row.get(13)?,
                            editor_critique: row.get(14)?,
                            views: row.get(15)?,
                            held: row.get(16)?,
                        })
                    })?
                    .collect::<rusqlite::Result<_>>()?;
                story.plan = plan_of(conn, id)?;
                story.versions = versions_of(conn, id)?;
                let state = retries_and_stage(conn, id)?;
                story.retries = state.retries;
                story.scheduled_on_x = state.scheduled;
                story.retry_blocked = state.blocked;
            }
            Ok(stories)
        })
        .await
    }

    /// Posts made about each project (by the project's name), and what they got.
    pub async fn project_posts(&self) -> Result<HashMap<String, ProjectPosts>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(
                "SELECT lower(m.project), COUNT(*), COALESCE(SUM(v.views), 0), MAX(d.posted_at)
                 FROM made_stories m
                 JOIN drafts d ON d.story_id = m.story_id AND d.status = 'posted'
                 LEFT JOIN (SELECT post_id, MAX(views) AS views FROM metric_snapshots
                            GROUP BY post_id) v ON v.post_id = d.post_id
                 WHERE m.project IS NOT NULL
                 GROUP BY lower(m.project)",
            )?;
            let rows = statement.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    ProjectPosts {
                        posts: row.get(1)?,
                        views: row.get(2)?,
                        last_posted_at: row.get(3)?,
                    },
                ))
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::NewMade;

    #[tokio::test]
    async fn a_story_carries_its_thinking_its_verdicts_and_its_drafts() {
        let db = Store::open_in_memory().unwrap();
        let id = db
            .record_made(NewMade {
                kind: "shiplog",
                key: "shiplog:2026-12-12".into(),
                title: "Asterick: cut the prompt".into(),
                brief: "Write it.".into(),
                facts: vec!["Shipped: cut the prompt to 1,155 tokens".into()],
                not_before: None,
                source_post_id: None,
                media: Vec::new(),
                project: Some("Asterick".into()),
                thinking: "Picked Asterick; cut Portfolio.".into(),
            })
            .await
            .unwrap();
        db.record_verdict(id, false, "None named the thing.".into(), "a; b".into())
            .await
            .unwrap();
        let stories = db
            .bip_stories(Utc::now() - chrono::TimeDelta::days(1), 10)
            .await
            .unwrap();
        assert_eq!(stories.len(), 1);
        assert_eq!(stories[0].thinking, "Picked Asterick; cut Portfolio.");
        assert_eq!(
            stories[0].facts,
            ["Shipped: cut the prompt to 1,155 tokens"]
        );
        assert_eq!(stories[0].verdicts[0].outcome, "rejected");
        assert!(stories[0].drafts.is_empty());
        assert!(db.project_posts().await.unwrap().is_empty());
    }
}
