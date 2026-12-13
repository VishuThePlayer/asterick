//! The plan and the versions of a project story: what was decided before writing, every version
//! written with its marks and the reasons given, and which one the story's draft carries. The
//! strict editor chooses first; he can choose another, edit one or have one written again.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{DraftId, Store, StoreError};
use crate::engine::review::Scores;

/// What was decided before any version was written, in plain words.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoryPlan {
    /// What changed, in one sentence.
    pub changed: String,
    /// Why someone who has never heard of the project would care.
    pub why_care: String,
    /// The one number the post rests on, with what it measures.
    pub number: String,
    /// Which picture goes with it and what it proves, or why none does.
    pub picture: String,
    /// What the project is, in plain words, when this was its first post and had to introduce it.
    #[serde(default)]
    pub intro: String,
    /// `account` (the account's own intro), `project` (a project's first post) or `normal`.
    #[serde(default)]
    pub mode: String,
}

/// How a version stood after the checks, the bar and the strict editor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VersionVerdict {
    /// The strict editor's choice.
    Picked,
    /// Passed every check and the bar, and was not chosen.
    Cleared,
    /// Broke a rule, missed the bar or was turned down.
    Failed,
}

impl VersionVerdict {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Picked => "picked",
            Self::Cleared => "cleared",
            Self::Failed => "failed",
        }
    }
}

/// A version as the pipeline hands it over.
#[derive(Debug, Clone)]
pub struct NewVersion {
    pub angle: String,
    pub format: String,
    pub text: String,
    /// The writer's own note on this version.
    pub why: String,
    pub score: Option<f64>,
    pub scores: Option<Scores>,
    pub verdict: VersionVerdict,
    /// The reason behind the verdict, in plain words.
    pub reason: String,
    /// Whether the content needs a picture, why, and the file found for it.
    pub picture: PictureCall,
}

/// The plan's call on a picture for one version: used only when the content needs one (a UI, a
/// chart, a number on screen, terminal output, a before and after).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PictureCall {
    pub needed: bool,
    pub why: String,
    /// The file that goes with the version, when it needs one and one was found.
    pub path: Option<String>,
}

/// One stored version of a story's post.
#[derive(Debug, Clone, Serialize)]
pub struct StoryVersion {
    pub id: i64,
    pub story_id: i64,
    pub round: u32,
    pub slot: u32,
    pub angle: String,
    pub format: String,
    pub text: String,
    /// The text as first written, before the editor's edits or his own.
    pub written: String,
    pub why: String,
    pub score: Option<f64>,
    pub scores: Option<Scores>,
    /// `picked`, `cleared` or `failed`.
    pub verdict: String,
    pub reason: String,
    /// `editor` or `you` on the one version the story's draft carries.
    pub chosen_by: Option<String>,
    pub edited: bool,
    /// Whether the content needs a picture, as the plan decided, and why.
    pub needs_picture: bool,
    pub picture_why: String,
    /// The file found for it, when it needs one.
    pub picture: Option<String>,
    /// Which retry wrote it; 0 is the first writing.
    pub retry: u32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// What choosing a version did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Carried {
    pub draft: DraftId,
    /// The draft waits for him: the version did not clear the bar, or he changed its words.
    pub held: bool,
}

const VERSION_SELECT: &str = "SELECT id, story_id, round, slot, angle, format, text, written, why,
        score, scores, verdict, reason, chosen_by, edited, created_at, updated_at,
        needs_picture, picture_why, picture, retry
     FROM story_versions";

fn version_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoryVersion> {
    let scores: Option<String> = row.get(10)?;
    Ok(StoryVersion {
        id: row.get(0)?,
        story_id: row.get(1)?,
        round: row.get(2)?,
        slot: row.get(3)?,
        angle: row.get(4)?,
        format: row.get(5)?,
        text: row.get(6)?,
        written: row.get(7)?,
        why: row.get(8)?,
        score: row.get(9)?,
        scores: scores.and_then(|scores| serde_json::from_str(&scores).ok()),
        verdict: row.get(11)?,
        reason: row.get(12)?,
        chosen_by: row.get(13)?,
        edited: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
        needs_picture: row.get(17)?,
        picture_why: row.get(18)?,
        picture: row.get(19)?,
        retry: row.get(20)?,
    })
}

/// The versions of a story, oldest round first.
pub(super) fn versions_of(conn: &Connection, story_id: i64) -> rusqlite::Result<Vec<StoryVersion>> {
    let mut statement = conn.prepare_cached(&format!(
        "{VERSION_SELECT} WHERE story_id = ?1 ORDER BY retry, round, slot, id"
    ))?;
    statement.query_map([story_id], version_from_row)?.collect()
}

pub(super) fn plan_of(conn: &Connection, story_id: i64) -> rusqlite::Result<Option<StoryPlan>> {
    conn.query_row(
        "SELECT changed, why_care, number, picture, intro, mode FROM story_plans WHERE story_id = ?1",
        [story_id],
        |row| {
            Ok(StoryPlan {
                changed: row.get(0)?,
                why_care: row.get(1)?,
                number: row.get(2)?,
                picture: row.get(3)?,
                intro: row.get(4)?,
                mode: row.get(5)?,
            })
        },
    )
    .optional()
}

fn version_row(conn: &Connection, id: i64) -> Result<StoryVersion, StoreError> {
    conn.query_row(
        &format!("{VERSION_SELECT} WHERE id = ?1"),
        [id],
        version_from_row,
    )
    .optional()?
    .ok_or_else(|| StoreError::Missing(format!("version {id} does not exist")))
}

/// The story's drafts he can still decide on.
pub(super) fn open_drafts(conn: &Connection, story_id: i64) -> rusqlite::Result<Vec<i64>> {
    let mut statement = conn.prepare_cached(
        "SELECT id FROM drafts WHERE story_id = ?1 AND status IN ('proposed', 'approved')
         AND expired_at IS NULL ORDER BY id",
    )?;
    statement.query_map([story_id], |row| row.get(0))?.collect()
}

/// Refuses a change to a story whose post is already on its way to X or on it.
pub(super) fn require_not_out(conn: &Connection, story_id: i64) -> Result<(), StoreError> {
    let out: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM drafts WHERE story_id = ?1 AND status = 'posted')
             OR EXISTS (SELECT 1 FROM autopilot_log WHERE story_id = ?1 AND channel = 'posts'
                        AND status IN ('scheduling', 'scheduled', 'sent', 'posted'))
             OR EXISTS (SELECT 1 FROM post_attempts a JOIN drafts d ON d.id = a.draft_id
                        WHERE d.story_id = ?1 AND a.state = 'watching')",
        [story_id],
        |row| row.get(0),
    )?;
    if out {
        return Err(StoreError::Invalid(
            "this story's post is already scheduled or posted on X; cancel it there before changing it"
                .to_owned(),
        ));
    }
    Ok(())
}

/// Makes `version` the one the story's draft carries: a fresh draft with its text replaces any
/// open one, so the rest before the autopilot looks at it starts again. A version that did not
/// clear the bar, or whose words he changed, is held: posting it is his call.
fn carry(conn: &Connection, version: &StoryVersion) -> Result<Carried, StoreError> {
    require_not_out(conn, version.story_id)?;
    let now = Utc::now();
    let old = open_drafts(conn, version.story_id)?;
    let held = version.verdict == "failed" || version.edited;
    // A picture goes along only when the content needs one: the one he put on the draft being
    // replaced, else the file found for this version.
    let carried: Option<(Option<String>, Option<String>)> = match old.last() {
        Some(id) => conn
            .query_row(
                "SELECT CASE WHEN media_kind = 'file' THEN media_query END, mix_bucket
                 FROM drafts WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?,
        None => None,
    };
    let (old_file, old_bucket) = carried.unwrap_or_default();
    let media_query = version
        .needs_picture
        .then(|| old_file.or_else(|| version.picture.clone()))
        .flatten();
    let media_kind = media_query.as_ref().map(|_| "file");
    let bucket = if let Some(bucket) = old_bucket {
        bucket
    } else {
        let key: Option<String> = conn
            .query_row(
                "SELECT key FROM made_stories WHERE story_id = ?1",
                [version.story_id],
                |row| row.get(0),
            )
            .optional()?;
        crate::engine::mix::bucket(&version.format, key.as_deref(), key.is_none()).to_owned()
    };
    // A version that needs a picture and has none waits for him too.
    let held = held || (version.needs_picture && media_query.is_none());
    let by_editor = version.verdict == "picked" && !version.edited;
    let scores = version
        .scores
        .map(|scores| serde_json::to_string(&scores))
        .transpose()?;
    conn.execute(
        "INSERT INTO drafts (text, hook_type, status, created_at, story_id, score, review_note,
                             media_kind, media_query, scores, mix_bucket, held_at, reasoning,
                             editor_reasoning)
         VALUES (?1, ?2, 'proposed', ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            version.text,
            version.format,
            now,
            version.story_id,
            version.score,
            media_kind,
            media_query,
            scores,
            bucket,
            held.then_some(now),
            version.why,
            if by_editor {
                version.reason.as_str()
            } else {
                ""
            },
        ],
    )?;
    let draft = DraftId(conn.last_insert_rowid());
    for id in old {
        conn.execute(
            "UPDATE post_attempts SET state = 'cancelled', finished_at = ?2
             WHERE draft_id = ?1 AND state = 'unseen'",
            params![id, now],
        )?;
        conn.execute(
            "UPDATE drafts SET status = 'rejected',
                               closed_reason = 'replaced by another version'
             WHERE id = ?1",
            [id],
        )?;
    }
    conn.execute(
        "UPDATE story_versions SET chosen_by = NULL WHERE story_id = ?1",
        [version.story_id],
    )?;
    conn.execute(
        "UPDATE story_versions SET chosen_by = ?2, updated_at = ?3 WHERE id = ?1",
        params![version.id, if by_editor { "editor" } else { "you" }, now],
    )?;
    Ok(Carried { draft, held })
}

impl Store {
    /// Keeps the plan made for a story before it is written; a later plan replaces it.
    pub async fn save_story_plan(&self, story_id: i64, plan: StoryPlan) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO story_plans (story_id, changed, why_care, number, picture, created_at,
                                          intro, mode)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT (story_id) DO UPDATE SET changed = ?2, why_care = ?3, number = ?4,
                                                      picture = ?5, created_at = ?6, intro = ?7,
                                                      mode = ?8",
                params![
                    story_id,
                    plan.changed,
                    plan.why_care,
                    plan.number,
                    plan.picture,
                    Utc::now(),
                    plan.intro,
                    if plan.mode.is_empty() {
                        "normal"
                    } else {
                        plan.mode.as_str()
                    }
                ],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn story_plan(&self, story_id: i64) -> Result<Option<StoryPlan>, StoreError> {
        self.call(move |conn| Ok(plan_of(conn, story_id)?)).await
    }

    /// Stores the versions of one write round, in order, and returns their ids.
    pub async fn save_versions(
        &self,
        story_id: i64,
        round: u32,
        versions: Vec<NewVersion>,
    ) -> Result<Vec<i64>, StoreError> {
        self.save_retry_versions(story_id, (0, round), versions)
            .await
    }

    /// Stores the versions one write round of a retry made. `(retry, round)`: retry 0 is the
    /// first writing.
    pub async fn save_retry_versions(
        &self,
        story_id: i64,
        (retry, round): (u32, u32),
        versions: Vec<NewVersion>,
    ) -> Result<Vec<i64>, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let now = Utc::now();
            let mut ids = Vec::with_capacity(versions.len());
            for (slot, version) in versions.into_iter().enumerate() {
                let scores = version
                    .scores
                    .map(|scores| serde_json::to_string(&scores))
                    .transpose()?;
                tx.execute(
                    "INSERT INTO story_versions (story_id, round, slot, angle, format, text,
                         written, why, score, scores, verdict, reason, created_at, updated_at,
                         needs_picture, picture_why, picture, retry)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13,
                             ?14, ?15, ?16)",
                    params![
                        story_id,
                        round,
                        i64::try_from(slot).unwrap_or(i64::MAX),
                        version.angle,
                        version.format,
                        version.text,
                        version.why,
                        version.score,
                        scores,
                        version.verdict.as_str(),
                        version.reason,
                        now,
                        version.picture.needed,
                        version.picture.why,
                        version.picture.path,
                        retry,
                    ],
                )?;
                ids.push(tx.last_insert_rowid());
            }
            tx.commit()?;
            Ok(ids)
        })
        .await
    }

    /// Every version written for a story, oldest round first.
    pub async fn story_versions(&self, story_id: i64) -> Result<Vec<StoryVersion>, StoreError> {
        self.call(move |conn| Ok(versions_of(conn, story_id)?))
            .await
    }

    /// The shape of the chosen version of each of his last `limit` posted stories, newest first.
    pub async fn recent_shapes(&self, limit: usize) -> Result<Vec<String>, StoreError> {
        let limit = i64::try_from(limit).unwrap_or(i64::MAX);
        self.call(move |conn| {
            let mut statement = conn.prepare(
                "SELECT (SELECT v.format FROM story_versions v
                         WHERE v.story_id = d.story_id AND v.chosen_by IS NOT NULL
                         ORDER BY v.id DESC LIMIT 1)
                 FROM drafts d
                 WHERE d.status = 'posted' AND d.story_id IS NOT NULL
                 GROUP BY d.story_id ORDER BY MAX(d.id) DESC LIMIT ?1",
            )?;
            let shapes = statement
                .query_map(params![limit], |row| row.get::<_, Option<String>>(0))?
                .filter_map(Result::transpose)
                .collect::<Result<Vec<String>, _>>()?;
            Ok(shapes)
        })
        .await
    }

    pub async fn story_version(&self, id: i64) -> Result<StoryVersion, StoreError> {
        self.call(move |conn| version_row(conn, id)).await
    }

    /// Sets how a version stood and why.
    pub async fn judge_version(
        &self,
        id: i64,
        verdict: VersionVerdict,
        reason: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE story_versions SET verdict = ?2, reason = ?3, updated_at = ?4
                 WHERE id = ?1",
                params![id, verdict.as_str(), reason, Utc::now()],
            )?;
            Ok(())
        })
        .await
    }

    /// The strict editor's pick became the story's draft: the version takes the text the draft
    /// was stored with (the editor's edits applied) and is marked as the one chosen.
    pub async fn settle_pick(&self, id: i64, text: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let now = Utc::now();
            tx.execute(
                "UPDATE story_versions SET chosen_by = NULL
                 WHERE story_id = (SELECT story_id FROM story_versions WHERE id = ?1)",
                [id],
            )?;
            tx.execute(
                "UPDATE story_versions SET text = ?2, verdict = 'picked', chosen_by = 'editor',
                                           updated_at = ?3
                 WHERE id = ?1",
                params![id, text, now],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// He chose this version: it becomes the story's draft in place of any open one.
    ///
    /// # Errors
    /// The version is not there, or the story's post is already scheduled or posted.
    pub async fn choose_version(&self, id: i64) -> Result<Carried, StoreError> {
        let carried = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let version = version_row(&tx, id)?;
                // A choice other than the editor's pick teaches the learner what he prefers.
                let picked: Option<String> = tx
                    .query_row(
                        "SELECT text FROM story_versions
                         WHERE story_id = ?1 AND verdict = 'picked' AND id != ?2 LIMIT 1",
                        params![version.story_id, id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let carried = carry(&tx, &version)?;
                if let Some(picked) = picked {
                    super::retries::record_signal(
                        &tx,
                        version.story_id,
                        "prefer",
                        (&picked, &version.text),
                    )?;
                }
                tx.commit()?;
                Ok(carried)
            })
            .await?;
        self.add_feed(super::FeedKind::Draft, carried.draft.to_string())
            .await?;
        self.notify_drafts();
        Ok(carried)
    }

    /// He changed a version's words. When it is the one the draft carries, the draft takes the
    /// new text and is held, so the autopilot never posts words he has not released.
    ///
    /// # Errors
    /// The version is not there, or the story's post is already scheduled or posted.
    pub async fn edit_version(&self, id: i64, text: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let version = version_row(&tx, id)?;
            if version.text.trim() == text.trim() {
                return Ok(());
            }
            let now = Utc::now();
            super::retries::record_signal(
                &tx,
                version.story_id,
                "edit",
                (version.text.trim(), text.trim()),
            )?;
            if version.chosen_by.is_some() {
                require_not_out(&tx, version.story_id)?;
                tx.execute(
                    "UPDATE drafts SET text = ?2, held_at = COALESCE(held_at, ?3)
                     WHERE story_id = ?1 AND status IN ('proposed', 'approved')
                       AND expired_at IS NULL",
                    params![version.story_id, text, now],
                )?;
            }
            tx.execute(
                "UPDATE story_versions SET text = ?2, edited = 1, updated_at = ?3,
                     chosen_by = CASE WHEN chosen_by IS NULL THEN NULL ELSE 'you' END
                 WHERE id = ?1",
                params![id, text, now],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// A version was written again: the new text, marks and verdict replace the old in its slot.
    /// When the draft carried it, a fresh draft carries the new text (held unless it cleared).
    ///
    /// # Errors
    /// The version is not there, or the story's post is already scheduled or posted.
    pub async fn rewrite_version(
        &self,
        id: i64,
        new: NewVersion,
    ) -> Result<StoryVersion, StoreError> {
        let (version, carried) = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let before = version_row(&tx, id)?;
                let scores = new
                    .scores
                    .map(|scores| serde_json::to_string(&scores))
                    .transpose()?;
                // The editor never read the new words, so it is never its pick.
                tx.execute(
                    "UPDATE story_versions SET angle = ?2, format = ?3, text = ?4, written = ?4,
                         why = ?5, score = ?6, scores = ?7, verdict = ?8, reason = ?9,
                         edited = 0, updated_at = ?10, needs_picture = ?11, picture_why = ?12,
                         picture = ?13
                     WHERE id = ?1",
                    params![
                        id,
                        new.angle,
                        new.format,
                        new.text,
                        new.why,
                        new.score,
                        scores,
                        match new.verdict {
                            VersionVerdict::Failed => "failed",
                            VersionVerdict::Picked | VersionVerdict::Cleared => "cleared",
                        },
                        new.reason,
                        Utc::now(),
                        new.picture.needed,
                        new.picture.why,
                        new.picture.path,
                    ],
                )?;
                let after = version_row(&tx, id)?;
                let carried = if before.chosen_by.is_some() {
                    Some(carry(&tx, &after)?)
                } else {
                    None
                };
                let after = version_row(&tx, id)?;
                tx.commit()?;
                Ok((after, carried))
            })
            .await?;
        if let Some(carried) = carried {
            self.add_feed(super::FeedKind::Draft, carried.draft.to_string())
                .await?;
        }
        self.notify_drafts();
        Ok(version)
    }

    /// The story's drafts he can still decide on, and no version is marked as chosen any more:
    /// for rejecting the story. The caller rejects each draft, which teaches the learner.
    pub async fn drop_story_choice(&self, story_id: i64) -> Result<Vec<DraftId>, StoreError> {
        self.call(move |conn| {
            let open = open_drafts(conn, story_id)?;
            conn.execute(
                "UPDATE story_versions SET chosen_by = NULL WHERE story_id = ?1",
                [story_id],
            )?;
            Ok(open.into_iter().map(DraftId).collect())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{MediaFile, NewMade};

    fn new(text: &str, score: f64, verdict: VersionVerdict) -> NewVersion {
        NewVersion {
            angle: "the number first".into(),
            format: "measured".into(),
            text: text.into(),
            why: "leads with the number".into(),
            score: Some(score),
            scores: Some(Scores::default()),
            verdict,
            reason: String::new(),
            picture: PictureCall {
                needed: true,
                why: "the token counter is the proof".into(),
                path: Some("C:/shots/prompt.png".into()),
            },
        }
    }

    async fn story(db: &Store) -> i64 {
        db.record_made(NewMade {
            kind: "shiplog",
            key: "shiplog:2026-12-12".into(),
            title: "Asterick: cut the prompt".into(),
            brief: "Write it.".into(),
            facts: vec!["Shipped: cut the prompt to 1,155 tokens".into()],
            not_before: None,
            source_post_id: None,
            media: vec![MediaFile {
                project: "Asterick".into(),
                path: "C:/shots/prompt.png".into(),
                kind: "image".into(),
                why: "the token count".into(),
            }],
            project: Some("Asterick".into()),
            thinking: String::new(),
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn his_choice_replaces_the_draft_and_a_weak_or_edited_one_is_held() {
        let db = Store::open_in_memory().unwrap();
        let story_id = story(&db).await;
        db.save_story_plan(
            story_id,
            StoryPlan {
                number: "1,155 tokens".into(),
                ..StoryPlan::default()
            },
        )
        .await
        .unwrap();
        let ids = db
            .save_versions(
                story_id,
                1,
                vec![
                    new(
                        "asterick's prompt is 1,155 tokens now",
                        9.0,
                        VersionVerdict::Cleared,
                    ),
                    new(
                        "cut asterick's prompt to 1,155 tokens",
                        8.6,
                        VersionVerdict::Cleared,
                    ),
                    new(
                        "1,155 tokens. that's the prompt",
                        7.0,
                        VersionVerdict::Failed,
                    ),
                ],
            )
            .await
            .unwrap();
        assert_eq!(
            db.story_plan(story_id).await.unwrap().unwrap().number,
            "1,155 tokens"
        );

        // A version that cleared the bar becomes an ordinary waiting draft with the picture.
        let first = db.choose_version(ids[1]).await.unwrap();
        assert!(!first.held);
        let draft = db.draft(first.draft).await.unwrap();
        assert_eq!(draft.text, "cut asterick's prompt to 1,155 tokens");
        assert_eq!(draft.media_query.as_deref(), Some("C:/shots/prompt.png"));
        let candidates = db.autopilot_post_candidates().await.unwrap();
        assert_eq!((candidates.len(), candidates[0].held), (1, false));

        // One under the bar replaces it and waits for him.
        let second = db.choose_version(ids[2]).await.unwrap();
        assert!(second.held);
        let candidates = db.autopilot_post_candidates().await.unwrap();
        assert_eq!(candidates.len(), 1, "the replaced draft is closed");
        assert_eq!((candidates[0].id, candidates[0].held), (second.draft, true));
        let versions = db.story_versions(story_id).await.unwrap();
        let chosen: Vec<_> = versions.iter().map(|v| v.chosen_by.as_deref()).collect();
        assert_eq!(chosen, [None, None, Some("you")]);

        // Editing the chosen one changes the draft's words and keeps it held.
        db.edit_version(
            ids[2],
            "1,155 tokens. that's asterick's whole prompt".into(),
        )
        .await
        .unwrap();
        let draft = db.draft(second.draft).await.unwrap();
        assert_eq!(draft.text, "1,155 tokens. that's asterick's whole prompt");
        let edited = db.story_version(ids[2]).await.unwrap();
        assert!(edited.edited);
        assert_eq!(edited.written, "1,155 tokens. that's the prompt");

        // Rejecting the story leaves no version chosen and names the draft to reject.
        assert_eq!(
            db.drop_story_choice(story_id).await.unwrap(),
            [second.draft]
        );
        let versions = db.story_versions(story_id).await.unwrap();
        assert!(versions.iter().all(|version| version.chosen_by.is_none()));
    }

    #[tokio::test]
    async fn a_story_already_on_its_way_to_x_cannot_be_changed() {
        let db = Store::open_in_memory().unwrap();
        let story_id = story(&db).await;
        let ids = db
            .save_versions(
                story_id,
                1,
                vec![
                    new(
                        "asterick's prompt is 1,155 tokens now",
                        9.0,
                        VersionVerdict::Picked,
                    ),
                    new(
                        "cut asterick's prompt to 1,155 tokens",
                        8.6,
                        VersionVerdict::Cleared,
                    ),
                ],
            )
            .await
            .unwrap();
        let carried = db.choose_version(ids[0]).await.unwrap();
        assert!(!carried.held);
        let picked = db.story_version(ids[0]).await.unwrap();
        assert_eq!(picked.chosen_by.as_deref(), Some("editor"));
        db.call(move |conn| {
            conn.execute(
                "UPDATE drafts SET status = 'posted' WHERE id = ?1",
                [carried.draft.0],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        assert!(matches!(
            db.choose_version(ids[1]).await,
            Err(StoreError::Invalid(_))
        ));
        assert!(matches!(
            db.edit_version(ids[0], "something else".into()).await,
            Err(StoreError::Invalid(_))
        ));
    }

    #[tokio::test]
    async fn his_edit_of_a_version_is_kept_as_a_correction_for_the_learner() {
        let db = Store::open_in_memory().unwrap();
        let story_id = story(&db).await;
        let ids = db
            .save_versions(
                story_id,
                1,
                vec![new(
                    "asterick's prompt is 1,155 tokens now",
                    9.0,
                    VersionVerdict::Cleared,
                )],
            )
            .await
            .unwrap();
        assert_eq!(db.recent_corrections(4).await.unwrap().len(), 0);
        db.edit_version(ids[0], "asterick's prompt is down to 1,155 tokens".into())
            .await
            .unwrap();
        // Saving the same words again changes nothing and teaches nothing.
        db.edit_version(ids[0], "asterick's prompt is down to 1,155 tokens".into())
            .await
            .unwrap();
        assert_eq!(
            db.recent_corrections(4).await.unwrap(),
            [
                "he changed \"asterick's prompt is 1,155 tokens now\" to \"asterick's prompt is down to 1,155 tokens\""
            ]
        );
        // It is also a scoped line the writer reads on later posts.
        let learned = db.learned_prompt("original", "").await.unwrap();
        assert!(learned.text.contains("he reworded"), "{}", learned.text);
    }

    #[tokio::test]
    async fn choosing_another_than_the_editors_pick_is_kept_as_a_preference() {
        let db = Store::open_in_memory().unwrap();
        let story_id = story(&db).await;
        let ids = db
            .save_versions(
                story_id,
                1,
                vec![
                    new(
                        "cut asterick's prompt to 1,155 tokens",
                        9.0,
                        VersionVerdict::Picked,
                    ),
                    new(
                        "asterick's prompt is 1,155 tokens now",
                        8.6,
                        VersionVerdict::Cleared,
                    ),
                ],
            )
            .await
            .unwrap();
        // Choosing the editor's own pick says nothing.
        db.choose_version(ids[0]).await.unwrap();
        assert_eq!(db.recent_corrections(4).await.unwrap().len(), 0);
        db.choose_version(ids[1]).await.unwrap();
        assert_eq!(
            db.recent_corrections(4).await.unwrap(),
            [
                "he preferred \"asterick's prompt is 1,155 tokens now\" over \"cut asterick's prompt to 1,155 tokens\""
            ]
        );
    }
}
