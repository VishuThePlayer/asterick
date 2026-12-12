//! What the autopilot did and how it turned out. One row of `autopilot_log` is one decision about
//! one draft (a scheduled post) or one fresh post (a reply). Rows move from "the press is under
//! way", to "X accepted it", to "found on X" or "never turned up", and later gain the views.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::types::ToSql;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use super::drafts::{DraftId, DraftStatus, log_event, require_status};
use super::outcomes::{DAY_AGE, EARLY_AGE, HOUR_AGE, views_near};
use super::{OwnHandle, Standing, Store, StoreError};
use crate::autopilot::{Channel, Check, LOST_AFTER};
use crate::engine::review::Scores;
use crate::xlab::publish::PublishMode;

/// A scheduled post that is not on X this long after its time was deleted or cancelled there.
const MISSING_AFTER: TimeDelta = TimeDelta::minutes(30);
/// A reply that has not turned up this long after it was sent never will.
const UNVERIFIED_AFTER: TimeDelta = TimeDelta::minutes(30);

/// The user's switch and any pause, for one channel.
#[derive(Debug, Clone, Default, Serialize)]
pub struct ChannelState {
    /// The user switched it off.
    pub off: bool,
    /// Why the autopilot paused itself; the user resumes it.
    pub paused: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LogRow {
    pub id: i64,
    pub channel: String,
    pub draft_id: Option<i64>,
    pub story_id: Option<i64>,
    pub parent_id: Option<String>,
    pub parent_handle: Option<String>,
    pub text: String,
    pub mode: String,
    pub score: Option<f64>,
    pub checks: Vec<Check>,
    pub status: String,
    pub detail: Option<String>,
    pub scheduled_for: Option<DateTime<Utc>>,
    pub acted_at: DateTime<Utc>,
    pub post_id: Option<String>,
    pub views_2h: Option<i64>,
    pub views_24h: Option<i64>,
    pub finished_at: Option<DateTime<Utc>>,
    /// `autopilot`, or `you` when he pressed Send now or Schedule now.
    pub actor: String,
}

const LOG_SELECT: &str =
    "SELECT id, channel, draft_id, story_id, parent_id, parent_handle, text, mode,
        score, checks, status, detail, scheduled_for, acted_at, post_id, views_2h, views_24h,
        finished_at, actor FROM autopilot_log";

fn log_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LogRow> {
    let checks: String = row.get(9)?;
    Ok(LogRow {
        id: row.get(0)?,
        channel: row.get(1)?,
        draft_id: row.get(2)?,
        story_id: row.get(3)?,
        parent_id: row.get(4)?,
        parent_handle: row.get(5)?,
        text: row.get(6)?,
        mode: row.get(7)?,
        score: row.get(8)?,
        checks: serde_json::from_str(&checks).unwrap_or_default(),
        status: row.get(10)?,
        detail: row.get(11)?,
        scheduled_for: row.get(12)?,
        acted_at: row.get(13)?,
        post_id: row.get(14)?,
        views_2h: row.get(15)?,
        views_24h: row.get(16)?,
        finished_at: row.get(17)?,
        actor: row.get(18)?,
    })
}

/// A proposed draft the posts autopilot may consider.
#[derive(Debug, Clone)]
pub struct PostCandidate {
    pub id: DraftId,
    pub text: String,
    /// The draft's format: reaction, contrast, question and so on.
    pub format: Option<String>,
    pub total: Option<f64>,
    pub scores: Option<Scores>,
    pub story_id: Option<i64>,
    pub story_title: Option<String>,
    pub source_url: Option<String>,
    /// When the story first appeared in the feed.
    pub story_started: Option<DateTime<Utc>>,
    pub media_kind: Option<String>,
    pub media_query: Option<String>,
    pub created_at: DateTime<Utc>,
    /// He pressed Hold, or edited it: the autopilot leaves it alone.
    pub held: bool,
    /// How it stood against known posts, once the reviewer has compared them.
    pub reviewer: Option<Standing>,
    /// The content-mix bucket it counts toward (`engine::mix`).
    pub mix_bucket: Option<String>,
}

/// What the autopilot will do with a waiting draft, for its card.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum DraftAuto {
    /// Resting until `looks_at`, then the autopilot considers it.
    Waiting {
        looks_at: DateTime<Utc>,
    },
    Held,
    Skipped {
        why: String,
    },
    Scheduled {
        at: Option<DateTime<Utc>>,
        log_id: i64,
    },
}

/// A draft's newest log row: its id, status, why in plain words, and its time on X.
type LastLog = (i64, String, Option<String>, Option<DateTime<Utc>>);

/// The columns `candidate_from_row` reads.
const CANDIDATE_SELECT: &str = "SELECT d.id, d.text, d.score, d.scores, d.story_id, s.title,
        (SELECT url FROM news_items WHERE story_id = d.story_id ORDER BY id LIMIT 1),
        s.first_seen_at, d.media_kind, d.media_query, d.created_at, d.held_at IS NOT NULL,
        d.reviewer, d.hook_type, d.mix_bucket
 FROM drafts d LEFT JOIN stories s ON s.id = d.story_id";

fn candidate_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PostCandidate> {
    Ok(PostCandidate {
        id: DraftId(row.get(0)?),
        text: row.get(1)?,
        format: row.get(13)?,
        total: row.get(2)?,
        scores: row
            .get::<_, Option<String>>(3)?
            .and_then(|json| serde_json::from_str(&json).ok()),
        story_id: row.get(4)?,
        story_title: row.get(5)?,
        source_url: row.get(6)?,
        story_started: row.get(7)?,
        media_kind: row.get(8)?,
        media_query: row.get(9)?,
        created_at: row.get(10)?,
        held: row.get(11)?,
        reviewer: row
            .get::<_, Option<String>>(12)?
            .and_then(|json| serde_json::from_str(&json).ok()),
        mix_bucket: row.get(14)?,
    })
}

/// What one pass of `autopilot_settle` found.
#[derive(Debug, Default)]
pub struct Settled {
    /// Channels that must pause, and why.
    pub pauses: Vec<(Channel, String)>,
    /// Items the user deleted or cancelled on X, or that never turned up.
    pub lost: usize,
    /// Items found on X.
    pub found: usize,
}

/// A new row for the log.
pub struct NewEntry<'a> {
    pub channel: Channel,
    pub draft_id: Option<DraftId>,
    pub story_id: Option<i64>,
    pub parent: Option<(&'a str, &'a str)>,
    pub text: &'a str,
    pub mode: PublishMode,
    pub score: Option<f64>,
    pub checks: &'a [Check],
    pub status: &'a str,
    pub detail: Option<&'a str>,
    pub scheduled_for: Option<DateTime<Utc>>,
}

fn insert_entry(conn: &Connection, entry: &NewEntry<'_>) -> Result<i64, StoreError> {
    let (parent_id, parent_handle) = entry.parent.unzip();
    conn.execute(
        "INSERT INTO autopilot_log (channel, draft_id, story_id, parent_id, parent_handle, text, mode,
                                    score, checks, status, detail, scheduled_for, acted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            entry.channel.as_str(),
            entry.draft_id.map(|id| id.0),
            entry.story_id,
            parent_id,
            parent_handle,
            entry.text,
            entry.mode.as_str(),
            entry.score,
            serde_json::to_string(entry.checks)?,
            entry.status,
            entry.detail,
            entry.scheduled_for,
            Utc::now(),
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

impl Store {
    pub async fn autopilot_state(&self, channel: Channel) -> Result<ChannelState, StoreError> {
        let off = self.setting(channel.off_key()).await?;
        let paused = self.setting(channel.pause_key()).await?;
        Ok(ChannelState {
            off: off.is_some_and(|value| value == "true"),
            paused: paused.filter(|reason| !reason.is_empty()),
        })
    }

    pub async fn set_autopilot_off(&self, channel: Channel, off: bool) -> Result<(), StoreError> {
        self.set_setting(channel.off_key(), off.to_string()).await
    }

    pub async fn pause_autopilot(
        &self,
        channel: Channel,
        reason: String,
    ) -> Result<(), StoreError> {
        // A pause already in place keeps its first reason: that is the one to fix.
        if self.autopilot_state(channel).await?.paused.is_some() {
            return Ok(());
        }
        tracing::warn!(
            channel = channel.as_str(),
            reason,
            "autopilot paused itself"
        );
        self.set_setting(channel.pause_key(), reason).await
    }

    pub async fn resume_autopilot(&self, channel: Channel) -> Result<(), StoreError> {
        self.set_setting(channel.pause_key(), String::new()).await
    }

    /// Proposed drafts the autopilot may consider, newest first.
    pub async fn autopilot_post_candidates(&self) -> Result<Vec<PostCandidate>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{CANDIDATE_SELECT}
                 WHERE d.status = 'proposed' AND d.expired_at IS NULL AND d.story_id IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM autopilot_log l
                                   WHERE l.draft_id = d.id AND l.status IN ('skipped', 'failed'))
                   -- Remixes are a beta for his approval; an old thread is posted by him.
                   AND NOT EXISTS (SELECT 1 FROM made_stories m WHERE m.story_id = d.story_id
                                   AND m.kind IN ('remix', 'thread'))
                 ORDER BY d.id DESC LIMIT 12"
            ))?;
            let rows = statement.query_map([], candidate_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// One open draft as the autopilot sees it, whatever it decided about it before: for Schedule
    /// now and Post now, which are his call.
    pub async fn autopilot_candidate(&self, id: DraftId) -> Result<PostCandidate, StoreError> {
        self.call(move |conn| {
            conn.query_row(
                &format!("{CANDIDATE_SELECT} WHERE d.id = ?1"),
                [id.0],
                candidate_from_row,
            )
            .optional()?
            .ok_or(StoreError::UnknownDraft(id))
        })
        .await
    }

    /// He pressed Schedule now or Post now on a draft he has just approved: the press is under way.
    pub async fn autopilot_begin_own_post(
        &self,
        draft: &PostCandidate,
        mode: PublishMode,
        slot: DateTime<Utc>,
        checks: Vec<Check>,
    ) -> Result<i64, StoreError> {
        let (id, text, story_id, total) =
            (draft.id, draft.text.clone(), draft.story_id, draft.total);
        self.call(move |conn| {
            let tx = conn.transaction()?;
            require_status(&tx, id, DraftStatus::Approved)?;
            let log = insert_entry(
                &tx,
                &NewEntry {
                    channel: Channel::Posts,
                    draft_id: Some(id),
                    story_id,
                    parent: None,
                    text: &text,
                    mode,
                    score: total,
                    checks: &checks,
                    status: "scheduling",
                    detail: None,
                    scheduled_for: Some(slot),
                },
            )?;
            tx.execute(
                "UPDATE autopilot_log SET actor = 'you' WHERE id = ?1",
                [log],
            )?;
            tx.commit()?;
            Ok(log)
        })
        .await
        .inspect(|_| self.notify_drafts())
    }

    /// Comma pressed Post: from now Asterick looks for the post on his profile, as for a reply.
    pub async fn autopilot_posted_now(
        &self,
        log: i64,
        draft: DraftId,
        mode: PublishMode,
    ) -> Result<(), StoreError> {
        self.open_attempt(draft, mode, Utc::now()).await?;
        self.call(move |conn| {
            conn.execute(
                "UPDATE autopilot_log SET status = 'sent' WHERE id = ?1",
                [log],
            )?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// When a stored post went out, if it is stored and X said.
    pub async fn post_created_at(&self, id: String) -> Result<Option<DateTime<Utc>>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row("SELECT created_at FROM posts WHERE id = ?1", [id], |row| {
                    row.get(0)
                })
                .optional()?
                .flatten())
        })
        .await
    }

    /// What the writer could not see of a stored X post: a picture, or a quoted post it could not
    /// read. Empty when the post was fully readable.
    pub async fn source_post_blindness(&self, id: String) -> Result<Vec<String>, StoreError> {
        self.call(move |conn| {
            let row: Option<(String, Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT images, quoted_id, quoted_text FROM posts WHERE id = ?1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?;
            let Some((images, quoted, quoted_text)) = row else {
                return Ok(vec!["the post it reacts to is not stored".to_owned()]);
            };
            let mut notes = Vec::new();
            if serde_json::from_str::<Vec<String>>(&images).map_or(true, |list| !list.is_empty()) {
                notes.push("the post has a picture the writer could not see".to_owned());
            }
            if quoted.is_some() && quoted_text.is_none_or(|text| text.trim().is_empty()) {
                notes.push("the post quotes a post the writer could not read".to_owned());
            }
            Ok(notes)
        })
        .await
    }

    /// Whether another draft of the story is already out: posted, approved by the user, or taken
    /// by the autopilot.
    pub async fn autopilot_story_taken(
        &self,
        story_id: i64,
        draft: DraftId,
    ) -> Result<bool, StoreError> {
        self.call(move |conn| {
            Ok(conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM drafts WHERE story_id = ?1 AND id <> ?2
                                AND status IN ('approved', 'posted'))
                     OR EXISTS (SELECT 1 FROM autopilot_log WHERE story_id = ?1 AND draft_id <> ?2
                                AND status IN ('scheduling', 'scheduled', 'sent', 'posted'))",
                params![story_id, draft.0],
                |row| row.get(0),
            )?)
        })
        .await
    }

    /// The views a draft's post has earned at about 2 h and 24 h, once measured.
    pub async fn autopilot_views(
        &self,
        draft: i64,
    ) -> Result<Option<(Option<i64>, Option<i64>)>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT views_2h, views_24h FROM autopilot_log
                     WHERE draft_id = ?1 AND channel = 'posts' ORDER BY id DESC LIMIT 1",
                    [draft],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?)
        })
        .await
    }

    /// How many original posts of each mix bucket the autopilot scheduled or posted since `since`.
    pub async fn autopilot_mix_counts(
        &self,
        since: DateTime<Utc>,
    ) -> Result<Vec<(String, i64)>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT d.mix_bucket, COUNT(*) FROM autopilot_log l
                 JOIN drafts d ON d.id = l.draft_id
                 WHERE l.channel = 'posts' AND l.status IN ('scheduling', 'scheduled', 'sent', 'posted')
                   AND l.acted_at >= ?1 AND d.mix_bucket IS NOT NULL
                 GROUP BY d.mix_bucket",
            )?;
            let counts = statement
                .query_map([since], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<rusqlite::Result<Vec<(String, i64)>>>()?;
            Ok(counts)
        })
        .await
    }

    /// The part of [`Self::autopilot_busy_times`] that is posts about his own projects (a ship
    /// log, the weekly post, a week plan, an encore, a build-in-public episode): they have their
    /// own daily count and gap.
    pub async fn autopilot_project_times(
        &self,
        since: DateTime<Utc>,
    ) -> Result<Vec<DateTime<Utc>>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT l.scheduled_for FROM autopilot_log l
                 WHERE l.channel = 'posts' AND l.status IN ('scheduling', 'scheduled', 'sent', 'posted')
                   AND l.scheduled_for >= ?1 AND l.story_id IS NOT NULL
                   AND (EXISTS (SELECT 1 FROM made_stories m
                                WHERE m.story_id = l.story_id AND m.kind <> 'remix')
                        OR EXISTS (SELECT 1 FROM news_items n
                                   WHERE n.story_id = l.story_id AND n.url LIKE 'backlog://build-in-public/%'))",
            )?;
            let times = statement
                .query_map([since], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<DateTime<Utc>>>>()?;
            Ok(times)
        })
        .await
    }

    /// The times of everything that counts toward the day's posts and the gap between them: what
    /// the autopilot scheduled or posted, and the user's own original posts, since `since`.
    pub async fn autopilot_busy_times(
        &self,
        own: OwnHandle,
        since: DateTime<Utc>,
    ) -> Result<Vec<DateTime<Utc>>, StoreError> {
        self.call(move |conn| {
            let mut times: Vec<DateTime<Utc>> = Vec::new();
            let mut scheduled = conn.prepare_cached(
                "SELECT scheduled_for FROM autopilot_log
                 WHERE channel = 'posts' AND status IN ('scheduling', 'scheduled', 'sent', 'posted')
                   AND scheduled_for >= ?1",
            )?;
            times.extend(
                scheduled
                    .query_map([since], |row| row.get(0))?
                    .collect::<rusqlite::Result<Vec<DateTime<Utc>>>>()?,
            );
            // Posts of his that the autopilot's own rows already cover are counted once: a posted
            // row's post is the same moment as its slot, within the minute.
            let mut own_posts = conn.prepare_cached(
                "SELECT created_at FROM posts
                 WHERE handle = ?1 COLLATE NOCASE AND is_reply = 0 AND is_repost = 0
                   AND created_at >= ?2
                   AND id NOT IN (SELECT post_id FROM autopilot_log WHERE post_id IS NOT NULL)",
            )?;
            times.extend(
                own_posts
                    .query_map(params![own.as_str(), since], |row| row.get(0))?
                    .collect::<rusqlite::Result<Vec<DateTime<Utc>>>>()?,
            );
            Ok(times)
        })
        .await
    }

    /// Approves the draft for the autopilot and notes that the press is under way. The user never
    /// approved it, so no decision is logged for the learner. Returns the log row.
    pub async fn autopilot_begin_post(
        &self,
        draft: &PostCandidate,
        mode: PublishMode,
        slot: DateTime<Utc>,
        checks: Vec<Check>,
    ) -> Result<i64, StoreError> {
        let (id, text, story_id, total) =
            (draft.id, draft.text.clone(), draft.story_id, draft.total);
        self.call(move |conn| {
            let tx = conn.transaction()?;
            require_status(&tx, id, DraftStatus::Proposed)?;
            tx.execute(
                "UPDATE drafts SET status = 'approved', approved_at = ?2 WHERE id = ?1",
                params![id.0, Utc::now()],
            )?;
            let log = insert_entry(
                &tx,
                &NewEntry {
                    channel: Channel::Posts,
                    draft_id: Some(id),
                    story_id,
                    parent: None,
                    text: &text,
                    mode,
                    score: total,
                    checks: &checks,
                    status: "scheduling",
                    detail: None,
                    scheduled_for: Some(slot),
                },
            )?;
            tx.commit()?;
            Ok(log)
        })
        .await
        .inspect(|_| self.notify_drafts())
    }

    /// X accepted the schedule: from now Asterick looks for the post at its time.
    pub async fn autopilot_scheduled(
        &self,
        log: i64,
        draft: DraftId,
        mode: PublishMode,
        slot: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        self.open_attempt(draft, mode, slot).await?;
        self.call(move |conn| {
            conn.execute(
                "UPDATE autopilot_log SET status = 'scheduled' WHERE id = ?1",
                [log],
            )?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// The press did not work. The draft goes back to being a suggestion, as if nothing happened.
    pub async fn autopilot_failed(&self, log: i64, why: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let draft: Option<i64> = tx
                .query_row(
                    "SELECT draft_id FROM autopilot_log WHERE id = ?1",
                    [log],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            tx.execute(
                "UPDATE autopilot_log SET status = 'failed', detail = ?2, finished_at = ?3
                 WHERE id = ?1 AND status IN ('scheduling', 'sending')",
                params![log, why, Utc::now()],
            )?;
            if let Some(draft) = draft {
                tx.execute(
                    "UPDATE drafts SET status = 'proposed', approved_at = NULL
                     WHERE id = ?1 AND status = 'approved'
                       AND NOT EXISTS (SELECT 1 FROM post_attempts WHERE draft_id = ?1
                                       AND state IN ('watching', 'unseen', 'matched', 'manual'))",
                    [draft],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
        .await
        .inspect(|()| self.notify_drafts())
    }

    /// Records an item that failed a check and was left as a suggestion. Posts are not logged for
    /// the cheap checks (they are asked again each pass); this is for what cost a model call.
    pub async fn autopilot_skipped(&self, entry: NewEntryOwned) -> Result<i64, StoreError> {
        self.autopilot_ended(entry, "skipped").await
    }

    /// A run that died before it could decide (a model could not answer): one `failed` row with
    /// the reason, so it shows on Automation instead of vanishing.
    pub async fn autopilot_run_failed(&self, entry: NewEntryOwned) -> Result<i64, StoreError> {
        self.autopilot_ended(entry, "failed").await
    }

    async fn autopilot_ended(
        &self,
        entry: NewEntryOwned,
        status: &'static str,
    ) -> Result<i64, StoreError> {
        self.call(move |conn| {
            insert_entry(
                conn,
                &NewEntry {
                    channel: entry.channel,
                    draft_id: entry.draft_id,
                    story_id: entry.story_id,
                    parent: entry
                        .parent_id
                        .as_deref()
                        .zip(entry.parent_handle.as_deref()),
                    text: &entry.text,
                    mode: entry.mode,
                    score: entry.score,
                    checks: &entry.checks,
                    status,
                    detail: entry.detail.as_deref(),
                    scheduled_for: None,
                },
            )
        })
        .await
    }

    /// A reply is about to be sent: one row, before the press, so a crash cannot lose it.
    pub async fn autopilot_begin_reply(&self, entry: NewEntryOwned) -> Result<i64, StoreError> {
        self.call(move |conn| {
            insert_entry(
                conn,
                &NewEntry {
                    channel: Channel::Replies,
                    draft_id: None,
                    story_id: None,
                    parent: entry
                        .parent_id
                        .as_deref()
                        .zip(entry.parent_handle.as_deref()),
                    text: &entry.text,
                    mode: PublishMode::Reply,
                    score: None,
                    checks: &entry.checks,
                    status: "sending",
                    detail: None,
                    scheduled_for: None,
                },
            )
        })
        .await
    }

    /// X took the reply; the existing reply attempt now looks for it on the profile.
    pub async fn autopilot_reply_sent(
        &self,
        log: i64,
        parent: String,
        text: String,
        suggestion_id: Option<i64>,
    ) -> Result<(), StoreError> {
        self.open_reply_attempt(parent, text, suggestion_id, Utc::now())
            .await?;
        self.call(move |conn| {
            conn.execute(
                "UPDATE autopilot_log SET status = 'sent' WHERE id = ?1",
                [log],
            )?;
            Ok(())
        })
        .await
    }

    /// Replies the autopilot sent since `since`: when, and to whom.
    pub async fn autopilot_replies_since(
        &self,
        since: DateTime<Utc>,
    ) -> Result<Vec<(DateTime<Utc>, String)>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT acted_at, COALESCE(parent_handle, '') FROM autopilot_log
                 WHERE channel = 'replies' AND status IN ('sending', 'sent', 'posted', 'unverified')
                   AND acted_at >= ?1",
            )?;
            let rows = statement.query_map([since], |row| Ok((row.get(0)?, row.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// What a sent reply is measured by later: its kind, the lag from the post, the post's views
    /// and replies then, the writer and judge models, the rounds and the calls (JSON).
    pub async fn autopilot_set_meta(&self, log: i64, meta: Value) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE autopilot_log SET meta = ?2 WHERE id = ?1",
                params![log, meta.to_string()],
            )?;
            Ok(())
        })
        .await
    }

    /// The texts of the last `limit` replies the autopilot sent, newest first.
    pub async fn autopilot_recent_reply_texts(
        &self,
        limit: usize,
    ) -> Result<Vec<String>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT text FROM autopilot_log
                 WHERE channel = 'replies' AND status IN ('sending', 'sent', 'posted', 'unverified')
                 ORDER BY id DESC LIMIT ?1",
            )?;
            let rows =
                statement.query_map([i64::try_from(limit).unwrap_or(20)], |row| row.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Whether the autopilot has already looked at this post, whatever it decided.
    pub async fn autopilot_seen_parent(&self, post_id: String) -> Result<bool, StoreError> {
        self.call(move |conn| {
            Ok(conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM autopilot_log WHERE channel = 'replies' AND parent_id = ?1)",
                [post_id],
                |row| row.get(0),
            )?)
        })
        .await
    }

    /// Whether the user, or Asterick for the user, has already replied under the post. The user
    /// dropped the once-a-day-per-author limit on 2026-12-12; one reply per post stays.
    pub async fn replied_under(&self, own: OwnHandle, post_id: String) -> Result<bool, StoreError> {
        self.call(move |conn| {
            Ok(conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM posts WHERE handle = ?1 COLLATE NOCASE AND reply_to_id = ?2)
                     OR EXISTS (SELECT 1 FROM post_attempts WHERE draft_id IS NULL AND target_id = ?2
                                AND state IN ('watching', 'unseen', 'matched', 'manual'))",
                params![own.as_str(), post_id],
                |row| row.get(0),
            )?)
        })
        .await
    }

    /// Marks a row as his: he pressed Send now or Schedule now. The learner reads it.
    pub async fn autopilot_by_you(&self, log: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE autopilot_log SET actor = 'you' WHERE id = ?1",
                [log],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn autopilot_row(&self, log: i64) -> Result<Option<LogRow>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(&format!("{LOG_SELECT} WHERE id = ?1"), [log], log_from_row)
                .optional()?)
        })
        .await
    }

    /// The feed: rows still in flight first, then the rest newest first, older than `before`.
    pub async fn autopilot_feed(
        &self,
        limit: usize,
        before: Option<i64>,
    ) -> Result<Vec<LogRow>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{LOG_SELECT} WHERE (?2 IS NULL OR id < ?2)
                 ORDER BY status IN ('scheduling', 'sending', 'scheduled', 'sent') DESC, id DESC
                 LIMIT ?1"
            ))?;
            let rows = statement.query_map(
                params![i64::try_from(limit).unwrap_or(i64::MAX), before],
                log_from_row,
            )?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Hold or release a draft: a held draft is left alone by the autopilot.
    pub async fn hold_draft(&self, draft: DraftId, held: bool) -> Result<(), StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE drafts SET held_at = CASE WHEN ?2 THEN COALESCE(held_at, ?3) END
                 WHERE id = ?1",
                params![draft.0, held, Utc::now()],
            )?;
            if changed == 0 {
                return Err(StoreError::UnknownDraft(draft));
            }
            Ok(())
        })
        .await
        .inspect(|()| self.notify_drafts())
    }

    /// What the autopilot will do with each of these drafts: `rest` is how long a draft waits
    /// before it is considered.
    pub async fn drafts_auto(
        &self,
        drafts: Vec<DraftId>,
        rest: TimeDelta,
    ) -> Result<std::collections::HashMap<DraftId, DraftAuto>, StoreError> {
        self.call(move |conn| {
            let mut found = std::collections::HashMap::new();
            let mut draft_row = conn.prepare_cached(
                "SELECT created_at, held_at IS NOT NULL FROM drafts WHERE id = ?1",
            )?;
            let mut log_row = conn.prepare_cached(
                "SELECT id, status, detail, scheduled_for, checks FROM autopilot_log
                 WHERE draft_id = ?1 ORDER BY id DESC LIMIT 1",
            )?;
            for draft in drafts {
                let Some((created, held)) = draft_row
                    .query_row([draft.0], |row| {
                        Ok((row.get::<_, DateTime<Utc>>(0)?, row.get::<_, bool>(1)?))
                    })
                    .optional()?
                else {
                    continue;
                };
                let log: Option<LastLog> = log_row
                    .query_row([draft.0], |row| {
                        let checks: Vec<Check> =
                            serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or_default();
                        // The check's own words read better than "name: words".
                        let detail = crate::autopilot::first_failed(&checks)
                            .map(|check| check.detail.clone())
                            .or(row.get(2)?);
                        Ok((row.get(0)?, row.get(1)?, detail, row.get(3)?))
                    })
                    .optional()?;
                let auto = match log {
                    Some((log_id, status, _, at))
                        if matches!(status.as_str(), "scheduling" | "scheduled" | "sent") =>
                    {
                        DraftAuto::Scheduled { at, log_id }
                    }
                    _ if held => DraftAuto::Held,
                    Some((_, status, detail, _)) if status == "skipped" || status == "failed" => {
                        DraftAuto::Skipped {
                            why: detail.unwrap_or_else(|| "it failed a check".to_owned()),
                        }
                    }
                    _ => DraftAuto::Waiting {
                        looks_at: created + rest,
                    },
                };
                found.insert(draft, auto);
            }
            Ok(found)
        })
        .await
    }

    pub async fn autopilot_log(&self, limit: usize) -> Result<Vec<LogRow>, StoreError> {
        self.call(move |conn| {
            let mut statement =
                conn.prepare_cached(&format!("{LOG_SELECT} ORDER BY id DESC LIMIT ?1"))?;
            let rows =
                statement.query_map([i64::try_from(limit).unwrap_or(i64::MAX)], log_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Posts scheduled on X that have not gone out yet, soonest first.
    pub async fn autopilot_scheduled_list(&self) -> Result<Vec<LogRow>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{LOG_SELECT} WHERE channel = 'posts' AND status IN ('scheduling', 'scheduled')
                 ORDER BY scheduled_for"
            ))?;
            let rows = statement.query_map([], log_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// "I deleted it on X": the user says a scheduled post is gone. It counts as a cancellation at
    /// once instead of when its time has passed.
    pub async fn autopilot_cancelled(&self, log: i64) -> Result<bool, StoreError> {
        let done = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let found = lose(
                    &tx,
                    log,
                    "deleted or cancelled on X by the user",
                    &["scheduling", "scheduled"],
                )?;
                tx.commit()?;
                Ok(found)
            })
            .await?;
        if done {
            self.notify_drafts();
        }
        Ok(done)
    }

    /// Settles what the checker found: posts that went out, scheduled posts that never did, replies
    /// that turned up or did not, presses that were never answered, and the views.
    pub async fn autopilot_settle(&self, now: DateTime<Utc>) -> Result<Settled, StoreError> {
        let settled = self.call(move |conn| settle(conn, now)).await?;
        if settled.found + settled.lost > 0 {
            self.notify_drafts();
        }
        Ok(settled)
    }

    /// Outcomes for the learner: finished items with their views, newest first.
    pub async fn autopilot_outcomes(&self, limit: usize) -> Result<Vec<LogRow>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{LOG_SELECT} WHERE status IN ('posted', 'missing', 'unverified') ORDER BY id DESC LIMIT ?1"
            ))?;
            let rows = statement.query_map([i64::try_from(limit).unwrap_or(i64::MAX)], log_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }
}

/// An entry with owned strings, for the calls that cross an `await`.
#[derive(Debug, Clone)]
pub struct NewEntryOwned {
    pub channel: Channel,
    pub draft_id: Option<DraftId>,
    pub story_id: Option<i64>,
    pub parent_id: Option<String>,
    pub parent_handle: Option<String>,
    pub text: String,
    pub mode: PublishMode,
    pub score: Option<f64>,
    pub checks: Vec<Check>,
    pub detail: Option<String>,
}

/// A scheduled post, or a reply, did not turn up. The draft is turned down with a reason the
/// learner reads as a strong negative: someone deleted it, or it never went out.
fn lose(conn: &Connection, log: i64, why: &str, from: &[&str]) -> Result<bool, StoreError> {
    let marks = vec!["?"; from.len()].join(", ");
    let sql = format!(
        "SELECT draft_id, text, channel FROM autopilot_log WHERE id = ? AND status IN ({marks})"
    );
    let mut args: Vec<&dyn ToSql> = vec![&log];
    args.extend(from.iter().map(|status| status as &dyn ToSql));
    let Some((draft, text, channel)) = conn
        .query_row(&sql, args.as_slice(), |row| {
            Ok((
                row.get::<_, Option<i64>>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .optional()?
    else {
        return Ok(false);
    };
    let status = if channel == "posts" {
        "missing"
    } else {
        "unverified"
    };
    conn.execute(
        "UPDATE autopilot_log SET status = ?2, detail = ?3, finished_at = ?4 WHERE id = ?1",
        params![log, status, why, Utc::now()],
    )?;
    if let Some(draft) = draft {
        // Not on X, so not posted: the attempt that was waiting for it stops, the draft is turned
        // down, and the learner is told.
        conn.execute(
            "UPDATE post_attempts SET state = 'cancelled', finished_at = ?2
             WHERE draft_id = ?1 AND state IN ('watching', 'unseen')",
            params![draft, Utc::now()],
        )?;
        conn.execute(
            "UPDATE drafts SET status = 'rejected', closed_reason = 'cancelled'
             WHERE id = ?1 AND status = 'approved'",
            [draft],
        )?;
        log_event(
            conn,
            DraftId(draft),
            "rejected",
            &text,
            None,
            Some("cancelled_on_x"),
        )?;
    }
    Ok(true)
}

/// The latest attempt for a draft, or for a reply to a post: its state and the post it found.
fn attempt_of(
    conn: &Connection,
    draft: Option<i64>,
    parent: Option<&str>,
) -> rusqlite::Result<Option<(String, Option<String>)>> {
    match (draft, parent) {
        (Some(draft), _) => conn
            .query_row(
                "SELECT state, post_id FROM post_attempts WHERE draft_id = ?1 ORDER BY id DESC LIMIT 1",
                [draft],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional(),
        (None, Some(parent)) => conn
            .query_row(
                "SELECT state, post_id FROM post_attempts
                 WHERE draft_id IS NULL AND target_id = ?1 ORDER BY id DESC LIMIT 1",
                [parent],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional(),
        (None, None) => Ok(None),
    }
}

fn settle(conn: &mut Connection, now: DateTime<Utc>) -> Result<Settled, StoreError> {
    let tx = conn.transaction()?;
    let mut settled = Settled::default();
    let open: Vec<LogRow> = {
        let mut statement = tx.prepare(&format!(
            "{LOG_SELECT} WHERE status IN ('scheduling', 'scheduled', 'sending', 'sent')"
        ))?;
        statement
            .query_map([], log_from_row)?
            .collect::<rusqlite::Result<_>>()?
    };
    for row in open {
        let attempt = attempt_of(&tx, row.draft_id, row.parent_id.as_deref())?;
        let state = attempt.as_ref().map(|(state, _)| state.as_str());
        let post_id = attempt.as_ref().and_then(|(_, post)| post.clone());
        let at = row.scheduled_for.unwrap_or(row.acted_at);
        match (row.status.as_str(), state) {
            // Found on X.
            (_, Some("matched" | "manual")) => {
                tx.execute(
                    "UPDATE autopilot_log SET status = 'posted', post_id = ?2, detail = NULL,
                         finished_at = ?3 WHERE id = ?1",
                    params![row.id, post_id, now],
                )?;
                settled.found += 1;
            }
            ("scheduled", Some("unseen" | "cancelled") | None) if now - at >= MISSING_AFTER => {
                if lose(
                    &tx,
                    row.id,
                    "not on X after its time: deleted or cancelled from X's scheduled list",
                    &["scheduled"],
                )? {
                    settled.lost += 1;
                }
            }
            ("sent", Some("unseen" | "cancelled") | None) if now - at >= UNVERIFIED_AFTER => {
                if lose(&tx, row.id, "never turned up on the profile", &["sent"])? {
                    settled.lost += 1;
                }
            }
            ("scheduling" | "sending", _) if now - row.acted_at >= LOST_AFTER => {
                tx.execute(
                    "UPDATE autopilot_log SET status = 'failed', finished_at = ?2,
                         detail = 'the press never reported back; check X before resuming'
                     WHERE id = ?1",
                    params![row.id, now],
                )?;
                settled.pauses.push((
                    if row.channel == "posts" {
                        Channel::Posts
                    } else {
                        Channel::Replies
                    },
                    "a press never reported back: check X's scheduled list, then resume".to_owned(),
                ));
            }
            _ => {}
        }
    }
    fill_views(&tx, now)?;
    // Two in a row that never turned up pause the channel: that is a failed verification, or the
    // user deleting what it makes.
    for channel in Channel::ALL {
        let last: Vec<String> = {
            let mut statement = tx.prepare(
                "SELECT status FROM autopilot_log
                 WHERE channel = ?1 AND status IN ('posted', 'missing', 'unverified')
                 ORDER BY finished_at DESC, id DESC LIMIT 2",
            )?;
            statement
                .query_map([channel.as_str()], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        if last.len() == 2 && last.iter().all(|status| status != "posted") {
            let reason = if channel == Channel::Posts {
                "two scheduled posts in a row never went out (deleted or cancelled on X, or not found)"
            } else {
                "two replies in a row never turned up on your profile"
            };
            settled.pauses.push((channel, reason.to_owned()));
        }
    }
    tx.commit()?;
    Ok(settled)
}

/// How many autopilot replies from the last two weeks have a reading an hour after they went out,
/// and how many of those were still under five views: the early sign of a reply nobody sees.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct LowReach {
    pub read: usize,
    pub low: usize,
}

/// Fewer views than this an hour after sending is a reply nobody saw.
const UNSEEN_UNDER: i64 = 5;

impl Store {
    /// The share of autopilot replies that had under five views an hour in.
    pub async fn low_reach_replies(&self) -> Result<LowReach, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(
                "SELECT l.post_id, p.created_at FROM autopilot_log l
                 JOIN posts p ON p.id = l.post_id
                 WHERE l.channel = 'replies' AND l.status = 'posted' AND l.actor = 'autopilot'
                   AND p.created_at >= ?1",
            )?;
            let sent = statement
                .query_map([Utc::now() - TimeDelta::days(14)], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, DateTime<Utc>>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut reach = LowReach::default();
            for (post, created) in sent {
                if let Some(views) = views_near(conn, &post, created, HOUR_AGE)? {
                    reach.read += 1;
                    reach.low += usize::from(views < UNSEEN_UNDER);
                }
            }
            Ok(reach)
        })
        .await
    }
}

/// An item to fill views for: its row, its post, when the post went out, and the views so far.
type ViewRow = (i64, String, DateTime<Utc>, Option<i64>, Option<i64>);

/// Fills in the views of posted items once their window has passed: the reading nearest 2 h
/// (within 1.5 to 3 h) and nearest 24 h (within 20 to 30 h), as every post's outcome is measured.
/// A window with no reading in it leaves the figure empty.
fn fill_views(conn: &Connection, now: DateTime<Utc>) -> Result<(), StoreError> {
    let mut statement = conn.prepare(
        "SELECT l.id, l.post_id, p.created_at, l.views_2h, l.views_24h
         FROM autopilot_log l JOIN posts p ON p.id = l.post_id
         WHERE l.status = 'posted' AND (l.views_2h IS NULL OR l.views_24h IS NULL)
           AND p.created_at IS NOT NULL",
    )?;
    let rows: Vec<ViewRow> = statement
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for (id, post, created, early, day) in rows {
        let age = now - created;
        let early = match early {
            None if age >= EARLY_AGE.latest => views_near(conn, &post, created, EARLY_AGE)?,
            other => other,
        };
        let day = match day {
            None if age >= DAY_AGE.latest => views_near(conn, &post, created, DAY_AGE)?,
            other => other,
        };
        conn.execute(
            "UPDATE autopilot_log SET views_2h = ?2, views_24h = ?3 WHERE id = ?1",
            params![id, early, day],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod low_reach_tests {
    use super::*;

    #[tokio::test]
    async fn replies_under_five_views_an_hour_in_are_counted_out_of_those_read_then() {
        let store = Store::open_in_memory().unwrap();
        store
            .call(|conn| {
                let created = Utc::now() - TimeDelta::hours(5);
                // (reply, views read an hour after it went out, minutes the reading was taken at)
                for (id, views, minutes, actor) in [
                    ("r1", 2, 60, "autopilot"),
                    ("r2", 40, 62, "autopilot"),
                    ("r3", 3, 58, "autopilot"),
                    // Read only at 20 minutes: no hour reading, so it is not counted.
                    ("r4", 1, 20, "autopilot"),
                    // Sent by hand: not autopilot's.
                    ("r5", 0, 60, "you"),
                ] {
                    conn.execute(
                        "INSERT INTO posts (id, handle, created_at, created_precision, text,
                             has_link, is_reply, is_repost, first_seen_at)
                         VALUES (?1, 'me', ?2, 'exact', ?1, 0, 1, 0, ?2)",
                        params![id, created],
                    )?;
                    conn.execute(
                        "INSERT INTO autopilot_log (channel, text, mode, checks, status, acted_at,
                             post_id, actor)
                         VALUES ('replies', ?1, 'reply', '[]', 'posted', ?2, ?1, ?3)",
                        params![id, created, actor],
                    )?;
                    conn.execute(
                        "INSERT INTO metric_snapshots (post_id, captured_at, views)
                         VALUES (?1, ?2, ?3)",
                        params![id, created + TimeDelta::minutes(minutes), views],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(
            store.low_reach_replies().await.unwrap(),
            LowReach { read: 3, low: 2 }
        );
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;
    use crate::autopilot::Check;

    fn draft(store: &Store) -> (DraftId, i64) {
        store
            .call_blocking(|conn| {
                conn.execute(
                    "INSERT INTO stories (id, title, first_seen_at) VALUES (1, 'Story', ?1)",
                    [Utc::now()],
                )?;
                conn.execute(
                    "INSERT INTO news_items (story_id, source, url, title, summary)
                     VALUES (1, 'feed', 'https://example.com/a', 'Story', 'summary')",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let id = store.call_blocking(|conn| {
            conn.execute(
                "INSERT INTO drafts (text, status, created_at, story_id, score) VALUES ('hello world', 'proposed', ?1, 1, 8.5)",
                [Utc::now()],
            )?;
            Ok(DraftId(conn.last_insert_rowid()))
        })
        .unwrap();
        (id, 1)
    }

    fn at() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 12, 10, 0, 0).unwrap()
    }

    impl Store {
        fn call_blocking<T: Send + 'static>(
            &self,
            work: impl FnOnce(&mut Connection) -> Result<T, StoreError>,
        ) -> Result<T, StoreError> {
            let mut conn = self.conn.lock().unwrap();
            work(&mut conn)
        }
    }

    #[tokio::test]
    async fn the_switch_and_the_pause_are_kept_per_channel() {
        let store = Store::open_in_memory().unwrap();
        let state = store.autopilot_state(Channel::Posts).await.unwrap();
        assert!(!state.off && state.paused.is_none(), "on by default");
        store.set_autopilot_off(Channel::Posts, true).await.unwrap();
        assert!(store.autopilot_state(Channel::Posts).await.unwrap().off);
        assert!(!store.autopilot_state(Channel::Replies).await.unwrap().off);
        store
            .pause_autopilot(Channel::Replies, "X wall".into())
            .await
            .unwrap();
        store
            .pause_autopilot(Channel::Replies, "something later".into())
            .await
            .unwrap();
        let state = store.autopilot_state(Channel::Replies).await.unwrap();
        assert_eq!(state.paused.as_deref(), Some("X wall"));
        store.resume_autopilot(Channel::Replies).await.unwrap();
        assert!(
            store
                .autopilot_state(Channel::Replies)
                .await
                .unwrap()
                .paused
                .is_none()
        );
    }

    #[tokio::test]
    async fn a_scheduled_post_is_looked_for_at_its_time() {
        let store = Store::open_in_memory().unwrap();
        let (id, _) = draft(&store);
        let candidates = store.autopilot_post_candidates().await.unwrap();
        assert_eq!(candidates.len(), 1);
        let slot = Utc::now() + TimeDelta::hours(2);
        let log = store
            .autopilot_begin_post(
                &candidates[0],
                PublishMode::Post,
                slot,
                vec![Check::new("score", true, "8.5")],
            )
            .await
            .unwrap();
        // Approved by the autopilot, with no decision logged for the learner.
        assert_eq!(store.draft(id).await.unwrap().status, DraftStatus::Approved);
        let events: i64 = store
            .call(|conn| {
                Ok(conn.query_row("SELECT COUNT(*) FROM draft_events", [], |row| row.get(0))?)
            })
            .await
            .unwrap();
        assert_eq!(events, 0);
        store
            .autopilot_scheduled(log, id, PublishMode::Post, slot)
            .await
            .unwrap();
        let listed = store.autopilot_scheduled_list().await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].status, "scheduled");
        assert_eq!(listed[0].checks[0].name, "score");
        // The attempt starts at the scheduled time, so nothing is looked for before then.
        let due = store
            .due_attempts(Utc::now() + TimeDelta::hours(1))
            .await
            .unwrap();
        assert!(due.is_empty());
        let due = store
            .due_attempts(slot + TimeDelta::minutes(1))
            .await
            .unwrap();
        assert_eq!(due.len(), 1);
    }

    #[tokio::test]
    async fn a_failed_press_returns_the_draft_to_the_queue() {
        let store = Store::open_in_memory().unwrap();
        let (id, _) = draft(&store);
        let candidates = store.autopilot_post_candidates().await.unwrap();
        let log = store
            .autopilot_begin_post(
                &candidates[0],
                PublishMode::Post,
                Utc::now() + TimeDelta::hours(2),
                vec![],
            )
            .await
            .unwrap();
        store
            .autopilot_failed(log, "X showed a wall".into())
            .await
            .unwrap();
        assert_eq!(store.draft(id).await.unwrap().status, DraftStatus::Proposed);
        let log = store.autopilot_log(5).await.unwrap();
        assert_eq!(log[0].status, "failed");
        // A draft that failed is not tried again by the autopilot.
        assert!(store.autopilot_post_candidates().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_scheduled_post_that_never_goes_out_counts_as_cancelled() {
        let store = Store::open_in_memory().unwrap();
        let (id, _) = draft(&store);
        let candidates = store.autopilot_post_candidates().await.unwrap();
        let slot = Utc::now() + TimeDelta::hours(2);
        let log = store
            .autopilot_begin_post(&candidates[0], PublishMode::Post, slot, vec![])
            .await
            .unwrap();
        store
            .autopilot_scheduled(log, id, PublishMode::Post, slot)
            .await
            .unwrap();
        // Before its time nothing changes; long after it, with no post, it was cancelled.
        let early = store
            .autopilot_settle(slot - TimeDelta::minutes(10))
            .await
            .unwrap();
        assert_eq!(early.lost, 0);
        let watching = store
            .autopilot_settle(slot + TimeDelta::hours(1))
            .await
            .unwrap();
        assert_eq!(watching.lost, 0, "the checker has not given up on it yet");
        // The checker looked at the profile after its time, found nothing, and ran out of checks.
        store
            .call(|conn| {
                conn.execute("UPDATE post_attempts SET state = 'unseen'", [])?;
                Ok(())
            })
            .await
            .unwrap();
        let late = store
            .autopilot_settle(slot + TimeDelta::hours(1))
            .await
            .unwrap();
        assert_eq!(late.lost, 1);
        let row = &store.autopilot_log(1).await.unwrap()[0];
        assert_eq!(row.status, "missing");
        assert_eq!(store.draft(id).await.unwrap().status, DraftStatus::Rejected);
        let reason: String = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT reason FROM draft_events WHERE kind = 'rejected'",
                    [],
                    |row| row.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(reason, "cancelled_on_x");
    }

    #[tokio::test]
    async fn two_that_never_turned_up_pause_the_channel() {
        let store = Store::open_in_memory().unwrap();
        for text in ["one", "two"] {
            let log = store
                .autopilot_begin_reply(NewEntryOwned {
                    channel: Channel::Replies,
                    draft_id: None,
                    story_id: None,
                    parent_id: Some("100".into()),
                    parent_handle: Some("big".into()),
                    text: text.into(),
                    mode: PublishMode::Reply,
                    score: None,
                    checks: vec![],
                    detail: None,
                })
                .await
                .unwrap();
            store
                .call(move |conn| {
                    conn.execute(
                        "UPDATE autopilot_log SET status = 'sent', acted_at = ?2 WHERE id = ?1",
                        params![log, at()],
                    )?;
                    Ok(())
                })
                .await
                .unwrap();
        }
        let settled = store
            .autopilot_settle(at() + TimeDelta::hours(2))
            .await
            .unwrap();
        assert_eq!(settled.lost, 2);
        assert!(
            settled
                .pauses
                .iter()
                .any(|(channel, _)| *channel == Channel::Replies)
        );
    }

    #[tokio::test]
    async fn a_user_deleting_it_is_noticed_at_once() {
        let store = Store::open_in_memory().unwrap();
        let (id, _) = draft(&store);
        let candidates = store.autopilot_post_candidates().await.unwrap();
        let slot = Utc::now() + TimeDelta::hours(5);
        let log = store
            .autopilot_begin_post(&candidates[0], PublishMode::Post, slot, vec![])
            .await
            .unwrap();
        store
            .autopilot_scheduled(log, id, PublishMode::Post, slot)
            .await
            .unwrap();
        assert!(store.autopilot_cancelled(log).await.unwrap());
        assert!(!store.autopilot_cancelled(log).await.unwrap(), "only once");
        assert!(store.autopilot_scheduled_list().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_press_that_never_answered_pauses_for_a_look_at_x() {
        let store = Store::open_in_memory().unwrap();
        let (_, _) = draft(&store);
        let candidates = store.autopilot_post_candidates().await.unwrap();
        let slot = Utc::now() + TimeDelta::hours(5);
        store
            .autopilot_begin_post(&candidates[0], PublishMode::Post, slot, vec![])
            .await
            .unwrap();
        let settled = store
            .autopilot_settle(Utc::now() + TimeDelta::hours(1))
            .await
            .unwrap();
        assert_eq!(settled.pauses.len(), 1);
        assert_eq!(settled.pauses[0].0, Channel::Posts);
    }

    #[tokio::test]
    async fn the_gap_counts_his_own_posts_too() {
        let store = Store::open_in_memory().unwrap();
        let own = OwnHandle::from("me");
        store
            .call(|conn| {
                conn.execute(
                    "INSERT INTO posts (id, handle, created_at, created_precision, text, has_link, is_reply,
                                        is_repost, first_seen_at)
                     VALUES ('9', 'me', ?1, 'exact', 'hi', 0, 0, 0, ?1)",
                    [Utc::now() - TimeDelta::hours(1)],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let busy = store
            .autopilot_busy_times(own, Utc::now() - TimeDelta::days(2))
            .await
            .unwrap();
        assert_eq!(busy.len(), 1);
    }
}
