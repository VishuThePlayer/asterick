//! SQLite persistence. One connection behind a mutex, used only from blocking tasks, gives a
//! single writer by construction.

mod analytics;
mod attempts;
mod authors;
mod autopilot;
mod bip;
mod choice;
mod corpus;
mod drafts;
mod engine;
mod feed;
mod grants;
mod images;
pub mod follows;
mod learning;
mod ledger;
mod lessons;
mod made;
mod migrations;
mod news;
mod outcomes;
mod own;
mod projects;
mod providers;
mod reads;
mod reflect;
mod report;
mod retries;
mod routing;
mod safety;
mod searches;
mod sessions;
mod skipped;
mod steps;
mod sync;
mod tasks;
mod trash;
mod versions;
mod voice;
mod xcard;
mod xlab;

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::Connection;

pub use analytics::{Analytics, Reach};
pub use attempts::{
    Attempt, AttemptState, Claim, Owner, PostRef, PublishInfo, ReplyAttempt, ReplyStage, Schedule,
};
pub use authors::{
    ACTIVE_SLOTS, Author, AuthorRead, AuthorStatus, AuthorsPanel, CandidateState, FreshBySource,
    FreshPost, Held, MIN_FOLLOWERS, Picture, Pruned, ReplyOption, ReplyResults, SuggestedAuthor,
};
pub use autopilot::{
    ChannelState, DraftAuto, LogRow, LowReach, NewEntryOwned, PostCandidate, Settled,
};
pub use bip::{BipDraft, BipStory, ProjectPosts, StoryVerdict};
pub use choice::{ChatCap, ChatChoice, ChatSetup};
pub use corpus::{Collected, MovedLine, SampleLine, SourceView, VoicePanel};
pub use drafts::{DRAFT_SHELF_LIFE, Draft, DraftId, DraftStatus, Stage};
pub use engine::EngineDraft;
pub use feed::{FeedItem, FeedKind};
pub use grants::{Grant, GrantKind, NewGrant};
pub use images::{ChatImage, ImageSource, MAX_STORED_PROMPT, stored_prompt, typical};
pub use learning::{Learned, MAX_RULE_CHARS, Rule};
pub use lessons::Tidied;
pub use made::{MADE_URL_PREFIX, Made, MediaFile, NewMade, Outlier, TopOwnPost};
pub use news::StorySummary;
#[cfg(test)]
pub(crate) use outcomes::seed_replies;
pub use outcomes::{Exemplar, Exemplars, GroupMedian, PostOutcome, Refreshed};
pub use own::OwnHandle;
pub use projects::{
    Commit, EPISODE_URL_PREFIX, GithubRepo, MAX_NOTE_CHARS, NeverTerm, NewProject, Project,
    ProjectPatch,
};
pub use providers::{KeyTotals, ModelTotals, NewCall, Outcome, StepLedger, TaskTotals, Window};
pub use reads::{ReadLog, ReadMeter, ReadOutcome, ReadPurpose};
pub use reflect::DraftContext;
pub use report::{DraftOutcome, KindReport, Report};
pub use retries::{ScheduledOnX, StoryRetry, XStage};
pub use routing::{RouteRevision, RoutingSnapshot, Saved, SavedRouting, Score};
pub use safety::{DayCounts, NoJudge};
pub use searches::{Search, SearchRead};
pub use sessions::{
    AnswerPictures, PictureGap, ReplyMeta, ReplyNote, SessionId, SessionSummary, TimedMessage,
};
pub use skipped::SkippedAuthor;
pub use steps::{StepCall, StoredLine, StoredStep};
pub use sync::{SyncFinish, SyncHistory, SyncOutcome, SyncRun, SyncTrigger};
pub use trash::{AuditRow, ChatCaller, Gone, SessionNotice, TrashInfo, Trashed};
pub use tasks::{
    NewTask, Pool, RestartPolicy, STOPPED, Task, TaskEvent, TaskFilter, TaskState, Write,
};
pub use versions::{Carried, NewVersion, PictureCall, StoryPlan, StoryVersion, VersionVerdict};
pub use voice::Voice;
pub use xcard::{Counts, XAuthor, XMedia, XPost, XQuoted};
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
    /// A chat in the trash, or purged from it: the page shows Restore, or that it is gone.
    #[error("chat {} was {}", .0.session, if .0.code == "purged" { "deleted for good" } else { "moved to the trash" })]
    Gone(Box<Gone>),
    #[error("rule {0} does not exist")]
    UnknownRule(i64),
    #[error("{0}")]
    Invalid(String),
    #[error("draft {0} does not exist")]
    UnknownDraft(DraftId),
    /// Something the user named by id is not there; the text says what.
    #[error("{0}")]
    Missing(String),
    #[error("draft {id} is {status}")]
    DraftState { id: DraftId, status: DraftStatus },
    #[error("draft {0} is being looked for on X; wait for the result or mark it posted")]
    Posting(DraftId),
    #[error("unknown draft status {0:?} in the database")]
    BadStatus(String),
}

#[derive(Clone)]
pub struct Store {
    conn: Arc<Mutex<Connection>>,
    /// Announces new X Manager feed items to whoever is listening (the UI's event stream).
    feed: tokio::sync::broadcast::Sender<FeedKind>,
    /// Announces a change to a draft's decision or to its post, so open screens reload.
    drafts: tokio::sync::broadcast::Sender<()>,
    /// Announces every change to a task, so the UI can show what is being worked on.
    tasks: tokio::sync::broadcast::Sender<TaskEvent>,
    /// Announces a chat moved to the trash, restored or purged, so an open page follows at once.
    sessions: tokio::sync::broadcast::Sender<SessionNotice>,
    /// How long a chat stays in the trash before it is purged.
    trash_days: Arc<std::sync::atomic::AtomicU32>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    /// Opens the database like [`Store::open`], but first copies it into `backups` when
    /// migrations are pending (`VACUUM INTO`, then an integrity check of the copy). If the copy
    /// cannot be made or fails its check, nothing is migrated and this returns the error.
    pub fn open_with_backup(path: &Path, backups: &Path) -> Result<Self, StoreError> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        if let Some(copy) = migrations::backup_if_pending(&conn, backups)? {
            tracing::info!(backup = %copy.display(), "backed up the database before migrating");
        }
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
            drafts: tokio::sync::broadcast::channel(FEED_BUFFER).0,
            tasks: tokio::sync::broadcast::channel(FEED_BUFFER).0,
            sessions: tokio::sync::broadcast::channel(FEED_BUFFER).0,
            trash_days: Arc::new(std::sync::atomic::AtomicU32::new(trash::TRASH_DAYS)),
        })
    }

    /// Notified whenever a draft or its post attempt changes.
    #[must_use]
    pub fn subscribe_drafts(&self) -> tokio::sync::broadcast::Receiver<()> {
        self.drafts.subscribe()
    }

    fn notify_drafts(&self) {
        // No listener is fine: the UI reloads drafts when it next opens.
        let _ = self.drafts.send(());
    }

    pub(crate) async fn call<T, F>(&self, work: F) -> Result<T, StoreError>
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
