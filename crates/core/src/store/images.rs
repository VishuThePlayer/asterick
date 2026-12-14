//! Pictures drawn in a chat: `chat_images`. The bytes are files on disk; a row holds the id, the
//! file's name, its size and the prompt, so nothing about a picture in the database is large.

use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::{SessionId, Store, StoreError};

/// The longest prompt kept with a picture; the rest is cut so a row stays small.
pub const MAX_STORED_PROMPT: usize = 600;

/// Where a picture came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageSource {
    /// A model called `generate_image`.
    Tool,
    /// He sent the message with the Image chip on.
    Chip,
    /// The model drew it inside an ordinary answer.
    Answer,
}

impl ImageSource {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tool => "tool",
            Self::Chip => "chip",
            Self::Answer => "answer",
        }
    }

    fn parse(text: &str) -> Self {
        match text {
            "chip" => Self::Chip,
            "answer" => Self::Answer,
            _ => Self::Tool,
        }
    }
}

/// One stored picture.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatImage {
    pub id: String,
    pub call_id: String,
    /// The file's name inside the session's folder.
    #[serde(skip)]
    pub path: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub prompt: String,
    pub aspect: String,
    pub model: String,
    pub parent_id: Option<String>,
    pub source: ImageSource,
    pub took_ms: u64,
    pub created_at: DateTime<Utc>,
}

/// The prompt as kept with a picture: at most [`MAX_STORED_PROMPT`] characters.
#[must_use]
pub fn stored_prompt(prompt: &str) -> String {
    match prompt.char_indices().nth(MAX_STORED_PROMPT) {
        Some((cut, _)) => format!("{}\u{2026}", &prompt[..cut]),
        None => prompt.to_owned(),
    }
}

fn row_image(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChatImage> {
    Ok(ChatImage {
        id: row.get(0)?,
        call_id: row.get(1)?,
        path: row.get(2)?,
        mime: row.get(3)?,
        width: row.get(4)?,
        height: row.get(5)?,
        bytes: u64::try_from(row.get::<_, i64>(6)?).unwrap_or(0),
        prompt: row.get(7)?,
        aspect: row.get(8)?,
        model: row.get(9)?,
        parent_id: row.get(10)?,
        source: ImageSource::parse(&row.get::<_, String>(11)?),
        took_ms: u64::try_from(row.get::<_, i64>(12)?).unwrap_or(0),
        created_at: row.get(13)?,
    })
}

const COLUMNS: &str = "id, call_id, path, mime, width, height, bytes, prompt, aspect, model, \
                       parent_id, source, took_ms, created_at";

impl Store {
    pub async fn add_chat_image(
        &self,
        session: SessionId,
        image: ChatImage,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO chat_images (id, session_id, call_id, path, mime, width, height, bytes, \
                 prompt, aspect, model, parent_id, source, took_ms, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    image.id,
                    session.raw(),
                    image.call_id,
                    image.path,
                    image.mime,
                    image.width,
                    image.height,
                    i64::try_from(image.bytes).unwrap_or(i64::MAX),
                    stored_prompt(&image.prompt),
                    image.aspect,
                    image.model,
                    image.parent_id,
                    image.source.as_str(),
                    i64::try_from(image.took_ms).unwrap_or(i64::MAX),
                    image.created_at,
                ],
            )?;
            Ok(())
        })
        .await
    }

    /// One picture of `session`; another session's id is not found.
    pub async fn chat_image(
        &self,
        session: SessionId,
        id: &str,
    ) -> Result<Option<ChatImage>, StoreError> {
        let id = id.to_owned();
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    &format!("SELECT {COLUMNS} FROM chat_images WHERE session_id = ?1 AND id = ?2"),
                    params![session.raw(), id],
                    row_image,
                )
                .optional()?)
        })
        .await
    }

    /// The session's pictures, oldest first.
    pub async fn chat_images(&self, session: SessionId) -> Result<Vec<ChatImage>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare(&format!(
                "SELECT {COLUMNS} FROM chat_images WHERE session_id = ?1 ORDER BY created_at, rowid"
            ))?;
            let rows = statement.query_map([session.raw()], row_image)?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .await
    }

    /// Removes one picture's row; true when there was one.
    pub async fn delete_chat_image(
        &self,
        session: SessionId,
        id: &str,
    ) -> Result<bool, StoreError> {
        let id = id.to_owned();
        self.call(move |conn| {
            Ok(conn.execute(
                "DELETE FROM chat_images WHERE session_id = ?1 AND id = ?2",
                params![session.raw(), id],
            )? > 0)
        })
        .await
    }

    /// How long the last ten pictures took, in ms, newest first.
    pub async fn recent_image_times(&self) -> Result<Vec<u64>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare(
                "SELECT took_ms FROM chat_images WHERE took_ms > 0 AND source != 'answer' \
                 ORDER BY created_at DESC, rowid DESC LIMIT 10",
            )?;
            let rows = statement.query_map([], |row| row.get::<_, i64>(0))?;
            Ok(rows
                .filter_map(Result::ok)
                .filter_map(|ms| u64::try_from(ms).ok())
                .collect())
        })
        .await
    }
}

/// The median of `times`, when there are at least three: "usually about 40 s".
#[must_use]
pub fn typical(times: &[u64]) -> Option<u64> {
    if times.len() < 3 {
        return None;
    }
    let mut sorted = times.to_vec();
    sorted.sort_unstable();
    sorted.get(sorted.len() / 2).copied()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    fn image(id: &str, took_ms: u64) -> ChatImage {
        ChatImage {
            id: id.to_owned(),
            call_id: "c1".to_owned(),
            path: format!("{id}.png"),
            mime: "image/png".to_owned(),
            width: 1344,
            height: 768,
            bytes: 1_000,
            prompt: "a fox".to_owned(),
            aspect: "16:9".to_owned(),
            model: "gemini-web".to_owned(),
            parent_id: None,
            source: ImageSource::Chip,
            took_ms,
            created_at: Utc::now(),
        }
    }

    #[tokio::test]
    async fn pictures_belong_to_their_session_and_go_only_with_a_purge() {
        let store = Store::open_in_memory().unwrap();
        let mine = store.create_session().await.unwrap();
        let other = store.create_session().await.unwrap();
        store
            .add_chat_image(mine, image("img_a", 30_000))
            .await
            .unwrap();
        assert!(store.chat_image(mine, "img_a").await.unwrap().is_some());
        // Another session's id is not found from this one.
        assert!(store.chat_image(other, "img_a").await.unwrap().is_none());
        assert_eq!(store.chat_images(mine).await.unwrap().len(), 1);
        // In the trash they stay; only a purge takes them.
        store.trash_session(mine, crate::store::ChatCaller::internal()).await.unwrap();
        assert_eq!(store.chat_images(mine).await.unwrap().len(), 1);
        store.purge_session(mine, crate::store::ChatCaller::internal(), false).await.unwrap();
        assert_eq!(store.chat_images(mine).await.unwrap(), Vec::new());
    }

    #[test]
    fn a_long_prompt_is_cut_and_the_typical_time_needs_three_runs() {
        let long = "x".repeat(2_000);
        assert!(stored_prompt(&long).chars().count() <= MAX_STORED_PROMPT + 1);
        assert_eq!(typical(&[40_000, 50_000]), None);
        assert_eq!(typical(&[50_000, 40_000, 30_000]), Some(40_000));
    }
}
