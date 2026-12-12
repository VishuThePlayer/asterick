//! The authors Asterick never replies to or quotes. The check sits where posts become candidates
//! (`authors::find_candidates`), where they are listed and fetched (`fresh_posts`,
//! `candidate_post`, which every suggestion, quote, compose and autopilot send goes through), and
//! where accounts are suggested or added.

use chrono::Utc;
use rusqlite::params;
use serde::Serialize;

use super::authors::clean_handle;
use super::{Store, StoreError};

#[derive(Debug, Clone, Serialize)]
pub struct SkippedAuthor {
    pub handle: String,
    /// Set in `asterick.toml`, so the page cannot remove it.
    pub from_config: bool,
}

impl Store {
    pub async fn skipped_authors(&self) -> Result<Vec<SkippedAuthor>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .prepare(
                    "SELECT handle, from_config FROM skipped_authors ORDER BY added_at, handle",
                )?
                .query_map([], |row| {
                    Ok(SkippedAuthor {
                        handle: row.get(0)?,
                        from_config: row.get(1)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Whether replies to `handle` are never made (any case).
    pub async fn author_skipped(&self, handle: String) -> Result<bool, StoreError> {
        self.call(move |conn| Ok(super::authors::is_skipped(conn, &handle)?))
            .await
    }

    /// Never replies to `raw` again. The account stops being watched and its open candidates
    /// are dismissed. `from_config` marks a handle that asterick.toml names.
    pub async fn skip_author(&self, raw: String, from_config: bool) -> Result<String, StoreError> {
        let handle = clean_handle(&raw)?;
        self.call(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "INSERT INTO skipped_authors (handle, added_at, from_config) VALUES (?1, ?2, ?3)
                 ON CONFLICT (handle) DO UPDATE SET from_config = from_config OR ?3",
                params![handle, Utc::now(), from_config],
            )?;
            tx.execute("DELETE FROM niche_authors WHERE handle = ?1", [&handle])?;
            tx.execute(
                "UPDATE reply_candidates SET state = 'dismissed'
                 WHERE state IN ('open', 'suggested')
                   AND post_id IN (SELECT id FROM posts WHERE handle = ?1 COLLATE NOCASE)",
                [&handle],
            )?;
            tx.commit()?;
            Ok(handle)
        })
        .await
    }

    /// Makes the handles asterick.toml names the config's own: they are skipped and the page
    /// cannot remove them. One it no longer names stays skipped, but can be removed on the page.
    pub async fn sync_config_skips(&self, handles: Vec<String>) -> Result<(), StoreError> {
        self.call(|conn| {
            conn.execute("UPDATE skipped_authors SET from_config = 0", [])?;
            Ok(())
        })
        .await?;
        for handle in handles {
            self.skip_author(handle, true).await?;
        }
        Ok(())
    }

    /// Lets replies to `handle` happen again, unless asterick.toml names it.
    pub async fn unskip_author(&self, handle: String) -> Result<(), StoreError> {
        self.call(move |conn| {
            let from_config: Option<bool> = conn
                .query_row(
                    "SELECT from_config FROM skipped_authors WHERE handle = ?1",
                    [&handle],
                    |row| row.get(0),
                )
                .ok();
            if from_config == Some(true) {
                return Err(StoreError::Invalid(format!(
                    "@{handle} is named in asterick.toml; remove it there"
                )));
            }
            conn.execute("DELETE FROM skipped_authors WHERE handle = ?1", [&handle])?;
            Ok(())
        })
        .await
    }
}
