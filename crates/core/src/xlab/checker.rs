//! Looking for the posts the user sent to X's composer. Pressing Post there is the end of what
//! Asterick can see, so each press opens an attempt and this module finds the post on the user's
//! own profile, reads X as little as possible, and says honestly when it could not.

use std::collections::{HashMap, HashSet};

use async_trait::async_trait;
use chrono::{DateTime, TimeDelta, Utc};
use serde::Serialize;

use super::verify::{self, Outcome};
use super::{Timeline, record_own_page};
use crate::bridge::{BridgeClient, BridgeError, XRead};
use crate::store::{
    Attempt, AttemptState, DraftId, OwnHandle, Owner, ReadPurpose, Schedule, Store, StoreError,
};
use crate::xlab::publish::PublishMode;

/// When the first look happens after Post: long enough for the user to press it on X.
pub const FIRST_CHECK: TimeDelta = TimeDelta::seconds(20);
/// Offsets from the press of Post. Every gap is longer than the spacing between X reads, so the
/// checker never waits behind itself.
const FAST_CHECKS: [TimeDelta; 4] = [
    FIRST_CHECK,
    TimeDelta::seconds(60),
    TimeDelta::minutes(3),
    TimeDelta::minutes(10),
];
/// When the tab-free read does not work, the same page costs a browser tab: two reads, no more.
const TAB_CHECKS: [TimeDelta; 2] = [TimeDelta::minutes(3), TimeDelta::minutes(10)];
/// After a post is found: reads that give its view curve points at about 1 hour, 2 hours and
/// 24 hours, each after the one before. They are what "views at 1 h / 2 h / 24 h" are read from.
pub const FOLLOW_UP_GAPS: [TimeDelta; 3] = [
    TimeDelta::minutes(60),
    TimeDelta::minutes(60),
    TimeDelta::hours(22),
];
/// A page read for the first match shows the newest few posts, which is all a fresh post needs.
const MATCH_SCROLLS: u8 = 1;
/// The 1-hour follow-up scrolls the profile this far, so a reply is still in view when ten newer
/// ones sit above it. That costs a tab.
const FOLLOW_UP_SCROLLS: u8 = 3;
/// The 2-hour and 24-hour readings are taken from the post's own page: at volume a reply is far
/// below the newest few on the profile by then.
const OWN_PAGE_SCROLLS: u8 = 1;
/// The browser extension spaces X reads this far apart.
pub const READ_GAP: TimeDelta = TimeDelta::seconds(32);
const BUSY_RETRY: TimeDelta = TimeDelta::seconds(40);
const BRIDGE_RETRY: TimeDelta = TimeDelta::seconds(60);
const BRIDGE_GIVE_UP: TimeDelta = TimeDelta::minutes(10);
/// An unseen attempt can still be matched by a later read of the profile for this long.
const STAYS_OPEN: TimeDelta = TimeDelta::hours(48);

pub(crate) const NO_FAST_PATH: &str = "no_fast_path";
const SIGNED_OUT: &str = "signed_out";
const BRIDGE_DOWN: &str = "bridge_down";
const BUSY: &str = "busy";

/// The offsets at which an attempt looks, by whether it has to use a tab.
#[must_use]
pub(crate) fn schedule(tab: bool) -> &'static [TimeDelta] {
    if tab { &TAB_CHECKS } else { &FAST_CHECKS }
}

/// Where a timeline comes from; the browser extension, or a script in tests.
#[async_trait]
pub trait TimelineReader: Send + Sync {
    /// With `fast_only` the read never opens a tab: it answers from X's page HTML or fails. More
    /// than one scroll needs the tab.
    async fn read(&self, page: &str, scrolls: u8, fast_only: bool)
    -> Result<Timeline, BridgeError>;
}

#[async_trait]
impl TimelineReader for BridgeClient {
    async fn read(
        &self,
        page: &str,
        scrolls: u8,
        fast_only: bool,
    ) -> Result<Timeline, BridgeError> {
        self.read_timeline(
            XRead::by_user(ReadPurpose::Verify),
            page,
            scrolls,
            fast_only,
        )
        .await
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Failure {
    SignedOut,
    BridgeDown,
    NoFastPath,
    Busy,
}

impl Failure {
    fn of(error: &BridgeError) -> Self {
        match error {
            BridgeError::Tool(text) if text.starts_with("Too many X reads") => Self::Busy,
            BridgeError::OverBudget(_) => Self::Busy,
            BridgeError::Tool(text) if text.contains("login") => Self::SignedOut,
            BridgeError::Tool(_) => Self::NoFastPath,
            BridgeError::Transport(_) | BridgeError::Decode(_) => Self::BridgeDown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Read {
    Fast,
    /// The extension used a tab, which an older extension does even when asked not to.
    Tab,
    Failed(Failure),
}

fn page_of(handle: &OwnHandle, mode: PublishMode) -> String {
    match mode {
        PublishMode::Reply => format!("https://x.com/{handle}/with_replies"),
        PublishMode::Post | PublishMode::Quote => format!("https://x.com/{handle}"),
    }
}

/// Matches every post still being looked for against what is stored, which costs no read. A
/// certain match confirms the draft; a likely one is kept for the user to answer.
pub async fn settle(
    store: &Store,
    handle: &OwnHandle,
    only: Option<DraftId>,
    since: Option<DateTime<Utc>>,
) -> Result<(), StoreError> {
    let now = Utc::now();
    for attempt in store.open_attempts().await? {
        let claim = &attempt.claim;
        let stale = attempt.state == AttemptState::Unseen && now - claim.started_at > STAYS_OPEN;
        if stale || only.is_some_and(|draft| claim.owner != Owner::Draft(draft)) {
            continue;
        }
        let found = store
            .own_candidates(
                handle.clone(),
                since.unwrap_or_else(|| claim.window_start()),
                claim.wants_replies(),
            )
            .await?;
        let verdict = verify::judge(
            &claim.text,
            claim.structure(),
            &claim.unless_declined(found),
        );
        store.apply_verdict(attempt.id, &verdict).await?;
    }
    Ok(())
}

/// One pass of the checker: reads X once per page for every attempt that is due, then moves each
/// attempt along its schedule. `now` is a parameter so tests can walk through time.
pub async fn check_due<R: TimelineReader>(
    store: &Store,
    reader: &R,
    handle: &OwnHandle,
    now: DateTime<Utc>,
) -> Result<(), StoreError> {
    if store.due_attempts(now).await?.is_empty() {
        return Ok(());
    }
    // The six-hourly read or a manual refresh may already have recorded the post.
    settle(store, handle, None, None).await?;
    let due = store.due_attempts(now).await?;

    // A page is read once for everything due on it, as deep as the deepest of them needs.
    let mut pages: Vec<(String, u8, bool)> = Vec::new();
    for attempt in &due {
        let (page, scrolls, may_use_tab) = reading_for(handle, attempt);
        match pages.iter_mut().find(|(known, _, _)| *known == page) {
            Some((_, deepest, tab)) => {
                *deepest = (*deepest).max(scrolls);
                *tab |= may_use_tab;
            }
            None => pages.push((page, scrolls, may_use_tab)),
        }
    }
    let mut reads = HashMap::new();
    for (page, scrolls, may_use_tab) in pages {
        let read = match reader.read(&page, scrolls, !may_use_tab).await {
            Ok(mut timeline) => {
                let tab = timeline.via.as_deref() == Some("page");
                // The page of one post also lists what others answered it: not his posts.
                if page.contains("/status/") {
                    timeline
                        .posts
                        .retain(|post| post.handle.eq_ignore_ascii_case(handle.as_str()));
                }
                record_own_page(store, timeline, handle).await?;
                if tab { Read::Tab } else { Read::Fast }
            }
            Err(error) => {
                tracing::debug!(%error, page, "checking for a sent post failed");
                Read::Failed(Failure::of(&error))
            }
        };
        reads.insert(page, read);
    }

    let open: HashSet<i64> = store
        .open_attempts()
        .await?
        .into_iter()
        .map(|attempt| attempt.id)
        .collect();
    for attempt in due {
        // Confirmed by the read: nothing left to schedule but the follow-ups.
        if attempt.state == AttemptState::Watching && !open.contains(&attempt.id) {
            continue;
        }
        if let Some(read) = reads.get(&reading_for(handle, &attempt).0) {
            store
                .save_check(attempt.id, next(&attempt, *read, now))
                .await?;
        }
    }
    Ok(())
}

/// Which page an attempt reads, how far to scroll it, and whether it may cost a tab. Finding a
/// post takes the newest few on the profile. Follow-ups are for its views: the first scrolls the
/// profile; the 2-hour and 24-hour ones read the post's own page.
fn reading_for(handle: &OwnHandle, attempt: &Attempt) -> (String, u8, bool) {
    let profile = page_of(handle, attempt.claim.mode);
    if attempt.state != AttemptState::Matched {
        return (profile, MATCH_SCROLLS, in_tab_mode(attempt));
    }
    match &attempt.post_id {
        Some(post) if attempt.checks >= 1 => (
            format!("https://x.com/{handle}/status/{post}"),
            OWN_PAGE_SCROLLS,
            true,
        ),
        _ => (profile, FOLLOW_UP_SCROLLS, true),
    }
}

fn in_tab_mode(attempt: &Attempt) -> bool {
    attempt.last_error.as_deref() == Some(NO_FAST_PATH)
}

fn next(attempt: &Attempt, read: Read, now: DateTime<Utc>) -> Schedule {
    let started = attempt.claim.started_at;
    let tab = in_tab_mode(attempt);
    let plan = |state, checks, next_check_at, error: Option<&str>| Schedule {
        state,
        checks,
        next_check_at,
        error: error.map(str::to_owned),
        read_at: match read {
            Read::Failed(Failure::Busy | Failure::BridgeDown) => None,
            _ => Some(now),
        },
    };
    let checks = attempt.checks + 1;

    if attempt.state == AttemptState::Matched {
        // Follow-ups are best effort: a failed one is not repeated.
        let gap = usize::try_from(checks)
            .ok()
            .and_then(|done| FOLLOW_UP_GAPS.get(done));
        return plan(
            AttemptState::Matched,
            checks,
            gap.map(|gap| now + *gap),
            None,
        );
    }
    // A check that does not count keeps its place in the schedule.
    let retry = |at, error| {
        plan(
            AttemptState::Watching,
            attempt.checks,
            Some(at),
            Some(error),
        )
    };
    // The next slot of the schedule, or the end of it.
    let advance = |checks: i64, tab: bool, error: Option<&str>| {
        let slot = usize::try_from(checks)
            .ok()
            .and_then(|done| schedule(tab).get(done));
        match slot {
            Some(offset) => plan(
                AttemptState::Watching,
                checks,
                Some(started + *offset),
                error,
            ),
            None => plan(AttemptState::Unseen, checks, None, error),
        }
    };

    match read {
        Read::Failed(Failure::Busy) => retry(now + BUSY_RETRY, BUSY),
        Read::Failed(Failure::BridgeDown) if now - started >= BRIDGE_GIVE_UP => plan(
            AttemptState::Unseen,
            attempt.checks,
            None,
            Some(BRIDGE_DOWN),
        ),
        Read::Failed(Failure::BridgeDown) => retry(now + BRIDGE_RETRY, BRIDGE_DOWN),
        // Signed out twice in a row will not fix itself before the user does something.
        Read::Failed(Failure::SignedOut) if attempt.last_error.as_deref() == Some(SIGNED_OUT) => {
            plan(AttemptState::Unseen, checks, None, Some(SIGNED_OUT))
        }
        Read::Failed(Failure::SignedOut) => advance(checks, false, Some(SIGNED_OUT)),
        // No tab-free read: the schedule shrinks to two tab reads, none of them spent yet.
        Read::Failed(Failure::NoFastPath) if !tab => plan(
            AttemptState::Watching,
            0,
            Some((started + TAB_CHECKS[0]).max(now)),
            Some(NO_FAST_PATH),
        ),
        // The extension used a tab anyway: that was the first of the two.
        Read::Tab if !tab => plan(
            AttemptState::Watching,
            1,
            Some((started + TAB_CHECKS[1]).max(now)),
            Some(NO_FAST_PATH),
        ),
        Read::Fast | Read::Tab | Read::Failed(Failure::NoFastPath) => {
            advance(checks, tab, tab.then_some(NO_FAST_PATH))
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Preview {
    pub draft_id: DraftId,
    pub post_id: Option<String>,
    pub sim: f64,
    pub kept: f64,
    pub shown: f64,
    pub result: Outcome,
}

#[derive(Debug, Serialize)]
pub struct Rehearsal {
    #[serde(flatten)]
    pub preview: Preview,
    /// `html` when the profile was read without a tab.
    pub via: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum RehearseError {
    #[error(transparent)]
    Bridge(#[from] BridgeError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// A real read of X and a real match, with nothing kept: the read is judged and then forgotten.
/// Never opens a tab.
pub async fn rehearse<R: TimelineReader>(
    store: &Store,
    reader: &R,
    handle: &OwnHandle,
    draft: DraftId,
    since: Option<DateTime<Utc>>,
) -> Result<Rehearsal, RehearseError> {
    let claim = store.claim(draft).await?;
    let timeline = reader
        .read(&page_of(handle, claim.mode), MATCH_SCROLLS, true)
        .await?;
    let via = timeline.via.clone();
    let verdict = store
        .rehearse(timeline, claim, handle.clone(), since)
        .await?;
    Ok(Rehearsal {
        preview: Preview {
            draft_id: draft,
            post_id: verdict.post_id,
            sim: verdict.scores.sim,
            kept: verdict.scores.kept,
            shown: verdict.scores.shown,
            result: verdict.outcome,
        },
        via,
    })
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use serde_json::json;

    use super::*;
    use crate::engine::reply::tests::candidate;
    use crate::store::{DraftStatus, FeedKind, Pool, ReplyStage, Stage, Write};
    use crate::tasks::handlers::suggest_task;

    struct Script {
        replies: Mutex<VecDeque<Result<Timeline, BridgeError>>>,
        reads: Mutex<Vec<bool>>,
        pages: Mutex<Vec<String>>,
    }

    impl Script {
        fn new(replies: Vec<Result<Timeline, BridgeError>>) -> Self {
            Self {
                replies: Mutex::new(replies.into()),
                reads: Mutex::default(),
                pages: Mutex::default(),
            }
        }

        fn reads(&self) -> usize {
            self.reads.lock().unwrap().len()
        }
    }

    #[async_trait]
    impl TimelineReader for Script {
        async fn read(
            &self,
            page: &str,
            _scrolls: u8,
            fast_only: bool,
        ) -> Result<Timeline, BridgeError> {
            self.reads.lock().unwrap().push(fast_only);
            self.pages.lock().unwrap().push(page.to_owned());
            self.replies
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| Ok(timeline(&[], None)))
        }
    }

    fn timeline(posts: &[(&str, &str)], via: Option<&str>) -> Timeline {
        let posts: Vec<_> = posts
            .iter()
            .map(|(id, text)| {
                json!({"id": id, "handle": "me", "created_at": Utc::now(), "text": text,
                       "replies": 0, "reposts": 0, "likes": 0, "bookmarks": null, "views": 5,
                       "media_type": "none", "has_link": false, "is_repost": false,
                       "is_reply": false, "quoted_id": null, "is_ad": false})
            })
            .collect();
        serde_json::from_value(json!({
            "page": "https://x.com/me", "via": via, "captured_at": Utc::now(),
            "profile_followers": 28, "stopped_by_wall": false, "posts": posts,
        }))
        .unwrap()
    }

    fn tool_error(text: &str) -> Result<Timeline, BridgeError> {
        Err(BridgeError::Tool(text.into()))
    }

    const TEXT: &str = "the build is green and nobody knows why so nobody touches it";

    async fn sent(store: &Store, started: DateTime<Utc>) -> DraftId {
        let id = store.create_draft(TEXT.into(), None).await.unwrap();
        store.approve_draft(id, TEXT.into()).await.unwrap();
        store
            .open_attempt(id, PublishMode::Post, started)
            .await
            .unwrap();
        id
    }

    async fn stage(store: &Store, id: DraftId) -> Stage {
        store.draft(id).await.unwrap().stage
    }

    #[tokio::test]
    async fn looks_at_20_seconds_a_minute_3_minutes_and_10_minutes_then_gives_up() {
        let store = Store::open_in_memory().unwrap();
        let started = Utc::now();
        let id = sent(&store, started).await;
        let reader = Script::new(vec![]);

        for (offset, reads) in [
            (TimeDelta::seconds(19), 0),
            (TimeDelta::seconds(20), 1),
            (TimeDelta::seconds(59), 1),
            (TimeDelta::seconds(60), 2),
            (TimeDelta::minutes(2), 2),
            (TimeDelta::minutes(3), 3),
            (TimeDelta::minutes(9), 3),
            (TimeDelta::minutes(10), 4),
        ] {
            check_due(&store, &reader, &"me".into(), started + offset)
                .await
                .unwrap();
            assert_eq!(reader.reads(), reads, "at {offset}");
        }
        assert_eq!(stage(&store, id).await, Stage::Unseen);
        check_due(&store, &reader, &"me".into(), started + TimeDelta::hours(1))
            .await
            .unwrap();
        assert_eq!(reader.reads(), 4);
        assert!(
            reader
                .reads
                .lock()
                .unwrap()
                .iter()
                .all(|fast_only| *fast_only)
        );
    }

    #[tokio::test]
    async fn finding_the_post_confirms_the_draft_and_archives_nothing_else() {
        let store = Store::open_in_memory().unwrap();
        let started = Utc::now();
        let id = sent(&store, started).await;
        let reader = Script::new(vec![Ok(timeline(&[("99", TEXT)], Some("html")))]);

        check_due(
            &store,
            &reader,
            &"me".into(),
            started + TimeDelta::seconds(20),
        )
        .await
        .unwrap();
        let draft = store.draft(id).await.unwrap();
        assert_eq!(draft.status, DraftStatus::Posted);
        assert_eq!(draft.stage, Stage::Posted);
        let info = draft.publish.unwrap();
        assert_eq!(info.post_url.as_deref(), Some("https://x.com/me/status/99"));
    }

    #[tokio::test]
    async fn signed_out_twice_ends_early() {
        let store = Store::open_in_memory().unwrap();
        let started = Utc::now();
        let id = sent(&store, started).await;
        let reader = Script::new(vec![
            tool_error("fast path unavailable: login wall"),
            tool_error("fast path unavailable: redirected to a login page"),
        ]);

        check_due(
            &store,
            &reader,
            &"me".into(),
            started + TimeDelta::seconds(20),
        )
        .await
        .unwrap();
        let info = store.draft(id).await.unwrap().publish.unwrap();
        assert_eq!(info.last_error.as_deref(), Some("signed_out"));
        assert_eq!(stage(&store, id).await, Stage::Posting);
        check_due(
            &store,
            &reader,
            &"me".into(),
            started + TimeDelta::seconds(60),
        )
        .await
        .unwrap();
        assert_eq!(stage(&store, id).await, Stage::Unseen);
        assert_eq!(reader.reads(), 2);
    }

    #[tokio::test]
    async fn a_busy_extension_is_retried_without_using_up_a_check() {
        let store = Store::open_in_memory().unwrap();
        let started = Utc::now();
        let id = sent(&store, started).await;
        let reader = Script::new(vec![tool_error(
            "Too many X reads are waiting; try again in a minute.",
        )]);

        let first = started + TimeDelta::seconds(20);
        check_due(&store, &reader, &"me".into(), first)
            .await
            .unwrap();
        let info = store.draft(id).await.unwrap().publish.unwrap();
        assert_eq!((info.checks, info.last_error.as_deref()), (0, Some("busy")));
        check_due(
            &store,
            &reader,
            &"me".into(),
            first + TimeDelta::seconds(39),
        )
        .await
        .unwrap();
        assert_eq!(reader.reads(), 1);
        check_due(
            &store,
            &reader,
            &"me".into(),
            first + TimeDelta::seconds(40),
        )
        .await
        .unwrap();
        assert_eq!(reader.reads(), 2);
        assert_eq!(store.draft(id).await.unwrap().publish.unwrap().checks, 1);
    }

    #[tokio::test]
    async fn without_a_tab_free_read_at_most_two_tab_reads_are_made() {
        let store = Store::open_in_memory().unwrap();
        let started = Utc::now();
        let id = sent(&store, started).await;
        let reader = Script::new(vec![tool_error(
            "fast path unavailable: no posts in the page HTML",
        )]);

        check_due(
            &store,
            &reader,
            &"me".into(),
            started + TimeDelta::seconds(20),
        )
        .await
        .unwrap();
        assert_eq!(stage(&store, id).await, Stage::Posting);
        for offset in [
            TimeDelta::minutes(2),
            TimeDelta::minutes(3),
            TimeDelta::minutes(10),
            TimeDelta::hours(2),
        ] {
            check_due(&store, &reader, &"me".into(), started + offset)
                .await
                .unwrap();
        }
        // One failed tab-free read, then two reads that may open a tab.
        assert_eq!(*reader.reads.lock().unwrap(), [true, false, false]);
        assert_eq!(stage(&store, id).await, Stage::Unseen);
    }

    #[tokio::test]
    async fn an_old_extension_that_opened_a_tab_anyway_counts_as_the_first_tab_read() {
        let store = Store::open_in_memory().unwrap();
        let started = Utc::now();
        let id = sent(&store, started).await;
        let reader = Script::new(vec![Ok(timeline(&[], Some("page")))]);

        check_due(
            &store,
            &reader,
            &"me".into(),
            started + TimeDelta::seconds(20),
        )
        .await
        .unwrap();
        for offset in [
            TimeDelta::minutes(3),
            TimeDelta::minutes(10),
            TimeDelta::hours(2),
        ] {
            check_due(&store, &reader, &"me".into(), started + offset)
                .await
                .unwrap();
        }
        assert_eq!(reader.reads(), 2);
        assert_eq!(stage(&store, id).await, Stage::Unseen);
    }

    #[tokio::test]
    async fn a_found_post_gets_three_deeper_follow_up_reads_up_to_a_day() {
        let store = Store::open_in_memory().unwrap();
        let started = Utc::now();
        let id = sent(&store, started).await;
        let reader = Script::new(vec![Ok(timeline(&[("99", TEXT)], Some("html")))]);

        check_due(
            &store,
            &reader,
            &"me".into(),
            started + TimeDelta::seconds(20),
        )
        .await
        .unwrap();
        let confirmed = Utc::now();
        assert_eq!(store.draft(id).await.unwrap().stage, Stage::Posted);
        for offset in [
            TimeDelta::minutes(59),
            TimeDelta::minutes(61),
            TimeDelta::minutes(100),
            TimeDelta::minutes(125),
            TimeDelta::hours(5),
            TimeDelta::hours(25),
            TimeDelta::hours(60),
        ] {
            check_due(&store, &reader, &"me".into(), confirmed + offset)
                .await
                .unwrap();
        }
        // The first read found it; the three after cost a tab each.
        assert_eq!(reader.reads(), 4);
        assert_eq!(*reader.reads.lock().unwrap(), [true, false, false, false]);
        // The 2-hour and 24-hour ones read the post's own page.
        let pages = reader.pages.lock().unwrap().clone();
        assert!(pages[0].ends_with("/me"), "{pages:?}");
        assert!(
            pages[1].ends_with("/with_replies") || pages[1].ends_with("/me"),
            "{pages:?}"
        );
        assert!(
            pages[2].ends_with("/status/99") && pages[3].ends_with("/status/99"),
            "{pages:?}"
        );
    }

    const SUGGESTION: &str = "does it still fall over on arm64 builds?";

    /// A fresh post by `xenovacom` with one stored suggestion for it, as a finished task leaves it.
    async fn suggested(store: &Store, parent: &str) {
        candidate(store, parent, 2).await;
        let (task, _) = store
            .enqueue(suggest_task(parent, "xenovacom"))
            .await
            .unwrap();
        store.claim_task(Pool::User, Utc::now()).await.unwrap();
        let write = Write::ReplySuggestions {
            parent_id: parent.into(),
            kept: vec![("question".into(), SUGGESTION.into())],
            step_id: None,
        };
        store
            .finish_task(task.id, json!({}), Some(write))
            .await
            .unwrap();
    }

    /// The user's replies page: each post is `(id, handle, text)`, top to bottom.
    fn replies_page(posts: &[(&str, &str, &str)]) -> Timeline {
        let posts: Vec<_> = posts
            .iter()
            .map(|(id, handle, text)| {
                json!({"id": id, "handle": handle, "created_at": Utc::now(), "text": text,
                       "replies": 0, "reposts": 0, "likes": 0, "bookmarks": null, "views": 5,
                       "media_type": "none", "has_link": false, "is_repost": false,
                       "is_reply": false, "quoted_id": null, "is_ad": false})
            })
            .collect();
        serde_json::from_value(json!({
            "page": "https://x.com/me/with_replies", "via": "html", "captured_at": Utc::now(),
            "profile_followers": 28, "stopped_by_wall": false, "posts": posts,
        }))
        .unwrap()
    }

    async fn row<T: Send + 'static>(
        store: &Store,
        sql: &'static str,
        read: fn(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    ) -> T {
        store
            .call(move |conn| Ok(conn.query_row(sql, [], read)?))
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_reply_sent_from_a_suggestion_is_found_under_its_own_post_and_confirmed() {
        let store = Store::open_in_memory().unwrap();
        store
            .seed_authors(vec![("xenovacom", true)], "me".into())
            .await
            .unwrap();
        suggested(&store, "77").await;
        let started = Utc::now();
        store
            .open_reply_attempt("77".into(), SUGGESTION.into(), None, started)
            .await
            .unwrap();
        let reply = format!("{SUGGESTION} asking for a pi cluster");
        let reader = Script::new(vec![Ok(replies_page(&[
            ("77", "xenovacom", "we shipped webgpu support"),
            ("501", "me", &reply),
            ("88", "someone", "an unrelated post"),
            // The same words as the suggestion, under another author's post.
            ("502", "me", SUGGESTION),
        ]))]);

        check_due(
            &store,
            &reader,
            &"me".into(),
            started + TimeDelta::seconds(20),
        )
        .await
        .unwrap();

        let (state, post) = row(&store, "SELECT state, post_id FROM post_attempts", |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .await;
        assert_eq!((state.as_str(), post.as_deref()), ("matched", Some("501")));
        let parent = row(
            &store,
            "SELECT reply_to_id FROM posts WHERE id = '501'",
            |row| row.get::<_, Option<String>>(0),
        )
        .await;
        assert_eq!(parent.as_deref(), Some("77"));
        let used = row(&store, "SELECT post_id FROM reply_suggestions", |row| {
            row.get::<_, Option<String>>(0)
        })
        .await;
        assert_eq!(used.as_deref(), Some("501"));
        let candidate = row(
            &store,
            "SELECT state FROM reply_candidates WHERE post_id = '77'",
            |row| row.get::<_, String>(0),
        )
        .await;
        assert_eq!(candidate, "replied");
        assert!(store.fresh_posts("me".into()).await.unwrap().is_empty());
        // Views are tracked: the first of the follow-up reads is an hour on.
        let next = row(&store, "SELECT next_check_at FROM post_attempts", |row| {
            row.get::<_, DateTime<Utc>>(0)
        })
        .await;
        let wait = next - Utc::now();
        assert!(
            wait > TimeDelta::minutes(59) && wait <= TimeDelta::minutes(60),
            "{wait}"
        );
        let feed = store.feed(None, None, 10).await.unwrap();
        assert!(feed.iter().any(|item| item.kind == FeedKind::Performance));
        assert_eq!(reader.reads(), 1);
    }

    #[tokio::test]
    async fn a_reply_that_never_shows_is_unseen_and_its_candidate_stays_in_the_list() {
        let store = Store::open_in_memory().unwrap();
        store
            .seed_authors(vec![("xenovacom", true)], "me".into())
            .await
            .unwrap();
        suggested(&store, "78").await;
        let started = Utc::now();
        store
            .open_reply_attempt("78".into(), SUGGESTION.into(), None, started)
            .await
            .unwrap();
        let reader = Script::new(vec![]);

        for offset in [
            TimeDelta::seconds(20),
            TimeDelta::seconds(60),
            TimeDelta::minutes(3),
            TimeDelta::minutes(10),
        ] {
            check_due(&store, &reader, &"me".into(), started + offset)
                .await
                .unwrap();
        }

        let fresh = store.fresh_posts("me".into()).await.unwrap();
        let reply = fresh[0].reply.as_ref().unwrap();
        assert_eq!(reply.stage, ReplyStage::Unseen);
        assert_eq!(reader.reads(), 4);
    }

    #[tokio::test]
    async fn a_reply_with_other_words_under_the_post_is_a_possible_match_the_user_answers() {
        let store = Store::open_in_memory().unwrap();
        store
            .seed_authors(vec![("xenovacom", true)], "me".into())
            .await
            .unwrap();
        suggested(&store, "77").await;
        let started = Utc::now();
        // A reply sent before Asterick was watching: found from the stored suggestions.
        let attempt = store.check_reply("77".into(), started).await.unwrap();
        let reader = Script::new(vec![Ok(replies_page(&[
            ("77", "xenovacom", "we shipped webgpu support"),
            (
                "501",
                "me",
                "i feel like we are just speeding up towards a cliff",
            ),
        ]))]);

        check_due(
            &store,
            &reader,
            &"me".into(),
            started + TimeDelta::seconds(1),
        )
        .await
        .unwrap();
        let fresh = store.fresh_posts("me".into()).await.unwrap();
        let reply = fresh[0].reply.as_ref().unwrap();
        assert_eq!(reply.stage, ReplyStage::Possible);
        assert_eq!(reply.candidate.as_ref().unwrap().id, "501");

        store
            .mark_reply_posted(attempt, Some("501".into()), "me".into())
            .await
            .unwrap();
        let state = row(
            &store,
            "SELECT state FROM reply_candidates WHERE post_id = '77'",
            |row| row.get::<_, String>(0),
        )
        .await;
        assert_eq!(state, "replied");
        let used = row(&store, "SELECT post_id FROM reply_suggestions", |row| {
            row.get::<_, Option<String>>(0)
        })
        .await;
        assert_eq!(used, None);
    }
}
