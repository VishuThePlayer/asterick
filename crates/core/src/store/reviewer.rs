//! The reviewer's side of the store: the texts whose outcome is known (drafts he took or turned
//! down, posts that stand high or low among his own), each measurement of the reviewer against
//! them, and the standing it gave a draft.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::lessons::TOOK;
use super::outcomes::{FLOP_PCT, PostOutcome, outcomes};
use super::{DraftId, Store, StoreError};
use crate::engine::reviewer::MIN_PAIRS;
use crate::engine::voice::TOP_PCT;

/// Older posts are another voice and another account size.
const WINDOW: TimeDelta = TimeDelta::days(90);
/// Drafts he turned down that are kept as known texts, the newest first,
const REFUSED: usize = 30;
/// and at most this many from one story: five drafts of a story he did not care for are one
/// opinion, not five.
const REFUSED_PER_STORY: usize = 2;
/// A measurement counts for this long. After it the reviewer is measured again before it decides.
const FRESH_FOR: TimeDelta = TimeDelta::days(21);
/// It is measured again after this long,
const AGAIN_AFTER: TimeDelta = TimeDelta::days(7);
/// or once this many more decisions and outcomes are known.
const AGAIN_AT: i64 = 8;

/// What is known about a text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    /// A draft he approved, edited or posted.
    Took,
    /// A draft he turned down.
    Refused,
    /// A post in the top quarter of its kind among his own.
    Top,
    /// A post in the bottom quarter.
    Low,
}

impl Tier {
    pub const ALL: [Self; 4] = [Self::Took, Self::Refused, Self::Top, Self::Low];

    /// The better tier of its pair.
    #[must_use]
    pub fn good(self) -> bool {
        matches!(self, Self::Took | Self::Top)
    }

    /// The tier whose texts are known to be worse or better than this one's: a draft he took
    /// against one he turned down, a post that did well against one that did not.
    #[must_use]
    pub fn opposite(self) -> Self {
        match self {
            Self::Took => Self::Refused,
            Self::Refused => Self::Took,
            Self::Top => Self::Low,
            Self::Low => Self::Top,
        }
    }

    /// The tier in words, as the user reads it.
    #[must_use]
    pub fn words(self, replies: bool) -> &'static str {
        match (self, replies) {
            (Self::Took, _) => "drafts you took",
            (Self::Refused, _) => "drafts you turned down",
            (Self::Top, false) => "your best posts",
            (Self::Low, false) => "your weakest posts",
            (Self::Top, true) => "replies that did best",
            (Self::Low, true) => "replies that did worst",
        }
    }
}

/// A text with a known outcome.
#[derive(Debug, Clone, PartialEq)]
pub struct Known {
    /// `draft:<id>` or `post:<id>`.
    pub id: String,
    pub text: String,
    /// What it is about or what it answered: "a draft about: ...", "@handle: ...".
    pub under: Option<String>,
    /// A draft's format: reaction, contrast, question and so on.
    pub format: Option<String>,
    pub tier: Tier,
    /// What happened to it: "you turned it down: boring", "2,788 views".
    pub note: String,
}

/// How a draft stood against known texts when the reviewer compared them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Standing {
    /// The share of the known texts it beat, 0 to 1.
    pub score: f64,
    pub beat: usize,
    pub of: usize,
    /// The same per kind of text, in words: "beat 3 of 3 drafts you turned down".
    pub lines: Vec<String>,
    pub judged_at: DateTime<Utc>,
}

/// One measurement of the reviewer on comparisons whose answer it was not shown.
#[derive(Debug, Clone, Serialize)]
pub struct ReviewerRun {
    pub id: i64,
    pub at: DateTime<Utc>,
    /// The route or model that judged.
    pub judge: String,
    /// Pairs of a draft he took and one he turned down that it gave a steady answer to, and how
    /// many of those answers were right.
    pub pairs: i64,
    pub correct: i64,
    /// `correct / pairs`; none when there was nothing to compare.
    pub accuracy: Option<f64>,
    /// The accuracy it needs to be trusted.
    pub bar: f64,
    pub trusted: bool,
    /// The numbers per kind of comparison.
    pub detail: serde_json::Value,
}

/// A measurement to store.
#[derive(Debug, Clone)]
pub struct NewReviewerRun {
    pub judge: String,
    pub pairs: usize,
    pub correct: usize,
    pub bar: f64,
    pub trusted: bool,
    pub detail: serde_json::Value,
    /// The run in one plain sentence, for the ledger.
    pub summary: String,
}

/// Whether the reviewer may decide what goes out, and why, in plain words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Calibration {
    pub ready: bool,
    pub detail: String,
}

fn run_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ReviewerRun> {
    let (pairs, correct): (i64, i64) = (row.get(3)?, row.get(4)?);
    let detail: String = row.get(7)?;
    #[allow(
        clippy::cast_precision_loss,
        reason = "a few hundred comparisons at most"
    )]
    let accuracy = (pairs > 0).then(|| correct as f64 / pairs as f64);
    Ok(ReviewerRun {
        id: row.get(0)?,
        at: row.get(1)?,
        judge: row.get(2)?,
        pairs,
        correct,
        accuracy,
        bar: row.get(5)?,
        trusted: row.get(6)?,
        detail: serde_json::from_str(&detail).unwrap_or_default(),
    })
}

const RUN_SELECT: &str =
    "SELECT id, at, judge, pairs, correct, bar, trusted, detail FROM reviewer_runs";

impl Store {
    /// Every text with a known outcome that a draft can be compared with: for `replies`, the
    /// replies that stand highest and lowest; otherwise the drafts he decided on and the posts
    /// that stand highest and lowest. The newest of each tier first.
    pub async fn reviewer_known(&self, replies: bool) -> Result<Vec<Known>, StoreError> {
        self.call(move |conn| {
            let since = Utc::now() - WINDOW;
            let mut known = if replies {
                Vec::new()
            } else {
                decided_drafts(conn)?
            };
            known.extend(
                outcomes(conn)?
                    .iter()
                    .filter(|outcome| outcome.posted_at.is_some_and(|posted| posted >= since))
                    .filter(|outcome| {
                        if replies {
                            outcome.kind == "reply" && outcome.writer != "edited"
                        } else {
                            // A draft he took is already known as that; what autopilot sent on
                            // its own is known by what it earned.
                            outcome.kind != "reply"
                                && (outcome.writer == "him" || outcome.autopilot)
                        }
                    })
                    .filter_map(measured),
            );
            Ok(known)
        })
        .await
    }

    pub async fn save_reviewer_run(&self, run: NewReviewerRun) -> Result<i64, StoreError> {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let count = |value: usize| i64::try_from(value).unwrap_or(i64::MAX);
            tx.execute(
                "INSERT INTO reviewer_runs (at, judge, pairs, correct, bar, trusted, detail)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    Utc::now(),
                    run.judge,
                    count(run.pairs),
                    count(run.correct),
                    run.bar,
                    run.trusted,
                    run.detail.to_string(),
                ],
            )?;
            let id = tx.last_insert_rowid();
            let mut entry = super::ledger::Entry::note("reviewer", "measured", run.summary);
            entry.model = Some(&run.judge);
            super::ledger::record(&tx, &entry)?;
            tx.commit()?;
            Ok(id)
        })
        .await
    }

    /// The newest measurements first.
    pub async fn reviewer_runs(&self, limit: usize) -> Result<Vec<ReviewerRun>, StoreError> {
        self.call(move |conn| {
            let mut statement =
                conn.prepare_cached(&format!("{RUN_SELECT} ORDER BY id DESC LIMIT ?1"))?;
            let rows = statement.query_map([limit], run_from_row)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .await
    }

    /// Whether the reviewer may choose which draft goes out: its newest measurement is recent and
    /// above the bar. `detail` says which, in words the Automation page shows.
    pub async fn reviewer_calibration(&self) -> Result<Calibration, StoreError> {
        let Some(run) = self.reviewer_runs(1).await?.into_iter().next() else {
            return Ok(Calibration {
                ready: false,
                detail: "The reviewer has not been measured yet, so it decides nothing.".to_owned(),
            });
        };
        let fresh = Utc::now() - run.at <= FRESH_FOR;
        let measured = match run.accuracy {
            Some(accuracy) => format!(
                "Between a draft you took and one you turned down, the reviewer chose yours \
                 {:.0}% of the time ({} of {}; it needs {:.0}%)",
                accuracy * 100.0,
                run.correct,
                run.pairs,
                run.bar * 100.0
            ),
            None => "There are too few decided drafts to measure the reviewer".to_owned(),
        };
        let detail = match (run.trusted, fresh) {
            (true, true) => format!("{measured}. It chooses which draft goes out."),
            (true, false) => format!(
                "{measured}, but that was {} days ago. It decides nothing until it is measured again.",
                (Utc::now() - run.at).num_days()
            ),
            (false, _) if run.accuracy.is_some_and(|accuracy| accuracy >= run.bar) => format!(
                "{measured}. That is too few pairs to trust: it needs {MIN_PAIRS}. Until then it \
                 decides nothing."
            ),
            (false, _) => format!("{measured}. Until it does better it decides nothing."),
        };
        Ok(Calibration {
            ready: run.trusted && fresh,
            detail,
        })
    }

    /// Whether the reviewer should be measured again: never measured, a week has passed, or
    /// enough new decisions and outcomes are known.
    pub async fn reviewer_due(&self) -> Result<bool, StoreError> {
        self.call(|conn| {
            let last: Option<DateTime<Utc>> = conn
                .query_row("SELECT MAX(at) FROM reviewer_runs", [], |row| row.get(0))
                .optional()?
                .flatten();
            let Some(last) = last else { return Ok(true) };
            if Utc::now() - last >= AGAIN_AFTER {
                return Ok(true);
            }
            let new: i64 = conn.query_row(
                "SELECT (SELECT COUNT(*) FROM draft_events
                         WHERE created_at > ?1 AND kind IN ('approved', 'rejected', 'posted'))
                      + (SELECT COUNT(*) FROM post_outcomes o JOIN posts p ON p.id = o.post_id
                         WHERE o.settled_views IS NOT NULL AND p.created_at > ?2)",
                params![last, last - TimeDelta::hours(24)],
                |row| row.get(0),
            )?;
            Ok(new >= AGAIN_AT)
        })
        .await
    }

    /// Keeps the standing the reviewer gave a draft, for the queue and for the next pass.
    pub async fn save_standing(
        &self,
        draft: DraftId,
        standing: Standing,
    ) -> Result<(), StoreError> {
        self.call(move |conn| {
            conn.execute(
                "UPDATE drafts SET reviewer = ?2 WHERE id = ?1",
                params![draft.0, serde_json::to_string(&standing)?],
            )?;
            Ok(())
        })
        .await
        .inspect(|()| self.notify_drafts())
    }
}

/// What a draft is, for the reviewer: its format and the story it is about.
#[must_use]
pub fn about_draft(format: Option<&str>, story: Option<&str>) -> Option<String> {
    match (format, story) {
        (Some(format), Some(story)) => Some(format!("a \"{format}\" draft about: {story}")),
        (Some(format), None) => Some(format!("a \"{format}\" draft")),
        (None, Some(story)) => Some(format!("a draft about: {story}")),
        (None, None) => None,
    }
}

/// A post that stands in the top or the bottom quarter, as a known text.
fn measured(outcome: &PostOutcome) -> Option<Known> {
    let standing = outcome.standing?;
    let tier = if standing >= TOP_PCT {
        Tier::Top
    } else if standing <= FLOP_PCT {
        Tier::Low
    } else {
        return None;
    };
    Some(Known {
        id: format!("post:{}", outcome.post_id),
        text: outcome.text.clone(),
        under: outcome
            .parent_handle
            .as_deref()
            .zip(outcome.parent_text.as_deref())
            .map(|(handle, text)| format!("@{handle}: {text}")),
        format: None,
        tier,
        note: format!(
            "{} views",
            outcome.views_24h.or(outcome.views).unwrap_or_default()
        ),
    })
}

/// The drafts he took and the ones he turned down, each with its format and the story it was
/// about. A draft turned down as a duplicate says nothing about its wording.
fn decided_drafts(conn: &Connection) -> rusqlite::Result<Vec<Known>> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT d.id, d.text, s.title, {TOOK},
                (SELECT e.reason FROM draft_events e
                 WHERE e.draft_id = d.id AND e.kind = 'rejected' ORDER BY e.id DESC LIMIT 1),
                (SELECT COALESCE(e.final_text, e.original_text) FROM draft_events e
                 WHERE e.draft_id = d.id AND e.kind IN ('approved', 'edited', 'posted')
                 ORDER BY e.id DESC LIMIT 1),
                d.hook_type, d.story_id
         FROM drafts d LEFT JOIN stories s ON s.id = d.story_id
         WHERE {TOOK} OR EXISTS (SELECT 1 FROM draft_events e
                                 WHERE e.draft_id = d.id AND e.kind = 'rejected')
         ORDER BY d.id DESC"
    ))?;
    let rows = statement.query_map([], |row| {
        let took: bool = row.get(3)?;
        let reason: Option<String> = row.get(4)?;
        let sent: Option<String> = row.get(5)?;
        let text: String = row.get(1)?;
        let title: Option<String> = row.get(2)?;
        let format: Option<String> = row.get(6)?;
        let about = about_draft(format.as_deref(), title.as_deref());
        let known = Known {
            id: format!("draft:{}", row.get::<_, i64>(0)?),
            text: if took { sent.unwrap_or(text) } else { text },
            under: about,
            format,
            tier: if took { Tier::Took } else { Tier::Refused },
            note: match (took, reason) {
                (true, _) => "you took it".to_owned(),
                (false, Some(reason)) => format!("you turned it down: {reason}"),
                (false, None) => "you turned it down".to_owned(),
            },
        };
        Ok((known, row.get::<_, Option<i64>>(7)?))
    })?;
    let mut refused_stories: Vec<i64> = Vec::new();
    let mut known = Vec::new();
    for row in rows {
        let (draft, story) = row?;
        if draft.note.starts_with("you turned it down: duplicate") {
            continue;
        }
        if draft.tier == Tier::Refused {
            let of_story = |id: &i64| Some(*id) == story;
            let from_story = refused_stories.iter().filter(|id| of_story(id)).count();
            if refused_stories.len() >= REFUSED || from_story >= REFUSED_PER_STORY {
                continue;
            }
            refused_stories.push(story.unwrap_or_default());
        }
        known.push(draft);
    }
    Ok(known)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(correct: usize, trusted: bool) -> NewReviewerRun {
        NewReviewerRun {
            judge: "judge route".to_owned(),
            pairs: 40,
            correct,
            bar: 0.7,
            trusted,
            detail: serde_json::json!({}),
            summary: format!("Reviewer right on {correct} of 40"),
        }
    }

    #[tokio::test]
    async fn the_reviewer_decides_only_after_a_recent_measurement_above_its_bar() {
        let store = Store::open_in_memory().unwrap();
        let never = store.reviewer_calibration().await.unwrap();
        assert!(!never.ready);
        assert!(store.reviewer_due().await.unwrap());

        store.save_reviewer_run(run(22, false)).await.unwrap();
        let weak = store.reviewer_calibration().await.unwrap();
        assert!(!weak.ready);
        assert_eq!(
            weak.detail,
            "Between a draft you took and one you turned down, the reviewer chose yours 55% of \
             the time (22 of 40; it needs 70%). Until it does better it decides nothing."
        );
        // Measured a moment ago with nothing new since: not due.
        assert!(!store.reviewer_due().await.unwrap());

        store.save_reviewer_run(run(31, true)).await.unwrap();
        let good = store.reviewer_calibration().await.unwrap();
        assert!(good.ready);
        assert!(good.detail.ends_with("It chooses which draft goes out."));
        assert_eq!(
            store.ledger(1).await.unwrap()[0].summary,
            "Reviewer right on 31 of 40"
        );
        // A measurement from a month ago no longer counts.
        store
            .call(|conn| {
                conn.execute(
                    "UPDATE reviewer_runs SET at = ?1",
                    [Utc::now() - TimeDelta::days(30)],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(!store.reviewer_calibration().await.unwrap().ready);
        assert!(store.reviewer_due().await.unwrap());
    }

    #[tokio::test]
    async fn known_texts_are_the_drafts_he_decided_on_and_the_posts_at_either_end() {
        let store = Store::open_in_memory().unwrap();
        crate::store::seed_replies(&store, 8).await;
        let taken = store
            .create_draft("a draft he took".into(), Some("take".into()))
            .await
            .unwrap();
        store
            .approve_draft(taken, "a draft he took, edited".into())
            .await
            .unwrap();
        let dropped = store
            .create_draft("a draft he dropped".into(), Some("contrast".into()))
            .await
            .unwrap();
        store
            .reject_draft(dropped, Some("boring".into()))
            .await
            .unwrap();
        let copy = store.create_draft("a copy".into(), None).await.unwrap();
        store
            .reject_draft(copy, Some("duplicate: already posted".into()))
            .await
            .unwrap();

        let posts = store.reviewer_known(false).await.unwrap();
        let said: Vec<(&str, Tier, &str)> = posts
            .iter()
            .map(|known| (known.text.as_str(), known.tier, known.note.as_str()))
            .collect();
        assert_eq!(
            said,
            [
                (
                    "a draft he dropped",
                    Tier::Refused,
                    "you turned it down: boring"
                ),
                ("a draft he took, edited", Tier::Took, "you took it"),
            ]
        );
        let replies = store.reviewer_known(true).await.unwrap();
        let tiers: Vec<Tier> = replies.iter().map(|known| known.tier).collect();
        assert_eq!(tiers, [Tier::Top, Tier::Top, Tier::Low, Tier::Low]);
        assert_eq!(replies[0].under.as_deref(), Some("@big: big post number 7"));
    }
}
