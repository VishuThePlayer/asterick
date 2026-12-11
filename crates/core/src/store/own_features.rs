//! His hand-written posts, measured in code after each read of his profile: features, topic,
//! percentile within the kind, and the decisions they reveal (a reply or quote he wrote himself
//! where Asterick had a draft or suggestion open, or a suggestion he changed before sending).

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, params};
use serde::Serialize;

use super::{OwnHandle, Store, StoreError};
use crate::engine::voice::{self, Sample};
use crate::xlab::verify::tokens;

/// A post is settled once its views have stopped growing, about two days in.
const SETTLED_AFTER: TimeDelta = TimeDelta::hours(48);
/// Percentiles are taken over posts of this age at most.
const PERCENTILE_WINDOW: TimeDelta = TimeDelta::days(365);
/// Top posts shown to the writer, and how many may be older than the window.
const TOP_EXEMPLARS: usize = 4;
const OLD_EXEMPLARS: usize = 1;
const ORDINARY_EXEMPLARS: usize = 2;
/// The reviewer is shown this many pairs of one of his best posts and a draft he rejected.
const CALIBRATION_PAIRS: usize = 3;
/// The post an exemplar answered is cut to this many characters.
const ANSWERED_CHARS: usize = 200;

/// One post of his, kept for the writer to learn from.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Exemplar {
    pub post_id: String,
    pub kind: String,
    pub text: String,
    pub views: Option<i64>,
    pub pct: Option<f64>,
    /// The handle and text of the post it answered, when that post is stored.
    pub answered: Option<(String, String)>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Exemplars {
    /// Top-quartile posts of his, the same topic first.
    pub top: Vec<Exemplar>,
    /// Posts near the median of their kind, shown for contrast.
    pub ordinary: Vec<Exemplar>,
}

impl Exemplars {
    #[must_use]
    pub fn ids(&self) -> Vec<String> {
        self.top
            .iter()
            .chain(&self.ordinary)
            .map(|exemplar| exemplar.post_id.clone())
            .collect()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.top.is_empty() && self.ordinary.is_empty()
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

/// Posts and drafts the reviewer is calibrated against.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Calibration {
    /// One of his best posts with its views, and a draft he rejected on the same topic.
    pub pairs: Vec<(String, Option<i64>, String)>,
}

/// What a read of his profile changed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Refreshed {
    pub posts: usize,
    /// New decisions for the micro-reflection: `wrote_own` and `reply_edited`.
    pub decisions: usize,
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
}

impl Store {
    /// Measures every hand-written post of `handle` and files the decisions they reveal. Pure
    /// code over what is already stored: nothing is read from X and no model is called.
    pub async fn refresh_own_features(&self, handle: OwnHandle) -> Result<Refreshed, StoreError> {
        let refreshed = self
            .call(move |conn| {
                let now = Utc::now();
                let rows = own_rows(conn, &handle)?;
                let posts = write_features(conn, &rows, now)?;
                let decisions = find_decisions(conn, &rows)? + find_edited_replies(conn)?;
                Ok(Refreshed { posts, decisions })
            })
            .await?;
        if refreshed.decisions > 0 {
            self.queue_reflection().await?;
        }
        Ok(refreshed)
    }

    /// Every measured post, for the feature table and the style defaults.
    pub async fn own_samples(&self) -> Result<Vec<Sample>, StoreError> {
        self.call(|conn| {
            let mut statement = conn.prepare_cached(
                "SELECT f.kind, f.settled_views, f.pct, f.features,
                        (SELECT MAX(views) FROM metric_snapshots WHERE post_id = f.post_id)
                 FROM own_post_features f",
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

    /// A few pairs for the reviewer: one of his best posts beside a draft he rejected on the same
    /// topic (any rejected draft when none matches). A post in `exclude` is never an example.
    pub async fn calibration(&self, exclude: &[String]) -> Result<Calibration, StoreError> {
        let exclude = exclude.to_vec();
        self.call(move |conn| {
            let mut statement = conn.prepare_cached(
                "SELECT f.post_id, p.text, f.settled_views FROM own_post_features f
                 JOIN posts p ON p.id = f.post_id
                 WHERE f.pct IS NOT NULL AND f.pct >= ?1 ORDER BY f.settled_views DESC",
            )?;
            let top = statement
                .query_map([voice::TOP_PCT], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<(String, String, Option<i64>)>>>()?;
            let mut statement = conn.prepare_cached(
                "SELECT DISTINCT original_text FROM draft_events
                 WHERE kind = 'rejected' AND original_text IS NOT NULL ORDER BY id DESC",
            )?;
            let mut rejected = statement
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut pairs = Vec::new();
            for (id, text, views) in top {
                if pairs.len() == CALIBRATION_PAIRS {
                    break;
                }
                if exclude.contains(&id) || rejected.is_empty() {
                    continue;
                }
                let topic = voice::topic_of(&text);
                let at = rejected
                    .iter()
                    .position(|draft| voice::topic_of(draft) == topic)
                    .unwrap_or(0);
                pairs.push((text, views, rejected.remove(at)));
            }
            Ok(Calibration { pairs })
        })
        .await
    }

    /// How many of his posts are measured, and how many are settled.
    pub async fn own_counts(&self) -> Result<(usize, usize), StoreError> {
        self.call(|conn| {
            let (all, settled): (i64, i64) = conn.query_row(
                "SELECT COUNT(*), COUNT(settled_views) FROM own_post_features",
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

    /// Four of his best posts of `kinds` (the same `topic` first, newest first) and two ordinary
    /// ones, each with the post it answered. Plain SQL: he has too few posts for embeddings.
    /// `exclude` keeps a post from being its own example.
    pub async fn own_exemplars(
        &self,
        kinds: &[&str],
        topic: &str,
        exclude: &[String],
    ) -> Result<Exemplars, StoreError> {
        let kinds: Vec<String> = kinds.iter().map(|kind| (*kind).to_owned()).collect();
        let (topic, exclude) = (topic.to_owned(), exclude.to_vec());
        self.call(move |conn| {
            let mut pool = Vec::new();
            let mut statement = conn.prepare_cached(
                "SELECT f.post_id, f.kind, p.text, f.settled_views, f.pct, f.topic, p.created_at,
                        q.handle, q.text
                 FROM own_post_features f
                 JOIN posts p ON p.id = f.post_id
                 LEFT JOIN posts q ON q.id = CASE f.kind
                      WHEN 'reply' THEN p.reply_to_id
                      WHEN 'quote' THEN p.quoted_id END
                 WHERE f.kind = ?1 AND f.pct IS NOT NULL",
            )?;
            for kind in &kinds {
                let rows = statement.query_map([kind], |row| {
                    let handle: Option<String> = row.get(7)?;
                    let text: Option<String> = row.get(8)?;
                    Ok((
                        Exemplar {
                            post_id: row.get(0)?,
                            kind: row.get(1)?,
                            text: row.get(2)?,
                            views: row.get(3)?,
                            pct: row.get(4)?,
                            answered: handle.zip(text),
                        },
                        row.get::<_, String>(5)?,
                        row.get::<_, Option<DateTime<Utc>>>(6)?,
                    ))
                })?;
                for row in rows {
                    let (exemplar, post_topic, created) = row?;
                    if !exclude.contains(&exemplar.post_id) {
                        pool.push((exemplar, post_topic, created));
                    }
                }
            }
            Ok(choose(pool, &topic, Utc::now()))
        })
        .await
    }
}

/// The top posts, then the ordinary ones, from a pool of measured posts.
fn choose(
    mut pool: Vec<(Exemplar, String, Option<DateTime<Utc>>)>,
    topic: &str,
    now: DateTime<Utc>,
) -> Exemplars {
    let old = |created: Option<DateTime<Utc>>| {
        created.is_some_and(|created| now - created > PERCENTILE_WINDOW)
    };
    let pct = |exemplar: &Exemplar| exemplar.pct.unwrap_or_default();
    // Same topic first, then the newest.
    pool.sort_by(|left, right| {
        (right.1 == topic)
            .cmp(&(left.1 == topic))
            .then(right.2.cmp(&left.2))
    });
    let mut top = Vec::new();
    let mut older = 0;
    let mut taken = Vec::new();
    for (index, (exemplar, _, created)) in pool.iter().enumerate() {
        if top.len() == TOP_EXEMPLARS {
            break;
        }
        if pct(exemplar) < voice::TOP_PCT || (old(*created) && older == OLD_EXEMPLARS) {
            continue;
        }
        older += usize::from(old(*created));
        top.push(exemplar.clone());
        taken.push(index);
    }
    let mut rest: Vec<&(Exemplar, String, Option<DateTime<Utc>>)> = pool
        .iter()
        .enumerate()
        .filter(|(index, _)| !taken.contains(index))
        .map(|(_, row)| row)
        .collect();
    rest.sort_by(|left, right| {
        (pct(&left.0) - voice::MEDIAN_PCT)
            .abs()
            .total_cmp(&(pct(&right.0) - voice::MEDIAN_PCT).abs())
    });
    let ordinary = rest
        .into_iter()
        .take(ORDINARY_EXEMPLARS)
        .map(|(exemplar, ..)| exemplar.clone())
        .collect();
    Exemplars { top, ordinary }
}

/// His posts that no draft or suggestion of Asterick's led to.
fn own_rows(conn: &Connection, handle: &OwnHandle) -> rusqlite::Result<Vec<Row>> {
    let mut statement = conn.prepare_cached(
        "SELECT p.id, p.text, p.media_type, p.is_reply, p.quoted_id, p.reply_to_id, p.created_at,
                (SELECT MAX(views) FROM metric_snapshots WHERE post_id = p.id)
         FROM posts p
         WHERE p.handle = ?1 COLLATE NOCASE AND p.is_repost = 0 AND TRIM(p.text) != ''
           AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id)
           AND NOT EXISTS (SELECT 1 FROM reply_suggestions s WHERE s.post_id = p.id)
         ORDER BY p.created_at",
    )?;
    let rows = statement.query_map([handle.as_str()], |row| {
        let id: String = row.get(0)?;
        let is_reply: bool = row.get(3)?;
        let quoted: Option<String> = row.get(4)?;
        let reply_to: Option<String> = row.get(5)?;
        // The reader often stores a post as quoting itself; that is no quote.
        let quoted = quoted.filter(|quoted| *quoted != id);
        let (kind, parent) = if is_reply {
            ("reply", reply_to)
        } else if quoted.is_some() {
            ("quote", quoted)
        } else {
            ("original", None)
        };
        Ok(Row {
            id,
            text: row.get(1)?,
            media: row.get(2)?,
            kind,
            parent,
            created_at: row.get(6)?,
            views: row.get(7)?,
        })
    })?;
    rows.collect()
}

fn write_features(conn: &Connection, rows: &[Row], now: DateTime<Utc>) -> rusqlite::Result<usize> {
    let settled = |row: &Row| {
        row.created_at
            .is_some_and(|created| now - created >= SETTLED_AFTER)
            .then_some(row.views)
            .flatten()
    };
    let in_window = |row: &Row| {
        row.created_at
            .is_some_and(|created| now - created <= PERCENTILE_WINDOW)
    };
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM own_post_features WHERE post_id NOT IN
             (SELECT p.id FROM posts p WHERE NOT EXISTS (SELECT 1 FROM drafts d WHERE d.post_id = p.id)
                AND NOT EXISTS (SELECT 1 FROM reply_suggestions s WHERE s.post_id = p.id)
                AND p.is_repost = 0)",
        [],
    )?;
    for row in rows {
        let population: Vec<i64> = rows
            .iter()
            .filter(|other| other.kind == row.kind && in_window(other))
            .filter_map(settled)
            .collect();
        let settled_views = settled(row);
        let pct = settled_views.map(|views| voice::percentile(views, &population));
        let features = voice::features(&row.text, row.media.as_deref());
        tx.execute(
            "INSERT INTO own_post_features (post_id, kind, settled_views, pct, features, topic,
                                            computed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (post_id) DO UPDATE SET kind = ?2, settled_views = ?3, pct = ?4,
                 features = ?5, topic = ?6, computed_at = ?7",
            params![
                row.id,
                row.kind,
                settled_views,
                pct,
                serde_json::to_string(&features).unwrap_or_else(|_| "{}".to_owned()),
                voice::topic_of(&row.text),
                now,
            ],
        )?;
    }
    tx.commit()?;
    Ok(rows.len())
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
    for row in rows {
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

/// Test data for the other modules: `count` settled replies of his, each under a post by `big`,
/// with views that rise with the number, already measured.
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
    store.refresh_own_features("me".into()).await.unwrap();
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[tokio::test]
    async fn the_calibration_pairs_his_best_posts_with_rejected_drafts_and_skips_the_excluded() {
        let store = Store::open_in_memory().unwrap();
        seed_replies(&store, 8).await;
        store
            .call(|conn| {
                conn.execute_batch("PRAGMA foreign_keys = OFF")?;
                for text in ["a generic draft", "another generic draft"] {
                    conn.execute(
                        "INSERT INTO draft_events (draft_id, kind, original_text, reason, created_at)
                         VALUES (1, 'rejected', ?1, 'boring', '2026-12-01T00:00:00Z')",
                        [text],
                    )?;
                }
                Ok(())
            })
            .await
            .unwrap();
        // His two best replies make two pairs with different rejected drafts.
        let all = store.calibration(&[]).await.unwrap();
        assert_eq!(all.pairs.len(), 2);
        assert_ne!(all.pairs[0].2, all.pairs[1].2);
        // The excluded post is never an example.
        let held_out = store.calibration(&["r7".to_owned()]).await.unwrap();
        assert!(
            held_out
                .pairs
                .iter()
                .all(|(real, _, _)| real != "My reply number 7")
        );
        assert_eq!(held_out.pairs.len(), 1);
    }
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
        let refreshed = store.refresh_own_features(ME.into()).await.unwrap();
        assert_eq!(refreshed.posts, 10);
        let (all, settled) = store.own_counts().await.unwrap();
        assert_eq!((all, settled), (10, 9));
        let (kind, pct): (String, Option<f64>) = store
            .call(|conn| {
                Ok(conn.query_row(
                    "SELECT kind, pct FROM own_post_features WHERE post_id = '200'",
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
                    "SELECT kind FROM own_post_features WHERE post_id = '201'",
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
        store.refresh_own_features(ME.into()).await.unwrap();
        let all = store
            .own_exemplars(&["original"], "other", &[])
            .await
            .unwrap();
        // Views 10..80 and a 1: the top quartile is 70 and 80 and the best are never the worst.
        assert!(all.top.iter().all(|exemplar| exemplar.pct.unwrap() >= 75.0));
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
        let refreshed = store.refresh_own_features(ME.into()).await.unwrap();
        assert_eq!(refreshed.decisions, 1);
        // A second read finds nothing new, and a task is waiting to reflect on the first.
        assert_eq!(
            store
                .refresh_own_features(ME.into())
                .await
                .unwrap()
                .decisions,
            0
        );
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
        assert_eq!(
            store
                .refresh_own_features(ME.into())
                .await
                .unwrap()
                .decisions,
            1
        );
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
        assert_eq!(
            store
                .refresh_own_features(ME.into())
                .await
                .unwrap()
                .decisions,
            0
        );
    }
}
