//! Lessons that code works out from numbers, with no model: what the posts on his account earned
//! by a few plain features, which draft formats he accepts, and the tidying of learned rules.
//! Each lesson is a rule row under a stable key, so one whose numbers moved is updated in place
//! and the ledger only records a lesson appearing or ceasing to hold.

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{Connection, params};

use super::ledger::{self, Entry};
use super::outcomes::standing;
use super::{FeedKind, Store, StoreError};
use crate::engine::voice::Features;

/// Fewer posts than this on either side say nothing.
const MIN_GROUP: usize = 6;
/// Two groups must stand this far apart, in percentile points of his own posts, to be a lesson.
const MIN_GAP: f64 = 20.0;
/// Lessons kept per kind of post, the widest gaps first.
const PER_KIND: usize = 3;
/// Older posts are another voice and another account size.
const WINDOW: TimeDelta = TimeDelta::days(90);
/// A format needs this many decided drafts before his record with it is a lesson.
const MIN_DECIDED: usize = 5;
/// He takes a format this rarely, or this often, for it to be worth telling the writer.
const RARELY: f64 = 0.2;
const OFTEN: f64 = 0.6;
/// A scoped line seen in this many decisions becomes a standing rule.
const PROMOTE_AT: i64 = 2;
/// A line from one decision that nothing confirmed is dropped after this long.
const UNCONFIRMED_FOR: TimeDelta = TimeDelta::days(30);
/// A learned rule his later decisions went against this often, and more often than they agreed.
const CONTRADICTED_AT: i64 = 2;

/// Whether he chose the draft `d`: he approved, edited or posted it, and it is not one the
/// autopilot sent on its own, which was never his decision.
pub(super) const TOOK: &str = "(EXISTS (SELECT 1 FROM draft_events took
                                        WHERE took.draft_id = d.id
                                          AND took.kind IN ('approved', 'edited', 'posted'))
                               AND NOT EXISTS (SELECT 1 FROM autopilot_log sent
                                               WHERE sent.draft_id = d.id
                                                 AND sent.status NOT IN ('skipped', 'failed')))";

/// One lesson worked out from numbers.
#[derive(Debug, Clone, PartialEq)]
struct Lesson {
    /// What it is about, stable across runs: `short:better`, `format:contrast:avoid`.
    key: String,
    /// The kind of post it holds for; none for a lesson about draft formats.
    kind: Option<&'static str>,
    about: &'static str,
    text: String,
}

/// A measured post, as the lessons read it.
struct Measured {
    kind: String,
    /// He wrote it himself, not Asterick (a draft of its own or one he edited).
    his: bool,
    standing: Option<f64>,
    /// Its views once settled, a day or more after it went out.
    views: Option<i64>,
    features: Features,
}

/// A draft he decided on.
struct Decided {
    format: String,
    accepted: bool,
    reason: Option<String>,
}

/// What a refresh of the lessons changed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LessonsRefreshed {
    pub active: usize,
    pub added: usize,
    pub retired: usize,
}

/// What tidying the learned rules changed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tidied {
    pub promoted: usize,
    pub retired: usize,
}

impl Store {
    /// Works the lessons out again from the measured posts and his decisions. A lesson that still
    /// holds keeps its row with the new numbers; a new one and one that stopped holding are each
    /// one line in the ledger.
    pub async fn refresh_lessons(&self) -> Result<LessonsRefreshed, StoreError> {
        let (refreshed, added) = self
            .call(|conn| {
                let now = Utc::now();
                let posts = measured(conn, now - WINDOW)?;
                let mut lessons = outcome_lessons(&posts);
                // Drafts he keeps turning down for an emoji beat any "emoji do better" number.
                if super::voice::emoji_verdicts(conn)?.overrule() {
                    lessons.retain(|lesson| lesson.key != "emoji:better");
                }
                lessons.extend(gap_lessons(&posts));
                lessons.extend(decision_lessons(&decided(conn)?));
                let tx = conn.transaction()?;
                let (refreshed, added) = write_lessons(&tx, &lessons, now)?;
                tx.commit()?;
                Ok((refreshed, added))
            })
            .await?;
        for rule in added {
            self.add_feed(FeedKind::Learned, rule.to_string()).await?;
        }
        Ok(refreshed)
    }

    /// The curator: a scoped line that two decisions showed becomes a standing rule, a line that
    /// nothing confirmed in a month is dropped, and so is a learned rule his later decisions
    /// went against. Rules he wrote or pinned are never touched. Code only.
    pub async fn tidy_rules(&self) -> Result<Tidied, StoreError> {
        self.call(|conn| {
            let tx = conn.transaction()?;
            let now = Utc::now();
            let mut tidied = Tidied::default();
            for (id, text) in rules_where(
                &tx,
                "file = 'style' AND status = 'candidate'
                 AND (SELECT COUNT(*) FROM rule_evidence WHERE rule_id = rules.id) >= ?1",
                params![PROMOTE_AT],
            )? {
                tx.execute(
                    "UPDATE rules SET status = 'active', activated_at = ?2, updated_at = ?2
                     WHERE id = ?1",
                    params![id, now],
                )?;
                let mut entry = Entry::note(
                    "curator",
                    "promote",
                    format!(
                        "Two of your decisions showed it, so it is a standing rule now: {text}"
                    ),
                );
                entry.rule_id = Some(id);
                ledger::record(&tx, &entry)?;
                tidied.promoted += 1;
            }
            let stale = rules_where(
                &tx,
                "file = 'style' AND status = 'candidate' AND pinned = 0 AND updated_at < ?1",
                params![now - UNCONFIRMED_FOR],
            )?;
            let contradicted = rules_where(
                &tx,
                "origin NOT IN ('user', 'stats') AND pinned = 0 AND status != 'archived'
                 AND harmful >= ?1 AND harmful > helpful",
                params![CONTRADICTED_AT],
            )?;
            for (why, rules) in [
                ("Nothing confirmed it in a month, so it is retired", stale),
                (
                    "Your later decisions went against it, so it is retired",
                    contradicted,
                ),
            ] {
                for (id, text) in rules {
                    archive(&tx, id, "curator", format!("{why}: {text}"), now)?;
                    tidied.retired += 1;
                }
            }
            tx.commit()?;
            Ok(tidied)
        })
        .await
    }
}

/// `(id, text)` of the rules a condition selects.
fn rules_where(
    conn: &Connection,
    condition: &str,
    args: &[&dyn rusqlite::ToSql],
) -> rusqlite::Result<Vec<(i64, String)>> {
    let mut statement = conn.prepare(&format!("SELECT id, text FROM rules WHERE {condition}"))?;
    let rows = statement.query_map(args, |row| Ok((row.get(0)?, row.get(1)?)))?;
    rows.collect()
}

/// Retires a rule and says why in the ledger. Nothing is deleted.
pub(super) fn archive(
    conn: &Connection,
    rule: i64,
    actor: &str,
    summary: String,
    now: DateTime<Utc>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE rules SET status = 'archived', updated_at = ?2 WHERE id = ?1",
        params![rule, now],
    )?;
    let mut entry = Entry::note(actor, "archive", summary);
    entry.rule_id = Some(rule);
    ledger::record(conn, &entry)
}

/// Every post of the last three months that has a standing or a day's views, with who wrote it.
/// A feature lesson reads only his own posts; the gap lesson sets his against Asterick's.
fn measured(conn: &Connection, since: DateTime<Utc>) -> rusqlite::Result<Vec<Measured>> {
    let mut statement = conn.prepare_cached(
        "SELECT o.kind, o.pct, o.reach_pct, o.features, o.writer, o.settled_views
         FROM post_outcomes o JOIN posts p ON p.id = o.post_id
         WHERE p.created_at >= ?1
           AND (o.pct IS NOT NULL OR o.reach_pct IS NOT NULL OR o.settled_views IS NOT NULL)",
    )?;
    let rows = statement.query_map([since], |row| {
        let features: String = row.get(3)?;
        let writer: String = row.get(4)?;
        Ok(Measured {
            kind: row.get(0)?,
            his: writer == "him",
            standing: standing(row.get(1)?, row.get(2)?),
            views: row.get(5)?,
            features: serde_json::from_str::<Features>(&features).unwrap_or_default(),
        })
    })?;
    rows.collect()
}

/// The drafts he decided on, each once: accepted when he approved, edited or posted it. A draft
/// turned down as a duplicate says nothing about its wording.
fn decided(conn: &Connection) -> rusqlite::Result<Vec<Decided>> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT d.hook_type, {TOOK},
                (SELECT e.reason FROM draft_events e WHERE e.draft_id = d.id
                 AND e.kind = 'rejected' ORDER BY e.id DESC LIMIT 1)
         FROM drafts d
         WHERE d.hook_type IS NOT NULL
           AND ({TOOK} OR EXISTS (SELECT 1 FROM draft_events e WHERE e.draft_id = d.id
                                  AND e.kind = 'rejected'))"
    ))?;
    let rows = statement.query_map([], |row| {
        Ok(Decided {
            format: row.get(0)?,
            accepted: row.get(1)?,
            reason: row.get(2)?,
        })
    })?;
    Ok(rows
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|draft| {
            draft.accepted
                || !draft
                    .reason
                    .as_deref()
                    .is_some_and(|reason| reason.starts_with("duplicate"))
        })
        .collect())
}

/// A feature of a post: its key, what it is about, the test for it, and how to say that posts
/// with it do better or worse.
type Trait = (
    &'static str,
    &'static str,
    fn(&Features) -> bool,
    &'static str,
    &'static str,
);

const TRAITS: [Trait; 6] = [
    (
        "short",
        "length",
        |features| features.chars <= 80,
        "keep {kind} to 80 characters or fewer",
        "{kind} over 80 characters do better",
    ),
    (
        "question",
        "voice",
        |features| features.question,
        "{kind} that ask a question do better",
        "{kind} that ask a question do worse",
    ),
    (
        "first_person",
        "voice",
        |features| features.first_person,
        "{kind} in the first person (i, my) do better",
        "{kind} in the first person (i, my) do worse",
    ),
    (
        "emoji",
        "voice",
        |features| features.emoji > 0,
        "{kind} with an emoji do better",
        "{kind} with an emoji do worse",
    ),
    (
        "lines",
        "voice",
        |features| features.lines > 1,
        "{kind} broken over two or more lines do better",
        "{kind} written as one line do better",
    ),
    (
        "media",
        "media",
        |features| features.media != "none",
        "{kind} with a picture, GIF or video do better",
        "{kind} with no picture or GIF do better",
    ),
];

fn kind_names(kind: &str) -> &'static str {
    match kind {
        "reply" => "replies",
        "quote" => "quotes",
        _ => "originals",
    }
}

/// What his own posts show, per kind: the features whose posts stand clearly higher or lower
/// among his own than the posts without them. Posts Asterick wrote are left out: they say what
/// Asterick's wording earned, not what his does.
fn outcome_lessons(posts: &[Measured]) -> Vec<Lesson> {
    let mut lessons = Vec::new();
    for kind in ["original", "quote", "reply"] {
        let of_kind: Vec<&Measured> = posts
            .iter()
            .filter(|post| post.kind == kind && post.his && post.standing.is_some())
            .collect();
        let mut found: Vec<(f64, Lesson)> = Vec::new();
        for (name, about, has, better, worse) in TRAITS {
            let (with, without): (Vec<&Measured>, Vec<&Measured>) =
                of_kind.iter().partition(|post| has(&post.features));
            if with.len() < MIN_GROUP || without.len() < MIN_GROUP {
                continue;
            }
            let middle =
                |group: &[&Measured]| median(group.iter().filter_map(|post| post.standing));
            let (Some(with_at), Some(without_at)) = (middle(&with), middle(&without)) else {
                continue;
            };
            let gap = with_at - without_at;
            if gap.abs() < MIN_GAP {
                continue;
            }
            let (direction, wording) = if gap > 0.0 {
                ("better", better)
            } else {
                ("worse", worse)
            };
            let text = format!(
                "{}: they stand at {with_at:.0} of 100 among his posts (n={}) against \
                 {without_at:.0} for the rest (n={})",
                wording.replace("{kind}", kind_names(kind)),
                with.len(),
                without.len()
            );
            found.push((
                gap.abs(),
                Lesson {
                    key: format!("{name}:{direction}"),
                    kind: Some(kind),
                    about,
                    text,
                },
            ));
        }
        found.sort_by(|left, right| right.0.total_cmp(&left.0));
        lessons.extend(found.into_iter().take(PER_KIND).map(|(_, lesson)| lesson));
    }
    lessons
}

/// Posts of a kind each side needs before the gap between his and Asterick's is a lesson.
const MIN_GAP_POSTS: usize = 3;
/// His median views must be this many times Asterick's.
const GAP_RATIO: f64 = 1.5;

/// The gap itself: where his own posts of a kind earned clearly more than Asterick's, say so,
/// so the writer is told to sound like him.
fn gap_lessons(posts: &[Measured]) -> Vec<Lesson> {
    let mut lessons = Vec::new();
    for kind in ["original", "quote", "reply"] {
        let views = |his: bool| -> Vec<f64> {
            posts
                .iter()
                .filter(|post| post.kind == kind && post.his == his)
                .filter_map(|post| post.views)
                .map(|views| {
                    #[allow(clippy::cast_precision_loss, reason = "view counts are far below 2^52")]
                    let views = views as f64;
                    views
                })
                .collect()
        };
        let (his, theirs) = (views(true), views(false));
        if his.len() < MIN_GAP_POSTS || theirs.len() < MIN_GAP_POSTS {
            continue;
        }
        let (Some(his_median), Some(their_median)) =
            (median(his.iter().copied()), median(theirs.iter().copied()))
        else {
            continue;
        };
        if his_median < their_median * GAP_RATIO {
            continue;
        }
        lessons.push(Lesson {
            key: "gap:his_own".to_owned(),
            kind: Some(kind),
            about: "voice",
            text: format!(
                "his own {} got a median of {his_median:.0} views (n={}); the ones Asterick wrote \
                 for him got {their_median:.0} (n={}): write like his own posts, not like a draft",
                kind_names(kind),
                his.len(),
                theirs.len()
            ),
        });
    }
    lessons
}

/// What his decisions show: the draft formats he almost never takes, the ones he usually does,
/// and the reason he gives most.
fn decision_lessons(drafts: &[Decided]) -> Vec<Lesson> {
    let mut lessons = Vec::new();
    let mut formats: Vec<&str> = drafts.iter().map(|draft| draft.format.as_str()).collect();
    formats.sort_unstable();
    formats.dedup();
    for format in formats {
        let of_format: Vec<&Decided> = drafts
            .iter()
            .filter(|draft| draft.format == format)
            .collect();
        let total = of_format.len();
        let accepted = of_format.iter().filter(|draft| draft.accepted).count();
        if total < MIN_DECIDED {
            continue;
        }
        #[allow(clippy::cast_precision_loss, reason = "a few hundred drafts at most")]
        let share = accepted as f64 / total as f64;
        let rejected: Vec<&Decided> = of_format
            .iter()
            .copied()
            .filter(|draft| !draft.accepted)
            .collect();
        if share <= RARELY {
            let why = top_reason(&rejected)
                .map(|(reason, _)| format!(", mostly as \"{reason}\""))
                .unwrap_or_default();
            lessons.push(Lesson {
                key: format!("format:{format}:avoid"),
                kind: None,
                about: "format",
                text: format!(
                    "he turned down {} of {total} \"{format}\" drafts{why}: avoid that format",
                    total - accepted
                ),
            });
        } else if share >= OFTEN {
            lessons.push(Lesson {
                key: format!("format:{format}:favour"),
                kind: None,
                about: "format",
                text: format!(
                    "he took {accepted} of {total} \"{format}\" drafts: that format works for him"
                ),
            });
        }
    }
    let rejected: Vec<&Decided> = drafts.iter().filter(|draft| !draft.accepted).collect();
    if let Some((reason, count)) = top_reason(&rejected)
        && count >= MIN_DECIDED
    {
        lessons.push(Lesson {
            key: "reason:top".to_owned(),
            kind: None,
            about: "format",
            text: format!(
                "his usual reason for turning a draft down is \"{reason}\" ({count} of {})",
                rejected.len()
            ),
        });
    }
    lessons
}

/// The reason given most often among rejected drafts, and how often.
fn top_reason(rejected: &[&Decided]) -> Option<(String, usize)> {
    let mut reasons: Vec<&str> = rejected
        .iter()
        .filter_map(|draft| draft.reason.as_deref())
        .collect();
    reasons.sort_unstable();
    let mut best: Option<(&str, usize)> = None;
    for reason in &reasons {
        let count = reasons.iter().filter(|other| other == &reason).count();
        if best.is_none_or(|(_, most)| count > most) {
            best = Some((reason, count));
        }
    }
    best.map(|(reason, count)| (reason.to_owned(), count))
}

/// Brings the stored lessons in line with the derived ones. Returns the counts and the ids of new
/// lessons, for the stream.
fn write_lessons(
    conn: &Connection,
    lessons: &[Lesson],
    now: DateTime<Utc>,
) -> rusqlite::Result<(LessonsRefreshed, Vec<i64>)> {
    let existing: Vec<(i64, String, Option<String>, String)> = {
        let mut statement = conn.prepare(
            "SELECT id, check_key, scope_kind, text FROM rules
             WHERE origin = 'stats' AND status = 'active' AND check_key IS NOT NULL",
        )?;
        statement
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })?
            .collect::<rusqlite::Result<_>>()?
    };
    let mut refreshed = LessonsRefreshed {
        active: lessons.len(),
        ..LessonsRefreshed::default()
    };
    let mut added = Vec::new();
    for lesson in lessons {
        let same = existing
            .iter()
            .find(|(_, key, kind, _)| *key == lesson.key && kind.as_deref() == lesson.kind);
        if let Some((id, ..)) = same {
            conn.execute(
                "UPDATE rules SET text = ?2, updated_at = ?3, last_supported_at = ?3 WHERE id = ?1",
                params![id, lesson.text, now],
            )?;
            continue;
        }
        conn.execute(
            "INSERT INTO rules (file, text, status, origin, about, scope_kind, check_key,
                                activated_at, updated_at, last_supported_at)
             VALUES ('lessons', ?1, 'active', 'stats', ?2, ?3, ?4, ?5, ?5, ?5)",
            params![lesson.text, lesson.about, lesson.kind, lesson.key, now],
        )?;
        let id = conn.last_insert_rowid();
        let mut entry = Entry::note(
            "outcomes",
            "add",
            format!("Learned from the numbers: {}", lesson.text),
        );
        entry.rule_id = Some(id);
        entry.after = Some(&lesson.text);
        ledger::record(conn, &entry)?;
        added.push(id);
        refreshed.added += 1;
    }
    for (id, key, kind, text) in &existing {
        let holds = lessons
            .iter()
            .any(|lesson| lesson.key == *key && lesson.kind == kind.as_deref());
        if !holds {
            archive(
                conn,
                *id,
                "outcomes",
                format!("The newer numbers no longer show it, so it is retired: {text}"),
                now,
            )?;
            refreshed.retired += 1;
        }
    }
    Ok((refreshed, added))
}

pub(super) fn median(values: impl Iterator<Item = f64>) -> Option<f64> {
    let mut values: Vec<f64> = values.collect();
    if values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    Some(if values.len().is_multiple_of(2) {
        f64::midpoint(values[middle - 1], values[middle])
    } else {
        values[middle]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn post(kind: &str, standing: f64, chars: u32) -> Measured {
        Measured {
            kind: kind.to_owned(),
            his: true,
            standing: Some(standing),
            views: None,
            features: Features {
                chars,
                lines: 1,
                media: "none".to_owned(),
                ..Features::default()
            },
        }
    }

    fn draft(format: &str, accepted: bool, reason: Option<&str>) -> Decided {
        Decided {
            format: format.to_owned(),
            accepted,
            reason: reason.map(str::to_owned),
        }
    }

    #[test]
    fn short_replies_that_stand_higher_become_a_lesson_for_replies_only() {
        let mut posts: Vec<Measured> = (0..6).map(|_| post("reply", 80.0, 40)).collect();
        posts.extend((0..6).map(|_| post("reply", 30.0, 200)));
        posts.extend((0..12).map(|_| post("original", 50.0, 40)));
        let lessons = outcome_lessons(&posts);
        assert_eq!(lessons.len(), 1);
        assert_eq!(lessons[0].key, "short:better");
        assert_eq!(lessons[0].kind, Some("reply"));
        assert_eq!(
            lessons[0].text,
            "keep replies to 80 characters or fewer: they stand at 80 of 100 among his posts \
             (n=6) against 30 for the rest (n=6)"
        );
    }

    #[test]
    fn feature_lessons_read_only_his_own_posts() {
        let mut posts: Vec<Measured> = (0..6).map(|_| post("reply", 80.0, 40)).collect();
        posts.extend((0..6).map(|_| post("reply", 30.0, 200)));
        // Asterick's long replies did well and its short ones badly: that must not change a thing.
        for (standing, chars) in [(95.0, 200), (5.0, 40)] {
            posts.extend((0..6).map(|_| Measured {
                his: false,
                ..post("reply", standing, chars)
            }));
        }
        let lessons = outcome_lessons(&posts);
        assert_eq!(lessons.len(), 1);
        assert!(
            lessons[0]
                .text
                .contains("80 of 100 among his posts (n=6) against 30")
        );
    }

    #[test]
    fn the_gap_between_his_posts_and_asterick_s_is_a_lesson() {
        let with_views = |his: bool, views: i64| Measured {
            his,
            views: Some(views),
            ..post("original", 50.0, 40)
        };
        let mut posts: Vec<Measured> = [100, 107, 120, 90]
            .map(|views| with_views(true, views))
            .into();
        posts.extend([20, 31, 40].map(|views| with_views(false, views)));
        let lessons = gap_lessons(&posts);
        assert_eq!(lessons.len(), 1);
        assert_eq!(lessons[0].key, "gap:his_own");
        assert_eq!(lessons[0].kind, Some("original"));
        assert!(lessons[0].text.contains("median of 104 views (n=4)"));
        assert!(lessons[0].text.contains("got 31 (n=3)"));
        // Too few of Asterick's, or no real gap, is no lesson.
        assert_eq!(gap_lessons(&posts[..6]), []);
        let close: Vec<Measured> = [100, 110, 90, 95, 105, 100]
            .into_iter()
            .enumerate()
            .map(|(index, views)| with_views(index < 3, views))
            .collect();
        assert_eq!(gap_lessons(&close), []);
    }

    #[test]
    fn five_posts_are_not_enough_however_wide_the_gap() {
        let mut posts: Vec<Measured> = (0..5).map(|_| post("reply", 95.0, 40)).collect();
        posts.extend((0..12).map(|_| post("reply", 10.0, 200)));
        assert_eq!(outcome_lessons(&posts), []);
    }

    #[test]
    fn a_format_he_never_takes_and_one_he_usually_does_are_lessons() {
        let mut drafts: Vec<Decided> = (0..8)
            .map(|n| {
                draft(
                    "contrast",
                    false,
                    Some(if n < 5 { "boring" } else { "no context" }),
                )
            })
            .collect();
        drafts.extend((0..4).map(|_| draft("reaction", true, None)));
        drafts.extend((0..2).map(|_| draft("reaction", false, Some("boring"))));
        drafts.extend((0..3).map(|_| draft("take", false, None)));
        let lessons = decision_lessons(&drafts);
        let texts: Vec<&str> = lessons.iter().map(|lesson| lesson.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "he turned down 8 of 8 \"contrast\" drafts, mostly as \"boring\": avoid that format",
                "he took 4 of 6 \"reaction\" drafts: that format works for him",
                "his usual reason for turning a draft down is \"boring\" (7 of 13)",
            ]
        );
    }

    #[tokio::test]
    async fn a_lesson_is_written_once_updated_in_place_and_retired_when_it_stops_holding() {
        let store = Store::open_in_memory().unwrap();
        let write = |lessons: Vec<Lesson>| {
            let store = store.clone();
            async move {
                store
                    .call(move |conn| Ok(write_lessons(conn, &lessons, Utc::now())?))
                    .await
                    .unwrap()
                    .0
            }
        };
        let lesson = |text: &str| Lesson {
            key: "short:better".to_owned(),
            kind: Some("reply"),
            about: "format",
            text: text.to_owned(),
        };
        let first = write(vec![lesson("short replies do better (n=6)")]).await;
        assert_eq!((first.added, first.retired), (1, 0));
        // New numbers for the same lesson: the same row, and no new line in the ledger.
        let again = write(vec![lesson("short replies do better (n=9)")]).await;
        assert_eq!((again.added, again.retired), (0, 0));
        let rules = store.rules().await.unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].text, "short replies do better (n=9)");
        assert_eq!(store.ledger(10).await.unwrap().len(), 1);
        // The reply writer reads it; the writer of an original does not.
        let reply = store.learned_prompt("reply", "other").await.unwrap();
        assert!(reply.text.contains("short replies do better (n=9)"));
        let original = store.learned_prompt("original", "other").await.unwrap();
        assert!(!original.text.contains("short replies"));

        let gone = write(Vec::new()).await;
        assert_eq!(gone.retired, 1);
        let newest = store.ledger(1).await.unwrap().remove(0);
        assert!(
            newest
                .summary
                .starts_with("The newer numbers no longer show it")
        );
        assert_eq!(store.rules().await.unwrap()[0].status, "archived");
    }

    #[tokio::test]
    async fn the_curator_promotes_what_two_decisions_showed_and_leaves_his_own_rules() {
        let store = Store::open_in_memory().unwrap();
        let mine = store
            .add_user_rule("style".into(), "never say delve".into())
            .await
            .unwrap();
        store
            .call(|conn| {
                conn.execute_batch(
                    "PRAGMA foreign_keys = OFF;
                     INSERT INTO rules (id, file, text, status, origin, scope_kind, updated_at)
                     VALUES (10, 'style', 'opens with the object', 'candidate', 'edit', 'reply',
                             '2026-12-01T00:00:00Z'),
                            (11, 'style', 'ends on the joke', 'candidate', 'edit', 'reply',
                             '2026-01-01T00:00:00Z');
                     INSERT INTO rule_evidence (rule_id, event_id) VALUES (10, 1), (10, 2);
                     UPDATE rules SET harmful = 5 WHERE text = 'never say delve';",
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let tidied = store.tidy_rules().await.unwrap();
        assert_eq!(
            tidied,
            Tidied {
                promoted: 1,
                retired: 1
            }
        );
        let status = |id: i64, rules: &[crate::store::Rule]| {
            rules
                .iter()
                .find(|rule| rule.id == id)
                .map(|rule| rule.status.clone())
        };
        let rules = store.rules().await.unwrap();
        assert_eq!(status(10, &rules).as_deref(), Some("active"));
        assert_eq!(status(11, &rules).as_deref(), Some("archived"));
        // His own rule stays, however often a reflection disagreed with it.
        assert_eq!(status(mine, &rules).as_deref(), Some("active"));
    }
}
