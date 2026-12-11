//! The frozen eval set and the runs that score a candidate against what is live.

use std::fmt::Write as _;

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{Store, StoreError};

/// The set is cut once; a second set waits for 100 more of his posts.
pub const SET_VERSION: i64 = 1;
/// Positive cases in the set: his own reactions first, then drafts he accepted.
const POSITIVES: usize = 24;
/// His own reactions in it: replies and quotes with the post they answered, at most this many.
const OWN_CASES: usize = 18;
const OWN_QUOTES: usize = 10;
/// Rejected drafts, for the reviewer check.
const NEGATIVES: usize = 6;

/// What the writer would have seen.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Input {
    /// `reply` or `quote` for his reactions; `original` or `quote` for a story's drafts.
    pub kind: String,
    /// His reactions: the post he answered.
    #[serde(default)]
    pub handle: String,
    #[serde(default)]
    pub text: String,
    /// Lines about what the post shows, ready for the prompt.
    #[serde(default)]
    pub extra: String,
    /// Drafts: the story's source text, and the format the draft had.
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub format: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EvalCase {
    pub id: i64,
    pub set_version: i64,
    /// `own`: his hand-written post; `draft`: a draft he accepted, or a rejected one.
    pub origin: String,
    pub input: Input,
    pub gold_text: String,
    pub gold_pct: Option<f64>,
    pub negative: bool,
    pub reason: Option<String>,
    pub source_post_id: Option<String>,
}

fn case_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<EvalCase> {
    let input: String = row.get(3)?;
    Ok(EvalCase {
        id: row.get(0)?,
        set_version: row.get(1)?,
        origin: row.get(2)?,
        input: serde_json::from_str(&input).unwrap_or(Input {
            kind: "reply".into(),
            handle: String::new(),
            text: input,
            extra: String::new(),
            source: String::new(),
            format: None,
        }),
        gold_text: row.get(4)?,
        gold_pct: row.get(5)?,
        negative: row.get(6)?,
        reason: row.get(7)?,
        source_post_id: row.get(8)?,
    })
}

/// How many cases a freeze made.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Frozen {
    pub positives: usize,
    pub negatives: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct EvalRunRow {
    pub id: i64,
    pub set_version: i64,
    pub started_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    pub voice_id: Option<i64>,
    pub generator: String,
    pub judge: String,
    pub wins_a: i64,
    pub wins_b: i64,
    pub ties: i64,
    /// `pass`, `fail`, `waiting` or `error`; null while it runs.
    pub verdict: Option<String>,
    pub results: Option<serde_json::Value>,
}

/// What a run ends with.
#[derive(Debug, Clone)]
pub struct Finished {
    pub wins_a: usize,
    pub wins_b: usize,
    pub ties: usize,
    pub verdict: &'static str,
    pub results: serde_json::Value,
}

impl Store {
    /// The cases of a set, positives first.
    pub async fn eval_cases(&self, set_version: i64) -> Result<Vec<EvalCase>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, set_version, origin, prompt_input, gold_text, gold_pct, negative, reason,
                        source_post_id
                 FROM eval_cases WHERE set_version = ?1 ORDER BY negative, id",
            )?;
            let rows = statement.query_map([set_version], case_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Cuts set 1 from his accepted outputs, once. The posts in it keep their `eval_case` mark;
    /// a second call changes nothing. His posts are leave-one-out for the test, not hidden from
    /// the writer: he has too few to spare them.
    pub async fn freeze_eval_set(&self) -> Result<Frozen, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let existing: i64 = tx.query_row(
                "SELECT COUNT(*) FROM eval_cases WHERE set_version = ?1",
                [SET_VERSION],
                |row| row.get(0),
            )?;
            if existing > 0 {
                let negatives: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM eval_cases WHERE set_version = ?1 AND negative = 1",
                    [SET_VERSION],
                    |row| row.get(0),
                )?;
                return Ok(Frozen {
                    positives: usize::try_from(existing - negatives).unwrap_or_default(),
                    negatives: usize::try_from(negatives).unwrap_or_default(),
                });
            }
            let mut frozen = Frozen::default();
            let own = own_reactions(&tx)?;
            let quotes: Vec<&Reaction> = own.iter().filter(|r| r.kind == "quote").collect();
            let replies: Vec<&Reaction> = own.iter().filter(|r| r.kind == "reply").collect();
            let quotes = spread(&quotes, OWN_QUOTES.min(quotes.len()));
            let replies = spread(&replies, (OWN_CASES - quotes.len()).min(replies.len()));
            let now = Utc::now();
            for reaction in quotes.into_iter().chain(replies) {
                tx.execute(
                    "INSERT INTO eval_cases (set_version, kind, origin, prompt_input, gold_text,
                         gold_pct, negative, source_post_id, frozen_at)
                     VALUES (?1, ?2, 'own', ?3, ?4, ?5, 0, ?6, ?7)",
                    params![
                        SET_VERSION,
                        reaction.kind,
                        serde_json::to_string(&reaction.input).unwrap_or_default(),
                        reaction.text,
                        reaction.pct,
                        reaction.post_id,
                        now,
                    ],
                )?;
                tx.execute(
                    "UPDATE own_post_features SET eval_case = 1 WHERE post_id = ?1",
                    [&reaction.post_id],
                )?;
                frozen.positives += 1;
            }
            // Drafts he accepted fill what his own reactions leave of the 24.
            let drafts = POSITIVES.saturating_sub(frozen.positives);
            for draft in accepted_drafts(&tx, false, drafts)? {
                insert_draft_case(&tx, &draft, now)?;
                frozen.positives += 1;
            }
            for draft in accepted_drafts(&tx, true, NEGATIVES)? {
                insert_draft_case(&tx, &draft, now)?;
                frozen.negatives += 1;
            }
            tx.commit()?;
            Ok(frozen)
        })
        .await
    }

    pub async fn start_eval_run(
        &self,
        voice_id: Option<i64>,
        generator: String,
        judge: String,
    ) -> Result<i64, StoreError> {
        self.call(move |conn| {
            conn.execute(
                "INSERT INTO eval_runs (set_version, started_at, voice_id, generator, judge)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![SET_VERSION, Utc::now(), voice_id, generator, judge],
            )?;
            Ok(conn.last_insert_rowid())
        })
        .await
    }

    pub async fn finish_eval_run(&self, id: i64, finished: Finished) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE eval_runs SET finished_at = ?2, wins_a = ?3, wins_b = ?4, ties = ?5,
                     verdict = ?6, results = ?7
                 WHERE id = ?1",
                params![
                    id,
                    Utc::now(),
                    finished.wins_a,
                    finished.wins_b,
                    finished.ties,
                    finished.verdict,
                    finished.results.to_string(),
                ],
            )?;
            Ok(())
        })
        .await
    }

    /// The newest runs first.
    pub async fn eval_runs(&self, limit: usize) -> Result<Vec<EvalRunRow>, StoreError> {
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT id, set_version, started_at, finished_at, voice_id, generator, judge,
                        wins_a, wins_b, ties, verdict, results
                 FROM eval_runs ORDER BY id DESC LIMIT ?1",
            )?;
            let rows = statement.query_map([limit], |row| {
                let results: Option<String> = row.get(11)?;
                Ok(EvalRunRow {
                    id: row.get(0)?,
                    set_version: row.get(1)?,
                    started_at: row.get(2)?,
                    finished_at: row.get(3)?,
                    voice_id: row.get(4)?,
                    generator: row.get(5)?,
                    judge: row.get(6)?,
                    wins_a: row.get(7)?,
                    wins_b: row.get(8)?,
                    ties: row.get(9)?,
                    verdict: row.get(10)?,
                    results: results.and_then(|text| serde_json::from_str(&text).ok()),
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// A candidate waits for its first decided run: a voice profile or house rules that no run
    /// has passed or failed yet.
    pub async fn eval_waiting(&self) -> Result<bool, StoreError> {
        self.call(|conn| {
            let voice: bool = conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM voice_profiles v WHERE v.status = 'candidate'
                    AND NOT EXISTS (SELECT 1 FROM eval_runs e
                                    WHERE e.voice_id = v.id AND e.verdict IN ('pass', 'fail')))",
                [],
                |row| row.get(0),
            )?;
            Ok(voice)
        })
        .await
    }
}

/// One of his reactions with the post it answered.
struct Reaction {
    post_id: String,
    kind: String,
    text: String,
    pct: Option<f64>,
    input: Input,
}

fn own_reactions(conn: &Connection) -> rusqlite::Result<Vec<Reaction>> {
    let mut statement = conn.prepare(
        "SELECT f.post_id, f.kind, p.text, f.pct, q.handle, q.text, q.images, q.media_type,
                q.quoted_handle, q.quoted_text
         FROM own_post_features f
         JOIN posts p ON p.id = f.post_id
         JOIN posts q ON q.id = CASE f.kind WHEN 'reply' THEN p.reply_to_id
                                            WHEN 'quote' THEN p.quoted_id END
         WHERE f.kind IN ('reply', 'quote') AND TRIM(q.text) != ''
         ORDER BY COALESCE(f.pct, 50), f.post_id",
    )?;
    let rows = statement.query_map([], |row| {
        let kind: String = row.get(1)?;
        let images: String = row.get(6)?;
        let media: Option<String> = row.get(7)?;
        let quoted: Option<String> = row.get(9)?;
        let mut extra = String::new();
        if let Some(quoted) = quoted.filter(|text| !text.is_empty()) {
            let who: Option<String> = row.get(8)?;
            let _ = write!(
                extra,
                "\nQUOTED POST by @{}:\n{quoted}",
                who.as_deref().unwrap_or("someone")
            );
        }
        if images != "[]" {
            extra.push_str("\nNOTE: the post has a picture you cannot see. Make no claim about what it shows.");
        } else if matches!(media.as_deref(), Some("video" | "gif")) {
            extra.push_str("\nNOTE: the post has a video or GIF you cannot see. Make no claim about what it shows.");
        }
        Ok(Reaction {
            post_id: row.get(0)?,
            kind: kind.clone(),
            text: row.get(2)?,
            pct: row.get(3)?,
            input: Input {
                kind,
                handle: row.get(4)?,
                text: row.get(5)?,
                extra,
                source: String::new(),
                format: None,
            },
        })
    })?;
    rows.collect()
}

/// `count` items spread evenly over a list sorted by percentile, so ordinary posts are in it
/// beside the best.
fn spread<'a>(sorted: &[&'a Reaction], count: usize) -> Vec<&'a Reaction> {
    if count == 0 || sorted.is_empty() {
        return Vec::new();
    }
    if count >= sorted.len() {
        return sorted.to_vec();
    }
    (0..count)
        .map(|i| sorted[i * (sorted.len() - 1) / (count - 1).max(1)])
        .collect()
}

struct DraftCase {
    id: i64,
    text: String,
    input: Input,
    reason: Option<String>,
    negative: bool,
}

/// Drafts he accepted unedited, or rejected, with the story source they were written from.
fn accepted_drafts(
    conn: &Connection,
    rejected: bool,
    limit: usize,
) -> rusqlite::Result<Vec<DraftCase>> {
    let status = if rejected {
        "('rejected')"
    } else {
        "('approved', 'posted')"
    };
    // Rejected drafts come from different stories, so the reviewer is tried on different
    // sources; accepted ones are what he took, however many a story gave.
    let group = if rejected { "d.story_id" } else { "d.id" };
    let mut statement = conn.prepare(&format!(
        "SELECT MAX(d.id), d.text, d.hook_type, d.story_id,
                (SELECT reason FROM draft_events WHERE draft_id = d.id AND kind = 'rejected'
                 ORDER BY id DESC LIMIT 1)
         FROM drafts d
         WHERE d.status IN {status} AND d.story_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM draft_events e WHERE e.draft_id = d.id AND e.kind = 'edited')
         GROUP BY {group}
         ORDER BY MAX(d.id) DESC LIMIT ?1"
    ))?;
    let rows = statement
        .query_map([limit], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut cases = Vec::new();
    for (id, text, format, story, reason) in rows {
        let mut items = conn.prepare(
            "SELECT title, url, summary FROM news_items WHERE story_id = ?1 ORDER BY id LIMIT 6",
        )?;
        let items = items
            .query_map([story], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let Some((_, first_url, first_summary)) = items.first().cloned() else {
            continue;
        };
        let from_x = first_url.contains("/status/");
        let mut source = String::new();
        for (title, url, summary) in &items {
            let _ = writeln!(source, "HEADLINE: {title}\nURL: {url}");
            if !summary.is_empty() {
                let summary: String = summary.chars().take(400).collect();
                let _ = writeln!(source, "SUMMARY: {summary}");
            }
        }
        if from_x {
            let post: String = first_summary.chars().take(3_000).collect();
            let _ = writeln!(source, "X POST:\n{post}");
        }
        cases.push(DraftCase {
            id,
            text,
            input: Input {
                kind: if from_x { "quote" } else { "original" }.to_owned(),
                handle: String::new(),
                text: String::new(),
                extra: String::new(),
                source,
                format,
            },
            reason,
            negative: rejected,
        });
    }
    Ok(cases)
}

fn insert_draft_case(
    conn: &Connection,
    case: &DraftCase,
    now: DateTime<Utc>,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO eval_cases (set_version, kind, origin, prompt_input, gold_text, negative,
             reason, source_draft_id, frozen_at)
         VALUES (?1, ?2, 'draft', ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            SET_VERSION,
            case.input.kind,
            serde_json::to_string(&case.input).unwrap_or_default(),
            case.text,
            case.negative,
            case.reason,
            case.id,
            now,
        ],
    )?;
    Ok(())
}

/// The latest run that finished with a verdict, for the Learned page.
impl Store {
    pub async fn last_decided_run(&self) -> Result<Option<EvalRunRow>, StoreError> {
        Ok(self
            .eval_runs(20)
            .await?
            .into_iter()
            .find(|run| matches!(run.verdict.as_deref(), Some("pass" | "fail"))))
    }

    /// The run, if any, that put the live profile live.
    pub async fn run_of_live_voice(&self) -> Result<Option<i64>, StoreError> {
        self.call(|conn| {
            Ok(conn
                .query_row(
                    "SELECT eval_run FROM voice_profiles WHERE status = 'live' LIMIT 1",
                    [],
                    |row| row.get::<_, Option<i64>>(0),
                )
                .optional()?
                .flatten())
        })
        .await
    }
}
