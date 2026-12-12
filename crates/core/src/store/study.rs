//! The study step's side of the store: the pairs a model compares (a post that did well beside
//! one that did not, a draft he took beside one he turned down, his own words beside the draft he
//! ignored), whether enough is new to compare again, and the lessons that come back.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, OptionalExtension, params};

use super::ledger::{self, Entry};
use super::lessons::{TOOK, archive};
use super::outcomes::{FLOP_PCT, PostOutcome, outcomes};
use super::{FeedKind, Store, StoreError};
use crate::engine::voice::{self, TOP_PCT};
use crate::xlab::verify::tokens;

/// Pairs of each sort shown in one call.
const OUTCOME_PAIRS: usize = 4;
const DECISION_PAIRS: usize = 4;
const REWRITE_PAIRS: usize = 3;
/// Older posts are another voice.
const WINDOW: TimeDelta = TimeDelta::days(90);
/// This many new outcomes and decisions make a new comparison worth a model call.
const NEW_MATERIAL: usize = 4;
/// Or this long since the last one, when anything at all is new.
const AT_LEAST_EVERY: TimeDelta = TimeDelta::days(7);
/// Lessons from comparing posts kept per kind; past it the one confirmed longest ago is retired.
const KEPT_PER_KIND: i64 = 4;
/// A lesson this close to a live one is that lesson said again.
const DUPLICATE_AT: f64 = 0.7;
/// When the last comparison was made.
const STUDIED_KEY: &str = "learning.studied_at";

/// One side of a pair: a text, the post it answered and what is known about how it did.
#[derive(Debug, Clone, PartialEq)]
pub struct Side {
    pub text: String,
    /// "@handle: the post it answered", cut short.
    pub under: Option<String>,
    /// What happened to it: "1,663 views", "he posted it", "he turned it down: boring".
    pub note: String,
    pub post_id: Option<String>,
    pub event_id: Option<i64>,
}

/// Two texts of the same kind where it is known which did better or which he chose.
#[derive(Debug, Clone, PartialEq)]
pub struct Pair {
    /// `original`, `quote` or `reply`.
    pub kind: String,
    pub better: Side,
    pub worse: Side,
}

/// A lesson the study step proposes, already through the gates.
#[derive(Debug, Clone, PartialEq)]
pub struct StudyLesson {
    pub kind: String,
    pub about: String,
    pub text: String,
    /// The posts and decisions of the pairs it cited.
    pub posts: Vec<String>,
    pub events: Vec<i64>,
}

/// What applying a study changed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Studied {
    pub added: usize,
    pub confirmed: usize,
    pub retired: usize,
}

impl Store {
    /// How many outcomes and decisions are new since the last comparison, and whether that is
    /// enough to compare again.
    pub async fn study_due(&self) -> Result<(usize, bool), StoreError> {
        let last: Option<DateTime<Utc>> = self
            .setting(STUDIED_KEY)
            .await?
            .and_then(|at| at.parse().ok());
        self.call(move |conn| {
            let since = last.unwrap_or(DateTime::UNIX_EPOCH);
            // An outcome is new when its post passed a day's age after the last comparison.
            let outcomes: i64 = conn.query_row(
                "SELECT COUNT(*) FROM post_outcomes o JOIN posts p ON p.id = o.post_id
                 WHERE o.settled_views IS NOT NULL AND p.created_at > ?1",
                [since - TimeDelta::hours(24)],
                |row| row.get(0),
            )?;
            let decisions: i64 = conn.query_row(
                "SELECT COUNT(*) FROM draft_events WHERE created_at > ?1",
                [since],
                |row| row.get(0),
            )?;
            let new = usize::try_from(outcomes + decisions).unwrap_or_default();
            let overdue = last.is_none_or(|last| Utc::now() - last >= AT_LEAST_EVERY);
            Ok((new, new >= NEW_MATERIAL || (new > 0 && overdue)))
        })
        .await
    }

    /// The pairs to compare now, the newest material first.
    pub async fn study_pairs(&self) -> Result<Vec<Pair>, StoreError> {
        self.call(|conn| {
            let since = Utc::now() - WINDOW;
            let recent: Vec<PostOutcome> = outcomes(conn)?
                .into_iter()
                .filter(|outcome| outcome.posted_at.is_some_and(|posted| posted >= since))
                .collect();
            let mut pairs = Vec::new();
            for kind in ["reply", "original", "quote"] {
                pairs.extend(outcome_pairs(&recent, kind));
            }
            pairs.extend(decision_pairs(conn)?);
            pairs.extend(rewrite_pairs(conn)?);
            Ok(pairs)
        })
        .await
    }

    /// Stores what a comparison taught and notes that it was made. A lesson that says what a live
    /// one says confirms it; each kind keeps its newest few.
    pub async fn apply_study(
        &self,
        lessons: Vec<StudyLesson>,
        model: String,
    ) -> Result<Studied, StoreError> {
        let (studied, added) = self
            .call(move |conn| {
                let tx = conn.transaction()?;
                let now = Utc::now();
                let mut studied = Studied::default();
                let mut added = Vec::new();
                for lesson in &lessons {
                    if let Some(rule) = same_lesson(&tx, lesson)? {
                        tx.execute(
                            "UPDATE rules SET last_supported_at = ?2, updated_at = ?2 WHERE id = ?1",
                            params![rule, now],
                        )?;
                        cite(&tx, rule, lesson)?;
                        studied.confirmed += 1;
                    } else {
                        added.push(add_lesson(&tx, lesson, &model, now)?);
                        studied.added += 1;
                    }
                }
                studied.retired = retire_oldest(&tx, now)?;
                tx.commit()?;
                Ok((studied, added))
            })
            .await?;
        self.set_setting(STUDIED_KEY, Utc::now().to_rfc3339())
            .await?;
        for rule in added {
            self.add_feed(FeedKind::Learned, rule.to_string()).await?;
        }
        Ok(studied)
    }
}

fn with_commas(number: i64) -> String {
    let digits = number.abs().to_string();
    let mut out = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

fn outcome_side(outcome: &PostOutcome) -> Side {
    let views = outcome.views_24h.or(outcome.views).unwrap_or_default();
    let who = if outcome.writer == "him" {
        "he wrote it"
    } else {
        "written for him"
    };
    let parent = outcome
        .parent_views
        .map(|views| format!(" under a post with {} views", with_commas(views)))
        .unwrap_or_default();
    Side {
        text: outcome.text.clone(),
        under: outcome
            .parent_handle
            .as_deref()
            .zip(outcome.parent_text.as_deref())
            .map(|(handle, text)| format!("@{handle}: {}", clip(text))),
        note: format!(
            "{} views{parent}; {who}{}",
            with_commas(views),
            outcome
                .follows
                .filter(|gained| *gained != 0)
                .map(|gained| format!("; {gained:+} followers in the hours after"))
                .unwrap_or_default()
        ),
        post_id: Some(outcome.post_id.clone()),
        event_id: None,
    }
}

fn clip(text: &str) -> String {
    text.replace('\n', " / ").chars().take(160).collect()
}

/// The best posts of `kind` beside the weakest, by standing among his own.
fn outcome_pairs(recent: &[PostOutcome], kind: &str) -> Vec<Pair> {
    let standing = |outcome: &&PostOutcome| outcome.standing.unwrap_or_default();
    let of_kind = || recent.iter().filter(|outcome| outcome.kind == kind);
    let mut top: Vec<&PostOutcome> = of_kind().filter(|o| standing(o) >= TOP_PCT).collect();
    let mut low: Vec<&PostOutcome> = of_kind()
        .filter(|o| o.standing.is_some_and(|standing| standing <= FLOP_PCT))
        .collect();
    top.sort_by(|left, right| standing(right).total_cmp(&standing(left)));
    low.sort_by(|left, right| standing(left).total_cmp(&standing(right)));
    top.into_iter()
        .zip(low)
        .take(OUTCOME_PAIRS)
        .map(|(better, worse)| Pair {
            kind: kind.to_owned(),
            better: outcome_side(better),
            worse: outcome_side(worse),
        })
        .collect()
}

/// A draft's kind: a story that is a post on X is quoted, any other starts a post of his own.
const DRAFT_KIND: &str = "CASE WHEN EXISTS (SELECT 1 FROM news_items n
                                           WHERE n.story_id = d.story_id
                                             AND n.url LIKE '%/status/%')
                               THEN 'quote' ELSE 'original' END";

/// Drafts he took beside drafts he turned down, the newest decisions first.
fn decision_pairs(conn: &Connection) -> rusqlite::Result<Vec<Pair>> {
    let side = |sql: &str| -> rusqlite::Result<Vec<(String, Side)>> {
        let mut statement = conn.prepare(sql)?;
        let rows = statement.query_map([], |row| {
            let reason: Option<String> = row.get(3)?;
            let accepted: bool = row.get(4)?;
            let note = match (accepted, reason) {
                (true, _) => "he took this draft".to_owned(),
                (false, Some(reason)) => format!("he turned this draft down: {reason}"),
                (false, None) => "he turned this draft down".to_owned(),
            };
            Ok((
                row.get::<_, String>(0)?,
                Side {
                    text: row.get(1)?,
                    under: None,
                    note,
                    post_id: None,
                    event_id: Some(row.get(2)?),
                },
            ))
        })?;
        rows.collect()
    };
    let accepted = side(&format!(
        "SELECT {DRAFT_KIND}, COALESCE(e.final_text, e.original_text), e.id, NULL, 1
         FROM draft_events e JOIN drafts d ON d.id = e.draft_id
         WHERE e.id = (SELECT MAX(id) FROM draft_events
                       WHERE draft_id = d.id AND kind IN ('approved', 'edited', 'posted'))
           AND {TOOK}
         ORDER BY e.id DESC"
    ))?;
    let mut rejected = side(&format!(
        "SELECT {DRAFT_KIND}, e.original_text, e.id, e.reason, 0
         FROM draft_events e JOIN drafts d ON d.id = e.draft_id
         WHERE e.kind = 'rejected' AND COALESCE(e.reason, '') NOT LIKE 'duplicate%'
         ORDER BY e.id DESC"
    ))?;
    let mut pairs = Vec::new();
    for (kind, better) in accepted {
        if pairs.len() == DECISION_PAIRS {
            break;
        }
        let Some(at) = rejected.iter().position(|(other, _)| *other == kind) else {
            continue;
        };
        let (_, worse) = rejected.remove(at);
        pairs.push(Pair {
            kind,
            better,
            worse,
        });
    }
    Ok(pairs)
}

/// What he wrote himself beside the draft he ignored or changed.
fn rewrite_pairs(conn: &Connection) -> rusqlite::Result<Vec<Pair>> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT e.id, e.kind, e.original_text, e.final_text,
                CASE WHEN e.suggestion_id IS NOT NULL THEN 'reply' ELSE {DRAFT_KIND} END
         FROM draft_events e LEFT JOIN drafts d ON d.id = e.draft_id
         WHERE e.kind IN ('wrote_own', 'reply_edited', 'edited') AND e.final_text IS NOT NULL
         ORDER BY e.id DESC LIMIT ?1"
    ))?;
    let rows = statement.query_map([REWRITE_PAIRS], |row| {
        let id: i64 = row.get(0)?;
        let kind: String = row.get(1)?;
        let (his, draft) = if kind == "wrote_own" {
            ("he wrote this himself instead", "the draft he ignored")
        } else {
            (
                "what he sent after changing it",
                "the draft before his change",
            )
        };
        let side = |text: String, note: &str| Side {
            text,
            under: None,
            note: note.to_owned(),
            post_id: None,
            event_id: Some(id),
        };
        Ok(Pair {
            kind: row.get(4)?,
            better: side(row.get(3)?, his),
            worse: side(row.get(2)?, draft),
        })
    })?;
    rows.collect()
}

/// A live lesson of the same kind that says the same thing.
fn same_lesson(conn: &Connection, lesson: &StudyLesson) -> rusqlite::Result<Option<i64>> {
    let mut statement = conn.prepare_cached(
        "SELECT id, text FROM rules
         WHERE file = 'lessons' AND origin = 'own_posts' AND status = 'active' AND scope_kind = ?1",
    )?;
    let live = statement
        .query_map([&lesson.kind], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let words = tokens(&lesson.text);
    Ok(live
        .into_iter()
        .find(|(_, text)| voice::overlap(&words, &tokens(text)) >= DUPLICATE_AT)
        .map(|(id, _)| id))
}

/// The posts and decisions behind a lesson become its evidence.
fn cite(conn: &Connection, rule: i64, lesson: &StudyLesson) -> rusqlite::Result<()> {
    for post in &lesson.posts {
        conn.execute(
            "INSERT OR IGNORE INTO rule_evidence (rule_id, post_id) VALUES (?1, ?2)",
            params![rule, post],
        )?;
    }
    for event in &lesson.events {
        conn.execute(
            "INSERT OR IGNORE INTO rule_evidence (rule_id, event_id) VALUES (?1, ?2)",
            params![rule, event],
        )?;
    }
    Ok(())
}

fn add_lesson(
    conn: &Connection,
    lesson: &StudyLesson,
    model: &str,
    now: DateTime<Utc>,
) -> rusqlite::Result<i64> {
    conn.execute(
        "INSERT INTO rules (file, text, status, origin, about, scope_kind, activated_at,
                            updated_at, last_supported_at)
         VALUES ('lessons', ?1, 'active', 'own_posts', ?2, ?3, ?4, ?4, ?4)",
        params![lesson.text, lesson.about, lesson.kind, now],
    )?;
    let id = conn.last_insert_rowid();
    cite(conn, id, lesson)?;
    let kinds = match lesson.kind.as_str() {
        "reply" => "replies",
        "quote" => "quotes",
        _ => "posts",
    };
    let mut entry = Entry::note(
        "study",
        "add",
        format!(
            "Comparing {kinds} that did well with ones that did not: {}",
            lesson.text
        ),
    );
    entry.model = Some(model);
    entry.rule_id = Some(id);
    entry.after = Some(&lesson.text);
    entry.cause =
        Some(serde_json::json!({ "posts": lesson.posts, "decisions": lesson.events }).to_string());
    ledger::record(conn, &entry)?;
    Ok(id)
}

/// Past the cap, the lesson of each kind that was confirmed longest ago makes room.
fn retire_oldest(conn: &Connection, now: DateTime<Utc>) -> rusqlite::Result<usize> {
    let mut retired = 0;
    for kind in ["original", "quote", "reply"] {
        loop {
            let over: Option<(i64, String)> = conn
                .query_row(
                    "SELECT id, text FROM rules
                     WHERE file = 'lessons' AND origin = 'own_posts' AND status = 'active'
                       AND scope_kind = ?1 AND pinned = 0
                       AND (SELECT COUNT(*) FROM rules
                            WHERE file = 'lessons' AND origin = 'own_posts'
                              AND status = 'active' AND scope_kind = ?1) > ?2
                     ORDER BY last_supported_at, id LIMIT 1",
                    params![kind, KEPT_PER_KIND],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let Some((id, text)) = over else { break };
            archive(
                conn,
                id,
                "study",
                format!("Newer lessons took its place: {text}"),
                now,
            )?;
            retired += 1;
        }
    }
    Ok(retired)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lesson(text: &str) -> StudyLesson {
        StudyLesson {
            kind: "reply".to_owned(),
            about: "length".to_owned(),
            text: text.to_owned(),
            posts: vec!["r7".to_owned(), "r0".to_owned()],
            events: Vec::new(),
        }
    }

    #[tokio::test]
    async fn his_best_replies_are_paired_with_his_weakest() {
        let store = Store::open_in_memory().unwrap();
        crate::store::seed_replies(&store, 8).await;
        let pairs = store.study_pairs().await.unwrap();
        assert_eq!(pairs.len(), 2);
        assert_eq!(pairs[0].kind, "reply");
        assert_eq!(pairs[0].better.text, "My reply number 7");
        assert_eq!(pairs[0].worse.text, "My reply number 0");
        assert_eq!(pairs[0].better.note, "80 views; he wrote it");
        assert_eq!(
            pairs[0].better.under.as_deref(),
            Some("@big: big post number 7")
        );
        // Eight posts with a day's views that nothing has studied yet.
        assert_eq!(store.study_due().await.unwrap(), (8, true));
    }

    #[tokio::test]
    async fn a_lesson_is_kept_with_its_posts_confirmed_when_said_again_and_capped() {
        let store = Store::open_in_memory().unwrap();
        crate::store::seed_replies(&store, 8).await;
        let first = store
            .apply_study(
                vec![lesson("his best replies are one short line")],
                "gemini".into(),
            )
            .await
            .unwrap();
        assert_eq!((first.added, first.confirmed), (1, 0));
        let rule = &store.rules().await.unwrap()[0];
        assert_eq!((rule.origin.as_str(), rule.evidence), ("own_posts", 2));
        assert_eq!(rule.scope_kind.as_deref(), Some("reply"));
        assert!(
            store.ledger(1).await.unwrap()[0]
                .summary
                .starts_with("Comparing replies that did well with ones that did not")
        );
        // Studied a moment ago, and nothing is new since.
        assert!(!store.study_due().await.unwrap().1);

        let again = store
            .apply_study(
                vec![lesson("his best replies are one short line, always")],
                "gemini".into(),
            )
            .await
            .unwrap();
        assert_eq!((again.added, again.confirmed), (0, 1));

        let more: Vec<StudyLesson> = [
            "asks one thing",
            "names the object first",
            "no opener word",
            "ends on the point",
        ]
        .into_iter()
        .map(lesson)
        .collect();
        let capped = store.apply_study(more, "gemini".into()).await.unwrap();
        assert_eq!((capped.added, capped.retired), (4, 1));
        let live = store
            .rules()
            .await
            .unwrap()
            .into_iter()
            .filter(|rule| rule.status == "active")
            .count();
        assert_eq!(live, 4);
    }

    #[test]
    fn views_are_written_with_commas() {
        assert_eq!(with_commas(12_180), "12,180");
        assert_eq!(with_commas(999), "999");
        assert_eq!(with_commas(1_000_000), "1,000,000");
    }
}
