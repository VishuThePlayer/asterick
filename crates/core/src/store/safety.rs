//! What the autopilot's safety layer keeps in the database: the mode of each channel, the limits
//! he set, when he last opened X Manager, and the counts that say how many drafts wait.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::params;

use super::outcomes::{HOUR_AGE, views_near};
use super::{LowReach, Store, StoreError};
use crate::autopilot::safety::{ChannelMode, Limits};
use crate::autopilot::{Channel, Check};

const LIMITS_KEY: &str = "autopilot.limits";
const SEEN_KEY: &str = "autopilot.seen_at";
/// Fewer views than this an hour after sending is a reply nobody saw.
const UNSEEN_UNDER: i64 = 5;
/// A reply draft is only worth sending while its post is this young.
const DRAFT_LIFE: TimeDelta = TimeDelta::hours(2);

/// What the autopilot did and left for him on one day, for one channel.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
pub struct DayCounts {
    /// Sent or scheduled by the autopilot itself.
    pub sent: usize,
    /// Left as a draft for his approval.
    pub drafted: usize,
}

/// A channel's alert that no judge strong enough could read what it wrote.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NoJudge {
    /// When this spell began.
    pub since: DateTime<Utc>,
    /// When it last happened.
    pub at: DateTime<Utc>,
    /// How many texts were left for him in this spell.
    pub left: u32,
    /// What became of each model on the judge's route.
    pub why: String,
}

const APPROVAL: &str = "%\"name\":\"approval\"%";

impl Store {
    /// The mode he chose for a channel: Draft until he chooses. Never `Off`: that is his switch.
    pub async fn autopilot_mode(&self, channel: Channel) -> Result<ChannelMode, StoreError> {
        Ok(self
            .setting(channel.mode_key())
            .await?
            .and_then(|value| ChannelMode::parse(&value))
            .filter(|mode| *mode != ChannelMode::Off)
            .unwrap_or_default())
    }

    /// Chooses the mode of a channel. Draft and Auto switch the channel on; Off is his switch.
    /// Choosing a mode clears the note that the autopilot dropped the channel to Draft itself.
    pub async fn set_autopilot_mode(
        &self,
        channel: Channel,
        mode: ChannelMode,
    ) -> Result<(), StoreError> {
        if mode == ChannelMode::Off {
            return self.set_autopilot_off(channel, true).await;
        }
        self.set_setting(channel.mode_key(), mode.as_str().to_owned())
            .await?;
        self.set_setting(channel.fell_back_key(), String::new())
            .await?;
        if mode == ChannelMode::Auto {
            self.set_setting(channel.auto_since_key(), Utc::now().to_rfc3339())
                .await?;
        }
        self.set_autopilot_off(channel, false).await
    }

    /// The autopilot drops a channel from Auto to Draft, and says why.
    pub async fn autopilot_fall_back(
        &self,
        channel: Channel,
        why: String,
    ) -> Result<(), StoreError> {
        tracing::warn!(
            channel = channel.as_str(),
            why,
            "autopilot fell back to Draft"
        );
        self.set_setting(channel.mode_key(), ChannelMode::Draft.as_str().to_owned())
            .await?;
        self.set_setting(channel.fell_back_key(), why).await
    }

    /// Why the autopilot dropped the channel to Draft, while it stays dropped.
    pub async fn autopilot_fell_back(
        &self,
        channel: Channel,
    ) -> Result<Option<String>, StoreError> {
        Ok(self
            .setting(channel.fell_back_key())
            .await?
            .filter(|why| !why.is_empty()))
    }

    /// No judge strong enough answered for the channel: kept with when it began, when it last
    /// happened and how many texts were left for him, for the alert and the wait before a retry.
    pub async fn autopilot_set_no_judge(
        &self,
        channel: Channel,
        why: String,
    ) -> Result<(), StoreError> {
        let now = Utc::now();
        let before = self.autopilot_no_judge(channel).await?;
        let alert = NoJudge {
            since: before.as_ref().map_or(now, |alert| alert.since),
            at: now,
            left: before.map_or(0, |alert| alert.left) + 1,
            why,
        };
        tracing::warn!(
            channel = channel.as_str(),
            why = alert.why,
            left = alert.left,
            "no judge strong enough; left for the owner"
        );
        self.set_setting(channel.no_judge_key(), serde_json::to_string(&alert)?)
            .await
    }

    /// A judge strong enough answered again: the alert comes down.
    pub async fn autopilot_clear_no_judge(&self, channel: Channel) -> Result<(), StoreError> {
        if self.autopilot_no_judge(channel).await?.is_some() {
            self.set_setting(channel.no_judge_key(), String::new())
                .await?;
        }
        Ok(())
    }

    /// The channel's "no judge" alert, while it is up.
    pub async fn autopilot_no_judge(
        &self,
        channel: Channel,
    ) -> Result<Option<NoJudge>, StoreError> {
        Ok(self
            .setting(channel.no_judge_key())
            .await?
            .and_then(|saved| serde_json::from_str(&saved).ok()))
    }

    /// When the user last put the channel on Auto.
    pub async fn autopilot_auto_since(
        &self,
        channel: Channel,
    ) -> Result<Option<DateTime<Utc>>, StoreError> {
        Ok(self
            .setting(channel.auto_since_key())
            .await?
            .and_then(|at| at.parse().ok()))
    }

    /// When the user last opened X Manager.
    pub async fn autopilot_seen(&self) -> Result<Option<DateTime<Utc>>, StoreError> {
        Ok(self.setting(SEEN_KEY).await?.and_then(|at| at.parse().ok()))
    }

    pub async fn autopilot_mark_seen(&self, at: DateTime<Utc>) -> Result<(), StoreError> {
        self.set_setting(SEEN_KEY, at.to_rfc3339()).await
    }

    /// The limits he stored, if any.
    pub async fn autopilot_limits(&self) -> Result<Option<Limits>, StoreError> {
        Ok(self
            .setting(LIMITS_KEY)
            .await?
            .and_then(|json| serde_json::from_str(&json).ok()))
    }

    pub async fn set_autopilot_limits(&self, limits: &Limits) -> Result<(), StoreError> {
        self.set_setting(LIMITS_KEY, serde_json::to_string(limits)?)
            .await
    }

    /// Drafts waiting for his approval: logged with an `approval` check, not yet sent, scheduled
    /// or dismissed, and young enough to be worth sending.
    pub async fn autopilot_waiting(
        &self,
        channel: Channel,
        now: DateTime<Utc>,
    ) -> Result<usize, StoreError> {
        self.call(move |conn| {
            let count: i64 = match channel {
                Channel::Replies => conn.query_row(
                    "SELECT COUNT(DISTINCT l.parent_id) FROM autopilot_log l
                     WHERE l.channel = 'replies' AND l.status = 'skipped'
                       AND l.checks LIKE ?1 AND l.acted_at >= ?2
                       AND NOT EXISTS (SELECT 1 FROM reply_candidates c
                                       WHERE c.post_id = l.parent_id
                                         AND c.state IN ('dismissed', 'quoted'))
                       AND NOT EXISTS (SELECT 1 FROM autopilot_log o
                                       WHERE o.channel = 'replies' AND o.parent_id = l.parent_id
                                         AND o.status IN ('sending', 'sent', 'posted', 'unverified'))",
                    params![APPROVAL, now - DRAFT_LIFE],
                    |row| row.get(0),
                )?,
                Channel::Posts => conn.query_row(
                    "SELECT COUNT(DISTINCT l.draft_id) FROM autopilot_log l
                     JOIN drafts d ON d.id = l.draft_id
                     WHERE l.channel = 'posts' AND l.status = 'skipped' AND l.checks LIKE ?1
                       AND d.status = 'proposed' AND d.expired_at IS NULL",
                    [APPROVAL],
                    |row| row.get(0),
                )?,
            };
            Ok(usize::try_from(count).unwrap_or(0))
        })
        .await
    }

    /// What the autopilot sent and drafted since `since`, normally the start of his day.
    pub async fn autopilot_day_counts(
        &self,
        channel: Channel,
        since: DateTime<Utc>,
    ) -> Result<DayCounts, StoreError> {
        self.call(move |conn| {
            let count = |sql: &str, extra: Option<&str>| -> rusqlite::Result<usize> {
                let n: i64 = match extra {
                    Some(like) => {
                        conn.query_row(sql, params![channel.as_str(), since, like], |row| row.get(0))?
                    }
                    None => conn.query_row(sql, params![channel.as_str(), since], |row| row.get(0))?,
                };
                Ok(usize::try_from(n).unwrap_or(0))
            };
            Ok(DayCounts {
                sent: count(
                    "SELECT COUNT(*) FROM autopilot_log
                     WHERE channel = ?1 AND acted_at >= ?2 AND actor = 'autopilot'
                       AND status IN ('scheduling', 'scheduled', 'sending', 'sent', 'posted', 'unverified')",
                    None,
                )?,
                drafted: count(
                    "SELECT COUNT(*) FROM autopilot_log
                     WHERE channel = ?1 AND acted_at >= ?2 AND status = 'skipped' AND checks LIKE ?3",
                    Some(APPROVAL),
                )?,
            })
        })
        .await
    }

    /// A dry run reached the press: the row that was about to be pressed becomes a `skipped` row
    /// with a `dry_run` check, and the draft goes back to being a suggestion, as if nothing had
    /// happened. Nothing pauses.
    pub async fn autopilot_dry(&self, log: i64, check: Check) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let (draft, checks): (Option<i64>, String) = tx.query_row(
                "SELECT draft_id, checks FROM autopilot_log WHERE id = ?1",
                [log],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let mut checks: Vec<Check> = serde_json::from_str(&checks)?;
            let detail = check.detail.clone();
            checks.push(check);
            tx.execute(
                "UPDATE autopilot_log SET status = 'skipped', checks = ?2, detail = ?3,
                                          scheduled_for = NULL, finished_at = ?4
                 WHERE id = ?1 AND status IN ('scheduling', 'sending')",
                params![log, serde_json::to_string(&checks)?, detail, Utc::now()],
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

    /// Of the last `window` replies the autopilot sent since `since` that have a reading an hour
    /// in, how many had under five views.
    pub async fn recent_reply_reach(
        &self,
        window: usize,
        since: Option<DateTime<Utc>>,
    ) -> Result<LowReach, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT l.post_id, p.created_at, l.acted_at FROM autopilot_log l
                 JOIN posts p ON p.id = l.post_id
                 WHERE l.channel = 'replies' AND l.status = 'posted' AND l.actor = 'autopilot'
                   AND p.created_at >= ?1
                 ORDER BY l.id DESC",
            )?;
            let sent = statement
                .query_map([Utc::now() - TimeDelta::days(14)], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, DateTime<Utc>>(1)?,
                        row.get::<_, DateTime<Utc>>(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut reach = LowReach::default();
            for (post, created, acted) in sent {
                if reach.read >= window {
                    break;
                }
                if since.is_some_and(|since| acted < since) {
                    continue;
                }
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
