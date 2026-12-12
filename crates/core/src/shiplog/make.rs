//! Makes the stories: the day's ship log, the Monday post, the Sunday week plan and the monthly
//! encore. Each is made once (its key), from facts collected from his repos, and handed back to be
//! drafted.

use std::fmt::Write as _;
use std::path::Path;

use chrono::{
    DateTime, Datelike, NaiveDate, NaiveTime, TimeDelta, TimeZone, Timelike, Utc, Weekday,
};

use super::collect::{self, Work};
use super::pick::{self, Story};
use super::shots::{self, ShotConfig};
use super::timing::Timing;
use crate::github::reads_through_github;
use crate::store::{MediaFile, NewMade, OwnHandle, Project, Store, StoreError};

/// Most encores a month.
const ENCORES: usize = 3;
const ENCORE_MIN_AGE: TimeDelta = TimeDelta::days(30);
const ENCORE_MAX_AGE: TimeDelta = TimeDelta::days(90);
/// Real changes in a week before it is worth a post.
const WEEKLY_MIN_CHANGES: usize = 3;

/// The angles of the Sunday week plan, in the order the days take them.
const ANGLES: [(&str, &str); 7] = [
    (
        "working-on",
        "what he is working on this week, in one concrete line",
    ),
    (
        "lesson",
        "one lesson he learned building it, with the number that taught him",
    ),
    (
        "tip",
        "a five-minute tip another developer can use today, from what he did",
    ),
    (
        "behind-the-scenes",
        "behind the scenes: how one thing actually works inside",
    ),
    (
        "take",
        "one contrarian take his week gives him evidence for",
    ),
    (
        "question",
        "one specific question for developers who have done the same, answerable in a line",
    ),
    ("by-friday", "what he wants done by Friday, honestly"),
];

/// What making stories needs.
pub struct Maker<'a> {
    pub store: &'a Store,
    pub own: &'a OwnHandle,
    pub offset_minutes: i32,
    /// The local hour from which the day's own ship log is made; before it, yesterday's.
    pub evening_hour: u32,
    /// Screenshots of the app for Asterick stories; `None` takes none.
    pub shots: Option<&'a ShotConfig>,
}

impl Maker<'_> {
    fn zone(&self) -> TimeDelta {
        TimeDelta::minutes(i64::from(self.offset_minutes))
    }

    fn local(&self, at: DateTime<Utc>) -> chrono::NaiveDateTime {
        (at + self.zone()).naive_utc()
    }

    /// Local midnight of `date`, in UTC.
    fn midnight(&self, date: NaiveDate) -> DateTime<Utc> {
        Utc.from_utc_datetime(&date.and_time(NaiveTime::MIN)) - self.zone()
    }

    fn at_hour(&self, date: NaiveDate, hour: u32) -> DateTime<Utc> {
        let time = NaiveTime::from_hms_opt(hour.min(23), 0, 0).unwrap_or(NaiveTime::MIN);
        Utc.from_utc_datetime(&date.and_time(time)) - self.zone()
    }

    /// Each project's work so far today, with the verdict the day's pick would give it: what
    /// the page shows as today's candidates.
    ///
    /// # Errors
    /// The store failed.
    pub async fn candidates_today(
        &self,
        now: DateTime<Utc>,
    ) -> Result<Vec<pick::Candidate>, StoreError> {
        let today = self.local(now).date();
        let (works, _) = self.works(today, today + TimeDelta::days(1)).await?;
        Ok(pick::candidates(&works))
    }

    async fn works(
        &self,
        from: NaiveDate,
        to: NaiveDate,
    ) -> Result<(Vec<Work>, Vec<Project>), StoreError> {
        let projects = self.store.projects().await?;
        let never = self.store.never_mention().await?;
        let (from, to) = (self.midnight(from), self.midnight(to));
        let mut works = collect::work(&projects, from, to, &never).await;
        // Repos with no local clone are read through GitHub: their stored commits are the work.
        for project in projects.iter().filter(|project| {
            project.may_post && reads_through_github(project) && never.find(&project.name).is_none()
        }) {
            let commits = self.store.commits_since(project.id, from, 200).await?;
            works.push(collect::stored_work(project, &commits, from, to, &never));
        }
        Ok((works, projects))
    }
}

/// What the weekly post rests on, in plain words.
fn week_thinking(works: &[Work]) -> String {
    let parts: Vec<String> = works
        .iter()
        .map(|work| {
            let real = work
                .changes
                .iter()
                .filter(|change| !pick::is_chore(change))
                .count();
            format!("{}: {real} real changes", work.project)
        })
        .collect();
    format!(
        "A week with enough real changes to be worth one post. {}.",
        parts.join("; ")
    )
}

/// The week's facts across projects, and how many real changes they rest on.
#[must_use]
pub fn week_facts(works: &[Work]) -> (Vec<String>, usize) {
    let mut facts = Vec::new();
    let mut real_total = 0;
    for work in works {
        let real: Vec<_> = work
            .changes
            .iter()
            .filter(|change| !pick::is_chore(change))
            .collect();
        if real.is_empty() {
            continue;
        }
        real_total += real.len();
        let (added, removed) = real.iter().fold((0, 0), |(added, removed), change| {
            (added + change.added, removed + change.removed)
        });
        if !work.summary.trim().is_empty() {
            facts.push(format!(
                "{} is his project: {}",
                work.project,
                work.summary.trim()
            ));
        }
        facts.push(format!(
            "In {}: {} commits, {added} lines added and {removed} removed.",
            work.project,
            real.len()
        ));
        for change in real.iter().take(4) {
            facts.push(format!("Shipped in {}: {}", work.project, change.subject));
        }
        for number in work.numbers.iter().take(3) {
            facts.push(format!("Measured in {}: {number}", work.project));
        }
    }
    (facts, real_total)
}

/// The day's ship log when one is due: yesterday's if it was never made, and today's from the
/// evening. Returns the story to draft, or `None`.
///
/// # Errors
/// The store failed.
pub async fn ship_log(maker: &Maker<'_>, now: DateTime<Utc>) -> Result<Option<i64>, StoreError> {
    let local = maker.local(now);
    let today = local.date();
    let mut days = vec![today - TimeDelta::days(1)];
    if local.hour() >= maker.evening_hour {
        days.push(today);
    }
    for date in days {
        if let Some(id) = ship_log_for(maker, date, date < today).await? {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

/// The ship log of one local day, unless it was made already. A day that is `over` and had
/// nothing real is recorded as skipped; a day still going can be looked at again.
///
/// # Errors
/// The store failed.
pub async fn ship_log_for(
    maker: &Maker<'_>,
    date: NaiveDate,
    over: bool,
) -> Result<Option<i64>, StoreError> {
    let key = format!("shiplog:{date}");
    if maker.store.made_exists(key.clone()).await? {
        return Ok(None);
    }
    let (works, projects) = maker.works(date, date + TimeDelta::days(1)).await?;
    let story = match pick::pick(&works) {
        Ok(story) => story,
        Err(why) => {
            if over {
                maker.store.record_made_skip("shiplog", key, why).await?;
            }
            return Ok(None);
        }
    };
    let media = media_for(maker, &story, &projects, &key).await?;
    let brief = ship_brief(&story, media.first());
    let id = maker
        .store
        .record_made(NewMade {
            kind: "shiplog",
            key,
            title: story.title.clone(),
            brief,
            facts: story.facts.clone(),
            not_before: None,
            source_post_id: None,
            media,
            project: Some(story.project.clone()),
            thinking: story.thinking.clone(),
        })
        .await?;
    tracing::info!(
        story = id,
        why = story.why,
        "ship log: made the day's story"
    );
    Ok(Some(id))
}

/// How to write a ship-log post: what the project is, one number, and the picture when there is
/// one.
fn ship_brief(story: &Story, media: Option<&MediaFile>) -> String {
    let what = story.summary.trim().trim_end_matches('.');
    let mut brief = format!(
        "This is his own work, in first person. The first time {} is named, say in a few words what \
         it is ({what}), so a stranger understands the post without knowing the project. Use one \
         concrete number or result from the facts, and say what was measured and why it matters in \
         plain words next to it (\"Asterick's system prompt, the text my local AI reads before every \
         draft, is 1,155 tokens\"), never a bare number. Real line breaks, never \" / \". One story \
         only.",
        story.project
    );
    if let Some(file) = media {
        let _ = write!(
            brief,
            " A {} is there to use ({}), only when the post's content has to be seen: then the \
             picture is the proof, and the text does not describe what it shows beyond the facts. A \
             post whose words carry it goes out as text alone.",
            file.kind, file.why
        );
    }
    brief
}

/// The files a ship-log post may show, the one to attach first. Vider stories get a render;
/// Asterick stories a screenshot of the screen the story is about; others what the day rendered.
/// None when nothing shows the point.
async fn media_for(
    maker: &Maker<'_>,
    story: &Story,
    projects: &[Project],
    key: &str,
) -> Result<Vec<MediaFile>, StoreError> {
    let mut media = story.media.clone();
    let repo = projects
        .iter()
        .find(|project| project.name == story.project)
        .and_then(|project| project.repo_path.clone());
    if story.project.eq_ignore_ascii_case("vider")
        && media.is_empty()
        && let Some(sample) = repo
            .as_deref()
            .and_then(|repo| collect::newest_sample(&story.project, Path::new(repo)))
    {
        media.push(sample);
    }
    if story.project.eq_ignore_ascii_case("asterick")
        && let Some(config) = maker.shots
    {
        let text = format!("{}\n{}", story.title, story.facts.join("\n"));
        // Project posts almost always need a picture: the screen that shows the thing, else the
        // autopilot's timeline.
        let screen = shots::screen_for(&text).unwrap_or(shots::Screen::Automation);
        let never = maker.store.never_mention().await?;
        let name = format!("{}-{}", key.replace(':', "-"), screen.name());
        match shots::capture(config, screen, &name, &never).await {
            Ok(file) => media.insert(0, file),
            Err(error) => tracing::warn!(%error, "ship log: no screenshot"),
        }
    }
    media.truncate(3);
    Ok(media)
}

/// The picture for a post about a stretch of work: from the project with the most real changes.
async fn top_media(
    maker: &Maker<'_>,
    works: &[Work],
    projects: &[Project],
    facts: &[String],
    key: &str,
) -> Result<Vec<MediaFile>, StoreError> {
    let Some(top) = works
        .iter()
        .max_by_key(|work| work.changes.iter().filter(|c| !pick::is_chore(c)).count())
    else {
        return Ok(Vec::new());
    };
    let story = Story {
        project: top.project.clone(),
        title: "What I built".to_owned(),
        summary: top.summary.clone(),
        facts: facts.to_vec(),
        media: top.media.clone(),
        why: "the biggest project of the stretch".to_owned(),
        thinking: "The post is about the project with the most real changes in the stretch."
            .to_owned(),
    };
    media_for(maker, &story, projects, key).await
}

/// The morning slot for the weekly post: the best of Tuesday to Thursday, at his best morning
/// hour (10:00 until he has one).
fn weekly_slot(maker: &Maker<'_>, monday: NaiveDate, timing: &Timing) -> DateTime<Utc> {
    let hour = timing
        .hours
        .iter()
        .copied()
        .find(|hour| (8..=12).contains(hour))
        .unwrap_or(10);
    let day = timing
        .days
        .iter()
        .copied()
        .find(|day| (1..=3).contains(day))
        .unwrap_or(1);
    maker.at_hour(monday + TimeDelta::days(i64::from(day)), hour)
}

/// The Monday post about last week: one strong post with one picture, not a thread (a thread's
/// first post gets about half the views of a single post), for a Tuesday-to-Thursday morning.
///
/// # Errors
/// The store failed.
pub async fn weekly_post(
    maker: &Maker<'_>,
    now: DateTime<Utc>,
    timing: &Timing,
) -> Result<Option<i64>, StoreError> {
    let local = maker.local(now);
    if local.weekday() != Weekday::Mon || local.hour() < 9 {
        return Ok(None);
    }
    let monday = local.date();
    let last = monday - TimeDelta::days(7);
    let week = last.iso_week();
    let key = format!("weekly:{}-W{:02}", week.year(), week.week());
    if maker.store.made_exists(key.clone()).await? {
        return Ok(None);
    }
    let (works, projects) = maker.works(last, monday).await?;
    let (facts, real) = week_facts(&works);
    if real < WEEKLY_MIN_CHANGES {
        maker
            .store
            .record_made_skip("weekly", key, format!("{real} real changes last week"))
            .await?;
        return Ok(None);
    }
    let media = top_media(maker, &works, &projects, &facts, &key).await?;
    let id = maker
        .store
        .record_made(NewMade {
            kind: "weekly",
            key,
            title: "What I built this week".to_owned(),
            brief: "One single post about what he built last week, not a thread and not a list: \
                    lead with the one result that has a number, name the project and say in a few \
                    words what it is, and add at most one more thing."
                .to_owned(),
            facts,
            not_before: Some(weekly_slot(maker, monday, timing)),
            source_post_id: None,
            media,
            project: None,
            thinking: week_thinking(&works),
        })
        .await?;
    Ok(Some(id))
}

/// The Sunday week plan: up to seven drafts from different angles of the week's ship log, one for
/// each day of the coming week at his best hour.
///
/// # Errors
/// The store failed.
pub async fn week_plan(
    maker: &Maker<'_>,
    now: DateTime<Utc>,
    timing: &Timing,
) -> Result<Vec<i64>, StoreError> {
    let local = maker.local(now);
    if local.weekday() != Weekday::Sun || local.hour() < 17 {
        return Ok(Vec::new());
    }
    let monday = local.date() + TimeDelta::days(1);
    let week = monday.iso_week();
    let prefix = format!("week:{}-W{:02}", week.year(), week.week());
    if maker
        .store
        .made_exists(format!("{prefix}:{}", ANGLES[0].0))
        .await?
        || maker.store.made_exists(prefix.clone()).await?
    {
        return Ok(Vec::new());
    }
    let (works, projects) = maker.works(monday - TimeDelta::days(7), monday).await?;
    let (facts, real) = week_facts(&works);
    if real == 0 {
        maker
            .store
            .record_made_skip("week", prefix, "nothing real shipped this week".to_owned())
            .await?;
        return Ok(Vec::new());
    }
    let hour = timing.hours.first().copied().unwrap_or(10);
    let media = top_media(maker, &works, &projects, &facts, &prefix).await?;
    let mut made = Vec::new();
    for (day, (slug, angle)) in ANGLES.iter().enumerate().take((real + 2).min(ANGLES.len())) {
        let date = monday + TimeDelta::days(i64::try_from(day).unwrap_or(0));
        let id = maker
            .store
            .record_made(NewMade {
                kind: "week",
                key: format!("{prefix}:{slug}"),
                title: format!("Week plan, {}: {slug}", date.format("%a")),
                brief: format!(
                    "One post about his own week, in first person, from this angle: {angle}. Name \
                     a project with a few words on what it is, and use one concrete detail from \
                     the facts."
                ),
                facts: facts.clone(),
                not_before: Some(maker.at_hour(date, hour)),
                source_post_id: None,
                media: media.clone(),
                project: None,
                thinking: format!(
                    "The week plan gives {} the angle \"{slug}\".",
                    date.format("%A")
                ),
            })
            .await?;
        made.push(id);
    }
    Ok(made)
}

/// The monthly encore: his best posts of 30 to 90 days ago, back as new drafts with the newest
/// numbers. The copy guard keeps their wording out.
///
/// # Errors
/// The store failed.
pub async fn encore(maker: &Maker<'_>, now: DateTime<Utc>) -> Result<Vec<i64>, StoreError> {
    let local = maker.local(now);
    if local.hour() < 10 {
        return Ok(Vec::new());
    }
    let month = local.format("%Y-%m").to_string();
    let done = maker
        .store
        .recent_made(200)
        .await?
        .into_iter()
        .filter(|made| made.key.starts_with(&format!("encore:{month}:")))
        .count();
    if done >= ENCORES {
        return Ok(Vec::new());
    }
    let top = maker
        .store
        .top_own_posts(
            maker.own.clone(),
            now - ENCORE_MAX_AGE,
            now - ENCORE_MIN_AGE,
            10,
        )
        .await?;
    if top.is_empty() {
        return Ok(Vec::new());
    }
    let today = local.date();
    let (works, projects) = maker
        .works(today - TimeDelta::days(30), today + TimeDelta::days(1))
        .await?;
    let (fresh, real) = week_facts(&works);
    if real == 0 {
        return Ok(Vec::new());
    }
    let media = top_media(maker, &works, &projects, &fresh, &format!("encore:{month}")).await?;
    let mut made = Vec::new();
    for post in top {
        if done + made.len() >= ENCORES {
            break;
        }
        let key = format!("encore:{month}:{}", post.id);
        if maker.store.made_exists(key.clone()).await? {
            continue;
        }
        let mut facts = vec![format!(
            "His post of {} ({} views): \"{}\"",
            post.posted_at.format("%d %b"),
            post.views,
            post.text.replace('\n', " ")
        )];
        facts.extend(fresh.iter().cloned());
        let id = maker
            .store
            .record_made(NewMade {
                kind: "encore",
                key,
                title: "Encore of one of his best posts".to_owned(),
                brief:
                    "Bring back the idea of his old post (the first fact) with what is true now: \
                        the newest numbers from the other facts. Write it fresh: not one phrase of \
                        the old post's wording may come back, and it will be checked."
                        .to_owned(),
                facts,
                not_before: None,
                source_post_id: Some(post.id.clone()),
                media: media.clone(),
                project: None,
                thinking: format!(
                    "One of his best posts ({} views) is old enough to bring back with what is true now.",
                    post.views
                ),
            })
            .await?;
        made.push(id);
    }
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shiplog::collect::Change;

    fn work(project: &str, subjects: &[&str]) -> Work {
        Work {
            project: project.to_owned(),
            summary: format!("{project}, a tool."),
            changes: subjects
                .iter()
                .map(|subject| Change {
                    subject: (*subject).to_owned(),
                    added: 40,
                    removed: 2,
                })
                .collect(),
            numbers: vec!["took 3 s".to_owned()],
            media: Vec::new(),
        }
    }

    #[test]
    fn the_week_is_summed_per_project_without_chores() {
        let (facts, real) = week_facts(&[
            work("Vider", &["Add GIF export", "Fix typo"]),
            work("Relay", &["cargo fmt"]),
        ]);
        assert_eq!(real, 1);
        assert_eq!(facts[0], "Vider is his project: Vider, a tool.");
        assert!(facts.contains(&"Shipped in Vider: Add GIF export".to_owned()));
        assert!(!facts.iter().any(|fact| fact.contains("Relay")));
    }

    #[test]
    fn the_weekly_post_goes_to_a_tuesday_to_thursday_morning() {
        let store = Store::open_in_memory().unwrap();
        let own = OwnHandle::from("me");
        let maker = Maker {
            store: &store,
            own: &own,
            offset_minutes: 330,
            evening_hour: 18,
            shots: None,
        };
        let monday = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        let fallback = super::super::timing::learn(&[], 330);
        let slot = weekly_slot(&maker, monday, &fallback);
        assert_eq!(maker.local(slot).to_string(), "2026-12-15 09:00:00");
        let mut learned = fallback;
        learned.hours = vec![20, 11];
        learned.days = vec![5, 3];
        assert_eq!(
            maker
                .local(weekly_slot(&maker, monday, &learned))
                .to_string(),
            "2026-12-17 11:00:00"
        );
    }
}
