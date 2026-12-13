//! Retrying a story: he says why the post fell short, and the plan and every version are written
//! again with his note first. Each retry is kept with its reason, the plan it made, and, when the
//! story was already scheduled on X, which post is still waiting there. What he asked for also
//! becomes a scoped line the writer reads on later posts about his projects.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::versions::{open_drafts, plan_of};
use super::{DraftId, Store, StoreError, StoryPlan};

/// A reason needs at least this many words to say anything.
const MIN_WORDS: usize = 3;
const MAX_REASON_CHARS: usize = 600;
/// A retry that has not finished after this long died with its task; another may start.
const STALE: chrono::TimeDelta = chrono::TimeDelta::minutes(30);
/// The longest a rule line is.
const RULE_CHARS: usize = 140;

/// The post of a story that is still scheduled on X.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ScheduledOnX {
    /// The autopilot log row, for "I cancelled it".
    pub log_id: i64,
    pub scheduled_for: Option<DateTime<Utc>>,
}

/// Where a story's post stands with X.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum XStage {
    /// Nothing is on its way to X: a waiting or held draft, or none.
    Open,
    /// X holds a scheduled post. It cannot be touched from here.
    Scheduled(ScheduledOnX),
    /// Posted, sent, or being posted now.
    Out,
}

/// One retry of a story.
#[derive(Debug, Clone, Serialize)]
pub struct StoryRetry {
    pub id: i64,
    pub story_id: i64,
    /// 1 for the first retry.
    pub round: u32,
    pub reason: String,
    pub created_at: DateTime<Utc>,
    /// Still being written when it is empty.
    pub finished_at: Option<DateTime<Utc>>,
    /// The plan it made.
    pub plan: Option<StoryPlan>,
    /// Why nothing came of it, when nothing did.
    pub note: String,
    /// The old post that is still scheduled on X, when the story already was.
    pub held_for_x: Option<ScheduledOnX>,
}

fn json_plan(text: Option<String>) -> Option<StoryPlan> {
    text.and_then(|text| serde_json::from_str(&text).ok())
}

fn retry_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoryRetry> {
    let log: Option<i64> = row.get(7)?;
    Ok(StoryRetry {
        id: row.get(0)?,
        story_id: row.get(9)?,
        round: row.get(1)?,
        reason: row.get(2)?,
        created_at: row.get(3)?,
        finished_at: row.get(4)?,
        plan: json_plan(row.get(5)?),
        note: row.get(6)?,
        held_for_x: log.map(|log_id| ScheduledOnX {
            log_id,
            scheduled_for: row.get(8).ok().flatten(),
        }),
    })
}

const RETRY_SELECT: &str = "SELECT id, round, reason, created_at, finished_at, plan, note,
        held_log, held_for, story_id FROM story_retries";

pub(super) fn retries_of(conn: &Connection, story_id: i64) -> rusqlite::Result<Vec<StoryRetry>> {
    let mut statement = conn.prepare_cached(&format!(
        "{RETRY_SELECT} WHERE story_id = ?1 ORDER BY round"
    ))?;
    statement.query_map([story_id], retry_from_row)?.collect()
}

/// Where the story's post stands with X.
pub(super) fn stage_of(conn: &Connection, story_id: i64) -> rusqlite::Result<XStage> {
    let posted: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM drafts WHERE story_id = ?1 AND status = 'posted')
             OR EXISTS (SELECT 1 FROM post_attempts a JOIN drafts d ON d.id = a.draft_id
                        WHERE d.story_id = ?1 AND a.state = 'watching')
             OR EXISTS (SELECT 1 FROM autopilot_log WHERE story_id = ?1 AND channel = 'posts'
                        AND status IN ('sending', 'sent', 'posted'))",
        [story_id],
        |row| row.get(0),
    )?;
    if posted {
        return Ok(XStage::Out);
    }
    let scheduled = conn
        .query_row(
            "SELECT id, scheduled_for FROM autopilot_log
             WHERE story_id = ?1 AND channel = 'posts' AND status IN ('scheduling', 'scheduled')
             ORDER BY id DESC LIMIT 1",
            [story_id],
            |row| {
                Ok(ScheduledOnX {
                    log_id: row.get(0)?,
                    scheduled_for: row.get(1)?,
                })
            },
        )
        .optional()?;
    Ok(scheduled.map_or(XStage::Open, XStage::Scheduled))
}

/// Why this story cannot be retried, when it cannot.
pub(super) fn blocked_of(conn: &Connection, story_id: i64) -> Result<Option<String>, StoreError> {
    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM made_stories WHERE story_id = ?1",
            [story_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(match kind.as_deref() {
        None => Some("only a story made from his projects can be retried".to_owned()),
        Some("remix" | "thread") => Some("this kind of post cannot be retried".to_owned()),
        Some(_) if stage_of(conn, story_id)? == XStage::Out => {
            Some("it is posted or on its way to X, so it cannot be retried".to_owned())
        }
        Some(_) => None,
    })
}

/// What the card needs to know about retrying a story.
pub(super) struct RetryState {
    pub retries: Vec<StoryRetry>,
    pub scheduled: Option<ScheduledOnX>,
    pub blocked: Option<String>,
}

pub(super) fn retries_and_stage(
    conn: &Connection,
    story_id: i64,
) -> Result<RetryState, StoreError> {
    let scheduled = match stage_of(conn, story_id)? {
        XStage::Scheduled(on_x) => Some(on_x),
        XStage::Open | XStage::Out => None,
    };
    Ok(RetryState {
        retries: retries_of(conn, story_id)?,
        scheduled,
        blocked: blocked_of(conn, story_id)?,
    })
}

/// The retry reason as one line of the scoped rules the writer reads.
fn rule_line(reason: &str) -> String {
    let said: String = reason.split_whitespace().collect::<Vec<_>>().join(" ");
    let line = format!("On posts about his projects he asked for a retry: {said}");
    if line.chars().count() <= RULE_CHARS {
        return line;
    }
    let cut: String = line.chars().take(RULE_CHARS - 1).collect();
    format!("{cut}\u{2026}")
}

/// Adds a scoped line the writer reads on later posts, once.
fn add_rule_line(conn: &Connection, line: &str, now: DateTime<Utc>) -> rusqlite::Result<()> {
    let known: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM rules WHERE text = ?1 AND status != 'archived')",
        [line],
        |row| row.get(0),
    )?;
    if !known {
        conn.execute(
            "INSERT INTO rules (file, text, status, origin, about, scope_kind, activated_at,
                                updated_at)
             VALUES ('style', ?1, 'active', 'user', 'voice', 'original', ?2, ?2)",
            params![line, now],
        )?;
    }
    Ok(())
}

fn short(text: &str, chars: usize) -> String {
    let said: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if said.chars().count() <= chars {
        return said;
    }
    let cut: String = said.chars().take(chars.saturating_sub(1)).collect();
    format!("{cut}\u{2026}")
}

/// What he did with a version, kept for the learner: a reworded version (`edit`) or one chosen
/// over the editor's pick (`prefer`), each as a scoped line the writer reads on later posts.
pub(super) fn record_signal(
    conn: &Connection,
    story_id: i64,
    kind: &str,
    (before, after): (&str, &str),
) -> rusqlite::Result<()> {
    let now = Utc::now();
    conn.execute(
        "INSERT INTO story_signals (story_id, kind, before, after, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![story_id, kind, before, after, now],
    )?;
    let line = if kind == "edit" {
        format!(
            "On project posts he reworded \"{}\" as \"{}\"",
            short(before, 45),
            short(after, 45)
        )
    } else {
        format!(
            "On project posts he preferred \"{}\" over \"{}\"",
            short(after, 45),
            short(before, 45)
        )
    };
    add_rule_line(conn, &short(&line, RULE_CHARS), now)
}

/// Checks the words of a reason.
fn clean_reason(reason: &str) -> Result<String, StoreError> {
    let reason = reason.split_whitespace().collect::<Vec<_>>().join(" ");
    if reason.split(' ').filter(|word| !word.is_empty()).count() < MIN_WORDS {
        return Err(StoreError::Invalid(
            "say why in a few words: what should be better?".to_owned(),
        ));
    }
    if reason.chars().count() > MAX_REASON_CHARS {
        return Err(StoreError::Invalid(format!(
            "keep the reason under {MAX_REASON_CHARS} characters"
        )));
    }
    Ok(reason)
}

impl Store {
    /// Starts a retry of a story: keeps his reason, the plan as it stands and the lesson, and
    /// numbers the round.
    ///
    /// # Errors
    /// The reason is too short, the story is not one of his project posts, it is posted or on its
    /// way to X, or another retry of it is still being written.
    pub async fn begin_retry(
        &self,
        story_id: i64,
        reason: String,
    ) -> Result<StoryRetry, StoreError> {
        let reason = clean_reason(&reason)?;
        self.call(move |conn| {
            let tx = conn.transaction()?;
            if let Some(why) = blocked_of(&tx, story_id)? {
                return Err(StoreError::Invalid(why));
            }
            let now = Utc::now();
            let running: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM story_retries
                                WHERE story_id = ?1 AND finished_at IS NULL AND created_at > ?2)",
                params![story_id, now - STALE],
                |row| row.get(0),
            )?;
            if running {
                return Err(StoreError::Invalid(
                    "this story is already being rewritten".to_owned(),
                ));
            }
            let round: u32 = tx.query_row(
                "SELECT COALESCE(MAX(round), 0) + 1 FROM story_retries WHERE story_id = ?1",
                [story_id],
                |row| row.get(0),
            )?;
            let prior = plan_of(&tx, story_id)?
                .map(|plan| serde_json::to_string(&plan))
                .transpose()?;
            tx.execute(
                "UPDATE story_retries SET finished_at = COALESCE(finished_at, ?2),
                        note = CASE WHEN note = '' THEN 'it did not finish' ELSE note END
                 WHERE story_id = ?1 AND finished_at IS NULL",
                params![story_id, now],
            )?;
            tx.execute(
                "INSERT INTO story_retries (story_id, round, reason, prior_plan, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![story_id, round, reason, prior, now],
            )?;
            let id = tx.last_insert_rowid();
            add_rule_line(&tx, &rule_line(&reason), now)?;
            let retry = tx.query_row(
                &format!("{RETRY_SELECT} WHERE id = ?1"),
                [id],
                retry_from_row,
            )?;
            tx.commit()?;
            Ok(retry)
        })
        .await
    }

    pub async fn story_retry(&self, id: i64) -> Result<StoryRetry, StoreError> {
        self.call(move |conn| {
            conn.query_row(
                &format!("{RETRY_SELECT} WHERE id = ?1"),
                [id],
                retry_from_row,
            )
            .optional()?
            .ok_or_else(|| StoreError::Missing(format!("retry {id} does not exist")))
        })
        .await
    }

    pub async fn story_retries(&self, story_id: i64) -> Result<Vec<StoryRetry>, StoreError> {
        self.call(move |conn| Ok(retries_of(conn, story_id)?)).await
    }

    /// The plan before the retry, as it stood when the retry began.
    pub async fn retry_prior_plan(&self, id: i64) -> Result<Option<StoryPlan>, StoreError> {
        self.call(move |conn| {
            let text: Option<Option<String>> = conn
                .query_row(
                    "SELECT prior_plan FROM story_retries WHERE id = ?1",
                    [id],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(json_plan(text.flatten()))
        })
        .await
    }

    /// Keeps the plan a retry made.
    pub async fn save_retry_plan(&self, id: i64, plan: StoryPlan) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE story_retries SET plan = ?2 WHERE id = ?1",
                params![id, serde_json::to_string(&plan)?],
            )?;
            Ok(())
        })
        .await
    }

    /// A retry is over: why nothing came of it, if nothing did, and the scheduled post it left
    /// alone on X, if there was one.
    pub async fn finish_retry(
        &self,
        id: i64,
        note: Option<String>,
        held_for_x: Option<ScheduledOnX>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE story_retries SET finished_at = ?2, note = ?3, held_log = ?4, held_for = ?5
                 WHERE id = ?1",
                params![
                    id,
                    Utc::now(),
                    note.unwrap_or_default(),
                    held_for_x.map(|on_x| on_x.log_id),
                    held_for_x.and_then(|on_x| on_x.scheduled_for),
                ],
            )?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// Where the story's post stands with X.
    pub async fn story_stage(&self, story_id: i64) -> Result<XStage, StoreError> {
        self.call(move |conn| Ok(stage_of(conn, story_id)?)).await
    }

    /// The drafts of the story he can still decide on.
    pub async fn open_story_drafts(&self, story_id: i64) -> Result<Vec<DraftId>, StoreError> {
        self.call(move |conn| {
            Ok(open_drafts(conn, story_id)?
                .into_iter()
                .map(DraftId)
                .collect())
        })
        .await
    }

    /// A retry's new pick takes the place of the drafts that were waiting: they are closed and
    /// their rest before the autopilot looks at them is over, the new one starts its own.
    pub async fn replace_drafts(&self, old: Vec<DraftId>) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let now = Utc::now();
            for id in old {
                tx.execute(
                    "UPDATE post_attempts SET state = 'cancelled', finished_at = ?2
                     WHERE draft_id = ?1 AND state = 'unseen'",
                    params![id.0, now],
                )?;
                tx.execute(
                    "UPDATE drafts SET status = 'rejected',
                                       closed_reason = 'replaced by a retry'
                     WHERE id = ?1 AND status IN ('proposed', 'approved')",
                    [id.0],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// The reasons he gave for his latest retries, newest first, each once: one that mostly
    /// repeats a newer one, or says too little to act on, is left out.
    pub async fn recent_retry_reasons(&self, limit: usize) -> Result<Vec<String>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT reason FROM story_retries GROUP BY reason ORDER BY MAX(id) DESC LIMIT ?1",
            )?;
            let rows = statement.query_map([REASONS_READ], |row| row.get(0))?;
            let reasons: Vec<String> = rows.collect::<rusqlite::Result<_>>()?;
            Ok(distinct_reasons(reasons, limit))
        })
        .await
    }

    /// His latest corrections, newest first, each in a line: what he reworded and what he chose
    /// over the editor's pick.
    pub async fn recent_corrections(&self, limit: usize) -> Result<Vec<String>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT kind, before, after FROM story_signals ORDER BY id DESC LIMIT ?1",
            )?;
            let rows = statement.query_map([i64::try_from(limit).unwrap_or(i64::MAX)], |row| {
                let (kind, before, after): (String, String, String) =
                    (row.get(0)?, row.get(1)?, row.get(2)?);
                Ok(if kind == "edit" {
                    format!(
                        "he changed \"{}\" to \"{}\"",
                        short(&before, 280),
                        short(&after, 280)
                    )
                } else {
                    format!(
                        "he preferred \"{}\" over \"{}\"",
                        short(&after, 280),
                        short(&before, 280)
                    )
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Whether he has posted about this project before. The account's own intro, which only
    /// mentions the projects in passing, does not count as a post about its project.
    pub async fn project_introduced(&self, project: &str) -> Result<bool, StoreError> {
        let project = project.to_lowercase();
        self.call(move |conn| {
            Ok(conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM made_stories m
                                JOIN drafts d ON d.story_id = m.story_id AND d.status = 'posted'
                                WHERE lower(m.project) = ?1
                                  AND NOT EXISTS (SELECT 1 FROM story_plans p
                                                  WHERE p.story_id = m.story_id
                                                    AND p.mode = 'account'))",
                [project],
                |row| row.get(0),
            )?)
        })
        .await
    }

    /// Whether the account is introduced: a post about his work has been posted, or the account
    /// already has a history (`ESTABLISHED` posts of his own in the database), so an intro
    /// would be wrong whatever this program has posted.
    pub async fn account_introduced(&self) -> Result<bool, StoreError> {
        self.call(|conn| {
            let posted: bool = conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM made_stories m
                                JOIN drafts d ON d.story_id = m.story_id AND d.status = 'posted'
                                WHERE m.project IS NOT NULL)",
                [],
                |row| row.get(0),
            )?;
            if posted {
                return Ok(true);
            }
            // His own handle is the one whose posts carry follower counts.
            let own: i64 = conn.query_row(
                "SELECT COUNT(*) FROM posts
                 WHERE is_repost = 0 AND handle = (
                     SELECT p.handle FROM metric_snapshots m JOIN posts p ON p.id = m.post_id
                     WHERE m.followers_at IS NOT NULL
                     GROUP BY p.handle ORDER BY COUNT(*) DESC LIMIT 1)",
                [],
                |row| row.get(0),
            )?;
            Ok(own >= ESTABLISHED)
        })
        .await
    }

    /// Whether another story's account intro is waiting to go out, or is scheduled on X.
    pub async fn account_intro_pending(&self, except_story: i64) -> Result<bool, StoreError> {
        self.call(move |conn| {
            Ok(conn.query_row(
                "SELECT EXISTS (
                     SELECT 1 FROM story_plans p
                     WHERE p.mode = 'account' AND p.story_id != ?1
                       AND (EXISTS (SELECT 1 FROM drafts d
                                    WHERE d.story_id = p.story_id
                                      AND d.status IN ('proposed', 'approved')
                                      AND d.expired_at IS NULL)
                            OR EXISTS (SELECT 1 FROM autopilot_log l
                                       WHERE l.story_id = p.story_id AND l.channel = 'posts'
                                         AND l.status IN ('scheduling', 'scheduled'))))",
                [except_story],
                |row| row.get(0),
            )?)
        })
        .await
    }
}

/// Posts of his own after which the account is no longer new.
const ESTABLISHED: i64 = 10;

/// Retry reasons read before the repeats are dropped.
const REASONS_READ: i64 = 50;
/// A reason with fewer content words than this gives the writer nothing to act on.
const MIN_REASON_WORDS: usize = 4;
/// An older reason with this share of its words in a newer one, in tenths, says the same thing.
const SAME_REASON_TENTHS: usize = 8;
/// Words that carry no request.
const REASON_FILLER: [&str; 22] = [
    "the", "a", "an", "to", "of", "in", "on", "is", "are", "it", "and", "or", "for", "with", "my",
    "i", "but", "not", "so", "this", "that", "just",
];

fn reason_words(reason: &str) -> Vec<String> {
    reason
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|word| !word.is_empty() && !REASON_FILLER.contains(word))
        .map(str::to_owned)
        .collect()
}

/// `reasons`, newest first, without the ones under [`MIN_REASON_WORDS`] content words or mostly
/// made of a newer one's words. At most `limit`.
fn distinct_reasons(reasons: Vec<String>, limit: usize) -> Vec<String> {
    let mut kept: Vec<(String, Vec<String>)> = Vec::new();
    for reason in reasons {
        let words = reason_words(&reason);
        if words.len() < MIN_REASON_WORDS {
            continue;
        }
        let repeats = kept.iter().any(|(_, newer)| {
            let shared = words.iter().filter(|word| newer.contains(word)).count();
            shared * 10 >= SAME_REASON_TENTHS * words.len()
        });
        if !repeats {
            kept.push((reason, words));
        }
        if kept.len() == limit {
            break;
        }
    }
    kept.into_iter().map(|(reason, _)| reason).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reason_said_twice_or_too_thin_is_shown_once_or_not_at_all() {
        let reasons = [
            "Nobody knows what this project is. Too generic, say what it does",
            "doesn't say what the project is",
            "not sure but didnt like",
            "Nobody knows what this project is. Too generic, say what it does for me",
            "too technical, a friend who does not code should get it",
        ]
        .map(str::to_owned)
        .to_vec();
        assert_eq!(
            distinct_reasons(reasons.clone(), 5),
            [
                "Nobody knows what this project is. Too generic, say what it does",
                "doesn't say what the project is",
                "too technical, a friend who does not code should get it",
            ]
        );
        assert_eq!(distinct_reasons(reasons, 1).len(), 1);
    }

    #[test]
    fn a_reason_needs_a_few_words_and_the_rule_line_fits() {
        assert!(clean_reason("too generic").is_err());
        assert_eq!(
            clean_reason("  nobody   knows what this is ").unwrap(),
            "nobody knows what this is"
        );
        let long = "word ".repeat(100);
        assert!(clean_reason(&long).is_err() || rule_line(&long).chars().count() <= RULE_CHARS);
        assert!(rule_line(&"x".repeat(300)).chars().count() <= RULE_CHARS);
    }

    #[tokio::test]
    async fn an_account_with_a_history_is_already_introduced() {
        let store = Store::open_in_memory().unwrap();
        assert!(!store.account_introduced().await.unwrap());
        store
            .call(|conn| {
                for n in 0..142 {
                    conn.execute(
                        "INSERT INTO posts (id, handle, created_at, created_precision, text,
                             has_link, is_reply, is_repost, first_seen_at)
                         VALUES (?1, 'me', '2026-01-01T00:00:00Z', 'exact', ?1, 0, 0, 0,
                             '2026-01-01T00:00:00Z')",
                        [format!("p{n}")],
                    )?;
                }
                conn.execute(
                    "INSERT INTO metric_snapshots (post_id, captured_at, followers_at)
                     VALUES ('p0', '2026-01-02T00:00:00Z', 500)",
                    [],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(store.account_introduced().await.unwrap());
    }
}
