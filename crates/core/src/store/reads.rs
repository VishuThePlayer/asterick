//! The ledger of every X read Asterick makes: the budget, the UI meter and the audit trail.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::{Store, StoreError};

/// How far back reads count against the budget.
const WINDOW: TimeDelta = TimeDelta::hours(24);
/// The ledger keeps this long, so a wall can be traced back.
const KEPT: TimeDelta = TimeDelta::days(90);
const RESUMED_KEY: &str = "reply_resumed_at";

/// Why a read was made.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadPurpose {
    /// The user's own profile, for their metrics.
    Own,
    /// Looking for a post the user sent to X's composer.
    Verify,
    /// The replies under a post, for Suggest replies.
    ReplyThread,
    /// An X account used as a news source.
    News,
    /// A watched account, read for fresh posts to reply to.
    ReplyTier,
    /// The agent's `x_read_timeline` tool.
    Chat,
    /// His home timeline, read for the format library.
    Home,
}

impl ReadPurpose {
    fn as_str(self) -> &'static str {
        match self {
            Self::Own => "own",
            Self::Verify => "verify",
            Self::ReplyThread => "reply_thread",
            Self::News => "news",
            Self::ReplyTier => "reply_tier",
            Self::Chat => "chat",
            Self::Home => "home",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadOutcome {
    Ok,
    /// X showed a login wall or a rate-limit notice.
    Wall,
    NoFastPath,
    /// The extension had too many reads waiting and did not start this one.
    Busy,
    BridgeDown,
    /// Refused here, before asking the extension, because the budget was spent.
    OverBudget,
    Error,
}

impl ReadOutcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Wall => "wall",
            Self::NoFastPath => "no_fast_path",
            Self::Busy => "busy",
            Self::BridgeDown => "bridge_down",
            Self::OverBudget => "over_budget",
            Self::Error => "error",
        }
    }
}

#[derive(Debug)]
pub struct ReadLog {
    pub purpose: ReadPurpose,
    pub by_user: bool,
    pub url: String,
    pub via: Option<String>,
    pub posts: usize,
    pub outcome: ReadOutcome,
}

/// What the last 24 hours of reads add up to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct ReadMeter {
    pub total: u32,
    /// Reads nobody pressed a button for.
    pub scheduled: u32,
    /// Reads that needed a browser tab.
    pub in_tab: u32,
    pub walls: u32,
}

impl Store {
    pub async fn log_x_read(&self, entry: ReadLog) -> Result<(), StoreError> {
        self.call(move |conn| {
            let now = Utc::now();
            conn.execute(
                "INSERT INTO x_reads (at, purpose, by_user, url, via, posts, outcome)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    now,
                    entry.purpose.as_str(),
                    entry.by_user,
                    entry.url,
                    entry.via,
                    entry.posts,
                    entry.outcome.as_str()
                ],
            )?;
            conn.execute("DELETE FROM x_reads WHERE at < ?1", [now - KEPT])?;
            Ok(())
        })
        .await
    }

    /// The reads in the last 24 hours that asked X. Refused, busy and bridge-down reads did not.
    pub async fn x_read_meter(&self) -> Result<ReadMeter, StoreError> {
        self.call(move |conn| {
            let since: DateTime<Utc> = Utc::now() - WINDOW;
            let meter = conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(by_user = 0), 0), COALESCE(SUM(via = 'page'), 0),
                        COALESCE(SUM(outcome = 'wall'), 0)
                 FROM x_reads
                 WHERE at >= ?1 AND outcome IN ('ok', 'wall', 'no_fast_path', 'error')",
                [since],
                |row| {
                    Ok(ReadMeter {
                        total: row.get(0)?,
                        scheduled: row.get(1)?,
                        in_tab: row.get(2)?,
                        walls: row.get(3)?,
                    })
                },
            )?;
            Ok(meter)
        })
        .await
    }

    /// When the reply loop was last walled, within the last 24 hours and since the user last
    /// pressed Resume. Oldest first.
    pub async fn reply_walls(&self) -> Result<Vec<DateTime<Utc>>, StoreError> {
        self.call(move |conn| {
            let resumed: Option<DateTime<Utc>> = conn
                .query_row(
                    "SELECT value FROM settings WHERE key = ?1",
                    [RESUMED_KEY],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .and_then(|at| at.parse().ok());
            let day_ago = Utc::now() - WINDOW;
            let since = resumed.map_or(day_ago, |at| at.max(day_ago));
            let mut statement = conn.prepare_cached(
                "SELECT at FROM x_reads
                 WHERE purpose = 'reply_tier' AND outcome = 'wall' AND at >= ?1 ORDER BY at",
            )?;
            let walls = statement.query_map([since], |row| row.get(0))?;
            Ok(walls.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Forgets the walls so far: the reply loop reads again.
    pub async fn resume_reply_reads(&self) -> Result<(), StoreError> {
        self.set_setting(RESUMED_KEY, Utc::now().to_rfc3339()).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(by_user: bool, via: Option<&str>, outcome: ReadOutcome) -> ReadLog {
        ReadLog {
            purpose: ReadPurpose::News,
            by_user,
            url: "https://x.com/a".into(),
            via: via.map(str::to_owned),
            posts: 3,
            outcome,
        }
    }

    #[tokio::test]
    async fn the_meter_counts_reads_that_reached_x() {
        let store = Store::open_in_memory().unwrap();
        for read in [
            entry(false, Some("html"), ReadOutcome::Ok),
            entry(false, Some("page"), ReadOutcome::Ok),
            entry(true, Some("html"), ReadOutcome::Ok),
            entry(false, None, ReadOutcome::Wall),
            entry(false, None, ReadOutcome::OverBudget),
            entry(false, None, ReadOutcome::BridgeDown),
            entry(true, None, ReadOutcome::Busy),
        ] {
            store.log_x_read(read).await.unwrap();
        }
        assert_eq!(
            store.x_read_meter().await.unwrap(),
            ReadMeter {
                total: 4,
                scheduled: 3,
                in_tab: 1,
                walls: 1
            }
        );
    }
}
