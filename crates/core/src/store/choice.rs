//! What each chat was set to in the picker (model, thinking, the private lock), and the caps the
//! owner set there.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use std::path::PathBuf;

use super::{SessionId, Store, StoreError};
use crate::chat::{Build, Mode};

/// One chat's choice. `model` is `auto` or a route step such as `relay:gemini-web:Neon`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatChoice {
    pub model: String,
    /// `off`, `low` or `high`.
    pub thinking: String,
    /// Locked to the local model: nothing in it leaves the machine.
    pub private: bool,
    /// Ask, Plan or Auto-accept edits. Only he sets it; no tool can.
    #[serde(default)]
    pub mode: Mode,
    /// Auto, Artifact or Files, from the Build chip.
    #[serde(default)]
    pub build: Build,
}

impl Default for ChatChoice {
    fn default() -> Self {
        Self {
            model: "auto".to_owned(),
            thinking: "off".to_owned(),
            private: false,
            mode: Mode::Ask,
            build: Build::Auto,
        }
    }
}

/// Where a chat works and how much it may do on its own: read at the start of every step, so
/// a change he makes takes effect on the next one.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChatSetup {
    /// The folder its file tools work in; none until he picks one.
    pub workdir: Option<PathBuf>,
    pub mode: Mode,
}

/// A cap set from the chat picker: chat calls a step may take per day and/or per hour.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatCap {
    pub step: String,
    pub per_day: Option<u32>,
    pub per_hour: Option<u32>,
}

impl Store {
    pub async fn chat_choice(&self, session: SessionId) -> Result<ChatChoice, StoreError> {
        self.call(move |conn| {
            conn.query_row(
                "SELECT model, thinking, private, mode, build FROM sessions WHERE id = ?1",
                [session.raw()],
                |row| {
                    Ok(ChatChoice {
                        model: row.get(0)?,
                        thinking: row.get(1)?,
                        private: row.get::<_, i64>(2)? != 0,
                        mode: Mode::from_stored(&row.get::<_, String>(3)?),
                        build: Build::from_stored(&row.get::<_, String>(4)?),
                    })
                },
            )
            .optional()?
            .ok_or(StoreError::UnknownSession(session))
        })
        .await
    }

    /// The chat's working directory and mode.
    pub async fn chat_setup(&self, session: SessionId) -> Result<ChatSetup, StoreError> {
        self.call(move |conn| {
            let (workdir, mode) = conn
                .query_row(
                    "SELECT workdir, mode FROM sessions WHERE id = ?1",
                    [session.raw()],
                    |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?
                .ok_or(StoreError::UnknownSession(session))?;
            Ok(ChatSetup {
                workdir: workdir.map(PathBuf::from),
                mode: Mode::from_stored(&mode),
            })
        })
        .await
    }

    /// Points a chat's file tools at a folder, or at none. The caller checks the folder.
    pub async fn set_chat_workdir(
        &self,
        session: SessionId,
        workdir: Option<PathBuf>,
    ) -> Result<(), StoreError> {
        let text = workdir
            .map(|dir| {
                dir.to_str()
                    .map(str::to_owned)
                    .ok_or_else(|| StoreError::Invalid("the folder name is not valid text".into()))
            })
            .transpose()?;
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE sessions SET workdir = ?2 WHERE id = ?1",
                params![session.raw(), text],
            )?;
            if changed == 0 {
                return Err(StoreError::UnknownSession(session));
            }
            Ok(())
        })
        .await
    }

    pub async fn set_chat_choice(
        &self,
        session: SessionId,
        choice: ChatChoice,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE sessions SET model = ?2, thinking = ?3, private = ?4, mode = ?5, build = ?6 WHERE id = ?1",
                params![
                    session.raw(),
                    choice.model,
                    choice.thinking,
                    i64::from(choice.private),
                    choice.mode.as_str(),
                    choice.build.as_str()
                ],
            )?;
            if changed == 0 {
                return Err(StoreError::UnknownSession(session));
            }
            Ok(())
        })
        .await
    }

    pub async fn chat_caps(&self) -> Result<Vec<ChatCap>, StoreError> {
        self.call(|conn| {
            let mut statement =
                conn.prepare_cached("SELECT step, per_day, per_hour FROM chat_caps ORDER BY step")?;
            let caps = statement
                .query_map([], |row| {
                    Ok(ChatCap {
                        step: row.get(0)?,
                        per_day: row.get(1)?,
                        per_hour: row.get(2)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(caps)
        })
        .await
    }

    /// Sets a step's chat cap; with neither limit the cap is removed and the step is unlimited.
    pub async fn set_chat_cap(&self, cap: ChatCap) -> Result<(), StoreError> {
        self.call(move |conn| {
            if cap.per_day.is_none() && cap.per_hour.is_none() {
                conn.execute("DELETE FROM chat_caps WHERE step = ?1", [&cap.step])?;
            } else {
                conn.execute(
                    "INSERT INTO chat_caps (step, per_day, per_hour) VALUES (?1, ?2, ?3)
                     ON CONFLICT (step) DO UPDATE SET per_day = ?2, per_hour = ?3",
                    params![cap.step, cap.per_day, cap.per_hour],
                )?;
            }
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_chat_keeps_its_choice_and_a_cap_can_be_set_and_cleared() {
        let store = Store::open_in_memory().unwrap();
        let session = store.create_session().await.unwrap();
        assert_eq!(
            store.chat_choice(session).await.unwrap(),
            ChatChoice::default()
        );
        let picked = ChatChoice {
            model: "relay:gemini-web:Neon".into(),
            thinking: "high".into(),
            private: true,
            mode: Mode::Plan,
            build: Build::Artifact,
        };
        store
            .set_chat_choice(session, picked.clone())
            .await
            .unwrap();
        assert_eq!(store.chat_choice(session).await.unwrap(), picked);
        // The step after a change reads the new mode.
        assert_eq!(store.chat_setup(session).await.unwrap().mode, Mode::Plan);

        let cap = ChatCap {
            step: "relay:claude:opus".into(),
            per_day: Some(5),
            per_hour: None,
        };
        store.set_chat_cap(cap.clone()).await.unwrap();
        assert_eq!(store.chat_caps().await.unwrap(), vec![cap]);
        store
            .set_chat_cap(ChatCap {
                step: "relay:claude:opus".into(),
                per_day: None,
                per_hour: None,
            })
            .await
            .unwrap();
        assert_eq!(store.chat_caps().await.unwrap(), Vec::<ChatCap>::new());
    }

    #[tokio::test]
    async fn a_chat_keeps_its_working_directory() {
        let store = Store::open_in_memory().unwrap();
        let session = store.create_session().await.unwrap();
        assert_eq!(
            store.chat_setup(session).await.unwrap(),
            ChatSetup::default()
        );
        let dir = PathBuf::from("C:\\coding\\asterick");
        store
            .set_chat_workdir(session, Some(dir.clone()))
            .await
            .unwrap();
        assert_eq!(store.chat_setup(session).await.unwrap().workdir, Some(dir));
        store.set_chat_workdir(session, None).await.unwrap();
        assert_eq!(store.chat_setup(session).await.unwrap().workdir, None);
    }
}
