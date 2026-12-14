use std::fmt;

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{Store, StoreError};
use crate::model::Message;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SessionId(i64);

impl SessionId {
    pub(super) fn raw(self) -> i64 {
        self.0
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl Store {
    pub async fn create_session(&self) -> Result<SessionId, StoreError> {
        self.call(|conn| {
            conn.execute(
                "INSERT INTO sessions (created_at) VALUES (?1)",
                [Utc::now()],
            )?;
            Ok(SessionId(conn.last_insert_rowid()))
        })
        .await
    }

    pub async fn append(&self, session: SessionId, message: Message) -> Result<(), StoreError> {
        self.append_reply(session, message, None).await
    }

    /// Appends `message` with how the reply it ends went (the model that answered, how long it
    /// took), kept beside it in the body so the footer survives a reload. The model never sees it.
    pub async fn append_reply(
        &self,
        session: SessionId,
        message: Message,
        reply: Option<ReplyMeta>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let body = body_of(&message, reply.as_ref())?;
            let tx = conn.transaction()?;
            ensure_exists(&tx, session)?;
            tx.execute(
                "INSERT INTO messages (session_id, seq, body, created_at)
                 SELECT ?1, COALESCE(MAX(seq), 0) + 1, ?2, ?3 FROM messages WHERE session_id = ?1",
                params![session.0, body, Utc::now()],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Puts `message` in place of the session's newest message: a reply that was continued.
    pub async fn replace_last(
        &self,
        session: SessionId,
        message: Message,
        reply: Option<ReplyMeta>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let body = body_of(&message, reply.as_ref())?;
            ensure_exists(conn, session)?;
            conn.execute(
                "UPDATE messages SET body = ?2
                 WHERE session_id = ?1
                   AND seq = (SELECT MAX(seq) FROM messages WHERE session_id = ?1)",
                params![session.0, body],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn session_messages(&self, session: SessionId) -> Result<Vec<Message>, StoreError> {
        self.call(move |conn| {
            ensure_exists(conn, session)?;
            let mut statement = conn
                .prepare_cached("SELECT body FROM messages WHERE session_id = ?1 ORDER BY seq")?;
            let bodies = statement
                .query_map([session.0], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            bodies
                .iter()
                .map(|body| Ok(serde_json::from_str(body)?))
                .collect()
        })
        .await
    }

    /// The log with each message's time, for interleaving with the X Manager feed.
    pub async fn session_messages_timed(
        &self,
        session: SessionId,
    ) -> Result<Vec<TimedMessage>, StoreError> {
        self.call(move |conn| {
            ensure_exists(conn, session)?;
            let mut statement = conn.prepare_cached(
                "SELECT body, created_at FROM messages WHERE session_id = ?1 ORDER BY seq",
            )?;
            let rows = statement
                .query_map([session.0], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, DateTime<Utc>>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows.into_iter()
                .map(|(body, created_at)| {
                    let value: serde_json::Value = serde_json::from_str(&body)?;
                    let reply = value
                        .get("reply")
                        .and_then(|reply| serde_json::from_value(reply.clone()).ok());
                    Ok(TimedMessage {
                        message: serde_json::from_value(value)?,
                        created_at,
                        reply,
                    })
                })
                .collect()
        })
        .await
    }
}

impl Store {
    pub async fn session_kind(&self, session: SessionId) -> Result<String, StoreError> {
        self.call(move |conn| {
            conn.query_row(
                "SELECT kind FROM sessions WHERE id = ?1",
                [session.0],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(StoreError::UnknownSession(session))
        })
        .await
    }

    /// The permanent X workspace conversation, created on first use.
    pub async fn x_manager_session(&self) -> Result<SessionId, StoreError> {
        self.call(|conn| {
            conn.execute(
                "INSERT INTO sessions (created_at, kind) VALUES (?1, 'x_manager')
                 ON CONFLICT DO NOTHING",
                [Utc::now()],
            )?;
            let id = conn.query_row(
                "SELECT id FROM sessions WHERE kind = 'x_manager'",
                [],
                |row| row.get(0),
            )?;
            Ok(SessionId(id))
        })
        .await
    }

    /// Deletes a chat and its messages. The X Manager session cannot be deleted.
    pub async fn delete_session(&self, session: SessionId) -> Result<(), StoreError> {
        self.call(move |conn| {
            let kind: String = conn
                .query_row(
                    "SELECT kind FROM sessions WHERE id = ?1",
                    [session.0],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or(StoreError::UnknownSession(session))?;
            if kind == "x_manager" {
                return Err(StoreError::Protected(session));
            }
            let tx = conn.transaction()?;
            tx.execute("DELETE FROM messages WHERE session_id = ?1", [session.0])?;
            tx.execute("DELETE FROM sessions WHERE id = ?1", [session.0])?;
            tx.commit()?;
            Ok(())
        })
        .await
    }
}

/// The stored body: the message, plus `reply` when there is one.
fn body_of(message: &Message, reply: Option<&ReplyMeta>) -> Result<String, StoreError> {
    let mut value = serde_json::to_value(message)?;
    if let (Some(reply), Some(fields)) = (reply, value.as_object_mut()) {
        fields.insert("reply".to_owned(), serde_json::to_value(reply)?);
    }
    Ok(serde_json::to_string(&value)?)
}

fn ensure_exists(conn: &Connection, session: SessionId) -> Result<(), StoreError> {
    conn.query_row("SELECT 1 FROM sessions WHERE id = ?1", [session.0], |_| {
        Ok(())
    })
    .optional()?
    .ok_or(StoreError::UnknownSession(session))
}

#[derive(Debug, Clone, Serialize)]
pub struct TimedMessage {
    #[serde(flatten)]
    pub message: Message,
    pub created_at: DateTime<Utc>,
    /// On the message that ends a reply: how it went.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<ReplyMeta>,
}

/// How one reply went, stored on its last message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplyMeta {
    /// The model that answered ("provider:model"), last if it changed during the reply.
    pub model: String,
    /// Whether it was given the tools.
    pub tools: bool,
    /// From the question to the last word.
    pub seconds: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens_per_second: Option<u32>,
    /// It stopped at the output limit with its continues used up; Continue picks it up.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    /// The quiet lines said under it: another model answered, thinking not applied, shortened.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<ReplyNote>,
    /// Pictures the model drew inside this answer, by id.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
    /// What the Build chip came to for it: artifact or files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<crate::chat::Build>,
}

/// One note under a reply.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplyNote {
    pub code: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionSummary {
    pub id: SessionId,
    pub created_at: DateTime<Utc>,
    /// The first user message, which serves as the title.
    pub title: Option<String>,
    /// `chat`, or `x_manager` for the one permanent X workspace conversation.
    pub kind: String,
}

impl Store {
    pub async fn recent_sessions(&self, limit: usize) -> Result<Vec<SessionSummary>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT s.id, s.created_at,
                        (SELECT body FROM messages WHERE session_id = s.id ORDER BY seq LIMIT 1),
                        s.kind
                 FROM sessions s ORDER BY s.id DESC LIMIT ?1",
            )?;
            let rows = statement
                .query_map([limit], |row| {
                    Ok((
                        SessionId(row.get(0)?),
                        row.get::<_, DateTime<Utc>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows.into_iter()
                .map(|(id, created_at, first, kind)| {
                    let title = match first.map(|body| serde_json::from_str(&body)).transpose()? {
                        Some(Message::User { content }) => Some(content),
                        _ => None,
                    };
                    Ok(SessionSummary {
                        id,
                        created_at,
                        title,
                        kind,
                    })
                })
                .collect()
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn messages_round_trip_in_order() {
        let store = Store::open_in_memory().unwrap();
        let session = store.create_session().await.unwrap();
        let first = Message::User {
            content: "one".into(),
        };
        let second = Message::Assistant {
            content: "two".into(),
            tool_calls: Vec::new(),
        };
        store.append(session, first.clone()).await.unwrap();
        store.append(session, second.clone()).await.unwrap();
        assert_eq!(
            store.session_messages(session).await.unwrap(),
            vec![first, second]
        );
    }

    #[tokio::test]
    async fn the_x_manager_session_is_unique_and_permanent() {
        let store = Store::open_in_memory().unwrap();
        let first = store.x_manager_session().await.unwrap();
        assert_eq!(store.x_manager_session().await.unwrap(), first);
        assert!(matches!(
            store.delete_session(first).await,
            Err(StoreError::Protected(_))
        ));

        let chat = store.create_session().await.unwrap();
        store
            .append(
                chat,
                Message::User {
                    content: "hi".into(),
                },
            )
            .await
            .unwrap();
        store.delete_session(chat).await.unwrap();
        assert!(matches!(
            store.session_messages(chat).await,
            Err(StoreError::UnknownSession(_))
        ));
    }

    #[tokio::test]
    async fn rejects_unknown_session() {
        let store = Store::open_in_memory().unwrap();
        let error = store
            .append(
                SessionId(42),
                Message::User {
                    content: "x".into(),
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(error, StoreError::UnknownSession(SessionId(42))));
        let error = store.session_messages(SessionId(42)).await.unwrap_err();
        assert!(matches!(error, StoreError::UnknownSession(SessionId(42))));
    }
}
