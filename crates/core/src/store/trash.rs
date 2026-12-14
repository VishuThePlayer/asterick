//! The chat trash. A deleted chat is hidden, not removed: its messages, pictures and grants stay
//! until it is purged, and its row stays for good as a tombstone, so no id is handed out twice.
//! Every create, trash, restore and purge writes a `chat_audit` row in the same transaction.

use std::sync::atomic::Ordering;

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::{SessionId, Store, StoreError};
use crate::model::Message;

/// How long a chat stays in the trash when `[chat] trash_days` is not set.
pub(super) const TRASH_DAYS: u32 = 30;

/// How long a create with the same Idempotency-Key returns the chat it made.
const KEY_WINDOW: TimeDelta = TimeDelta::hours(1);

/// Who asked for a change to a chat, for the audit trail. Never used for permissions.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChatCaller {
    /// `local`, `show`, `phone`, or `internal` (the server itself).
    pub caller: String,
    /// A show or phone session's short id, or the `X-Asterick-Caller` a script sent.
    pub caller_id: Option<String>,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
    /// A create's `Idempotency-Key`.
    pub request_key: Option<String>,
}

impl ChatCaller {
    /// The server itself: the purge loop, a test.
    #[must_use]
    pub fn internal() -> Self {
        Self {
            caller: "internal".to_owned(),
            ..Self::default()
        }
    }
}

/// Why a chat cannot be opened: in the trash (`deleted`), or purged from it (`purged`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Gone {
    pub session: SessionId,
    pub code: &'static str,
    pub title: Option<String>,
    pub deleted_at: DateTime<Utc>,
    /// When it will be purged; none once it has been.
    pub purge_at: Option<DateTime<Utc>>,
}

/// A chat just moved to the trash.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct TrashInfo {
    pub deleted_at: DateTime<Utc>,
    pub purge_at: DateTime<Utc>,
}

/// A chat in the trash, for the Trash page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Trashed {
    pub id: SessionId,
    pub title: Option<String>,
    pub created_at: DateTime<Utc>,
    pub deleted_at: DateTime<Utc>,
    /// `local`, `show` or `phone`.
    pub deleted_by: String,
    pub purge_at: DateTime<Utc>,
}

/// One line of the audit trail.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AuditRow {
    pub at: DateTime<Utc>,
    pub session: SessionId,
    pub action: String,
    pub caller: String,
    pub caller_id: Option<String>,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
    pub title: Option<String>,
    pub messages: i64,
    pub images: i64,
    pub running: bool,
}

/// A chat trashed, restored or purged, for `/api/events`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct SessionNotice {
    pub session: SessionId,
    /// `trashed`, `restored` or `purged`.
    pub change: &'static str,
}

struct Row {
    kind: String,
    deleted_at: Option<DateTime<Utc>>,
    purged_at: Option<DateTime<Utc>>,
}

fn row_of(conn: &Connection, session: SessionId) -> Result<Row, StoreError> {
    conn.query_row(
        "SELECT kind, deleted_at, purged_at FROM sessions WHERE id = ?1",
        [session.raw()],
        |row| {
            Ok(Row {
                kind: row.get(0)?,
                deleted_at: row.get(1)?,
                purged_at: row.get(2)?,
            })
        },
    )
    .optional()?
    .ok_or(StoreError::UnknownSession(session))
}

/// The chat's title: its first message, when that is his.
pub(super) fn title_of(conn: &Connection, session: SessionId) -> Result<Option<String>, StoreError> {
    let first: Option<String> = conn
        .query_row(
            "SELECT body FROM messages WHERE session_id = ?1 ORDER BY seq LIMIT 1",
            [session.raw()],
            |row| row.get(0),
        )
        .optional()?;
    title_from(first)
}

pub(super) fn title_from(first: Option<String>) -> Result<Option<String>, StoreError> {
    Ok(
        match first.map(|body| serde_json::from_str(&body)).transpose()? {
            Some(Message::User { content }) => Some(content),
            _ => None,
        },
    )
}

fn gone(
    conn: &Connection,
    session: SessionId,
    row: &Row,
    days: u32,
) -> Result<StoreError, StoreError> {
    let deleted_at = row.deleted_at.unwrap_or_else(Utc::now);
    Ok(StoreError::Gone(Box::new(Gone {
        session,
        code: if row.purged_at.is_some() {
            "purged"
        } else {
            "deleted"
        },
        title: title_of(conn, session)?,
        deleted_at,
        purge_at: row
            .purged_at
            .is_none()
            .then(|| deleted_at + TimeDelta::days(i64::from(days))),
    })))
}

/// The chat's kind when it is open: unknown, or gone to the trash, otherwise.
pub(super) fn live_kind(conn: &Connection, session: SessionId, days: u32) -> Result<String, StoreError> {
    let row = row_of(conn, session)?;
    if row.deleted_at.is_some() || row.purged_at.is_some() {
        return Err(gone(conn, session, &row, days)?);
    }
    Ok(row.kind)
}

/// A purged chat takes nothing more; a trashed one does (a run that slipped in before the trash).
pub(super) fn ensure_writable(conn: &Connection, session: SessionId, days: u32) -> Result<(), StoreError> {
    let row = row_of(conn, session)?;
    if row.purged_at.is_some() {
        return Err(gone(conn, session, &row, days)?);
    }
    Ok(())
}

pub(super) fn audit(
    conn: &Connection,
    session: SessionId,
    action: &str,
    caller: &ChatCaller,
    running: bool,
) -> Result<(), StoreError> {
    let title = title_of(conn, session)?;
    let count = |table: &str| -> Result<i64, StoreError> {
        Ok(conn.query_row(
            &format!("SELECT COUNT(*) FROM {table} WHERE session_id = ?1"),
            [session.raw()],
            |row| row.get(0),
        )?)
    };
    let (messages, images) = (count("messages")?, count("chat_images")?);
    conn.execute(
        "INSERT INTO chat_audit (at, session_id, action, caller, caller_id, ip, user_agent,
                                 request_key, title, messages, images, running)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            Utc::now(),
            session.raw(),
            action,
            caller.caller,
            caller.caller_id,
            caller.ip,
            caller.user_agent,
            caller.request_key,
            title,
            messages,
            images,
            running,
        ],
    )?;
    tracing::info!(
        %session,
        action,
        caller = caller.caller,
        caller_id = caller.caller_id.as_deref().unwrap_or_default(),
        ip = caller.ip.as_deref().unwrap_or_default(),
        user_agent = caller.user_agent.as_deref().unwrap_or_default(),
        messages,
        images,
        running,
        "chat audit"
    );
    Ok(())
}

impl Store {
    /// How long a chat stays in the trash (`[chat] trash_days`).
    pub fn set_trash_days(&self, days: u32) {
        self.trash_days.store(days.max(1), Ordering::Relaxed);
    }

    #[must_use]
    pub fn trash_days(&self) -> u32 {
        self.trash_days.load(Ordering::Relaxed)
    }

    /// Notified when a chat is trashed, restored or purged.
    #[must_use]
    pub fn subscribe_sessions(&self) -> tokio::sync::broadcast::Receiver<SessionNotice> {
        self.sessions.subscribe()
    }

    fn notify_session(&self, session: SessionId, change: &'static str) {
        // No listener is fine: an open page finds out on its next read.
        let _ = self.sessions.send(SessionNotice { session, change });
    }

    /// A new chat. A create that repeats an `Idempotency-Key` within the hour returns the chat
    /// the first one made, so a retried "new chat" does not leave a second, empty one.
    pub async fn create_session_by(&self, caller: ChatCaller) -> Result<SessionId, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            if let Some(key) = &caller.request_key {
                let made: Option<i64> = tx
                    .query_row(
                        "SELECT session_id FROM chat_audit
                         WHERE request_key = ?1 AND action = 'create' AND at >= ?2
                         ORDER BY id DESC LIMIT 1",
                        params![key, Utc::now() - KEY_WINDOW],
                        |row| row.get(0),
                    )
                    .optional()?;
                if let Some(id) = made {
                    return Ok(SessionId::from_raw(id));
                }
            }
            tx.execute(
                "INSERT INTO sessions (created_at) VALUES (?1)",
                [Utc::now()],
            )?;
            let session = SessionId::from_raw(tx.last_insert_rowid());
            audit(&tx, session, "create", &caller, false)?;
            tx.commit()?;
            Ok(session)
        })
        .await
    }

    /// Moves a chat to the trash: hidden from the list and from every route, kept whole. A chat
    /// already there keeps its first time. The X Manager cannot be trashed.
    pub async fn trash_session(
        &self,
        session: SessionId,
        caller: ChatCaller,
    ) -> Result<TrashInfo, StoreError> {
        let days = self.trash_days();
        let info = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let row = row_of(&tx, session)?;
                if row.kind == "x_manager" {
                    return Err(StoreError::Protected(session));
                }
                if row.purged_at.is_some() {
                    return Err(gone(&tx, session, &row, days)?);
                }
                let span = TimeDelta::days(i64::from(days));
                if let Some(deleted_at) = row.deleted_at {
                    return Ok((
                        TrashInfo {
                            deleted_at,
                            purge_at: deleted_at + span,
                        },
                        false,
                    ));
                }
                let now = Utc::now();
                tx.execute(
                    "UPDATE sessions SET deleted_at = ?2, deleted_by = ?3 WHERE id = ?1",
                    params![session.raw(), now, caller.caller],
                )?;
                audit(&tx, session, "trash", &caller, false)?;
                tx.commit()?;
                Ok((
                    TrashInfo {
                        deleted_at: now,
                        purge_at: now + span,
                    },
                    true,
                ))
            })
            .await?;
        if info.1 {
            self.notify_session(session, "trashed");
        }
        Ok(info.0)
    }

    /// Brings a chat back from the trash, with everything it had. A purged chat cannot be.
    pub async fn restore_session(
        &self,
        session: SessionId,
        caller: ChatCaller,
    ) -> Result<(), StoreError> {
        let days = self.trash_days();
        let restored = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let row = row_of(&tx, session)?;
                if row.purged_at.is_some() {
                    return Err(gone(&tx, session, &row, days)?);
                }
                if row.deleted_at.is_none() {
                    return Ok(false);
                }
                tx.execute(
                    "UPDATE sessions SET deleted_at = NULL, deleted_by = NULL WHERE id = ?1",
                    [session.raw()],
                )?;
                audit(&tx, session, "restore", &caller, false)?;
                tx.commit()?;
                Ok(true)
            })
            .await?;
        if restored {
            self.notify_session(session, "restored");
        }
        Ok(())
    }

    /// Removes what a trashed chat holds (messages, pictures' rows, grants) and keeps its
    /// row as a tombstone. Only a chat in the trash can be purged. True when this purged it.
    /// `auto` marks the 30-day purge in the audit trail. The picture files are the caller's.
    pub async fn purge_session(
        &self,
        session: SessionId,
        caller: ChatCaller,
        auto: bool,
    ) -> Result<bool, StoreError> {
        let purged = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let row = row_of(&tx, session)?;
                if row.purged_at.is_some() {
                    return Ok(false);
                }
                if row.deleted_at.is_none() {
                    return Err(StoreError::Invalid(format!(
                        "chat {session} is not in the trash; move it there first"
                    )));
                }
                audit(&tx, session, if auto { "purge_auto" } else { "purge" }, &caller, false)?;
                for table in ["messages", "chat_images", "chat_grants"] {
                    tx.execute(
                        &format!("DELETE FROM {table} WHERE session_id = ?1"),
                        [session.raw()],
                    )?;
                }
                tx.execute(
                    "UPDATE sessions SET purged_at = ?2 WHERE id = ?1",
                    params![session.raw(), Utc::now()],
                )?;
                tx.commit()?;
                Ok(true)
            })
            .await?;
        if purged {
            self.notify_session(session, "purged");
        }
        Ok(purged)
    }

    /// The chats in the trash, the most recently trashed first.
    pub async fn trashed_sessions(&self) -> Result<Vec<Trashed>, StoreError> {
        let days = TimeDelta::days(i64::from(self.trash_days()));
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT s.id, s.created_at, s.deleted_at, COALESCE(s.deleted_by, 'local'),
                        (SELECT body FROM messages WHERE session_id = s.id ORDER BY seq LIMIT 1)
                 FROM sessions s
                 WHERE s.deleted_at IS NOT NULL AND s.purged_at IS NULL
                 ORDER BY s.deleted_at DESC, s.id DESC",
            )?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        SessionId::from_raw(row.get(0)?),
                        row.get::<_, DateTime<Utc>>(1)?,
                        row.get::<_, DateTime<Utc>>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows.into_iter()
                .map(|(id, created_at, deleted_at, deleted_by, first)| {
                    Ok(Trashed {
                        id,
                        title: title_from(first)?,
                        created_at,
                        deleted_at,
                        deleted_by,
                        purge_at: deleted_at + days,
                    })
                })
                .collect()
        })
        .await
    }

    /// The trashed chats whose time in the trash is over at `now`.
    pub async fn expired_trash(&self, now: DateTime<Utc>) -> Result<Vec<SessionId>, StoreError> {
        Ok(self
            .trashed_sessions()
            .await?
            .into_iter()
            .filter(|chat| chat.purge_at <= now)
            .map(|chat| chat.id)
            .collect())
    }

    /// An audit line that is not a change to the chat's row: `folder_removed`.
    pub async fn record_chat_audit(
        &self,
        session: SessionId,
        action: &'static str,
        caller: ChatCaller,
    ) -> Result<(), StoreError> {
        self.call(move |conn| audit(conn, session, action, &caller, false))
            .await
    }

    /// The chat's audit trail, oldest first.
    pub async fn chat_audit(&self, session: SessionId) -> Result<Vec<AuditRow>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT at, action, caller, caller_id, ip, user_agent, title, messages, images, running
                 FROM chat_audit WHERE session_id = ?1 ORDER BY id",
            )?;
            let rows = statement
                .query_map([session.raw()], |row| {
                    Ok(AuditRow {
                        at: row.get(0)?,
                        session,
                        action: row.get(1)?,
                        caller: row.get(2)?,
                        caller_id: row.get(3)?,
                        ip: row.get(4)?,
                        user_agent: row.get(5)?,
                        title: row.get(6)?,
                        messages: row.get(7)?,
                        images: row.get(8)?,
                        running: row.get(9)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await
    }

    /// A checked copy of the database in `dir`, named `<label>-<time>.sqlite` (`VACUUM INTO`).
    pub async fn backup_into(
        &self,
        dir: std::path::PathBuf,
        label: &'static str,
    ) -> Result<std::path::PathBuf, StoreError> {
        self.call(move |conn| {
            std::fs::create_dir_all(&dir)
                .map_err(|error| StoreError::Invalid(format!("{}: {error}", dir.display())))?;
            let target = dir.join(format!(
                "{label}-{}.sqlite",
                Utc::now().format("%Y%m%d-%H%M%S")
            ));
            let text = target
                .to_str()
                .ok_or_else(|| StoreError::Invalid("the backup path is not text".to_owned()))?;
            conn.execute("VACUUM INTO ?1", [text])?;
            Ok(target)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{ChatImage, ImageSource, NewGrant};

    fn picture(id: &str) -> ChatImage {
        ChatImage {
            id: id.to_owned(),
            call_id: "chip-1".to_owned(),
            path: format!("{id}.png"),
            mime: "image/png".to_owned(),
            width: 4,
            height: 4,
            bytes: 10,
            prompt: "a fox".to_owned(),
            aspect: "1:1".to_owned(),
            model: "comma:gemini-web".to_owned(),
            parent_id: None,
            source: ImageSource::Chip,
            took_ms: 1,
            created_at: Utc::now(),
        }
    }

    fn show() -> ChatCaller {
        ChatCaller {
            caller: "show".to_owned(),
            caller_id: Some("fbda164b".to_owned()),
            ip: Some("203.0.113.7".to_owned()),
            user_agent: Some("Mozilla/5.0".to_owned()),
            request_key: None,
        }
    }

    async fn chat_with_everything(store: &Store) -> SessionId {
        let session = store.create_session().await.unwrap();
        store
            .append(session, Message::User { content: "draw a fox".into() })
            .await
            .unwrap();
        store.add_chat_image(session, picture("img_fox")).await.unwrap();
        store
            .add_grants(
                session,
                vec![NewGrant {
                    kind: crate::store::GrantKind::Read,
                    prefix: "C:/w".into(),
                    expires_at: None,
                }],
                Utc::now(),
            )
            .await
            .unwrap();
        session
    }

    #[tokio::test]
    async fn trash_hides_a_chat_and_keeps_it_and_restore_brings_it_back_whole() {
        let store = Store::open_in_memory().unwrap();
        let session = chat_with_everything(&store).await;
        let mut notices = store.subscribe_sessions();
        let info = store.trash_session(session, show()).await.unwrap();
        assert_eq!(info.purge_at - info.deleted_at, TimeDelta::days(30));
        assert_eq!(notices.recv().await.unwrap().change, "trashed");

        assert!(store.recent_sessions(10).await.unwrap().iter().all(|chat| chat.id != session));
        let Err(StoreError::Gone(gone)) = store.session_kind(session).await else {
            panic!("a trashed chat opened");
        };
        assert_eq!((gone.code, gone.title.as_deref()), ("deleted", Some("draw a fox")));
        assert_eq!(gone.purge_at, Some(info.purge_at));
        // Kept whole while in the trash.
        assert_eq!(store.session_messages(session).await.unwrap().len(), 1);
        assert_eq!(store.chat_images(session).await.unwrap().len(), 1);
        let trash = store.trashed_sessions().await.unwrap();
        assert_eq!((trash[0].id, trash[0].deleted_by.as_str()), (session, "show"));
        // A second trash keeps the first time.
        assert_eq!(store.trash_session(session, show()).await.unwrap(), info);

        store.restore_session(session, ChatCaller::internal()).await.unwrap();
        assert_eq!(store.session_kind(session).await.unwrap(), "chat");
        assert_eq!(store.session_messages(session).await.unwrap().len(), 1);
        assert_eq!(store.chat_images(session).await.unwrap()[0].id, "img_fox");
        assert_eq!(store.live_grants(session, Utc::now()).await.unwrap().len(), 1);
        assert_eq!(store.trashed_sessions().await.unwrap(), Vec::new());

        let trail: Vec<(String, String)> = store
            .chat_audit(session)
            .await
            .unwrap()
            .into_iter()
            .map(|row| (row.action, row.caller))
            .collect();
        let expected = [("create", "internal"), ("trash", "show"), ("restore", "internal")];
        assert_eq!(trail, expected.map(|(a, c)| (a.to_owned(), c.to_owned())));
        let trashed = &store.chat_audit(session).await.unwrap()[1];
        assert_eq!(
            (trashed.caller_id.as_deref(), trashed.ip.as_deref(), trashed.title.as_deref()),
            (Some("fbda164b"), Some("203.0.113.7"), Some("draw a fox"))
        );
        assert_eq!((trashed.messages, trashed.images), (1, 1));
    }

    #[tokio::test]
    async fn purge_empties_a_trashed_chat_keeps_its_tombstone_and_never_reuses_its_id() {
        let store = Store::open_in_memory().unwrap();
        let session = chat_with_everything(&store).await;
        // Only a chat in the trash can be purged.
        assert!(matches!(
            store.purge_session(session, ChatCaller::internal(), false).await,
            Err(StoreError::Invalid(_))
        ));
        store.trash_session(session, ChatCaller::internal()).await.unwrap();
        assert!(store.purge_session(session, ChatCaller::internal(), false).await.unwrap());
        assert!(!store.purge_session(session, ChatCaller::internal(), false).await.unwrap());

        assert_eq!(store.chat_images(session).await.unwrap(), Vec::new());
        assert_eq!(store.live_grants(session, Utc::now()).await.unwrap().len(), 0);
        let Err(StoreError::Gone(gone)) = store.session_messages(session).await else {
            panic!("a purged chat was read");
        };
        assert_eq!((gone.code, gone.purge_at), ("purged", None));
        assert!(matches!(
            store.restore_session(session, ChatCaller::internal()).await,
            Err(StoreError::Gone(_))
        ));
        assert_eq!(store.trashed_sessions().await.unwrap(), Vec::new());
        // The newest chat was purged; the next one still gets a new id.
        let next = store.create_session().await.unwrap();
        assert!(next.raw() > session.raw(), "{next} after {session}");
        let actions: Vec<String> = store.chat_audit(session).await.unwrap().into_iter().map(|row| row.action).collect();
        assert_eq!(actions, ["create", "trash", "purge"]);
        // The rule is the database's.
        let raw = store
            .call(move |conn| Ok(conn.execute("DELETE FROM sessions WHERE id = ?1", [session.raw()])))
            .await
            .unwrap();
        assert!(raw.is_err());
    }

    #[tokio::test]
    async fn the_x_manager_cannot_be_trashed_and_old_trash_expires() {
        let store = Store::open_in_memory().unwrap();
        let manager = store.x_manager_session().await.unwrap();
        assert!(matches!(
            store.trash_session(manager, ChatCaller::internal()).await,
            Err(StoreError::Protected(_))
        ));
        let session = store.create_session().await.unwrap();
        store.trash_session(session, ChatCaller::internal()).await.unwrap();
        assert_eq!(store.expired_trash(Utc::now()).await.unwrap(), Vec::new());
        assert_eq!(store.expired_trash(Utc::now() + TimeDelta::days(31)).await.unwrap(), vec![session]);
        store.set_trash_days(1);
        assert_eq!(store.expired_trash(Utc::now() + TimeDelta::days(2)).await.unwrap(), vec![session]);
    }

    #[tokio::test]
    async fn a_create_with_the_same_key_returns_the_same_chat() {
        let store = Store::open_in_memory().unwrap();
        let keyed = ChatCaller {
            caller: "local".to_owned(),
            request_key: Some("k-1".to_owned()),
            ..ChatCaller::default()
        };
        let first = store.create_session_by(keyed.clone()).await.unwrap();
        assert_eq!(store.create_session_by(keyed).await.unwrap(), first);
        assert_ne!(store.create_session_by(ChatCaller::internal()).await.unwrap(), first);
        // Ids start at 100, above every id the old table ever handed out.
        assert!(first.raw() >= 100, "{first}");
    }
}
