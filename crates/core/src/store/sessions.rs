use std::fmt;

use chrono::{DateTime, Utc};
use rusqlite::{Connection, params};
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

    pub(super) fn from_raw(id: i64) -> Self {
        Self(id)
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl Store {
    /// A new chat made by the server itself; a request's is [`Store::create_session_by`].
    pub async fn create_session(&self) -> Result<SessionId, StoreError> {
        self.create_session_by(super::ChatCaller::internal()).await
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
        self.append_step(session, message, reply, None).await
    }

    /// Appends one step of a reply: its message, how the reply went when this step ends it, and
    /// the pictures the model drew in this step, so they come back where they were drawn.
    pub async fn append_step(
        &self,
        session: SessionId,
        message: Message,
        reply: Option<ReplyMeta>,
        pictures: Option<AnswerPictures>,
    ) -> Result<(), StoreError> {
        let days = self.trash_days();
        self.call(move |conn| {
            let body = body_of(&message, reply.as_ref(), pictures.as_ref())?;
            let tx = conn.transaction()?;
            ensure_exists(&tx, session, days)?;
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
        let days = self.trash_days();
        self.call(move |conn| {
            let body = body_of(&message, reply.as_ref(), None)?;
            ensure_exists(conn, session, days)?;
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
        let days = self.trash_days();
        self.call(move |conn| {
            ensure_exists(conn, session, days)?;
            let mut statement = conn
                // An answer replaced by Ask again is not part of the conversation the model sees.
                .prepare_cached("SELECT body FROM messages WHERE session_id = ?1 AND superseded_by IS NULL ORDER BY seq")?;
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
        let days = self.trash_days();
        self.call(move |conn| {
            ensure_exists(conn, session, days)?;
            let mut statement = conn.prepare_cached(
                "SELECT body, created_at, superseded_by IS NOT NULL FROM messages WHERE session_id = ?1 ORDER BY seq",
            )?;
            let rows = statement
                .query_map([session.0], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, DateTime<Utc>>(1)?, row.get::<_, bool>(2)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows.into_iter()
                .map(|(body, created_at, superseded)| {
                    let value: serde_json::Value = serde_json::from_str(&body)?;
                    let reply = value
                        .get("reply")
                        .and_then(|reply| serde_json::from_value(reply.clone()).ok());
                    let pictures = value
                        .get("pictures")
                        .and_then(|pictures| serde_json::from_value(pictures.clone()).ok());
                    Ok(TimedMessage {
                        message: serde_json::from_value(value)?,
                        created_at,
                        reply,
                        pictures,
                        superseded,
                    })
                })
                .collect()
        })
        .await
    }
}

impl Store {
    /// Ask again: the answer after his last question becomes an earlier version (kept, shown
    /// behind the pager, never sent to the model). How many messages it held; 0 when the
    /// question had no answer yet.
    pub async fn supersede_answer(&self, session: SessionId) -> Result<usize, StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE messages SET superseded_by = (SELECT COALESCE(MAX(superseded_by), 0) + 1 FROM messages WHERE session_id = ?1) \
                 WHERE session_id = ?1 AND superseded_by IS NULL AND seq > \
                 (SELECT COALESCE(MAX(seq), -1) FROM messages WHERE session_id = ?1 AND superseded_by IS NULL AND json_extract(body, '$.role') = 'user')",
                [session.0],
            )?;
            Ok(changed)
        })
        .await
    }

    /// The kind of an open chat: [`StoreError::Gone`] for one in the trash or purged. Every route
    /// that opens a chat, and every run, starts here.
    pub async fn session_kind(&self, session: SessionId) -> Result<String, StoreError> {
        let days = self.trash_days();
        self.call(move |conn| super::trash::live_kind(conn, session, days))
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
}

/// The stored body: the message, plus `reply` and `pictures` when there are any.
fn body_of(
    message: &Message,
    reply: Option<&ReplyMeta>,
    pictures: Option<&AnswerPictures>,
) -> Result<String, StoreError> {
    let mut value = serde_json::to_value(message)?;
    if let Some(fields) = value.as_object_mut() {
        if let Some(reply) = reply {
            fields.insert("reply".to_owned(), serde_json::to_value(reply)?);
        }
        if let Some(pictures) = pictures {
            fields.insert("pictures".to_owned(), serde_json::to_value(pictures)?);
        }
    }
    Ok(serde_json::to_string(&value)?)
}

/// Pictures a model drew inside one step of its answer, by id, and why any it drew did not come.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnswerPictures {
    pub ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<PictureGap>,
}

/// A picture that did not come, with why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PictureGap {
    pub code: String,
    pub message: String,
}

/// The chat is there and not purged. A chat in the trash still takes a run's last writes, which a
/// restore then shows; routes refuse to open it before this is reached.
fn ensure_exists(conn: &Connection, session: SessionId, days: u32) -> Result<(), StoreError> {
    super::trash::ensure_writable(conn, session, days)
}

#[derive(Debug, Clone, Serialize)]
pub struct TimedMessage {
    #[serde(flatten)]
    pub message: Message,
    pub created_at: DateTime<Utc>,
    /// On the message that ends a reply: how it went.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<ReplyMeta>,
    /// On a step whose answer held pictures: their card, in its place.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pictures: Option<AnswerPictures>,
    /// An earlier answer, replaced by Ask again: drawn as a version, never sent to the model.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub superseded: bool,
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
    /// The models' own share of it: each step from request to last word, without tools or
    /// his answers to permission questions. None on replies stored before it was kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens_per_second: Option<u32>,
    /// It stopped at the output limit with its continues used up; Continue picks it up.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    /// The quiet lines said under it: another model answered, thinking not applied, shortened.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<ReplyNote>,
    /// Pictures the model drew inside this answer, by id. Older replies only: newer ones keep
    /// them on the step's message (`pictures`), in the place they were drawn.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
    /// What the Build chip came to for it: artifact or files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<crate::chat::Build>,
    /// The pages the answer was grounded on (Gemini's own search), for its Search slip.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<crate::model::Source>,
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
                 FROM sessions s WHERE s.deleted_at IS NULL ORDER BY s.id DESC LIMIT ?1",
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
                    let title = super::trash::title_from(first)?;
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
            store
                .trash_session(first, super::super::ChatCaller::internal())
                .await,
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
        store
            .trash_session(chat, super::super::ChatCaller::internal())
            .await
            .unwrap();
        assert!(matches!(
            store.session_kind(chat).await,
            Err(StoreError::Gone(_))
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
