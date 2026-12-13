//! What he allowed a chat to do for a while, or always: `chat_grants`.

use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::Serialize;

use super::{SessionId, Store, StoreError};

/// What a grant lets a chat do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GrantKind {
    Read,
    Write,
    Command,
}

impl GrantKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Command => "command",
        }
    }

    fn parse(text: &str) -> Result<Self, StoreError> {
        match text {
            "read" => Ok(Self::Read),
            "write" => Ok(Self::Write),
            "command" => Ok(Self::Command),
            other => Err(StoreError::Invalid(format!("unknown grant kind {other:?}"))),
        }
    }
}

/// One stored grant.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Grant {
    pub id: i64,
    pub kind: GrantKind,
    /// A path key, or a command's first words joined by one space.
    pub prefix: String,
    /// `None` is always.
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
}

/// A grant about to be stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewGrant {
    pub kind: GrantKind,
    pub prefix: String,
    pub expires_at: Option<DateTime<Utc>>,
}

impl Store {
    /// The chat's grants that are neither revoked nor expired at `now`, oldest first.
    pub async fn live_grants(
        &self,
        session: SessionId,
        now: DateTime<Utc>,
    ) -> Result<Vec<Grant>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare(
                "SELECT id, kind, prefix, expires_at, created_at, revoked_at FROM chat_grants
                 WHERE session_id = ?1 AND revoked_at IS NULL
                   AND (expires_at IS NULL OR expires_at > ?2)
                 ORDER BY id",
            )?;
            let rows = statement.query_map(params![session.raw(), now], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<DateTime<Utc>>>(3)?,
                    row.get::<_, DateTime<Utc>>(4)?,
                    row.get::<_, Option<DateTime<Utc>>>(5)?,
                ))
            })?;
            let mut grants = Vec::new();
            for row in rows {
                let (id, kind, prefix, expires_at, created_at, revoked_at) = row?;
                grants.push(Grant {
                    id,
                    kind: GrantKind::parse(&kind)?,
                    prefix,
                    expires_at,
                    created_at,
                    revoked_at,
                });
            }
            Ok(grants)
        })
        .await
    }

    pub async fn add_grants(
        &self,
        session: SessionId,
        grants: Vec<NewGrant>,
        now: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        if grants.is_empty() {
            return Ok(());
        }
        self.call(move |conn| {
            let tx = conn.transaction()?;
            for grant in &grants {
                tx.execute(
                    "INSERT INTO chat_grants (session_id, kind, prefix, expires_at, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        session.raw(),
                        grant.kind.as_str(),
                        grant.prefix,
                        grant.expires_at,
                        now
                    ],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Revokes one grant of this chat; a grant of another chat is not there.
    pub async fn revoke_grant(
        &self,
        session: SessionId,
        grant: i64,
        now: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            let changed = conn.execute(
                "UPDATE chat_grants SET revoked_at = ?3
                 WHERE id = ?1 AND session_id = ?2 AND revoked_at IS NULL",
                params![grant, session.raw(), now],
            )?;
            if changed == 0 {
                return Err(StoreError::Missing(format!(
                    "grant {grant} is not live in this chat"
                )));
            }
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeDelta;

    use super::*;

    #[tokio::test]
    async fn live_grants_leave_out_expired_revoked_and_other_chats() {
        let store = Store::open_in_memory().unwrap();
        let (one, two) = (
            store.create_session().await.unwrap(),
            store.create_session().await.unwrap(),
        );
        let now = Utc::now();
        let grant = |prefix: &str, expires_at| NewGrant {
            kind: GrantKind::Write,
            prefix: prefix.into(),
            expires_at,
        };
        store
            .add_grants(
                one,
                vec![
                    grant("c:/a", None),
                    grant("c:/b", Some(now + TimeDelta::hours(1))),
                    grant("c:/c", Some(now - TimeDelta::seconds(1))),
                ],
                now,
            )
            .await
            .unwrap();
        let live = store.live_grants(one, now).await.unwrap();
        let prefixes: Vec<_> = live.iter().map(|grant| grant.prefix.as_str()).collect();
        assert_eq!(prefixes, ["c:/a", "c:/b"]);
        assert_eq!(
            store.live_grants(two, now).await.unwrap(),
            Vec::<Grant>::new()
        );

        assert!(store.revoke_grant(two, live[0].id, now).await.is_err());
        store.revoke_grant(one, live[0].id, now).await.unwrap();
        let live = store.live_grants(one, now).await.unwrap();
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].prefix, "c:/b");
        assert_eq!(
            store
                .live_grants(one, now + TimeDelta::hours(2))
                .await
                .unwrap(),
            Vec::<Grant>::new()
        );
    }
}
