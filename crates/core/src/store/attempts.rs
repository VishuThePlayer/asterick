//! Post attempts: each press of Post, and what the checks on X found. The draft keeps the user's
//! decision; an attempt keeps what happened to it on X, so a draft is never posted twice by
//! accident and never stays "approved" after it is on X.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{Connection, ErrorCode, OptionalExtension, Transaction, params};
use serde::Serialize;

use super::drafts::{
    Draft, DraftId, DraftStatus, POSTED_SHOWN_FOR, Stage, log_event, require_status,
};
use super::{FeedKind, Store, StoreError};
use crate::xlab::checker::{FIRST_CHECK, FOLLOW_UP_GAPS, READ_GAP, schedule};
use crate::xlab::publish::{PublishMode, x_status_id};
use crate::xlab::verify::{self, Candidate, Outcome, Structure, Verdict};

/// Posts appear a little before the clock of the machine that asked, so the window opens early.
const CLOCK_DRIFT: TimeDelta = TimeDelta::minutes(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttemptState {
    /// Asterick is looking for the post.
    Watching,
    /// The checks ran out; the user decides.
    Unseen,
    Matched,
    /// The user said it was posted.
    Manual,
    Cancelled,
}

impl AttemptState {
    fn parse(value: &str) -> Option<Self> {
        [
            Self::Watching,
            Self::Unseen,
            Self::Matched,
            Self::Manual,
            Self::Cancelled,
        ]
        .into_iter()
        .find(|state| state.as_str() == value)
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Watching => "watching",
            Self::Unseen => "unseen",
            Self::Matched => "matched",
            Self::Manual => "manual",
            Self::Cancelled => "cancelled",
        }
    }
}

impl FromSql for AttemptState {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let text = value.as_str()?;
        Self::parse(text)
            .ok_or_else(|| FromSqlError::Other(format!("unknown attempt state {text:?}").into()))
    }
}

impl FromSql for PublishMode {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let text = value.as_str()?;
        Self::parse(text)
            .ok_or_else(|| FromSqlError::Other(format!("unknown publish mode {text:?}").into()))
    }
}

/// What a draft asked X for: the text that went into the composer, and how it relates to another
/// post. Approved drafts that were never sent have a claim too, built from the draft itself.
#[derive(Debug, Clone)]
pub struct Claim {
    pub draft_id: DraftId,
    pub mode: PublishMode,
    pub target_id: Option<String>,
    pub text: String,
    pub started_at: DateTime<Utc>,
    /// Possible matches the user already said no to.
    pub declined: Vec<String>,
}

impl Claim {
    #[must_use]
    pub fn structure(&self) -> Structure<'_> {
        Structure {
            mode: self.mode,
            target_id: self.target_id.as_deref(),
        }
    }

    /// Posts older than this cannot be the one the draft became.
    #[must_use]
    pub fn window_start(&self) -> DateTime<Utc> {
        self.started_at - CLOCK_DRIFT
    }

    /// Replies are the only posts a reply draft can become; everything else is not a reply.
    #[must_use]
    pub fn wants_replies(&self) -> bool {
        self.mode == PublishMode::Reply
    }

    /// Drops posts the user already turned down.
    #[must_use]
    pub fn unless_declined(&self, mut candidates: Vec<Candidate>) -> Vec<Candidate> {
        candidates.retain(|candidate| !self.declined.contains(&candidate.id));
        candidates
    }
}

#[derive(Debug, Clone)]
pub struct Attempt {
    pub id: i64,
    pub state: AttemptState,
    pub checks: i64,
    pub last_error: Option<String>,
    pub claim: Claim,
}

const ATTEMPT_SELECT: &str = "SELECT id, state, checks, last_error, draft_id, mode, target_id,
            text, started_at, COALESCE(declined, '') FROM post_attempts";

fn attempt_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Attempt> {
    let declined: String = row.get(9)?;
    Ok(Attempt {
        id: row.get(0)?,
        state: row.get(1)?,
        checks: row.get(2)?,
        last_error: row.get(3)?,
        claim: Claim {
            draft_id: DraftId(row.get(4)?),
            mode: row.get(5)?,
            target_id: row.get(6)?,
            text: row.get(7)?,
            started_at: row.get(8)?,
            declined: declined.split_whitespace().map(str::to_owned).collect(),
        },
    })
}

/// A post on X, with where to open it.
#[derive(Debug, Clone, Serialize)]
pub struct PostRef {
    pub id: String,
    pub text: String,
    pub url: String,
}

/// What the Queue shows about a draft that was sent to X.
#[derive(Debug, Clone, Serialize)]
pub struct PublishInfo {
    pub mode: PublishMode,
    pub started_at: DateTime<Utc>,
    pub checks: i64,
    pub next_check_at: Option<DateTime<Utc>>,
    /// `signed_out`, `bridge_down`, `no_fast_path` or `busy`.
    pub last_error: Option<String>,
    /// A post that looks like this draft but is not certain enough to act on.
    pub candidate: Option<PostRef>,
    pub post_url: Option<String>,
    /// Other versions of the story that were archived when this one was posted.
    pub archived: i64,
}

/// How a check ended, for the schedule.
#[derive(Debug, Clone)]
pub struct Schedule {
    pub state: AttemptState,
    pub checks: i64,
    pub next_check_at: Option<DateTime<Utc>>,
    pub error: Option<String>,
    /// When an X read happened, if one did.
    pub read_at: Option<DateTime<Utc>>,
}

enum Finish<'a> {
    Matched { post_id: &'a str, similarity: f64 },
    Manual { post_id: Option<&'a str> },
}

fn url_of(handle: &str, id: &str) -> String {
    format!("https://x.com/{handle}/status/{id}")
}

impl Store {
    /// Records that the draft was sent to the composer and starts the first check. Any earlier
    /// open attempt for the draft is replaced.
    pub async fn open_attempt(
        &self,
        id: DraftId,
        mode: PublishMode,
        started_at: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            require_status(&tx, id, DraftStatus::Approved)?;
            open_in(&tx, id, mode, started_at, started_at + FIRST_CHECK)?;
            tx.commit()?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// Brings the next check forward to now, or as soon as X may be read again. An unseen attempt
    /// gets one more check; an approved draft that was never sent gets an attempt dated from its
    /// approval, which is how drafts posted before this existed are confirmed.
    pub async fn check_now(&self, id: DraftId, now: DateTime<Utc>) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            require_status(&tx, id, DraftStatus::Approved)?;
            let last_read: Option<DateTime<Utc>> =
                tx.query_row("SELECT MAX(last_check_at) FROM post_attempts", [], |row| {
                    row.get(0)
                })?;
            let at = last_read.map_or(now, |read| now.max(read + READ_GAP));
            let open = tx
                .query_row(
                    "SELECT state, last_error FROM post_attempts
                     WHERE draft_id = ?1 AND state IN ('watching', 'unseen')",
                    [id.0],
                    |row| Ok((row.get::<_, AttemptState>(0)?, row.get::<_, Option<String>>(1)?)),
                )
                .optional()?;
            match open {
                Some((AttemptState::Unseen, error)) => {
                    // One more check: the position just before the last slot of its schedule.
                    let tab = error.as_deref() == Some(crate::xlab::checker::NO_FAST_PATH);
                    let checks = i64::try_from(schedule(tab).len()).unwrap_or(1) - 1;
                    tx.execute(
                        "UPDATE post_attempts SET state = 'watching', checks = ?2, next_check_at = ?3
                         WHERE draft_id = ?1 AND state = 'unseen'",
                        params![id.0, checks, at],
                    )?;
                }
                Some(_) => {
                    tx.execute(
                        "UPDATE post_attempts SET next_check_at = ?2
                         WHERE draft_id = ?1 AND state = 'watching'",
                        params![id.0, at],
                    )?;
                }
                None => {
                    let started_at: DateTime<Utc> = tx.query_row(
                        "SELECT COALESCE(approved_at, created_at) FROM drafts WHERE id = ?1",
                        [id.0],
                        |row| row.get(0),
                    )?;
                    open_in(&tx, id, PublishMode::Post, started_at, at)?;
                }
            }
            tx.commit()?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// Attempts whose next check, or follow-up read of a found post, is due.
    pub async fn due_attempts(&self, now: DateTime<Utc>) -> Result<Vec<Attempt>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{ATTEMPT_SELECT} WHERE state IN ('watching', 'matched')
                   AND next_check_at IS NOT NULL AND next_check_at <= ?1 ORDER BY id"
            ))?;
            let rows = statement.query_map([now], attempt_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Attempts still looking for their post.
    pub async fn open_attempts(&self) -> Result<Vec<Attempt>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(&format!(
                "{ATTEMPT_SELECT} WHERE state IN ('watching', 'unseen') ORDER BY id"
            ))?;
            let rows = statement.query_map([], attempt_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// What every approved draft would claim from X: its open attempt, or the draft itself.
    pub async fn approved_claims(&self) -> Result<Vec<Claim>, StoreError> {
        self.call(|conn| claims(conn, None)).await
    }

    pub async fn claim(&self, id: DraftId) -> Result<Claim, StoreError> {
        self.call(move |conn| {
            require_status(conn, id, DraftStatus::Approved)?;
            claims(conn, Some(id))?
                .pop()
                .ok_or(StoreError::UnknownDraft(id))
        })
        .await
    }

    /// The user's own posts that a draft could have become: not reposts, not already taken by
    /// another draft, and posted after `since`.
    pub async fn own_candidates(
        &self,
        handle: String,
        since: DateTime<Utc>,
        replies: bool,
    ) -> Result<Vec<Candidate>, StoreError> {
        self.call(move |conn| Ok(candidates(conn, &handle, since, replies)?))
            .await
    }

    /// Reads `timeline` into the database, judges `claim` against everything stored, and then
    /// undoes it all: what a check would find, without leaving a trace.
    pub async fn rehearse(
        &self,
        timeline: crate::xlab::Timeline,
        claim: Claim,
        handle: String,
        since: Option<DateTime<Utc>>,
    ) -> Result<Verdict, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            super::xlab::write_timeline(&tx, &timeline)?;
            let found = candidates(
                &tx,
                &handle,
                since.unwrap_or_else(|| claim.window_start()),
                claim.wants_replies(),
            )?;
            Ok(verify::judge(
                &claim.text,
                claim.structure(),
                &claim.unless_declined(found),
            ))
            // Dropping the transaction rolls it back.
        })
        .await
    }

    /// Acts on what the matcher decided: confirms the post, or remembers a possible match for the
    /// user to answer. Returns whether the attempt was confirmed.
    pub async fn apply_verdict(&self, attempt: i64, verdict: &Verdict) -> Result<bool, StoreError> {
        let Some(post_id) = verdict.post_id.clone() else {
            return Ok(false);
        };
        match verdict.outcome {
            Outcome::Confirmed => {
                self.confirm_post(attempt, post_id, verdict.scores.sim)
                    .await
            }
            Outcome::Possible => {
                self.call(move |conn| {
                    conn.execute(
                        "UPDATE post_attempts SET candidate_id = ?2
                         WHERE id = ?1 AND state IN ('watching', 'unseen')",
                        params![attempt, post_id],
                    )?;
                    Ok(())
                })
                .await?;
                self.notify_drafts();
                Ok(false)
            }
            Outcome::NoMatch => Ok(false),
        }
    }

    /// Ties the attempt's draft to the post it became. Does nothing, and returns false, when the
    /// attempt is already settled or another draft owns the post, so two checks cannot both win.
    pub async fn confirm_post(
        &self,
        attempt: i64,
        post_id: String,
        similarity: f64,
    ) -> Result<bool, StoreError> {
        let (confirmed, post_id) = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let how = Finish::Matched {
                    post_id: &post_id,
                    similarity,
                };
                let done = finish(&tx, attempt, &how)?;
                if done {
                    tx.commit()?;
                }
                Ok((done, post_id))
            })
            .await?;
        if confirmed {
            self.settled(Some(post_id)).await?;
        }
        Ok(confirmed)
    }

    /// The user says the draft is on X. With a link or status id the draft is tied to that post.
    pub async fn mark_posted(
        &self,
        id: DraftId,
        link: Option<String>,
        handle: String,
    ) -> Result<(), StoreError> {
        let post_id = link
            .map(|link| {
                x_status_id(&link)
                    .map(str::to_owned)
                    .or_else(|| {
                        link.chars()
                            .all(|c| c.is_ascii_digit())
                            .then_some(link.clone())
                    })
                    .ok_or_else(|| StoreError::Invalid("that is not a link to an X post".into()))
            })
            .transpose()?;
        let finished = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                require_status(&tx, id, DraftStatus::Approved)?;
                let open: Option<i64> = tx
                    .query_row(
                        "SELECT id FROM post_attempts
                         WHERE draft_id = ?1 AND state IN ('watching', 'unseen')",
                        [id.0],
                        |row| row.get(0),
                    )
                    .optional()?;
                let attempt = if let Some(attempt) = open {
                    attempt
                } else {
                    open_in(&tx, id, PublishMode::Post, Utc::now(), Utc::now())?;
                    tx.last_insert_rowid()
                };
                if let Some(post_id) = &post_id {
                    known_post(&tx, post_id, &handle, id)?;
                }
                let done = finish(
                    &tx,
                    attempt,
                    &Finish::Manual {
                        post_id: post_id.as_deref(),
                    },
                )?;
                if done {
                    tx.commit()?;
                }
                Ok((done, post_id))
            })
            .await?;
        match finished {
            (true, post_id) => self.settled(post_id).await,
            (false, _) => Err(StoreError::Invalid(
                "that post already belongs to another draft".into(),
            )),
        }
    }

    /// "I didn't post it": the draft goes back to approved, with nothing watching it.
    pub async fn cancel_attempt(&self, id: DraftId) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE post_attempts SET state = 'cancelled', finished_at = ?2, candidate_id = NULL
                 WHERE draft_id = ?1 AND state IN ('watching', 'unseen')",
                params![id.0, Utc::now()],
            )?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// The user said a possible match is not theirs; it is not offered again.
    pub async fn decline_candidate(&self, id: DraftId, post_id: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE post_attempts SET candidate_id = NULL,
                     declined = TRIM(COALESCE(declined, '') || ' ' || ?2)
                 WHERE draft_id = ?1 AND state IN ('watching', 'unseen')",
                params![id.0, post_id],
            )?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// Brings back the other versions archived when this draft was posted, while they are fresh.
    pub async fn restore_siblings(&self, id: DraftId) -> Result<usize, StoreError> {
        let restored = self
            .call(move |conn| {
                Ok(conn.execute(
                    "UPDATE drafts SET expired_at = NULL, closed_reason = NULL
                     WHERE closed_reason = 'sibling_posted' AND expired_at >= ?2 AND id != ?1
                       AND story_id = (SELECT story_id FROM drafts WHERE id = ?1)",
                    params![id.0, Utc::now() - POSTED_SHOWN_FOR],
                )?)
            })
            .await?;
        self.notify_drafts();
        Ok(restored)
    }

    /// Stores the outcome of a check: counted or not, still watching or given up.
    pub async fn save_check(&self, attempt: i64, check: Schedule) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE post_attempts SET state = ?2, checks = ?3, next_check_at = ?4,
                     last_error = ?5, last_check_at = COALESCE(?6, last_check_at)
                 WHERE id = ?1",
                params![
                    attempt,
                    check.state.as_str(),
                    check.checks,
                    check.next_check_at,
                    check.error,
                    check.read_at,
                ],
            )?;
            Ok(())
        })
        .await?;
        self.notify_drafts();
        Ok(())
    }

    /// After a post is confirmed: it joins the stream and open screens reload.
    async fn settled(&self, post_id: Option<String>) -> Result<(), StoreError> {
        if let Some(post_id) = post_id {
            self.add_feed(FeedKind::Performance, post_id).await?;
        }
        self.notify_drafts();
        Ok(())
    }
}

/// The attempt that finishes with the draft posted. Returns false, leaving everything as it was
/// for the caller to roll back, when the attempt is no longer open or the post already belongs
/// to another draft.
fn finish(tx: &Transaction<'_>, attempt: i64, how: &Finish<'_>) -> Result<bool, StoreError> {
    let now = Utc::now();
    let Some((draft, sent)) = tx
        .query_row(
            "SELECT draft_id, text FROM post_attempts
             WHERE id = ?1 AND state IN ('watching', 'unseen')",
            [attempt],
            |row| Ok((DraftId(row.get(0)?), row.get::<_, String>(1)?)),
        )
        .optional()?
    else {
        return Ok(false);
    };
    let (state, post_id, similarity) = match how {
        Finish::Matched {
            post_id,
            similarity,
        } => (AttemptState::Matched, Some(*post_id), Some(*similarity)),
        Finish::Manual { post_id } => (AttemptState::Manual, *post_id, None),
    };
    // For a found post this counts the follow-up reads that build its early view curve.
    let follow_up = post_id.map(|_| now + FOLLOW_UP_GAPS[0]);
    tx.execute(
        "UPDATE post_attempts SET state = ?2, post_id = ?3, similarity = ?4, candidate_id = NULL,
             finished_at = ?5, checks = 0, next_check_at = ?6, last_error = NULL
         WHERE id = ?1",
        params![attempt, state.as_str(), post_id, similarity, now, follow_up],
    )?;
    let posted: Option<(String, Option<DateTime<Utc>>)> = post_id
        .map(|id| {
            tx.query_row(
                "SELECT text, created_at FROM posts WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
        })
        .transpose()?;
    let posted_at = posted
        .as_ref()
        .and_then(|(_, at)| *at)
        .or_else(|| post_id.and_then(verify::posted_at))
        .unwrap_or(now);
    match tx.execute(
        "UPDATE drafts SET status = 'posted', post_id = ?2, posted_at = ?3 WHERE id = ?1",
        params![draft.0, post_id, posted_at],
    ) {
        Err(rusqlite::Error::SqliteFailure(error, _))
            if error.code == ErrorCode::ConstraintViolation =>
        {
            return Ok(false);
        }
        result => result?,
    };
    let went_out = posted
        .map(|(text, _)| text)
        .filter(|text| verify::tokens(text) != verify::tokens(&sent));
    let reason = matches!(how, Finish::Manual { .. }).then_some("manual");
    log_event(tx, draft, "posted", &sent, went_out.as_deref(), reason)?;
    // A story takes one post. The other versions are archived, not rejected: the user chose one,
    // he did not judge the rest, and learning must not read them as dislikes.
    tx.execute(
        "UPDATE drafts SET expired_at = ?2, closed_reason = 'sibling_posted'
         WHERE id != ?1 AND status IN ('proposed', 'approved') AND expired_at IS NULL
           AND story_id IS NOT NULL
           AND story_id = (SELECT story_id FROM drafts WHERE id = ?1)
           AND NOT EXISTS (SELECT 1 FROM post_attempts a
                           WHERE a.draft_id = drafts.id AND a.state IN ('watching', 'unseen'))",
        params![draft.0, now],
    )?;
    Ok(true)
}

fn open_in(
    tx: &Connection,
    id: DraftId,
    mode: PublishMode,
    started_at: DateTime<Utc>,
    next_check_at: DateTime<Utc>,
) -> Result<(), StoreError> {
    let (text, source): (String, Option<String>) = tx.query_row(
        "SELECT d.text,
                (SELECT url FROM news_items WHERE story_id = d.story_id ORDER BY id LIMIT 1)
         FROM drafts d WHERE d.id = ?1",
        [id.0],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let target = (mode != PublishMode::Post)
        .then(|| source.as_deref().and_then(x_status_id).map(str::to_owned))
        .flatten();
    tx.execute(
        "UPDATE post_attempts SET state = 'cancelled', finished_at = ?2
         WHERE draft_id = ?1 AND state IN ('watching', 'unseen')",
        params![id.0, Utc::now()],
    )?;
    tx.execute(
        "INSERT INTO post_attempts (draft_id, mode, target_id, text, started_at, state, next_check_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'watching', ?6)",
        params![id.0, mode.as_str(), target, text, started_at, next_check_at],
    )?;
    Ok(())
}

/// A post the user pointed to by hand may not have been read yet; a placeholder keeps the link
/// valid, and the next read of the profile fills in its metrics.
fn known_post(
    tx: &Connection,
    post_id: &str,
    handle: &str,
    draft: DraftId,
) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT OR IGNORE INTO posts (id, handle, created_at, created_precision, text, has_link,
                                      is_reply, is_repost, source, first_seen_at)
         SELECT ?1, ?2, ?3, 'exact', d.text, 0, 0, 0, 'manual', ?4 FROM drafts d WHERE d.id = ?5",
        params![
            post_id,
            handle,
            verify::posted_at(post_id),
            Utc::now(),
            draft.0
        ],
    )?;
    Ok(())
}

fn claims(conn: &Connection, only: Option<DraftId>) -> Result<Vec<Claim>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT d.id, COALESCE(a.mode, 'post'), a.target_id, COALESCE(a.text, d.text),
                COALESCE(a.started_at, d.approved_at, d.created_at), COALESCE(a.declined, '')
         FROM drafts d
         LEFT JOIN post_attempts a ON a.draft_id = d.id AND a.state IN ('watching', 'unseen')
         WHERE d.status = 'approved' AND (?1 IS NULL OR d.id = ?1)
         ORDER BY d.id",
    )?;
    let rows = statement.query_map([only.map(|id| id.0)], |row| {
        let declined: String = row.get(5)?;
        Ok(Claim {
            draft_id: DraftId(row.get(0)?),
            mode: row.get(1)?,
            target_id: row.get(2)?,
            text: row.get(3)?,
            started_at: row.get(4)?,
            declined: declined.split_whitespace().map(str::to_owned).collect(),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn candidates(
    conn: &Connection,
    handle: &str,
    since: DateTime<Utc>,
    replies: bool,
) -> rusqlite::Result<Vec<Candidate>> {
    let mut statement = conn.prepare_cached(
        "SELECT id, text, quoted_id, reply_to_id FROM posts
         WHERE lower(handle) = lower(?1) AND is_repost = 0 AND created_at >= ?2
           AND (?3 OR (is_reply = 0 AND reply_to_id IS NULL))
           AND id NOT IN (SELECT post_id FROM drafts WHERE post_id IS NOT NULL)",
    )?;
    let rows = statement.query_map(params![handle, since, replies], |row| {
        Ok(Candidate {
            id: row.get(0)?,
            text: row.get(1)?,
            quoted_id: row.get(2)?,
            reply_to_id: row.get(3)?,
        })
    })?;
    rows.collect()
}

/// Fills in `publish` and the stage of drafts that were sent to X or are confirmed posted.
pub(super) fn attach_publish(conn: &Connection, drafts: &mut [Draft]) -> Result<(), StoreError> {
    for draft in drafts
        .iter_mut()
        .filter(|draft| matches!(draft.status, DraftStatus::Approved | DraftStatus::Posted))
    {
        let Some((stage, info)) = publish_info(conn, draft.id, draft.status)? else {
            continue;
        };
        draft.stage = stage;
        draft.publish = Some(info);
    }
    Ok(())
}

fn publish_info(
    conn: &Connection,
    id: DraftId,
    status: DraftStatus,
) -> Result<Option<(Stage, PublishInfo)>, StoreError> {
    let latest = conn
        .query_row(
            "SELECT a.state, a.mode, a.started_at, a.checks, a.next_check_at, a.last_error,
                    c.id, c.text, c.handle, p.id, p.handle
             FROM post_attempts a
             LEFT JOIN posts c ON c.id = a.candidate_id
             LEFT JOIN posts p ON p.id = a.post_id
             WHERE a.draft_id = ?1 ORDER BY a.id DESC LIMIT 1",
            [id.0],
            |row| {
                let candidate: (Option<String>, Option<String>, Option<String>) =
                    (row.get(6)?, row.get(7)?, row.get(8)?);
                let post: (Option<String>, Option<String>) = (row.get(9)?, row.get(10)?);
                Ok((
                    row.get::<_, AttemptState>(0)?,
                    PublishInfo {
                        mode: row.get(1)?,
                        started_at: row.get(2)?,
                        checks: row.get(3)?,
                        next_check_at: row.get(4)?,
                        last_error: row.get(5)?,
                        candidate: match candidate {
                            (Some(id), Some(text), Some(handle)) => Some(PostRef {
                                url: url_of(&handle, &id),
                                id,
                                text,
                            }),
                            _ => None,
                        },
                        post_url: match post {
                            (Some(id), Some(handle)) => Some(url_of(&handle, &id)),
                            _ => None,
                        },
                        archived: 0,
                    },
                ))
            },
        )
        .optional()?;
    let Some((sent, mut info)) = latest else {
        return Ok(None);
    };
    let stage = match (status, sent) {
        (DraftStatus::Approved, AttemptState::Watching) => Stage::Posting,
        (DraftStatus::Approved, AttemptState::Unseen) => Stage::Unseen,
        (DraftStatus::Posted, AttemptState::Matched | AttemptState::Manual) => {
            info.archived = conn.query_row(
                "SELECT COUNT(*) FROM drafts
                 WHERE closed_reason = 'sibling_posted' AND expired_at IS NOT NULL AND id != ?1
                   AND story_id = (SELECT story_id FROM drafts WHERE id = ?1)",
                [id.0],
                |row| row.get(0),
            )?;
            Stage::Posted
        }
        _ => return Ok(None),
    };
    Ok(Some((stage, info)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::news::NewsItem;
    use crate::engine::write::Media;
    use crate::store::EngineDraft;
    use crate::xlab::Timeline;

    const TEXT: &str = "the build is green and nobody knows why so nobody touches it";

    fn timeline(posts: &[(&str, &str)]) -> Timeline {
        let posts: Vec<_> = posts
            .iter()
            .map(|(id, text)| {
                serde_json::json!({
                    "id": id, "handle": "me", "created_at": Utc::now(), "text": text,
                    "replies": 0, "reposts": 0, "likes": 0, "bookmarks": null, "views": 5,
                    "media_type": "none", "has_link": false, "is_repost": false,
                    "is_reply": false, "quoted_id": null, "is_ad": false
                })
            })
            .collect();
        serde_json::from_value(serde_json::json!({
            "captured_at": Utc::now(), "profile_followers": 28, "stopped_by_wall": false,
            "posts": posts,
        }))
        .unwrap()
    }

    /// Three versions of one story, the first of them approved and sent.
    async fn story_with_sent_draft(store: &Store) -> Vec<DraftId> {
        let item = NewsItem {
            source: "rss".into(),
            url: "https://example.com/green-build".into(),
            title: "The build is green".into(),
            summary: "nobody knows why".into(),
            points: None,
            published_at: None,
            fetched_at: Utc::now(),
        };
        store.record_news(vec![item]).await.unwrap();
        let story_id = store.recent_stories(1).await.unwrap()[0].id;
        let mut ids = Vec::new();
        for (text, score) in [(TEXT, 8.0), ("version two", 7.0), ("version three", 6.0)] {
            ids.push(
                store
                    .save_engine_draft(EngineDraft {
                        story_id,
                        text: text.into(),
                        format: "take".into(),
                        score,
                        review_note: String::new(),
                        media: Media::NONE,
                    })
                    .await
                    .unwrap(),
            );
        }
        store.approve_draft(ids[0], TEXT.into()).await.unwrap();
        store
            .open_attempt(ids[0], PublishMode::Post, Utc::now())
            .await
            .unwrap();
        ids
    }

    async fn count(store: &Store, sql: &'static str) -> i64 {
        store
            .call(move |conn| Ok(conn.query_row(sql, [], |row| row.get(0))?))
            .await
            .unwrap()
    }

    async fn first_attempt(store: &Store) -> i64 {
        store.open_attempts().await.unwrap()[0].id
    }

    #[tokio::test]
    async fn a_confirmed_post_closes_the_draft_and_archives_its_siblings() {
        let store = Store::open_in_memory().unwrap();
        let ids = story_with_sent_draft(&store).await;
        store
            .record_timeline(timeline(&[("99", TEXT)]))
            .await
            .unwrap();
        let attempt = first_attempt(&store).await;

        assert!(store.confirm_post(attempt, "99".into(), 1.0).await.unwrap());

        let draft = store.draft(ids[0]).await.unwrap();
        assert_eq!(draft.status, DraftStatus::Posted);
        assert_eq!(draft.stage, Stage::Posted);
        assert_eq!(draft.publish.unwrap().archived, 2);
        assert_eq!(
            count(
                &store,
                "SELECT COUNT(*) FROM drafts WHERE post_id = '99' AND posted_at IS NOT NULL"
            )
            .await,
            1
        );
        assert_eq!(
            count(
                &store,
                "SELECT COUNT(*) FROM draft_events WHERE kind = 'posted'"
            )
            .await,
            1
        );
        assert_eq!(
            count(
                &store,
                "SELECT COUNT(*) FROM draft_events WHERE kind = 'rejected'"
            )
            .await,
            0
        );
        assert_eq!(
            count(&store, "SELECT COUNT(*) FROM drafts WHERE closed_reason = 'sibling_posted' AND status = 'proposed'").await,
            2
        );
        let open = store.open_drafts().await.unwrap();
        assert_eq!(
            open.iter().map(|draft| draft.id).collect::<Vec<_>>(),
            [ids[0]]
        );
    }

    #[tokio::test]
    async fn confirming_twice_changes_nothing_and_a_post_has_one_draft() {
        let store = Store::open_in_memory().unwrap();
        let ids = story_with_sent_draft(&store).await;
        store
            .record_timeline(timeline(&[("99", TEXT)]))
            .await
            .unwrap();
        let attempt = first_attempt(&store).await;
        assert!(store.confirm_post(attempt, "99".into(), 1.0).await.unwrap());
        assert!(!store.confirm_post(attempt, "99".into(), 1.0).await.unwrap());
        assert_eq!(
            count(
                &store,
                "SELECT COUNT(*) FROM draft_events WHERE kind = 'posted'"
            )
            .await,
            1
        );

        store.restore_siblings(ids[0]).await.unwrap();
        store
            .approve_draft(ids[1], "version two".into())
            .await
            .unwrap();
        store
            .open_attempt(ids[1], PublishMode::Post, Utc::now())
            .await
            .unwrap();
        let second = first_attempt(&store).await;
        assert!(!store.confirm_post(second, "99".into(), 1.0).await.unwrap());
        assert_eq!(store.draft(ids[1]).await.unwrap().stage, Stage::Posting);
    }

    #[tokio::test]
    async fn archived_siblings_come_back() {
        let store = Store::open_in_memory().unwrap();
        let ids = story_with_sent_draft(&store).await;
        store
            .record_timeline(timeline(&[("99", TEXT)]))
            .await
            .unwrap();
        let attempt = first_attempt(&store).await;
        store.confirm_post(attempt, "99".into(), 1.0).await.unwrap();

        assert_eq!(store.restore_siblings(ids[0]).await.unwrap(), 2);
        let open = store.open_drafts().await.unwrap();
        assert_eq!(open.len(), 3);
        assert_eq!(
            count(
                &store,
                "SELECT COUNT(*) FROM drafts WHERE closed_reason IS NOT NULL"
            )
            .await,
            0
        );
    }

    #[tokio::test]
    async fn an_approved_draft_can_be_discarded_unless_it_is_being_checked() {
        let store = Store::open_in_memory().unwrap();
        let ids = story_with_sent_draft(&store).await;
        assert!(matches!(
            store.reject_draft(ids[0], None).await,
            Err(StoreError::Posting(_))
        ));

        let plain = ids[1];
        store
            .approve_draft(plain, "version two".into())
            .await
            .unwrap();
        store.reject_draft(plain, None).await.unwrap();
        assert_eq!(
            store.draft(plain).await.unwrap().status,
            DraftStatus::Rejected
        );

        store.cancel_attempt(ids[0]).await.unwrap();
        assert_eq!(store.draft(ids[0]).await.unwrap().stage, Stage::Approved);
        store.reject_draft(ids[0], None).await.unwrap();
    }

    #[tokio::test]
    async fn editing_an_approved_draft_is_an_edit_and_resending_it_is_not() {
        let store = Store::open_in_memory().unwrap();
        let id = store.create_draft("first".into(), None).await.unwrap();
        store.approve_draft(id, "first".into()).await.unwrap();
        store.approve_draft(id, "first".into()).await.unwrap();
        assert_eq!(count(&store, "SELECT COUNT(*) FROM draft_events").await, 1);
        store
            .approve_draft(id, "first, better".into())
            .await
            .unwrap();
        assert_eq!(
            count(
                &store,
                "SELECT COUNT(*) FROM draft_events WHERE kind = 'edited'"
            )
            .await,
            1
        );
        assert_eq!(
            store.approved_draft(id).await.unwrap().text(),
            "first, better"
        );
    }

    #[tokio::test]
    async fn marking_posted_by_hand_ties_the_draft_to_the_link_or_to_nothing() {
        let store = Store::open_in_memory().unwrap();
        let ids = story_with_sent_draft(&store).await;
        store
            .mark_posted(
                ids[0],
                Some("https://x.com/me/status/2131038395342409907".into()),
                "me".into(),
            )
            .await
            .unwrap();
        let draft = store.draft(ids[0]).await.unwrap();
        assert_eq!(
            draft.publish.unwrap().post_url.as_deref(),
            Some("https://x.com/me/status/2131038395342409907")
        );
        assert_eq!(
            count(
                &store,
                "SELECT COUNT(*) FROM draft_events WHERE reason = 'manual'"
            )
            .await,
            1
        );

        let other = store.create_draft("another".into(), None).await.unwrap();
        store.approve_draft(other, "another".into()).await.unwrap();
        store.mark_posted(other, None, "me".into()).await.unwrap();
        assert_eq!(store.draft(other).await.unwrap().stage, Stage::Posted);
        assert!(matches!(
            store
                .mark_posted(other, Some("nonsense".into()), "me".into())
                .await,
            Err(StoreError::DraftState { .. } | StoreError::Invalid(_))
        ));
    }

    #[tokio::test]
    async fn a_rehearsal_judges_a_read_and_leaves_no_trace() {
        let store = Store::open_in_memory().unwrap();
        let ids = story_with_sent_draft(&store).await;
        let claim = store.claim(ids[0]).await.unwrap();

        let verdict = store
            .rehearse(timeline(&[("99", TEXT)]), claim, "me".into(), None)
            .await
            .unwrap();
        assert_eq!(verdict.outcome, Outcome::Confirmed);
        assert_eq!(count(&store, "SELECT COUNT(*) FROM posts").await, 0);
        assert_eq!(store.draft(ids[0]).await.unwrap().stage, Stage::Posting);
    }

    #[tokio::test]
    async fn a_draft_posted_before_attempts_existed_is_confirmed_from_stored_posts() {
        let store = Store::open_in_memory().unwrap();
        let id = store.create_draft(TEXT.into(), None).await.unwrap();
        store.approve_draft(id, TEXT.into()).await.unwrap();
        store
            .record_timeline(timeline(&[("99", TEXT)]))
            .await
            .unwrap();

        store.check_now(id, Utc::now()).await.unwrap();
        crate::xlab::checker::settle(&store, "me", None, None)
            .await
            .unwrap();
        assert_eq!(store.draft(id).await.unwrap().stage, Stage::Posted);
    }
}
