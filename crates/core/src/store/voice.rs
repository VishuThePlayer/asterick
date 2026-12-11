//! The voice profile and the house rules that come from his data. Both start as candidates and
//! are used by the writer only after the offline test says they beat what is live.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::ledger::{self, Entry};
use super::{Store, StoreError};
use crate::engine::checks::{Mode, Style};
use crate::engine::voice::Derived;

/// A new profile is built when this many more of his posts have settled, or after this long.
const NEW_POSTS: usize = 10;
const STALE_AFTER: TimeDelta = TimeDelta::days(30);

#[derive(Debug, Clone, Serialize)]
pub struct Voice {
    pub id: i64,
    pub text: String,
    pub built_from: i64,
    pub built_at: DateTime<Utc>,
    /// `candidate`, `live` or `archived`.
    pub status: String,
    pub eval_run: Option<i64>,
}

fn voice_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Voice> {
    Ok(Voice {
        id: row.get(0)?,
        text: row.get(1)?,
        built_from: row.get(2)?,
        built_at: row.get(3)?,
        status: row.get(4)?,
        eval_run: row.get(5)?,
    })
}

const VOICE_SELECT: &str =
    "SELECT id, text, built_from, built_at, status, eval_run FROM voice_profiles";

impl Store {
    /// The profile the writer uses, once it has won the offline test.
    pub async fn live_voice(&self) -> Result<Option<Voice>, StoreError> {
        self.voice_with_status("live").await
    }

    /// The newest profile waiting for the offline test.
    pub async fn candidate_voice(&self) -> Result<Option<Voice>, StoreError> {
        self.voice_with_status("candidate").await
    }

    async fn voice_with_status(&self, status: &'static str) -> Result<Option<Voice>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    &format!("{VOICE_SELECT} WHERE status = ?1 ORDER BY id DESC LIMIT 1"),
                    [status],
                    voice_from_row,
                )
                .optional()?)
        })
        .await
    }

    /// Stores a freshly built profile as the candidate; an older candidate is archived.
    pub async fn save_voice_candidate(
        &self,
        text: String,
        built_from: usize,
    ) -> Result<i64, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "UPDATE voice_profiles SET status = 'archived' WHERE status = 'candidate'",
                [],
            )?;
            tx.execute(
                "INSERT INTO voice_profiles (text, built_from, built_at, status)
                 VALUES (?1, ?2, ?3, 'candidate')",
                params![text, built_from, Utc::now()],
            )?;
            let id = tx.last_insert_rowid();
            let mut entry = Entry::new("derive", "voice profile");
            entry.after = Some(&text);
            ledger::record(&tx, &entry)?;
            tx.commit()?;
            Ok(id)
        })
        .await
    }

    /// Whether a new profile should be built: none exists, 10 more of his posts have settled, or
    /// the last one is 30 days old.
    pub async fn voice_due(&self) -> Result<bool, StoreError> {
        let (_, settled) = self.own_counts().await?;
        self.call(move |conn| {
            let latest: Option<(i64, DateTime<Utc>)> = conn
                .query_row(
                    "SELECT built_from, built_at FROM voice_profiles ORDER BY id DESC LIMIT 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            Ok(match latest {
                None => settled > 0,
                Some((built_from, at)) => {
                    usize::try_from(built_from).is_ok_and(|from| settled >= from + NEW_POSTS)
                        || Utc::now() - at >= STALE_AFTER
                }
            })
        })
        .await
    }

    /// The style defaults for drafts of `kind`: the active house rules, or with `candidates` the
    /// newer ones that still wait for the offline test. Without any, the old rules stand.
    pub async fn style_for(&self, kind: &str, candidates: bool) -> Result<Style, StoreError> {
        let kind = kind.to_owned();
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT check_key, mode FROM rules
                 WHERE file = 'house' AND scope_kind = ?1
                   AND (status = 'active' OR (?2 AND status = 'candidate'))
                 ORDER BY id",
            )?;
            let rows = statement
                .query_map(params![kind, candidates], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut style = Style::LEGACY;
            // Later rows are newer, so they win.
            for (key, mode) in rows {
                let Some(mode) = Mode::parse(&mode) else {
                    continue;
                };
                match key.as_str() {
                    "emoji" => style.emoji = mode,
                    "case_capital" => style.capital = Some((mode, true)),
                    "case_lower" => style.capital = Some((mode, false)),
                    _ => {}
                }
            }
            Ok(style)
        })
        .await
    }

    /// Files the defaults his data supports as candidate house rules. A default that is already
    /// there, live or waiting, with the same mode is left alone. Returns how many were filed.
    pub async fn file_style_defaults(&self, derived: Vec<Derived>) -> Result<usize, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let mut filed = 0;
            for row in derived {
                let current: Option<String> = tx
                    .query_row(
                        "SELECT mode FROM rules
                         WHERE file = 'house' AND check_key = ?1 AND scope_kind = ?2
                           AND status IN ('active', 'candidate')
                         ORDER BY id DESC LIMIT 1",
                        params![row.check_key, row.scope_kind],
                        |r| r.get(0),
                    )
                    .optional()?;
                if current.as_deref() == Some(row.mode.as_str()) {
                    continue;
                }
                let now = Utc::now();
                tx.execute(
                    "INSERT INTO rules (file, text, status, origin, check_key, mode, scope_kind,
                                        updated_at)
                     VALUES ('house', ?1, 'candidate', 'own_posts', ?2, ?3, ?4, ?5)",
                    params![
                        row.text,
                        row.check_key,
                        row.mode.as_str(),
                        row.scope_kind,
                        now
                    ],
                )?;
                let mut entry = Entry::new("derive", "add");
                entry.rule_id = Some(tx.last_insert_rowid());
                entry.before = current.as_deref();
                entry.after = Some(&row.text);
                ledger::record(&tx, &entry)?;
                filed += 1;
            }
            tx.commit()?;
            Ok(filed)
        })
        .await
    }

    /// The offline test was won: the candidate profile goes live and the candidate house rules
    /// become active, each replacing the one it supersedes. Nothing is deleted.
    pub async fn promote_candidates(&self, eval_run: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            promote(&tx, eval_run)?;
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// The house rules, newest first, for the Learned page.
    pub async fn house_rules(&self) -> Result<Vec<super::Rule>, StoreError> {
        Ok(self
            .rules()
            .await?
            .into_iter()
            .filter(|rule| rule.file == "house")
            .collect())
    }
}

fn promote(conn: &Connection, eval_run: i64) -> rusqlite::Result<()> {
    let now = Utc::now();
    let candidate: Option<i64> = conn
        .query_row(
            "SELECT id FROM voice_profiles WHERE status = 'candidate' ORDER BY id DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = candidate {
        conn.execute(
            "UPDATE voice_profiles SET status = 'archived' WHERE status = 'live'",
            [],
        )?;
        conn.execute(
            "UPDATE voice_profiles SET status = 'live', eval_run = ?2 WHERE id = ?1",
            params![id, eval_run],
        )?;
        let mut entry = Entry::new("eval", "voice profile live");
        entry.after = Some("live");
        entry.cause = Some(serde_json::json!({ "eval_run": eval_run }).to_string());
        ledger::record(conn, &entry)?;
    }
    let mut statement = conn.prepare(
        "SELECT id, check_key, scope_kind FROM rules WHERE file = 'house' AND status = 'candidate'",
    )?;
    let waiting = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, key, kind) in waiting {
        conn.execute(
            "UPDATE rules SET status = 'archived', merged_into = ?3, updated_at = ?4
             WHERE file = 'house' AND check_key = ?1 AND scope_kind = ?2 AND status = 'active'",
            params![key, kind, id, now],
        )?;
        conn.execute(
            "UPDATE rules SET status = 'active', activated_at = ?2, updated_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        let mut entry = Entry::new("eval", "house rule live");
        entry.rule_id = Some(id);
        entry.cause = Some(serde_json::json!({ "eval_run": eval_run }).to_string());
        ledger::record(conn, &entry)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn emoji_off() -> Derived {
        Derived {
            check_key: "emoji",
            scope_kind: "original".into(),
            mode: Mode::Off,
            text: "emoji are fine in originals".into(),
        }
    }

    #[tokio::test]
    async fn his_defaults_wait_for_the_test_and_then_replace_the_old_rule() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(
            store.style_for("original", true).await.unwrap(),
            Style::LEGACY
        );

        assert_eq!(
            store.file_style_defaults(vec![emoji_off()]).await.unwrap(),
            1
        );
        // Filing the same default again changes nothing.
        assert_eq!(
            store.file_style_defaults(vec![emoji_off()]).await.unwrap(),
            0
        );
        // Candidate rules are used by the test's candidate arm, never by the live writer.
        assert_eq!(
            store.style_for("original", false).await.unwrap(),
            Style::LEGACY
        );
        assert_eq!(
            store.style_for("original", true).await.unwrap().emoji,
            Mode::Off
        );
        assert_eq!(store.style_for("reply", true).await.unwrap(), Style::LEGACY);

        let profile = store
            .save_voice_candidate("he writes short".into(), 31)
            .await
            .unwrap();
        assert!(store.live_voice().await.unwrap().is_none());
        store.promote_candidates(5).await.unwrap();
        assert_eq!(
            store.style_for("original", false).await.unwrap().emoji,
            Mode::Off
        );
        let live = store.live_voice().await.unwrap().unwrap();
        assert_eq!((live.id, live.eval_run), (profile, Some(5)));
        // A newer candidate is archived by the next one; the live one stays until promoted.
        store
            .save_voice_candidate("newer".into(), 41)
            .await
            .unwrap();
        assert_eq!(store.live_voice().await.unwrap().unwrap().id, profile);
        assert!(!store.ledger(20).await.unwrap().is_empty());
    }
}
