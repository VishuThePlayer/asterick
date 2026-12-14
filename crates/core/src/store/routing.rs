//! Routes the owner changed in the app, the local-model switch, every change as a revision (the
//! backup and the undo source), and measured model scores.

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

use super::{Store, StoreError};
use crate::model::Purpose;

/// Everything the app sets about routing, as a revision stores it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutingSnapshot {
    pub overrides: BTreeMap<Purpose, Vec<String>>,
    pub local_off: bool,
}

/// What is stored now, and the revision it came from (0 before the first change).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SavedRouting {
    pub revision: i64,
    pub snapshot: RoutingSnapshot,
}

impl SavedRouting {
    #[must_use]
    pub fn overrides(&self) -> HashMap<Purpose, Vec<String>> {
        self.snapshot
            .overrides
            .iter()
            .map(|(task, steps)| (*task, steps.clone()))
            .collect()
    }
}

/// One change, never edited.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RouteRevision {
    pub id: i64,
    pub at: DateTime<Utc>,
    pub source: String,
    pub note: Option<String>,
    pub before: RoutingSnapshot,
    pub after: RoutingSnapshot,
}

/// How a save went: written as a new revision, or refused because another came first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Saved {
    Written(i64),
    /// The revision the caller started from is no longer the latest; this one is.
    Stale(i64),
}

/// One measured score of a model for one kind of work.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Score {
    pub value: f64,
    /// The work measured: `reply`, `quote`, `post`, `judge`.
    pub kind: String,
    pub measured_on: NaiveDate,
    pub drafts: Option<i64>,
    pub source: String,
}

/// The bake-off of 2026-12-13, replies panel (`docs/design/model-bakeoff.md`, three drafts each).
/// Neon was measured through Relay; the same score stands for the direct step.
const BAKEOFF: [(&str, f64); 6] = [
    ("relay:claude:opus", 6.15),
    ("relay:claude:sonnet", 6.0),
    ("relay:gemini-web:Neon", 5.92),
    ("comma:gemini-web:Neon", 5.92),
    ("openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", 5.48),
    ("groq:openai/gpt-oss-120b", 3.35),
];

fn latest_revision(tx: &Transaction<'_>) -> rusqlite::Result<i64> {
    tx.query_row(
        "SELECT COALESCE(MAX(id), 0) FROM route_revisions",
        [],
        |row| row.get(0),
    )
}

fn read_snapshot(conn: &rusqlite::Connection) -> Result<RoutingSnapshot, StoreError> {
    let mut statement = conn.prepare_cached("SELECT task, steps FROM route_overrides")?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut overrides = BTreeMap::new();
    for (task, steps) in rows {
        // A job this build does not know (a newer database) is left alone, not an error.
        let Ok(task) = serde_json::from_value::<Purpose>(serde_json::Value::String(task)) else {
            continue;
        };
        overrides.insert(task, serde_json::from_str(&steps)?);
    }
    let local_off = conn
        .query_row(
            "SELECT value FROM routing_flags WHERE name = 'local_off'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .is_some_and(|value| value == "1");
    Ok(RoutingSnapshot {
        overrides,
        local_off,
    })
}

/// A revision row as read, its two states still JSON.
type RevisionRow = (i64, DateTime<Utc>, String, Option<String>, String, String);

fn revision_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RevisionRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
    ))
}

fn to_revision(
    (id, at, source, note, before, after): RevisionRow,
) -> Result<RouteRevision, StoreError> {
    Ok(RouteRevision {
        id,
        at,
        source,
        note,
        before: serde_json::from_str(&before)?,
        after: serde_json::from_str(&after)?,
    })
}

impl Store {
    /// The overrides and the switch as stored, and the latest revision.
    pub async fn routing(&self) -> Result<SavedRouting, StoreError> {
        self.call(|conn| {
            let tx = conn.transaction()?;
            let revision = latest_revision(&tx)?;
            let snapshot = read_snapshot(&tx)?;
            Ok(SavedRouting { revision, snapshot })
        })
        .await
    }

    /// Replaces the overrides and the switch with `after` and writes the change as a revision
    /// holding both states, in one transaction. `base` is the revision the caller started from;
    /// when another was written since, nothing is written.
    pub async fn save_routing(
        &self,
        base: Option<i64>,
        after: RoutingSnapshot,
        source: String,
        note: Option<String>,
    ) -> Result<Saved, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let latest = latest_revision(&tx)?;
            if base.is_some_and(|base| base != latest) {
                return Ok(Saved::Stale(latest));
            }
            let before = read_snapshot(&tx)?;
            tx.execute("DELETE FROM route_overrides", [])?;
            for (task, steps) in &after.overrides {
                tx.execute(
                    "INSERT INTO route_overrides (task, steps) VALUES (?1, ?2)",
                    params![task.as_str(), serde_json::to_string(steps)?],
                )?;
            }
            tx.execute(
                "INSERT INTO routing_flags (name, value) VALUES ('local_off', ?1)
                 ON CONFLICT (name) DO UPDATE SET value = excluded.value",
                [if after.local_off { "1" } else { "0" }],
            )?;
            tx.execute(
                "INSERT INTO route_revisions (at, source, note, before, after)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    Utc::now(),
                    source,
                    note,
                    serde_json::to_string(&before)?,
                    serde_json::to_string(&after)?,
                ],
            )?;
            let id = tx.last_insert_rowid();
            tx.commit()?;
            Ok(Saved::Written(id))
        })
        .await
    }

    /// The latest changes, newest first.
    pub async fn route_revisions(&self, limit: usize) -> Result<Vec<RouteRevision>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, at, source, note, before, after FROM route_revisions
                 ORDER BY id DESC LIMIT ?1",
            )?;
            let rows = statement
                .query_map([i64::try_from(limit).unwrap_or(i64::MAX)], revision_row)?
                .collect::<Result<Vec<_>, _>>()?;
            rows.into_iter().map(to_revision).collect()
        })
        .await
    }

    pub async fn route_revision(&self, id: i64) -> Result<Option<RouteRevision>, StoreError> {
        self.call(move |conn| {
            let row = conn
                .query_row(
                    "SELECT id, at, source, note, before, after FROM route_revisions WHERE id = ?1",
                    [id],
                    revision_row,
                )
                .optional()?;
            row.map(to_revision).transpose()
        })
        .await
    }

    /// The latest score of each model for each kind of work, by step.
    pub async fn model_scores(&self) -> Result<HashMap<String, Vec<Score>>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(
                "SELECT step, kind, score, drafts, measured_on, source FROM model_scores s
                 WHERE measured_on = (SELECT MAX(measured_on) FROM model_scores l
                                      WHERE l.step = s.step AND l.kind = s.kind)
                 ORDER BY step, kind",
            )?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        Score {
                            kind: row.get(1)?,
                            value: row.get(2)?,
                            drafts: row.get(3)?,
                            measured_on: row.get(4)?,
                            source: row.get(5)?,
                        },
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let mut scores: HashMap<String, Vec<Score>> = HashMap::new();
            for (step, score) in rows {
                scores.entry(step).or_default().push(score);
            }
            Ok(scores)
        })
        .await
    }

    /// Writes one measured score; a second score for the same step, work and day replaces it.
    pub async fn record_score(&self, step: String, score: Score) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO model_scores (step, kind, score, drafts, measured_on, source)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (step, kind, measured_on) DO UPDATE
                 SET score = excluded.score, drafts = excluded.drafts, source = excluded.source",
                params![
                    step,
                    score.kind,
                    score.value,
                    score.drafts,
                    score.measured_on,
                    score.source
                ],
            )?;
            Ok(())
        })
        .await
    }

    /// The reply scores of the 2026-12-13 bake-off, once. Returns whether any row was new.
    pub async fn seed_scores(&self) -> Result<bool, StoreError> {
        self.call(|conn| {
            let mut added = 0;
            for (step, score) in BAKEOFF {
                added += conn.execute(
                    "INSERT OR IGNORE INTO model_scores (step, kind, score, drafts, measured_on, source)
                     VALUES (?1, 'reply', ?2, 3, '2026-12-13', 'bake-off 2026-12-13')",
                    params![step, score],
                )?;
            }
            Ok(added > 0)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(reply: &[&str], local_off: bool) -> RoutingSnapshot {
        RoutingSnapshot {
            overrides: BTreeMap::from([(
                Purpose::Reply,
                reply.iter().map(|&step| step.to_owned()).collect(),
            )]),
            local_off,
        }
    }

    #[tokio::test]
    async fn a_change_writes_the_before_and_after() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.routing().await.unwrap(), SavedRouting::default());
        let first = snapshot(&["gemini:gemini-3.5-flash"], false);
        let Saved::Written(id) = store
            .save_routing(Some(0), first.clone(), "manual".into(), None)
            .await
            .unwrap()
        else {
            panic!("not written");
        };
        let saved = store.routing().await.unwrap();
        assert_eq!((saved.revision, &saved.snapshot), (id, &first));
        let second = snapshot(&["relay:claude:sonnet"], true);
        store
            .save_routing(
                Some(id),
                second.clone(),
                "local-off".into(),
                Some("why".into()),
            )
            .await
            .unwrap();
        let revision = store.route_revision(id + 1).await.unwrap().unwrap();
        assert_eq!((revision.before, revision.after), (first, second));
        assert_eq!(revision.note.as_deref(), Some("why"));
        // A save from the old revision is refused and writes nothing.
        let stale = store
            .save_routing(Some(id), RoutingSnapshot::default(), "manual".into(), None)
            .await
            .unwrap();
        assert_eq!(stale, Saved::Stale(id + 1));
        assert!(store.routing().await.unwrap().snapshot.local_off);
    }

    #[tokio::test]
    async fn revisions_are_newest_first() {
        let store = Store::open_in_memory().unwrap();
        for steps in [["glm"], ["gemini:gemini-3.5-flash"], ["relay:claude:haiku"]] {
            store
                .save_routing(None, snapshot(&steps, false), "manual".into(), None)
                .await
                .unwrap();
        }
        let ids: Vec<i64> = store
            .route_revisions(2)
            .await
            .unwrap()
            .iter()
            .map(|revision| revision.id)
            .collect();
        assert_eq!(ids, [3, 2]);
    }

    #[tokio::test]
    async fn an_unmeasured_model_has_no_score() {
        let store = Store::open_in_memory().unwrap();
        assert!(store.seed_scores().await.unwrap());
        assert!(!store.seed_scores().await.unwrap(), "seeded once");
        let scores = store.model_scores().await.unwrap();
        assert!(!scores.contains_key("gemini:gemini-3.5-flash"));
        let sonnet = &scores["relay:claude:sonnet"][0];
        assert!((sonnet.value - 6.0).abs() < f64::EPSILON);
        assert_eq!(sonnet.kind, "reply");
        // A newer measurement is the one shown.
        let newer = Score {
            value: 5.5,
            kind: "reply".into(),
            measured_on: NaiveDate::from_ymd_opt(2026, 12, 20).unwrap(),
            drafts: Some(6),
            source: "bench".into(),
        };
        store
            .record_score("relay:claude:sonnet".into(), newer.clone())
            .await
            .unwrap();
        assert_eq!(
            store.model_scores().await.unwrap()["relay:claude:sonnet"],
            [newer]
        );
    }
}
