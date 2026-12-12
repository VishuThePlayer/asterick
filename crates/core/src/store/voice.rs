//! The voice profile and the style defaults that come from his own posts. Both are used as soon
//! as they are built: a profile is his numbers plus lines that code has checked against them, and
//! a default may only relax a rule, never add a ban.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::ledger::{self, Entry};
use super::lessons::TOOK;
use super::{Store, StoreError};
use crate::engine::checks::{Mode, Style, is_emoji};
use crate::engine::voice::{Derived, EmojiVerdicts};

/// An automatic pass builds a profile at most this often; a person asking for one is not held to it.
const MIN_AGE: TimeDelta = TimeDelta::days(7);
/// Or sooner, once this many more of his posts have a day's views.
const NEW_POSTS: i64 = 10;

#[derive(Debug, Clone, Serialize)]
pub struct Voice {
    pub id: i64,
    pub text: String,
    /// How many of his posts had a day's views when it was built.
    pub built_from: i64,
    pub built_at: DateTime<Utc>,
}

impl Store {
    /// The profile the writer uses: the newest one.
    pub async fn live_voice(&self) -> Result<Option<Voice>, StoreError> {
        self.call(|conn| {
            Ok(conn
                .query_row(
                    "SELECT id, text, built_from, built_at FROM voice_profiles
                     WHERE status = 'live' ORDER BY id DESC LIMIT 1",
                    [],
                    |row| {
                        Ok(Voice {
                            id: row.get(0)?,
                            text: row.get(1)?,
                            built_from: row.get(2)?,
                            built_at: row.get(3)?,
                        })
                    },
                )
                .optional()?)
        })
        .await
    }

    /// Stores a freshly built profile and puts it to use; the one before it is archived.
    pub async fn save_voice(&self, text: String, built_from: usize) -> Result<i64, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            tx.execute(
                "UPDATE voice_profiles SET status = 'archived' WHERE status = 'live'",
                [],
            )?;
            tx.execute(
                "INSERT INTO voice_profiles (text, built_from, built_at, status)
                 VALUES (?1, ?2, ?3, 'live')",
                params![text, built_from, Utc::now()],
            )?;
            let id = tx.last_insert_rowid();
            let mut entry = Entry::note(
                "derive",
                "voice profile",
                format!("A new description of how you write, from {built_from} of your posts"),
            );
            entry.after = Some(&text);
            ledger::record(&tx, &entry)?;
            tx.commit()?;
            Ok(id)
        })
        .await
    }

    /// Whether an automatic pass should build a profile: none exists, the last is a week old, or
    /// ten more of his posts have been measured since.
    pub async fn voice_due(&self) -> Result<bool, StoreError> {
        let (_, settled) = self.own_counts().await?;
        let settled = i64::try_from(settled).unwrap_or(i64::MAX);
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
                    Utc::now() - at >= MIN_AGE || settled - built_from >= NEW_POSTS
                }
            })
        })
        .await
    }

    /// The style defaults for drafts of `kind`: the active house rules. Without any, the strict
    /// defaults stand.
    pub async fn style_for(&self, kind: &str) -> Result<Style, StoreError> {
        let kind = kind.to_owned();
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT check_key, mode FROM rules
                 WHERE file = 'house' AND scope_kind = ?1 AND status = 'active' ORDER BY id",
            )?;
            let rows = statement
                .query_map([&kind], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut style = Style::STRICT;
            // His own posts start with a capital unless his data clearly says otherwise.
            if kind == "original" || kind == "quote" {
                style.capital = Some((Mode::Block, true));
            }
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

    /// How he decided on the drafts that had an emoji in them: taken, or turned down (a duplicate
    /// says nothing about wording).
    pub async fn emoji_verdicts(&self) -> Result<EmojiVerdicts, StoreError> {
        self.call(|conn| Ok(emoji_verdicts(conn)?)).await
    }

    /// Puts the defaults his data supports to use as house rules, each replacing the one it
    /// supersedes. A default that is already there with the same mode is left alone, with its
    /// counts brought up to date. Returns how many changed.
    pub async fn file_style_defaults(&self, derived: Vec<Derived>) -> Result<usize, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let mut filed = 0;
            for row in derived {
                let now = Utc::now();
                let current: Option<(i64, String, String)> = tx
                    .query_row(
                        "SELECT id, mode, text FROM rules
                         WHERE file = 'house' AND check_key = ?1 AND scope_kind = ?2
                           AND status = 'active'
                         ORDER BY id DESC LIMIT 1",
                        params![row.check_key, row.scope_kind],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                // Two live rules for one check and kind contradict each other: only the newest
                // stays.
                if let Some((newest, ..)) = &current {
                    tx.execute(
                        "UPDATE rules SET status = 'archived', merged_into = ?3, updated_at = ?4
                         WHERE file = 'house' AND check_key = ?1 AND scope_kind = ?2
                           AND status = 'active' AND id != ?3",
                        params![row.check_key, row.scope_kind, newest, now],
                    )?;
                }
                if let Some((id, mode, _)) = &current
                    && mode == row.mode.as_str()
                {
                    tx.execute(
                        "UPDATE rules SET text = ?2, updated_at = ?3 WHERE id = ?1",
                        params![id, row.text, now],
                    )?;
                    continue;
                }
                tx.execute(
                    "INSERT INTO rules (file, text, status, origin, check_key, mode, scope_kind,
                                        activated_at, updated_at)
                     VALUES ('house', ?1, 'active', 'own_posts', ?2, ?3, ?4, ?5, ?5)",
                    params![
                        row.text,
                        row.check_key,
                        row.mode.as_str(),
                        row.scope_kind,
                        now
                    ],
                )?;
                let id = tx.last_insert_rowid();
                if let Some((old, ..)) = &current {
                    tx.execute(
                        "UPDATE rules SET status = 'archived', merged_into = ?2, updated_at = ?3
                         WHERE id = ?1",
                        params![old, id, now],
                    )?;
                }
                let mut entry = Entry::note(
                    "derive",
                    "add",
                    format!("Your own posts set a style default: {}", row.text),
                );
                entry.rule_id = Some(id);
                entry.before = current.as_ref().map(|(_, _, text)| text.as_str());
                entry.after = Some(&row.text);
                ledger::record(&tx, &entry)?;
                filed += 1;
            }
            tx.commit()?;
            Ok(filed)
        })
        .await
    }
}

/// Counts the drafts he decided on that carry an emoji.
pub(super) fn emoji_verdicts(conn: &rusqlite::Connection) -> rusqlite::Result<EmojiVerdicts> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT d.text, {TOOK} FROM drafts d
         WHERE {TOOK} OR EXISTS (SELECT 1 FROM draft_events e WHERE e.draft_id = d.id
                                 AND e.kind = 'rejected'
                                 AND COALESCE(e.reason, '') NOT LIKE 'duplicate%')"
    ))?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut verdicts = EmojiVerdicts::default();
    for (text, took) in rows {
        if text.chars().any(is_emoji) {
            if took {
                verdicts.took += 1;
            } else {
                verdicts.turned_down += 1;
            }
        }
    }
    Ok(verdicts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn emoji(mode: Mode, text: &str) -> Derived {
        Derived {
            check_key: "emoji",
            scope_kind: "original".into(),
            mode,
            text: text.into(),
        }
    }

    #[tokio::test]
    async fn a_default_from_his_posts_is_used_at_once_and_replaces_the_one_before() {
        let store = Store::open_in_memory().unwrap();
        // His own originals start with a capital until his data says otherwise.
        let mut strict = Style::STRICT;
        strict.capital = Some((Mode::Block, true));
        assert_eq!(store.style_for("original").await.unwrap(), strict);
        assert_eq!(store.style_for("reply").await.unwrap(), Style::STRICT);

        let off = emoji(Mode::Off, "emoji are fine in originals (8 of 30)");
        assert_eq!(store.file_style_defaults(vec![off]).await.unwrap(), 1);
        assert_eq!(store.style_for("original").await.unwrap().emoji, Mode::Off);
        assert_eq!(store.style_for("reply").await.unwrap(), Style::STRICT);
        // The same default with new counts changes nothing but its text.
        let recounted = emoji(Mode::Off, "emoji are fine in originals (9 of 31)");
        assert_eq!(store.file_style_defaults(vec![recounted]).await.unwrap(), 0);
        // A different mode replaces it; the old row is archived, not deleted.
        let warn = emoji(Mode::Warn, "emoji in originals show no gain");
        assert_eq!(store.file_style_defaults(vec![warn]).await.unwrap(), 1);
        assert_eq!(store.style_for("original").await.unwrap().emoji, Mode::Warn);
        let rules = store.rules().await.unwrap();
        assert_eq!(rules.len(), 2);
        assert!(rules.iter().any(|rule| rule.status == "archived"
            && rule.text == "emoji are fine in originals (9 of 31)"));
        assert!(
            store.ledger(5).await.unwrap()[0]
                .summary
                .starts_with("Your own posts set a style default")
        );
    }

    #[tokio::test]
    async fn two_live_house_rules_for_one_check_are_cut_to_the_newest() {
        let store = Store::open_in_memory().unwrap();
        store
            .call(|conn| {
                for (mode, text) in [
                    ("off", "emoji are fine in originals"),
                    ("warn", "emoji show no gain"),
                ] {
                    conn.execute(
                        "INSERT INTO rules (file, text, status, origin, check_key, mode, scope_kind,
                             activated_at, updated_at)
                         VALUES ('house', ?1, 'active', 'own_posts', 'emoji', ?2, 'original',
                                 ?3, ?3)",
                        params![text, mode, Utc::now()],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        let again = emoji(Mode::Warn, "emoji show no gain (2 of 30)");
        store.file_style_defaults(vec![again]).await.unwrap();
        let live: Vec<_> = store
            .rules()
            .await
            .unwrap()
            .into_iter()
            .filter(|rule| rule.status == "active" && rule.text.contains("emoji"))
            .collect();
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].text, "emoji show no gain (2 of 30)");
    }

    #[tokio::test]
    async fn emoji_drafts_he_turned_down_are_counted_against_those_he_took() {
        let store = Store::open_in_memory().unwrap();
        store
            .call(|conn| {
                for (id, text) in [
                    (1, "launch day 🔥"),
                    (2, "another 🔥 one"),
                    (3, "plain"),
                    (4, "third 🔥"),
                ] {
                    conn.execute(
                        "INSERT INTO drafts (id, text, status, created_at)
                         VALUES (?1, ?2, 'rejected', ?3)",
                        params![id, text, Utc::now()],
                    )?;
                    conn.execute(
                        "INSERT INTO draft_events (draft_id, kind, original_text, created_at)
                         VALUES (?1, 'rejected', ?2, ?3)",
                        params![id, text, Utc::now()],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        let verdicts = store.emoji_verdicts().await.unwrap();
        assert_eq!((verdicts.took, verdicts.turned_down), (0, 3));
        assert!(verdicts.overrule());
    }

    #[tokio::test]
    async fn the_newest_profile_is_the_one_in_use() {
        let store = Store::open_in_memory().unwrap();
        assert!(store.live_voice().await.unwrap().is_none());
        store
            .save_voice("he writes short".into(), 31)
            .await
            .unwrap();
        let newer = store.save_voice("newer".into(), 41).await.unwrap();
        let live = store.live_voice().await.unwrap().unwrap();
        assert_eq!((live.id, live.text.as_str()), (newer, "newer"));
        // Built a moment ago from every measured post: no new one is due.
        assert!(!store.voice_due().await.unwrap());
    }
}
