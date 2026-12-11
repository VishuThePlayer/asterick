//! SQLite persistence. One connection behind a mutex, used only from blocking tasks, gives a
//! single writer by construction.

mod drafts;
mod engine;
mod feed;
mod learning;
mod migrations;
mod news;
mod sessions;
mod stats;
mod sync;
mod xlab;

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::Connection;

pub use drafts::{Draft, DraftId, DraftStatus};
pub use engine::EngineDraft;
pub use feed::{FeedItem, FeedKind};
pub use learning::{DraftEvent, MAX_RULE_CHARS, ReviewApplied, Rule, RuleChange};
pub use news::StorySummary;
pub use sessions::{SessionId, SessionSummary, TimedMessage};
pub use sync::{SyncFinish, SyncHistory, SyncOutcome, SyncRun, SyncTrigger};
pub use xlab::PostSummary;

/// Feed notifications a slow listener can fall behind by before it misses some.
const FEED_BUFFER: usize = 64;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("database error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("stored message is not valid JSON: {0}")]
    Corrupt(#[from] serde_json::Error),
    #[error("database task failed: {0}")]
    Join(#[from] tokio::task::JoinError),
    #[error("session {0} does not exist")]
    UnknownSession(SessionId),
    #[error("session {0} is the X Manager and cannot be deleted")]
    Protected(SessionId),
    #[error("rule {0} does not exist")]
    UnknownRule(i64),
    #[error("{0}")]
    Invalid(String),
    #[error("draft {0} does not exist")]
    UnknownDraft(DraftId),
    #[error("draft {id} is {status}")]
    DraftState { id: DraftId, status: DraftStatus },
    #[error("unknown draft status {0:?} in the database")]
    BadStatus(String),
}

#[derive(Clone)]
pub struct Store {
    conn: Arc<Mutex<Connection>>,
    /// Announces new X Manager feed items to whoever is listening (the UI's event stream).
    feed: tokio::sync::broadcast::Sender<FeedKind>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Self, StoreError> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> Result<Self, StoreError> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        migrations::apply(&mut conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            feed: tokio::sync::broadcast::channel(FEED_BUFFER).0,
        })
    }

    async fn call<T, F>(&self, work: F) -> Result<T, StoreError>
    where
        F: FnOnce(&mut Connection) -> Result<T, StoreError> + Send + 'static,
        T: Send + 'static,
    {
        let conn = Arc::clone(&self.conn);
        tokio::task::spawn_blocking(move || {
            // A panic while holding the lock cannot leave SQLite half-written: every write is a
            // statement or a transaction, so the connection is still usable.
            let mut conn = conn.lock().unwrap_or_else(PoisonError::into_inner);
            work(&mut conn)
        })
        .await?
    }
}
