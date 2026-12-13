//! Every post on his account, measured in code after each read of his profile: who wrote it, what
//! it earned at two hours and at a day, how that stands against his own posts of the kind, and
//! the decisions his posts reveal (a reply or quote he wrote himself where Asterick had a draft or
//! suggestion open, or a suggestion he changed before sending). No model is called here.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::lessons::median;
use super::{OwnHandle, Store, StoreError};
use crate::engine::voice::{self, Sample};
use crate::xlab::verify::tokens;

/// A post's views have mostly stopped growing after a day.
const SETTLED_AFTER: TimeDelta = TimeDelta::hours(24);
/// A reading counts as "at 2 hours" or "at 24 hours" only inside a window around that age: the
/// one nearest the target. A post read too early or too late has no such figure.
#[derive(Debug, Clone, Copy)]
pub(super) struct Window {
    pub target: TimeDelta,
    pub earliest: TimeDelta,
    pub latest: TimeDelta,
}

pub(super) const EARLY_AGE: Window = Window {
    target: TimeDelta::hours(2),
    earliest: TimeDelta::minutes(90),
    latest: TimeDelta::hours(3),
};
/// The reading an hour after a reply went out: what shows whether it was seen at all.
pub(super) const HOUR_AGE: Window = Window {
    target: TimeDelta::hours(1),
    earliest: TimeDelta::minutes(45),
    latest: TimeDelta::minutes(90),
};
pub(super) const DAY_AGE: Window = Window {
    target: TimeDelta::hours(24),
    earliest: TimeDelta::hours(20),
    latest: TimeDelta::hours(30),
};
/// Percentiles are taken over posts of this age at most.
const PERCENTILE_WINDOW: TimeDelta = TimeDelta::days(365);
/// His voice changed: examples come from the last three months, with room for one older post.
const RECENT: TimeDelta = TimeDelta::days(90);
const TOP_EXEMPLARS: usize = 4;
const OLD_EXEMPLARS: usize = 1;
const ORDINARY_EXEMPLARS: usize = 2;
const FLOP_EXEMPLARS: usize = 2;
/// The post an exemplar answered is cut to this many characters.
const ANSWERED_CHARS: usize = 200;
/// Under a post smaller than this, a share of its views says nothing.
const MIN_PARENT_VIEWS: i64 = 1_000;
/// A post is ranked against his posts from this long before or after it.
const PEER_SPAN: TimeDelta = TimeDelta::days(15);
/// A percentile over fewer of his posts than this would rank by accident.
const MIN_POPULATION: usize = 5;
/// A post Asterick wrote that stands this low among his own is one to avoid repeating.
pub const FLOP_PCT: f64 = 25.0;

/// One post of his, kept for the writer to learn from.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Exemplar {
    pub post_id: String,
    pub kind: String,
    pub text: String,
    pub views: Option<i64>,
    /// Where it stands among his own posts of the kind, 0 to 100.
    pub standing: Option<f64>,
    /// The handle and text of the post it answered, when that post is stored.
    pub answered: Option<(String, String)>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Exemplars {
    /// Top-quartile posts of his, the same topic first.
    pub top: Vec<Exemplar>,
    /// Posts near the median of their kind, shown for contrast.
    pub ordinary: Vec<Exemplar>,
    /// Posts Asterick wrote for him that almost nobody saw.
    pub flops: Vec<Exemplar>,
}

impl Exemplars {
    #[must_use]
    pub fn ids(&self) -> Vec<String> {
        self.top
            .iter()
            .chain(&self.ordinary)
            .chain(&self.flops)
            .map(|exemplar| exemplar.post_id.clone())
            .collect()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.top.is_empty() && self.ordinary.is_empty() && self.flops.is_empty()
    }

    /// The block the writer reads: each post with what it answered, and its views.
    #[must_use]
    pub fn render(&self) -> String {
        let mut block = String::new();
        for (heading, group) in [
            (
                "Real posts of his that did well (learn the voice and the angle; never copy the words):",
                &self.top,
            ),
            ("Ordinary posts of his, for contrast:", &self.ordinary),
            (
                "Written for him by a model and almost nobody saw them (do not write like these):",
                &self.flops,
            ),
        ] {
            if group.is_empty() {
                continue;
            }
            block.push_str(heading);
            block.push('\n');
            for exemplar in group {
                block.push_str(&line(exemplar));
            }
        }
        block
    }
}

fn line(exemplar: &Exemplar) -> String {
    let views = exemplar
        .views
        .map(|views| format!("{views} views"))
        .unwrap_or_default();
    let mine = exemplar.text.replace('\n', " / ");
    match &exemplar.answered {
        Some((handle, text)) => {
            let text: String = text
                .replace('\n', " / ")
                .chars()
                .take(ANSWERED_CHARS)
                .collect();
            format!("- {views}, under @{handle}: \"{text}\"\n  his reaction: \"{mine}\"\n")
        }
        None => format!("- {views}: \"{mine}\"\n"),
    }
}

/// What a read of his profile changed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Refreshed {
    pub posts: usize,
    /// Posts that have a day's views now and had none at the last measuring.
    pub settled: usize,
    /// New decisions for the micro-reflection: `wrote_own` and `reply_edited`.
    pub decisions: usize,
}

/// One post on his account and what it earned.
#[derive(Debug, Clone, Serialize)]
pub struct PostOutcome {
    pub post_id: String,
    /// `him`, `edited` (Asterick's text, changed by him) or `asterick`.
    pub writer: String,
    /// It went out with no click of his.
    pub autopilot: bool,
    /// `original`, `quote` or `reply`.
    pub kind: String,
    pub topic: String,
    pub text: String,
    pub posted_at: Option<DateTime<Utc>>,
    pub views_2h: Option<i64>,
    pub views_24h: Option<i64>,
    /// The highest reading so far.
    pub views: Option<i64>,
    /// The post it answered or quoted.
    pub parent_handle: Option<String>,
    pub parent_text: Option<String>,
    pub parent_views: Option<i64>,
    /// Its views for every 1,000 views of the post it answered.
    pub reach: Option<f64>,
    /// Where its views stand among his own (replies among his replies, posts and quotes among his
    /// posts and quotes), 0 to 100; none before it is a day old.
    pub pct: Option<f64>,
    /// The same for reach.
    pub reach_pct: Option<f64>,
    /// The two together: how well it did by his own standards.
    pub standing: Option<f64>,
    /// Followers gained in the hours after it, where the stored reads show it. A secondary
    /// signal: views stay the main one.
    pub follows: Option<i64>,
}

/// How one group of posts did: his, the ones Asterick wrote, and the ones autopilot sent.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GroupMedian {
    /// `him`, `asterick` (approved or sent by him) or `autopilot`.
    pub who: &'static str,
    pub kind: String,
    /// Posts with a day's views, the n behind the medians.
    pub posts: usize,
    pub median_views: Option<f64>,
    pub median_standing: Option<f64>,
}

/// A post's standing: its views percentile, and its reach percentile where the parent is known.
#[must_use]
pub fn standing(pct: Option<f64>, reach_pct: Option<f64>) -> Option<f64> {
    match (pct, reach_pct) {
        (Some(pct), Some(reach)) => Some(f64::midpoint(pct, reach)),
        (pct, reach) => pct.or(reach),
    }
}

/// One post of his as stored, before it is measured.
struct Row {
    id: String,
    text: String,
    media: Option<String>,
    kind: &'static str,
    parent: Option<String>,
    created_at: Option<DateTime<Utc>>,
    views: Option<i64>,
    writer: &'static str,
    autopilot: bool,
    parent_views: Option<i64>,
}

impl Row {
    fn settled_views(&self, now: DateTime<Utc>) -> Option<i64> {
        self.created_at
            .is_some_and(|created| now - created >= SETTLED_AFTER)
            .then_some(self.views)
            .flatten()
    }

    /// Views for every 1,000 of the post answered, once settled and under a post big enough.
    fn reach(&self, now: DateTime<Utc>) -> Option<f64> {
        let views = self.settled_views(now)?;
        let parent = self
            .parent_views
            .filter(|views| *views >= MIN_PARENT_VIEWS)?;
        #[allow(clippy::cast_precision_loss, reason = "view counts are far below 2^52")]
        Some(views as f64 * 1_000.0 / parent as f64)
    }

    /// Whether his own percentiles are taken over this post.
    fn in_population(&self, now: DateTime<Utc>) -> bool {
        self.writer == "him"
            && self
                .created_at
                .is_some_and(|created| now - created <= PERCENTILE_WINDOW)
    }
}

/// Whether two posts went out within `PEER_SPAN` of each other. A post with no time has no peers.
fn same_month(row: &Row, other: &Row) -> bool {
    row.created_at
        .zip(other.created_at)
        .is_some_and(|(left, right)| (left - right).abs() <= PEER_SPAN)
}

impl Store {
    /// Measures every post of `handle` and files the decisions they reveal. Pure code over what
    /// is already stored: nothing is read from X and no model is called.
    pub async fn measure_posts(&self, handle: OwnHandle) -> Result<Refreshed, StoreError> {
        let refreshed = self
            .call(move |conn| {
                let now = Utc::now();
                // Decisions first: a suggestion he changed makes the post `edited`, not Asterick's.
                let decisions =
                    find_decisions(conn, &own_rows(conn, &handle)?)? + find_edited_replies(conn)?;
                let rows = own_rows(conn, &handle)?;
                let settled = write_outcomes(conn, &handle, &rows, now)?;
                Ok(Refreshed {
                    posts: rows.len(),
                    settled,
                    decisions,
                })
            })
            .await?;
        Ok(refreshed)
    }

    /// Every post he wrote himself, for the feature table and the style defaults.
    pub async fn own_samples(&self) -> Result<Vec<Sample>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(
                "SELECT o.kind, o.settled_views, o.pct, o.features,
                        (SELECT MAX(views) FROM metric_snapshots WHERE post_id = o.post_id)
                 FROM post_outcomes o WHERE o.writer = 'him'",
            )?;
            let rows = statement
                .query_map([], |row| {
                    let features: String = row.get(3)?;
                    let settled: Option<i64> = row.get(1)?;
                    let latest: Option<i64> = row.get(4)?;
                    Ok(Sample {
                        kind: row.get(0)?,
                        views: settled.or(latest),
                        pct: row.get(2)?,
                        features: serde_json::from_str(&features).unwrap_or_default(),
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            Ok(rows)
        })
        .await
    }

    /// How many posts he wrote himself are measured, and how many have a day's views.
    pub async fn own_counts(&self) -> Result<(usize, usize), StoreError> {
        self.call(|conn| {
            let (all, settled): (i64, i64) = conn.query_row(
                "SELECT COUNT(*), COUNT(settled_views) FROM post_outcomes WHERE writer = 'him'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            Ok((
                usize::try_from(all).unwrap_or_default(),
                usize::try_from(settled).unwrap_or_default(),
            ))
        })
        .await
    }

    /// Four of his best posts of `kinds` (the same `topic` first, newest first), two ordinary
    /// ones, and up to two that Asterick wrote and nobody saw, each with the post it answered.
    /// Plain SQL: he has too few posts for embeddings. `exclude` keeps a post from being its own
    /// example.
    pub async fn own_exemplars(
        &self,
        kinds: &[&str],
        topic: &str,
        exclude: &[String],
    ) -> Result<Exemplars, StoreError> {
        let kinds: Vec<String> = kinds.iter().map(|kind| (*kind).to_owned()).collect();
        let (topic, exclude) = (topic.to_owned(), exclude.to_vec());
        self.call(move |conn| {
            let measured: Vec<PostOutcome> = outcomes(conn)?
                .into_iter()
                .filter(|outcome| {
                    kinds.contains(&outcome.kind)
                        && outcome.standing.is_some()
                        && !exclude.contains(&outcome.post_id)
                })
                .collect();
            Ok(choose(&measured, &topic, Utc::now()))
        })
        .await
    }

    /// Every reply he wrote himself, with its views: what the reply writer is told to sound like.
    pub async fn his_replies(&self) -> Result<Vec<(String, Option<i64>)>, StoreError> {
        self.call(|conn| {
            Ok(outcomes(conn)?
                .into_iter()
                .filter(|outcome| outcome.kind == "reply" && outcome.writer == "him")
                .map(|outcome| (outcome.text, outcome.views_24h.or(outcome.views)))
                .collect())
        })
        .await
    }

    /// Every measured post, newest first.
    pub async fn outcomes(&self) -> Result<Vec<PostOutcome>, StoreError> {
        self.call(|conn| Ok(outcomes(conn)?)).await
    }

    /// The median views and standing of each group of posts with a day's views: his own, the
    /// ones Asterick wrote and he sent, and the ones autopilot sent.
    pub async fn outcome_medians(&self) -> Result<Vec<GroupMedian>, StoreError> {
        Ok(medians(&self.outcomes().await?))
    }
}

fn medians(outcomes: &[PostOutcome]) -> Vec<GroupMedian> {
    let who = |outcome: &PostOutcome| match (outcome.writer.as_str(), outcome.autopilot) {
        ("him", _) => Some("him"),
        ("asterick", true) => Some("autopilot"),
        ("asterick", false) => Some("asterick"),
        _ => None,
    };
    let mut groups = Vec::new();
    for name in ["him", "asterick", "autopilot"] {
        for kind in ["original", "quote", "reply"] {
            let group: Vec<&PostOutcome> = outcomes
                .iter()
                .filter(|outcome| {
                    who(outcome) == Some(name) && outcome.kind == kind && outcome.pct.is_some()
                })
                .collect();
            if group.is_empty() {
                continue;
            }
            #[allow(clippy::cast_precision_loss, reason = "view counts are far below 2^52")]
            let views = group
                .iter()
                .filter_map(|outcome| outcome.views_24h.or(outcome.views))
                .map(|views| views as f64);
            groups.push(GroupMedian {
                who: name,
                kind: kind.to_owned(),
                posts: group.len(),
                median_views: median(views),
                median_standing: median(group.iter().filter_map(|outcome| outcome.standing)),
            });
        }
    }
    groups
}

pub(super) fn outcomes(conn: &Connection) -> rusqlite::Result<Vec<PostOutcome>> {
    let readings = own_readings(conn)?;
    let mut statement = conn.prepare_cached(
        "SELECT o.post_id, o.writer, o.autopilot, o.kind, o.topic, p.text, p.created_at,
                o.views_2h, o.views_24h,
                (SELECT MAX(views) FROM metric_snapshots WHERE post_id = o.post_id),
                q.handle, q.text, o.parent_views, o.reach, o.pct, o.reach_pct
         FROM post_outcomes o
         JOIN posts p ON p.id = o.post_id
         LEFT JOIN posts q ON q.id = CASE o.kind
              WHEN 'reply' THEN p.reply_to_id
              WHEN 'quote' THEN p.quoted_id END
         ORDER BY p.created_at DESC",
    )?;
    let rows = statement.query_map([], |row| {
        let (pct, reach_pct): (Option<f64>, Option<f64>) = (row.get(14)?, row.get(15)?);
        Ok(PostOutcome {
            post_id: row.get(0)?,
            writer: row.get(1)?,
            autopilot: row.get(2)?,
            kind: row.get(3)?,
            topic: row.get(4)?,
            text: row.get(5)?,
            posted_at: row.get(6)?,
            views_2h: row.get(7)?,
            views_24h: row.get(8)?,
            views: row.get(9)?,
            parent_handle: row.get(10)?,
            parent_text: row.get(11)?,
            parent_views: row.get(12)?,
            reach: row.get(13)?,
            pct,
            reach_pct,
            standing: standing(pct, reach_pct),
            follows: None,
        })
    })?;
    let mut list: Vec<PostOutcome> = rows.collect::<rusqlite::Result<_>>()?;
    for outcome in &mut list {
        outcome.follows = outcome
            .posted_at
            .and_then(|at| super::follows::gained(&readings, at));
    }
    Ok(list)
}

/// The follower reads of every account the database holds posts of, which is his own: only his
/// profile is read for posts with follower counts.
fn own_readings(conn: &Connection) -> rusqlite::Result<Vec<super::follows::Reading>> {
    let handle: Option<String> = conn
        .query_row(
            "SELECT p.handle FROM metric_snapshots m JOIN posts p ON p.id = m.post_id
             WHERE m.followers_at IS NOT NULL GROUP BY p.handle ORDER BY COUNT(*) DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    match handle {
        Some(handle) => super::follows::readings(conn, &OwnHandle::from(handle.as_str())),
        None => Ok(Vec::new()),
    }
}

fn exemplar(outcome: &PostOutcome) -> Exemplar {
    Exemplar {
        post_id: outcome.post_id.clone(),
        kind: outcome.kind.clone(),
        text: outcome.text.clone(),
        views: outcome.views,
        standing: outcome.standing,
        answered: outcome
            .parent_handle
            .clone()
            .zip(outcome.parent_text.clone()),
    }
}

/// His top posts, then his ordinary ones, then Asterick's flops, from measured posts of the
/// wanted kinds, newest first.
fn choose(measured: &[PostOutcome], topic: &str, now: DateTime<Utc>) -> Exemplars {
    let old = |outcome: &PostOutcome| {
        outcome
            .posted_at
            .is_some_and(|posted| now - posted > RECENT)
    };
    let stands = |outcome: &PostOutcome| outcome.standing.unwrap_or_default();
    // A post that opens with a mention only reads in the thread it was written under.
    let mut his: Vec<&PostOutcome> = measured
        .iter()
        .filter(|outcome| outcome.writer == "him" && !outcome.text.trim_start().starts_with('@'))
        .collect();
    // Same topic first; the list is already newest first.
    his.sort_by_key(|outcome| outcome.topic != topic);
    let mut top: Vec<&PostOutcome> = Vec::new();
    let mut older = 0;
    for outcome in &his {
        if top.len() == TOP_EXEMPLARS {
            break;
        }
        if stands(outcome) < voice::TOP_PCT || (old(outcome) && older == OLD_EXEMPLARS) {
            continue;
        }
        older += usize::from(old(outcome));
        top.push(outcome);
    }
    let mut rest: Vec<&PostOutcome> = his
        .iter()
        .copied()
        .filter(|outcome| {
            !old(outcome) && !top.iter().any(|taken| taken.post_id == outcome.post_id)
        })
        .collect();
    rest.sort_by(|left, right| {
        (stands(left) - voice::MEDIAN_PCT)
            .abs()
            .total_cmp(&(stands(right) - voice::MEDIAN_PCT).abs())
    });
    let flops = measured
        .iter()
        .filter(|outcome| outcome.writer == "asterick" && stands(outcome) <= FLOP_PCT)
        .take(FLOP_EXEMPLARS);
    Exemplars {
        top: top.into_iter().map(exemplar).collect(),
        ordinary: rest
            .into_iter()
            .take(ORDINARY_EXEMPLARS)
            .map(exemplar)
            .collect(),
        flops: flops.map(exemplar).collect(),
    }
}

/// Every post on his account that is not a repost, with who wrote it.
fn own_rows(conn: &Connection, handle: &OwnHandle) -> rusqlite::Result<Vec<Row>> {
    let mut statement = conn.prepare_cached(
        "SELECT p.id, p.text, p.media_type, p.is_reply, p.quoted_id, p.reply_to_id, p.created_at,
                (SELECT MAX(views) FROM metric_snapshots WHERE post_id = p.id),
                EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id)
                    OR EXISTS (SELECT 1 FROM reply_suggestions s WHERE s.post_id = p.id)
                    OR EXISTS (SELECT 1 FROM post_attempts a WHERE a.post_id = p.id)
                    OR EXISTS (SELECT 1 FROM autopilot_log l WHERE l.post_id = p.id),
                EXISTS (SELECT 1 FROM draft_events e
                        WHERE e.kind = 'reply_edited' AND e.post_id = p.id)
                    OR EXISTS (SELECT 1 FROM draft_events e JOIN drafts d ON d.id = e.draft_id
                               WHERE e.kind = 'edited' AND d.post_id = p.id),
                EXISTS (SELECT 1 FROM autopilot_log l
                        WHERE l.post_id = p.id AND l.actor = 'autopilot' AND l.status = 'posted')
         FROM posts p
         WHERE p.handle = ?1 COLLATE NOCASE AND p.is_repost = 0 AND TRIM(p.text) != ''
         ORDER BY p.created_at",
    )?;
    let mut rows = statement
        .query_map([handle.as_str()], |row| {
            let id: String = row.get(0)?;
            let is_reply: bool = row.get(3)?;
            let quoted: Option<String> = row.get(4)?;
            let reply_to: Option<String> = row.get(5)?;
            // The reader used to store a post as quoting itself; that is no quote.
            let quoted = quoted.filter(|quoted| *quoted != id);
            let (kind, parent) = if is_reply {
                ("reply", reply_to)
            } else if quoted.is_some() {
                ("quote", quoted)
            } else {
                ("original", None)
            };
            let (written, edited): (bool, bool) = (row.get(8)?, row.get(9)?);
            Ok(Row {
                id,
                text: row.get(1)?,
                media: row.get(2)?,
                kind,
                parent,
                created_at: row.get(6)?,
                views: row.get(7)?,
                writer: match (written, edited) {
                    (true, true) => "edited",
                    (true, false) => "asterick",
                    (false, _) => "him",
                },
                autopilot: row.get(10)?,
                parent_views: None,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // A draft or suggestion he pasted into X himself left no link behind, but its words did.
    let written = asterick_texts(conn)?;
    for row in rows.iter_mut().filter(|row| row.writer == "him") {
        let mine = tokens(&row.text);
        if written.iter().any(|theirs| same_words(&mine, theirs)) {
            row.writer = "asterick";
        }
    }
    let mut parent_views =
        conn.prepare_cached("SELECT MAX(views) FROM metric_snapshots WHERE post_id = ?1")?;
    for row in &mut rows {
        if let Some(parent) = &row.parent {
            row.parent_views = parent_views.query_row([parent], |views| views.get(0))?;
        }
    }
    Ok(rows)
}

/// The words of everything Asterick wrote for him: drafts, reply options and what it sent.
fn asterick_texts(conn: &Connection) -> rusqlite::Result<Vec<Vec<String>>> {
    let mut statement = conn.prepare_cached(
        "SELECT text FROM drafts UNION SELECT text FROM reply_suggestions
         UNION SELECT text FROM post_attempts UNION SELECT text FROM autopilot_log",
    )?;
    let texts = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(texts.iter().map(|text| tokens(text)).collect())
}

/// Whether two texts are the same but for a word or two: nearly every word shared, and nearly
/// the same length. A two-word post is never matched this way.
fn same_words(left: &[String], right: &[String]) -> bool {
    let (short, long) = (left.len().min(right.len()), left.len().max(right.len()));
    short >= 4 && short * 5 >= long * 4 && voice::overlap(left, right) >= 0.9
}

/// The reading of `post` nearest the window's target age, if one was taken inside the window.
pub(super) fn views_near(
    conn: &Connection,
    post: &str,
    created: DateTime<Utc>,
    window: Window,
) -> rusqlite::Result<Option<i64>> {
    let mut statement = conn.prepare_cached(
        "SELECT captured_at, views FROM metric_snapshots
         WHERE post_id = ?1 AND views IS NOT NULL AND captured_at >= ?2 AND captured_at <= ?3",
    )?;
    let readings = statement
        .query_map(
            params![post, created + window.earliest, created + window.latest],
            |row| Ok((row.get::<_, DateTime<Utc>>(0)?, row.get::<_, i64>(1)?)),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(readings
        .into_iter()
        .min_by_key(|(captured, _)| ((*captured - created) - window.target).abs())
        .map(|(_, views)| views))
}

/// Writes one row per post. Returns how many posts got a day's views for the first time.
fn write_outcomes(
    conn: &Connection,
    handle: &OwnHandle,
    rows: &[Row],
    now: DateTime<Utc>,
) -> rusqlite::Result<usize> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM post_outcomes WHERE post_id NOT IN
             (SELECT id FROM posts WHERE handle = ?1 COLLATE NOCASE AND is_repost = 0)",
        [handle.as_str()],
    )?;
    let settled_before: i64 = tx.query_row(
        "SELECT COUNT(settled_views) FROM post_outcomes",
        [],
        |row| row.get(0),
    )?;
    for row in rows {
        // A reply is read under someone else's post; a post or a quote on his own timeline. With
        // four quotes to his name, quotes are ranked together with his posts.
        // Only posts of about the same age are compared: lifetime views favour old posts, so a
        // post is ranked against those within a month of it.
        let peers = || {
            rows.iter().filter(|other| {
                (other.kind == "reply") == (row.kind == "reply")
                    && other.in_population(now)
                    && same_month(row, other)
            })
        };
        let views: Vec<i64> = peers()
            .filter_map(|other| other.settled_views(now))
            .collect();
        let reaches: Vec<f64> = peers().filter_map(|other| other.reach(now)).collect();
        let settled_views = row.settled_views(now);
        let reach = row.reach(now);
        let aged = |window: Window| match row.created_at {
            Some(created) if now - created >= window.latest => {
                views_near(&tx, &row.id, created, window)
            }
            _ => Ok(None),
        };
        let features = voice::features(&row.text, row.media.as_deref());
        tx.execute(
            "INSERT INTO post_outcomes (post_id, kind, settled_views, pct, features, topic,
                                        computed_at, writer, autopilot, views_2h, views_24h,
                                        parent_views, reach, reach_pct)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT (post_id) DO UPDATE SET kind = ?2, settled_views = ?3, pct = ?4,
                 features = ?5, topic = ?6, computed_at = ?7, writer = ?8, autopilot = ?9,
                 views_2h = ?10, views_24h = ?11, parent_views = ?12, reach = ?13,
                 reach_pct = ?14",
            params![
                row.id,
                row.kind,
                settled_views,
                settled_views
                    .filter(|_| views.len() >= MIN_POPULATION)
                    .map(|mine| voice::percentile(mine, &views)),
                serde_json::to_string(&features).unwrap_or_else(|_| "{}".to_owned()),
                voice::topic_of(&row.text),
                now,
                row.writer,
                row.autopilot,
                aged(EARLY_AGE)?,
                aged(DAY_AGE)?,
                row.parent_views,
                reach,
                reach
                    .filter(|_| reaches.len() >= MIN_POPULATION)
                    .map(|mine| voice::percentile(mine, &reaches)),
            ],
        )?;
    }
    let settled_now: i64 = tx.query_row(
        "SELECT COUNT(settled_views) FROM post_outcomes",
        [],
        |row| row.get(0),
    )?;
    tx.commit()?;
    Ok(usize::try_from(settled_now - settled_before).unwrap_or_default())
}

/// The suggestion or draft whose words are closest to `text`, among `(id, candidate text)`.
fn closest(options: Vec<(i64, String)>, text: &str) -> Option<(i64, String)> {
    let mine = tokens(text);
    options.into_iter().max_by(|left, right| {
        voice::overlap(&mine, &tokens(&left.1)).total_cmp(&voice::overlap(&mine, &tokens(&right.1)))
    })
}

/// A reply or quote he wrote for a post that Asterick had a draft or suggestion open for: the
/// strongest signal, the draft against what he wrote about the same target.
fn find_decisions(conn: &Connection, rows: &[Row]) -> rusqlite::Result<usize> {
    let mut found = 0;
    for row in rows.iter().filter(|row| row.writer == "him") {
        let (Some(parent), Some(created)) = (&row.parent, row.created_at) else {
            continue;
        };
        let known: i64 = conn.query_row(
            "SELECT COUNT(*) FROM draft_events WHERE post_id = ?1 AND kind = 'wrote_own'",
            [&row.id],
            |r| r.get(0),
        )?;
        if known > 0 {
            continue;
        }
        let mut statement = conn.prepare_cached(
            "SELECT id, text FROM reply_suggestions
             WHERE parent_id = ?1 AND post_id IS NULL AND created_at <= ?2",
        )?;
        let suggestions = statement
            .query_map(params![parent, created], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<(i64, String)>>>()?;
        if let Some((id, text)) = closest(suggestions, &row.text) {
            found += conn.execute(
                "INSERT OR IGNORE INTO draft_events (suggestion_id, kind, original_text,
                     final_text, target_post_id, post_id, created_at)
                 VALUES (?1, 'wrote_own', ?2, ?3, ?4, ?5, ?6)",
                params![id, text, row.text, parent, row.id, Utc::now()],
            )?;
            continue;
        }
        let mut statement = conn.prepare_cached(
            "SELECT d.id, d.text FROM drafts d
             WHERE d.post_id IS NULL AND d.status IN ('proposed', 'approved', 'rejected')
               AND d.created_at <= ?2
               AND d.story_id IN (SELECT story_id FROM news_items WHERE url LIKE '%/status/' || ?1)",
        )?;
        let drafts = statement
            .query_map(params![parent, created], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<(i64, String)>>>()?;
        if let Some((id, text)) = closest(drafts, &row.text) {
            found += conn.execute(
                "INSERT OR IGNORE INTO draft_events (draft_id, kind, original_text, final_text,
                     target_post_id, post_id, created_at)
                 VALUES (?1, 'wrote_own', ?2, ?3, ?4, ?5, ?6)",
                params![id, text, row.text, parent, row.id, Utc::now()],
            )?;
        }
    }
    Ok(found)
}

/// A reply sent from a suggestion whose text differs from the suggestion: he changed it.
fn find_edited_replies(conn: &Connection) -> rusqlite::Result<usize> {
    let mut statement = conn.prepare_cached(
        "SELECT s.id, s.text, s.parent_id, p.id, p.text
         FROM reply_suggestions s JOIN posts p ON p.id = s.post_id
         WHERE NOT EXISTS (SELECT 1 FROM draft_events e
                           WHERE e.post_id = p.id AND e.kind = 'reply_edited')",
    )?;
    let sent = statement
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut found = 0;
    for (suggestion, text, parent, post, posted) in sent {
        if tokens(&text) == tokens(&posted) {
            continue;
        }
        found += conn.execute(
            "INSERT OR IGNORE INTO draft_events (suggestion_id, kind, original_text, final_text,
                 target_post_id, post_id, created_at)
             VALUES (?1, 'reply_edited', ?2, ?3, ?4, ?5, ?6)",
            params![suggestion, text, posted, parent, post, Utc::now()],
        )?;
    }
    Ok(found)
}

/// Test data for the other modules: `count` replies of his, five days old, each under a post by
/// `big`, with views that rise with the number, already measured.
#[cfg(test)]
pub(crate) async fn seed_replies(store: &Store, count: usize) {
    store
        .call(move |conn| {
            for i in 0..count {
                let created = Utc::now() - TimeDelta::days(5);
                conn.execute(
                    "INSERT INTO posts (id, handle, created_at, created_precision, text, has_link,
                         is_reply, is_repost, first_seen_at)
                     VALUES (?1, 'big', ?2, 'exact', ?3, 0, 0, 0, ?2)",
                    params![format!("p{i}"), created, format!("big post number {i}")],
                )?;
                conn.execute(
                    "INSERT INTO posts (id, handle, created_at, created_precision, text, has_link,
                         is_reply, is_repost, first_seen_at, reply_to_id, reply_to_handle)
                     VALUES (?1, 'me', ?2, 'exact', ?3, 0, 1, 0, ?2, ?4, 'big')",
                    params![format!("r{i}"), created, format!("My reply number {i}"), format!("p{i}")],
                )?;
                conn.execute(
                    "INSERT INTO metric_snapshots (post_id, captured_at, views) VALUES (?1, ?2, ?3)",
                    params![format!("r{i}"), Utc::now(), 10 * (i64::try_from(i).unwrap() + 1)],
                )?;
            }
            Ok(())
        })
        .await
        .unwrap();
    store.measure_posts("me".into()).await.unwrap();
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::xlab::Timeline;

    const ME: &str = "me";

    fn timeline(posts: &serde_json::Value) -> Timeline {
        serde_json::from_value(json!({
            "page": "https://x.com/me", "captured_at": Utc::now(), "profile_followers": 30,
            "stopped_by_wall": false, "posts": posts,
        }))
        .unwrap()
    }

    fn post(
        id: &str,
        handle: &str,
        text: &str,
        age_hours: i64,
        views: u64,
        extra: &serde_json::Value,
    ) -> serde_json::Value {
        let mut post = json!({
            "id": id, "handle": handle, "author": handle,
            "created_at": Utc::now() - TimeDelta::hours(age_hours), "text": text,
            "replies": 0, "reposts": 0, "likes": 0, "bookmarks": null, "views": views,
            "media_type": "none", "has_link": false, "is_repost": false, "is_reply": false,
            "quoted_id": null, "is_ad": false
        });
        for (key, value) in extra.as_object().unwrap() {
            post[key] = value.clone();
        }
        post
    }

    /// Ten of his posts: eight old and settled with rising views, two fresh.
    async fn store_with_posts() -> Store {
        let store = Store::open_in_memory().unwrap();
        let mut posts = Vec::new();
        for i in 0..8 {
            posts.push(post(
                &format!("{}", 100 + i),
                ME,
                &format!("Post number {i}"),
                100,
                10 * (i + 1),
                &json!({}),
            ));
        }
        posts.push(post("200", ME, "Fresh one", 2, 5, &json!({})));
        // The reader files a post as quoting itself.
        posts.push(post(
            "201",
            ME,
            "Self quote",
            100,
            1,
            &json!({"quoted_id": "201"}),
        ));
        store
            .record_timeline(timeline(&json!(posts)))
            .await
            .unwrap();
        store
    }

    #[tokio::test]
    async fn his_posts_are_measured_with_a_percentile_once_settled() {
        let store = store_with_posts().await;
        let refreshed = store.measure_posts(ME.into()).await.unwrap();
        assert_eq!(refreshed.posts, 10);
        let (all, settled) = store.own_counts().await.unwrap();
        assert_eq!((all, settled), (10, 9));
        let (kind, pct): (String, Option<f64>) = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT kind, pct FROM post_outcomes WHERE post_id = '200'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?)
            })
            .await
            .unwrap();
        // A post two hours old has no percentile, and a self-quote is an original.
        assert_eq!((kind.as_str(), pct), ("original", None));
        let quote_kind: String = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT kind FROM post_outcomes WHERE post_id = '201'",
                    [],
                    |row| row.get(0),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(quote_kind, "original");
    }

    #[tokio::test]
    async fn exemplars_are_the_top_quartile_and_never_the_excluded_post() {
        let store = store_with_posts().await;
        store.measure_posts(ME.into()).await.unwrap();
        let all = store
            .own_exemplars(&["original"], "other", &[])
            .await
            .unwrap();
        // Views 10..80 and a 1: the top quartile is 70 and 80 and the best are never the worst.
        assert!(
            all.top
                .iter()
                .all(|exemplar| exemplar.standing.unwrap() >= 75.0)
        );
        assert_ne!(all.top.len(), 0);
        assert!(
            all.ordinary
                .iter()
                .all(|exemplar| !all.top.contains(exemplar))
        );
        let best = all.top[0].post_id.clone();
        let without = store
            .own_exemplars(&["original"], "other", std::slice::from_ref(&best))
            .await
            .unwrap();
        assert!(!without.ids().contains(&best));
    }

    #[test]
    fn the_writers_examples_are_only_posts_he_wrote() {
        let outcome = |id: &str, writer: &str, standing: f64| PostOutcome {
            post_id: id.to_owned(),
            writer: writer.to_owned(),
            autopilot: false,
            kind: "original".to_owned(),
            topic: "other".to_owned(),
            text: format!("post {id}"),
            posted_at: Some(Utc::now()),
            views_2h: None,
            views_24h: Some(100),
            views: Some(100),
            parent_handle: None,
            parent_text: None,
            parent_views: None,
            reach: None,
            pct: Some(standing),
            reach_pct: None,
            standing: Some(standing),
            follows: None,
        };
        // Engine draft 65, labelled asterick, stands above all of his own.
        let measured = [
            outcome("65", "asterick", 99.0),
            outcome("1", "him", 90.0),
            outcome("2", "him", 80.0),
            outcome("3", "edited", 95.0),
        ];
        let chosen = choose(&measured, "other", Utc::now());
        let ids: Vec<&str> = chosen
            .top
            .iter()
            .chain(&chosen.ordinary)
            .map(|e| e.post_id.as_str())
            .collect();
        assert_eq!(chosen.top[0].post_id, "1");
        assert!(!ids.contains(&"65") && !ids.contains(&"3"), "{ids:?}");
    }

    #[tokio::test]
    async fn only_replies_autopilot_sent_are_marked_autopilot() {
        let store = Store::open_in_memory().unwrap();
        let replies = [
            ("901", "the first one went out by itself"),
            ("902", "the second he sent by hand"),
        ];
        let posts: Vec<_> = replies
            .iter()
            .map(|(id, text)| post(id, ME, text, 5, 40, &json!({"is_reply": true})))
            .collect();
        store
            .record_timeline(timeline(&json!(posts)))
            .await
            .unwrap();
        store
            .call(|conn| {
                for (id, actor) in [("901", "autopilot"), ("902", "you")] {
                    conn.execute(
                        "INSERT INTO autopilot_log (channel, text, mode, checks, status, acted_at,
                             post_id, actor)
                         VALUES ('replies', ?1, 'reply', '[]', 'posted', ?2, ?3, ?4)",
                        params![format!("log {id}"), Utc::now(), id, actor],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        store.measure_posts(ME.into()).await.unwrap();
        let found = store.outcomes().await.unwrap();
        let flag = |id: &str| {
            found
                .iter()
                .find(|post| post.post_id == id)
                .unwrap()
                .autopilot
        };
        assert!(flag("901"));
        assert!(!flag("902"));
    }

    #[tokio::test]
    async fn views_at_two_hours_and_a_day_are_read_inside_their_windows() {
        let store = Store::open_in_memory().unwrap();
        // Two posts 40 hours old, so both windows have passed.
        let posts = [
            post("301", ME, "read at the right ages", 40, 0, &json!({})),
            post("302", ME, "read too early and too late", 40, 0, &json!({})),
        ];
        store
            .record_timeline(timeline(&json!(posts)))
            .await
            .unwrap();
        store
            .call(|conn| {
                let created: DateTime<Utc> =
                    conn.query_row("SELECT created_at FROM posts WHERE id = '301'", [], |r| r.get(0))?;
                conn.execute("DELETE FROM metric_snapshots", [])?;
                // (post, minutes after it went out, views)
                for (id, minutes, views) in [
                    ("301", 30, 5),
                    ("301", 100, 20),
                    ("301", 150, 30),
                    ("301", 240, 40),
                    ("301", 1_500, 100),
                    ("301", 2_000, 120),
                    ("302", 30, 5),
                    ("302", 240, 40),
                    ("302", 900, 80),
                ] {
                    conn.execute(
                        "INSERT INTO metric_snapshots (post_id, captured_at, views) VALUES (?1, ?2, ?3)",
                        params![id, created + TimeDelta::minutes(minutes), views],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        store.measure_posts(ME.into()).await.unwrap();
        let found = store.outcomes().await.unwrap();
        let of = |id: &str| {
            let post = found.iter().find(|post| post.post_id == id).unwrap();
            (post.views_2h, post.views_24h)
        };
        assert_eq!(of("301"), (Some(20), Some(100)));
        assert_eq!(of("302"), (None, None));
    }

    #[tokio::test]
    async fn a_reply_he_wrote_over_an_open_suggestion_is_a_decision() {
        let store = Store::open_in_memory().unwrap();
        let parent = post(
            "900",
            "big",
            "we shipped webgpu support",
            5,
            800,
            &json!({}),
        );
        let theirs = post(
            "901",
            ME,
            "bro webgpu on mobile when",
            1,
            3,
            &json!({"is_reply": true}),
        );
        store
            .record_timeline(timeline(&json!([parent, theirs])))
            .await
            .unwrap();
        store
            .call(|conn| {
                conn.execute(
                    "UPDATE posts SET reply_to_id = '900', reply_to_handle = 'big' WHERE id = '901'",
                    [],
                )?;
                conn.execute(
                    "INSERT INTO reply_suggestions (parent_id, kind, text, created_at)
                     VALUES ('900', 'question', 'does it run on mobile yet?', ?1)",
                    [Utc::now() - TimeDelta::hours(2)],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let refreshed = store.measure_posts(ME.into()).await.unwrap();
        assert_eq!(refreshed.decisions, 1);
        // A second read finds nothing new, and a task is waiting to reflect on the first.
        assert_eq!(store.measure_posts(ME.into()).await.unwrap().decisions, 0);
        let (kind, original, own): (String, String, String) = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT kind, original_text, final_text FROM draft_events",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(kind, "wrote_own");
        assert_eq!(original, "does it run on mobile yet?");
        assert_eq!(own, "bro webgpu on mobile when");
    }

    #[tokio::test]
    async fn a_suggestion_he_changed_before_sending_is_a_reply_edited_decision() {
        let store = Store::open_in_memory().unwrap();
        let parent = post(
            "900",
            "big",
            "we shipped webgpu support",
            5,
            800,
            &json!({}),
        );
        let sent = post(
            "901",
            ME,
            "does it run on mobile yet bro",
            1,
            3,
            &json!({"is_reply": true}),
        );
        store
            .record_timeline(timeline(&json!([parent, sent])))
            .await
            .unwrap();
        store
            .call(|conn| {
                conn.execute(
                    "INSERT INTO reply_suggestions (parent_id, kind, text, post_id, created_at)
                     VALUES ('900', 'question', 'does it run on mobile yet?', '901', ?1)",
                    [Utc::now() - TimeDelta::hours(2)],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(store.measure_posts(ME.into()).await.unwrap().decisions, 1);
        let (kind, draft, went_out): (String, String, String) = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT kind, original_text, final_text FROM draft_events",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )?)
            })
            .await
            .unwrap();
        assert_eq!(kind, "reply_edited");
        assert_eq!(draft, "does it run on mobile yet?");
        assert_eq!(went_out, "does it run on mobile yet bro");
        // The post he sent from a suggestion is Asterick's, not one of his hand-written ones.
        assert_eq!(store.own_counts().await.unwrap().0, 0);
        // Sent as it was written, it is no decision.
        store
            .call(|conn| {
                conn.execute(
                    "UPDATE posts SET text = 'does it run on mobile yet?' WHERE id = '901'",
                    [],
                )?;
                conn.execute("DELETE FROM draft_events", [])?;
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(store.measure_posts(ME.into()).await.unwrap().decisions, 0);
    }
}
