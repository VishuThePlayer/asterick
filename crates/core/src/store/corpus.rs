//! The voice corpus: his own lines from X, X chats, `LinkedIn` and `WhatsApp`, the switch and the
//! review page's numbers for each source, and the lines the writers read. Only lines he sent are
//! stored; `engine::corpus` decides what may be kept.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::{OwnHandle, Store, StoreError};
use crate::engine::corpus::{self, Candidate, SOURCES, ToneProfile};
use crate::engine::voice::{self, Features};
use crate::privacy::NeverMention;

/// Lines shown per source on the review page.
const SAMPLE: usize = 8;
/// The newest lines the closest-line search reads.
const SEARCHED: i64 = 4_000;

/// A line as the review page shows it.
#[derive(Debug, Clone, Serialize)]
pub struct SampleLine {
    pub id: i64,
    pub text: String,
    pub context: Option<String>,
    pub added_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceView {
    pub source: String,
    pub tone: String,
    pub enabled: bool,
    pub lines: i64,
    pub last_run_at: Option<DateTime<Utc>>,
    pub last_added: Option<i64>,
    pub note: Option<String>,
    pub own_name: Option<String>,
    pub sample: Vec<SampleLine>,
}

/// A judge's try at telling his real line from a draft line.
#[derive(Debug, Clone, Serialize)]
pub struct VoiceCheck {
    pub at: DateTime<Utc>,
    pub tone: String,
    pub pairs: i64,
    pub correct: i64,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct VoicePanel {
    pub sources: Vec<SourceView>,
    pub profiles: Vec<ToneProfile>,
    pub check: Option<VoiceCheck>,
}

/// What a collection added.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Collected {
    /// Lines stored that were not there before.
    pub added: usize,
    /// Lines refused: a code, a secret, a never-mention term, or one he deleted before.
    pub skipped: usize,
}

fn insert(
    conn: &rusqlite::Connection,
    source: &str,
    lines: &[(String, Option<String>, Option<String>)],
    never: &NeverMention,
) -> rusqlite::Result<Collected> {
    let now = Utc::now();
    let mut done = Collected::default();
    for (text, context, origin) in lines {
        let Some(text) = corpus::clean_line(text, never) else {
            done.skipped += 1;
            continue;
        };
        let deleted: bool = conn
            .query_row(
                "SELECT 1 FROM voice_deleted WHERE source = ?1 AND hash = ?2",
                params![source, voice::hash(&text)],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if deleted {
            done.skipped += 1;
            continue;
        }
        let stored = corpus::stored(
            source,
            text,
            context
                .as_deref()
                .and_then(|context| corpus::clean_context(context, never)),
        );
        let features = serde_json::to_string(&stored.features).unwrap_or_default();
        let changed = conn.execute(
            "INSERT OR IGNORE INTO voice_corpus (source, tone, text, context, features, origin, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                source,
                stored.tone,
                stored.text,
                stored.context,
                features,
                origin,
                now
            ],
        )?;
        done.added += changed;
    }
    Ok(done)
}

fn note_run(
    conn: &rusqlite::Connection,
    source: &str,
    added: usize,
    note: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE voice_sources SET last_run_at = ?2, last_added = ?3, note = ?4 WHERE source = ?1",
        params![source, Utc::now(), i64::try_from(added).unwrap_or(0), note],
    )?;
    Ok(())
}

fn invalid(source: &str) -> StoreError {
    StoreError::Invalid(format!("{source:?} is not a voice source"))
}

impl Store {
    /// Whether lines from `source` are collected and used.
    pub async fn voice_source_on(&self, source: &str) -> Result<bool, StoreError> {
        let source = source.to_owned();
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT enabled FROM voice_sources WHERE source = ?1",
                    [source],
                    |row| row.get(0),
                )
                .optional()?
                .unwrap_or(false))
        })
        .await
    }

    pub async fn set_voice_source(&self, source: String, enabled: bool) -> Result<(), StoreError> {
        if !corpus::is_source(&source) {
            return Err(invalid(&source));
        }
        self.call(move |conn| {
            conn.execute(
                "UPDATE voice_sources SET enabled = ?2 WHERE source = ?1",
                params![source, enabled],
            )?;
            Ok(())
        })
        .await
    }

    /// The name he goes by in exports of `source` (`WhatsApp`, `LinkedIn`), or his X account id for
    /// `x_dm`.
    pub async fn set_voice_name(&self, source: String, name: String) -> Result<(), StoreError> {
        if !corpus::is_source(&source) {
            return Err(invalid(&source));
        }
        self.call(move |conn| {
            conn.execute(
                "UPDATE voice_sources SET own_name = NULLIF(?2, '') WHERE source = ?1",
                params![source, name.trim()],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn voice_name(&self, source: &str) -> Result<Option<String>, StoreError> {
        let source = source.to_owned();
        self.call(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT own_name FROM voice_sources WHERE source = ?1",
                    [source],
                    |row| row.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten()
                .filter(|name| !name.trim().is_empty()))
        })
        .await
    }

    /// Whether a file of the imports folder (by name, size and time) has not been read yet.
    pub async fn import_is_new(&self, key: String) -> Result<bool, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .query_row("SELECT 1 FROM voice_imports WHERE key = ?1", [key], |_| {
                    Ok(())
                })
                .optional()?
                .is_none())
        })
        .await
    }

    pub async fn import_done(&self, key: String, added: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT OR REPLACE INTO voice_imports (key, at, added) VALUES (?1, ?2, ?3)",
                params![key, Utc::now(), added],
            )?;
            Ok(())
        })
        .await
    }

    /// Stores lines he sent in `source`: (text, what he answered). Whatever may not be kept is
    /// counted as skipped. Records the run on the review page.
    pub async fn add_voice_lines(
        &self,
        source: String,
        lines: Vec<(String, Option<String>)>,
        never: NeverMention,
        note: String,
    ) -> Result<Collected, StoreError> {
        if !corpus::is_source(&source) {
            return Err(invalid(&source));
        }
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let rows: Vec<_> = lines
                .into_iter()
                .map(|(text, context)| (text, context, None))
                .collect();
            let done = insert(&tx, &source, &rows, &never)?;
            note_run(&tx, &source, done.added, &note)?;
            tx.commit()?;
            Ok(done)
        })
        .await
    }

    /// Copies his own X posts and replies into the corpus: posts he wrote himself, never one
    /// Asterick wrote or autopilot sent. A reply keeps the post it answered as context.
    pub async fn copy_x_lines(
        &self,
        own: OwnHandle,
        never: NeverMention,
    ) -> Result<Collected, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let mut total = Collected::default();
            let mut statement = tx.prepare(
                "SELECT p.id, p.text, o.kind,
                        (SELECT q.text FROM posts q WHERE q.id = p.reply_to_id)
                 FROM post_outcomes o JOIN posts p ON p.id = o.post_id
                 WHERE o.writer = 'him' AND o.autopilot = 0 AND p.handle = ?1 COLLATE NOCASE
                 ORDER BY p.created_at",
            )?;
            let rows = statement
                .query_map([own.as_str()], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(statement);
            for (source, switch) in [("x_post", false), ("x_reply", true)] {
                let on: bool = tx.query_row(
                    "SELECT enabled FROM voice_sources WHERE source = ?1",
                    [source],
                    |row| row.get(0),
                )?;
                if !on {
                    continue;
                }
                let lines: Vec<_> = rows
                    .iter()
                    .filter(|(_, _, kind, _)| (kind == "reply") == switch)
                    .map(|(id, text, _, parent)| {
                        (without_mentions(text), parent.clone(), Some(id.clone()))
                    })
                    .collect();
                let done = insert(&tx, source, &lines, &never)?;
                note_run(&tx, source, done.added, "copied from your stored posts")?;
                total.added += done.added;
                total.skipped += done.skipped;
            }
            drop(rows);
            tx.commit()?;
            Ok(total)
        })
        .await
    }

    pub async fn delete_voice_line(&self, id: i64) -> Result<(), StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let found: Option<(String, String)> = tx
                .query_row(
                    "SELECT source, text FROM voice_corpus WHERE id = ?1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            if let Some((source, text)) = found {
                tx.execute(
                    "INSERT OR IGNORE INTO voice_deleted (source, hash) VALUES (?1, ?2)",
                    params![source, voice::hash(&text)],
                )?;
                tx.execute("DELETE FROM voice_corpus WHERE id = ?1", [id])?;
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    /// Deletes every line of a source and turns it off, so nothing comes back on its own.
    pub async fn delete_voice_source(&self, source: String) -> Result<usize, StoreError> {
        if !corpus::is_source(&source) {
            return Err(invalid(&source));
        }
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let removed = tx.execute("DELETE FROM voice_corpus WHERE source = ?1", [&source])?;
            tx.execute(
                "UPDATE voice_sources SET enabled = 0, last_added = NULL, note = 'deleted' WHERE source = ?1",
                [&source],
            )?;
            tx.commit()?;
            Ok(removed)
        })
        .await
    }

    /// Per source: switch, counts and a sample; per tone: the style profile; the last check.
    pub async fn voice_panel(&self) -> Result<VoicePanel, StoreError> {
        let (sources, lines, check) = self
            .call(|conn| {
                let counts: HashMap<String, i64> = conn
                    .prepare("SELECT source, COUNT(*) FROM voice_corpus GROUP BY source")?
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()?;
                let mut sources = Vec::new();
                for source in SOURCES {
                    let mut view = conn.query_row(
                        "SELECT enabled, last_run_at, last_added, note, own_name
                         FROM voice_sources WHERE source = ?1",
                        [source],
                        |row| {
                            Ok(SourceView {
                                source: source.to_owned(),
                                tone: corpus::tone_of(source).to_owned(),
                                enabled: row.get(0)?,
                                lines: 0,
                                last_run_at: row.get(1)?,
                                last_added: row.get(2)?,
                                note: row.get(3)?,
                                own_name: row.get(4)?,
                                sample: Vec::new(),
                            })
                        },
                    )?;
                    view.lines = counts.get(source).copied().unwrap_or(0);
                    view.sample = conn
                        .prepare(
                            "SELECT id, text, context, added_at FROM voice_corpus
                             WHERE source = ?1 ORDER BY RANDOM() LIMIT ?2",
                        )?
                        .query_map(params![source, SAMPLE], |row| {
                            Ok(SampleLine {
                                id: row.get(0)?,
                                text: row.get(1)?,
                                context: row.get(2)?,
                                added_at: row.get(3)?,
                            })
                        })?
                        .collect::<rusqlite::Result<_>>()?;
                    sources.push(view);
                }
                let lines: Vec<(String, String, String)> = conn
                    .prepare(
                        "SELECT c.tone, c.text, c.features FROM voice_corpus c
                         JOIN voice_sources s ON s.source = c.source WHERE s.enabled = 1",
                    )?
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                    .collect::<rusqlite::Result<_>>()?;
                let check = conn
                    .query_row(
                        "SELECT at, tone, pairs, correct, note FROM voice_checks
                         ORDER BY id DESC LIMIT 1",
                        [],
                        |row| {
                            Ok(VoiceCheck {
                                at: row.get(0)?,
                                tone: row.get(1)?,
                                pairs: row.get(2)?,
                                correct: row.get(3)?,
                                note: row.get(4)?,
                            })
                        },
                    )
                    .optional()?;
                Ok((sources, lines, check))
            })
            .await?;
        let mut by_tone: HashMap<String, Vec<(String, Features)>> = HashMap::new();
        for (tone, text, features) in lines {
            by_tone
                .entry(tone)
                .or_default()
                .push((text, serde_json::from_str(&features).unwrap_or_default()));
        }
        let mut profiles: Vec<ToneProfile> = by_tone
            .iter()
            .filter_map(|(tone, lines)| corpus::tone_profile(tone, lines))
            .collect();
        profiles.sort_by_key(|profile| profile.tone != corpus::X_TONE);
        Ok(VoicePanel {
            sources,
            profiles,
            check,
        })
    }

    /// The lines of his the writers may read, oldest first so a tie goes to the newest.
    pub async fn voice_candidates(&self) -> Result<Vec<Candidate>, StoreError> {
        self.call(|conn| {
            let mut rows = conn
                .prepare(
                    "SELECT c.tone, c.text, c.context FROM voice_corpus c
                     JOIN voice_sources s ON s.source = c.source
                     WHERE s.enabled = 1 ORDER BY c.id DESC LIMIT ?1",
                )?
                .query_map([SEARCHED], |row| {
                    Ok(Candidate {
                        tone: row.get(0)?,
                        text: row.get(1)?,
                        context: row.get(2)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows.reverse();
            Ok(rows)
        })
        .await
    }

    /// X public lines of his for the check, newest first.
    pub async fn voice_lines_of(
        &self,
        tone: &str,
        limit: usize,
    ) -> Result<Vec<String>, StoreError> {
        let tone = tone.to_owned();
        self.call(move |conn| {
            Ok(conn
                .prepare(
                    "SELECT c.text FROM voice_corpus c
                     JOIN voice_sources s ON s.source = c.source
                     WHERE s.enabled = 1 AND c.tone = ?1 ORDER BY c.id DESC LIMIT ?2",
                )?
                .query_map(
                    params![tone, i64::try_from(limit).unwrap_or(i64::MAX)],
                    |row| row.get(0),
                )?
                .collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    pub async fn record_voice_check(
        &self,
        tone: String,
        pairs: usize,
        correct: usize,
        note: String,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO voice_checks (at, tone, pairs, correct, note) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    Utc::now(),
                    tone,
                    i64::try_from(pairs).unwrap_or(0),
                    i64::try_from(correct).unwrap_or(0),
                    note
                ],
            )?;
            Ok(())
        })
        .await
    }

    /// Drafts Asterick wrote that went out as written, newest first: the lines a judge must tell
    /// from his.
    pub async fn asterick_lines(&self, limit: usize) -> Result<Vec<String>, StoreError> {
        self.call(move |conn| {
            Ok(conn
                .prepare(
                    "SELECT p.text FROM post_outcomes o JOIN posts p ON p.id = o.post_id
                     WHERE o.writer = 'asterick' ORDER BY p.created_at DESC LIMIT ?1",
                )?
                .query_map([i64::try_from(limit).unwrap_or(i64::MAX)], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?)
        })
        .await
    }
}

/// A reply starts with the handles it answers; they are not how he talks.
fn without_mentions(text: &str) -> String {
    let mut words = text.split_whitespace().peekable();
    while words.peek().is_some_and(|word| word.starts_with('@')) {
        words.next();
    }
    words.collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn never() -> NeverMention {
        NeverMention::new(Vec::<String>::new())
    }

    #[tokio::test]
    async fn lines_are_counted_per_source_deleted_for_good_and_switched_off() {
        let store = Store::open_in_memory().unwrap();
        let lines = vec![
            (
                "yeah that works for me".to_owned(),
                Some("can we ship friday".to_owned()),
            ),
            ("your otp is 123456".to_owned(), None),
            ("yeah that works for me".to_owned(), None),
        ];
        let done = store
            .add_voice_lines("whatsapp".into(), lines.clone(), never(), "test".into())
            .await
            .unwrap();
        assert_eq!(
            done,
            Collected {
                added: 1,
                skipped: 1
            }
        );
        let panel = store.voice_panel().await.unwrap();
        let whatsapp = panel
            .sources
            .iter()
            .find(|s| s.source == "whatsapp")
            .unwrap();
        assert_eq!(whatsapp.lines, 1);
        assert!(whatsapp.enabled);
        assert_eq!(
            whatsapp.sample[0].context.as_deref(),
            Some("can we ship friday")
        );

        // A line he deletes does not come back when the source is read again.
        store
            .delete_voice_line(whatsapp.sample[0].id)
            .await
            .unwrap();
        let again = store
            .add_voice_lines("whatsapp".into(), lines, never(), "again".into())
            .await
            .unwrap();
        assert_eq!(again.added, 0);

        store
            .set_voice_source("whatsapp".into(), false)
            .await
            .unwrap();
        assert!(!store.voice_source_on("whatsapp").await.unwrap());
        assert!(store.set_voice_source("nope".into(), true).await.is_err());
    }

    #[tokio::test]
    async fn an_off_source_is_not_read_by_the_writers() {
        let store = Store::open_in_memory().unwrap();
        store
            .add_voice_lines(
                "linkedin".into(),
                vec![("sounds good, thanks".into(), None)],
                never(),
                String::new(),
            )
            .await
            .unwrap();
        assert_eq!(store.voice_candidates().await.unwrap().len(), 1);
        store
            .set_voice_source("linkedin".into(), false)
            .await
            .unwrap();
        assert_eq!(store.voice_candidates().await.unwrap().len(), 0);
        assert_eq!(
            store.delete_voice_source("linkedin".into()).await.unwrap(),
            1
        );
    }

    #[test]
    fn a_reply_loses_the_handles_it_starts_with() {
        assert_eq!(without_mentions("@a @b nice one @c"), "nice one @c");
    }
}
