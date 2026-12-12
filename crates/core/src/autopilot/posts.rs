//! The posts channel: picks a draft that clears every check and has Comma schedule it through X's
//! own "Schedule post", a safe hour or more ahead, so the user can still delete it there.
//!
//! The gate has two modes. Until the reviewer has been measured and is trusted, pass/fail checks
//! and the second reader decide alone, the newest draft goes first and at most
//! `interim_per_day` posts go out a day. Once it is trusted, the reviewer chooses which of the
//! passing drafts goes out (or none), and `per_day` is the pace.

use chrono::{DateTime, TimeDelta, Utc};

use super::{
    Channel, Check, Composed, Hands, HandsError, PostInput, PostSettings, Settings, SourceKind,
    first_failed, plan_slot, post_checks, reader, schedule_request,
};
use crate::engine::checks;
use crate::engine::dedupe::Corpus;
use crate::engine::material;
use crate::engine::reviewer;
use crate::engine::verify;
use crate::model::{Labelled, Lane, ModelClient, Purpose};
use crate::privacy;
use crate::store::{NewEntryOwned, OwnHandle, PostCandidate, Store, StoreError};
use crate::xlab::publish::{PublishMode, x_status_id};

/// Stored posts a draft is compared with for copied wording.
const COPY_WINDOW: TimeDelta = TimeDelta::days(30);
/// Drafts that get the model checks in one pass: they cost calls, and one post at a time is enough.
const EXPENSIVE_PER_PASS: usize = 2;

/// What the posts autopilot needs to run one pass.
pub struct Ctx<'a> {
    pub model: &'a dyn ModelClient,
    pub store: &'a Store,
    pub hands: &'a dyn Hands,
    pub http: &'a reqwest::Client,
    pub handle: &'a OwnHandle,
    pub settings: &'a Settings,
}

/// What a pass did.
#[derive(Debug, PartialEq)]
pub enum Tick {
    /// The channel is not running, and why.
    Off(String),
    /// Nothing to do this time, and why.
    Idle(&'static str),
    Scheduled {
        draft: i64,
        at: DateTime<Utc>,
    },
    /// The press failed and the channel paused itself.
    Failed(String),
}

#[must_use]
pub fn kind_of(source_url: Option<&str>) -> SourceKind {
    match source_url {
        Some(url) if url.starts_with(crate::store::EPISODE_URL_PREFIX) => SourceKind::Episode,
        Some(url) if material::is_x_post(url) => SourceKind::XPost,
        _ => SourceKind::News,
    }
}

/// Why the channel is not running now, or `None` when it is.
///
/// # Errors
/// The database failed.
pub async fn blocked(
    store: &Store,
    settings: &Settings,
    channel: Channel,
) -> Result<Option<String>, StoreError> {
    let enabled = match channel {
        Channel::Posts => settings.posts.enabled,
        Channel::Replies => settings.replies.enabled,
    };
    if !enabled {
        return Ok(Some("switched off in asterick.toml".to_owned()));
    }
    let state = store.autopilot_state(channel).await?;
    if state.off {
        return Ok(Some("switched off".to_owned()));
    }
    Ok(state.paused.map(|why| format!("paused: {why}")))
}

/// One pass: schedules at most one post.
///
/// # Errors
/// The database failed.
pub async fn tick(ctx: &Ctx<'_>, now: DateTime<Utc>) -> Result<Tick, StoreError> {
    let settings = &ctx.settings.posts;
    if let Some(why) = blocked(ctx.store, ctx.settings, Channel::Posts).await? {
        return Ok(Tick::Off(why));
    }
    let trusted = ctx.store.reviewer_calibration().await?.ready;
    let pace = PostSettings {
        per_day: if trusted {
            settings.per_day
        } else {
            settings.interim_per_day
        },
        ..settings.clone()
    };
    let busy = ctx
        .store
        .autopilot_busy_times(ctx.handle.clone(), now - TimeDelta::days(2))
        .await?;
    let Some(slot) = plan_slot(now, &busy, &pace) else {
        return Ok(Tick::Idle("no free slot in the next day and a half"));
    };
    let mut ready = passing_drafts(ctx, slot).await?;
    if ready.is_empty() {
        return Ok(Tick::Idle("no draft is waiting that clears the checks"));
    }
    if trusted {
        // The reviewer chooses among the drafts that passed, or says none is good enough.
        let passing: Vec<PostCandidate> = ready.iter().map(|(draft, ..)| draft.clone()).collect();
        match reviewer::pick(ctx.model, ctx.store, &passing).await {
            Ok(Some((chosen, why))) => {
                ready.retain(|(draft, ..)| draft.id == chosen);
                for (.., found) in &mut ready {
                    found.push(Check::new("reviewer", true, why.clone()));
                }
            }
            Ok(None) => return Ok(Tick::Idle("the reviewer passed none of the waiting drafts")),
            Err(error) => {
                tracing::warn!(%error, "autopilot's reviewer could not run");
                return Ok(Tick::Idle("the reviewer could not run"));
            }
        }
    }
    // Newest first: the list comes that way, and the editor's marks decide nothing here.
    for (candidate, kind, mut found) in ready.into_iter().take(EXPENSIVE_PER_PASS) {
        match model_checks(ctx, &candidate).await {
            Ok(more) => found.extend(more),
            Err(error) => {
                tracing::warn!(
                    draft = candidate.id.to_string(),
                    error,
                    "autopilot could not run the model checks"
                );
                return Ok(Tick::Idle("the model checks could not run"));
            }
        }
        if let Some(failed) = first_failed(&found) {
            let detail = format!("{}: {}", failed.name, failed.detail);
            ctx.store
                .autopilot_skipped(NewEntryOwned {
                    channel: Channel::Posts,
                    draft_id: Some(candidate.id),
                    story_id: candidate.story_id,
                    parent_id: None,
                    parent_handle: None,
                    text: candidate.text.clone(),
                    mode: PublishMode::Post,
                    score: candidate.total,
                    checks: found,
                    detail: Some(detail),
                })
                .await?;
            continue;
        }
        return schedule(ctx, &candidate, kind, slot, found).await;
    }
    Ok(Tick::Idle("the model checks stopped every draft"))
}

/// A draft that passed the cheap checks, with where its story comes from and what was checked.
type Passing = (PostCandidate, SourceKind, Vec<Check>);

/// The waiting drafts that clear every check code can make, newest first. The model checks are
/// asked later, only for the one that may go.
async fn passing_drafts(ctx: &Ctx<'_>, slot: DateTime<Utc>) -> Result<Vec<Passing>, StoreError> {
    let known = ctx.store.recent_post_texts(COPY_WINDOW).await?;
    let corpus = Corpus::new(known.iter().map(|(id, text)| (id.as_str(), text.as_str())));
    let never = ctx.store.never_mention().await?;
    let mut ready = Vec::new();
    for candidate in ctx.store.autopilot_post_candidates().await? {
        let kind = kind_of(candidate.source_url.as_deref());
        let taken = match candidate.story_id {
            Some(story) => ctx.store.autopilot_story_taken(story, candidate.id).await?,
            None => false,
        };
        let house_rules = checks::check_fixed(&candidate.text)
            .err()
            .map(|rejection| rejection.to_string())
            .or_else(|| privacy::violation(&candidate.text, &never));
        // A reaction is as old as the post it reacts to, which can be older than the story's first sighting.
        let mut started = candidate.story_started;
        if kind == SourceKind::XPost
            && let Some(id) = candidate.source_url.as_deref().and_then(x_status_id)
            && let Some(posted) = ctx.store.post_created_at(id.to_owned()).await?
        {
            started = Some(posted);
        }
        let input = PostInput {
            kind,
            age_at_slot: started.map(|started| slot - started),
            story_taken: taken,
            copied_from: corpus.copied_from(&candidate.text),
            house_rules,
        };
        let mut found = post_checks(&input, &ctx.settings.posts);
        if kind == SourceKind::XPost {
            found.push(source_post_check(ctx.store, candidate.source_url.as_deref()).await?);
        }
        if first_failed(&found).is_none() {
            ready.push((candidate, kind, found));
        }
    }
    Ok(ready)
}

/// A post on X that the draft reacts to must be fully read: no picture the writer could not see,
/// no quoted post it could not read.
async fn source_post_check(store: &Store, url: Option<&str>) -> Result<Check, StoreError> {
    let Some(id) = url.and_then(x_status_id) else {
        return Ok(Check::new(
            "source_understood",
            false,
            "the source post's address cannot be read",
        ));
    };
    let blind = store.source_post_blindness(id.to_owned()).await?;
    Ok(Check::new(
        "source_understood",
        blind.is_empty(),
        if blind.is_empty() {
            "the post it reacts to has no picture or quote the writer could not see".to_owned()
        } else {
            blind.join("; ")
        },
    ))
}

/// Verifies the claims against the source again, and has a second model read the draft.
async fn model_checks(ctx: &Ctx<'_>, candidate: &PostCandidate) -> Result<Vec<Check>, String> {
    let Some(story) = candidate.story_id else {
        return Err("the draft has no story".to_owned());
    };
    let items = ctx
        .store
        .story_items(story)
        .await
        .map_err(|error| error.to_string())?;
    let source = material::gather(ctx.http, &items).await;
    let mut checks = vec![Check::new(
        "source_readable",
        source.has_article,
        if source.has_article {
            "the source was read again just now"
        } else {
            "the source could not be read, and headlines alone invite made-up details"
        },
    )];
    if !source.has_article {
        return Ok(checks);
    }
    let writer = Labelled::new(ctx.model, Lane::Background, "Autopilot: verifying a post")
        .task(Purpose::Post);
    match verify::unsupported_claim(&writer, &source.text, &candidate.text).await {
        Ok(None) => checks.push(Check::new(
            "claims_verified",
            true,
            "every claim is backed by the source",
        )),
        Ok(Some(claim)) => checks.push(Check::new(
            "claims_verified",
            false,
            format!("\"{claim}\" is not in the source"),
        )),
        Err(error) => return Err(error.to_string()),
    }
    let reader =
        Labelled::new(ctx.model, Lane::Background, "Autopilot: second reader").task(Purpose::Check);
    checks.extend(
        reader::read_post(&reader, &source.text, &candidate.text)
            .await
            .map_err(|error| error.to_string())?,
    );
    Ok(checks)
}

async fn schedule(
    ctx: &Ctx<'_>,
    candidate: &PostCandidate,
    kind: SourceKind,
    slot: DateTime<Utc>,
    found: Vec<Check>,
) -> Result<Tick, StoreError> {
    let mode = if kind == SourceKind::XPost {
        PublishMode::Quote
    } else {
        PublishMode::Post
    };
    let quote_url = (mode == PublishMode::Quote)
        .then_some(candidate.source_url.as_deref())
        .flatten();
    let gif = (candidate.media_kind.as_deref() == Some("gif"))
        .then(|| candidate.media_query.as_deref().map(str::trim))
        .flatten()
        .filter(|query| !query.is_empty());
    let log = ctx
        .store
        .autopilot_begin_post(candidate, mode, slot, found)
        .await?;
    let request = schedule_request(&candidate.text, quote_url, gif, slot);
    let reply = ctx.hands.compose(request).await;
    match reply {
        Ok(Composed {
            ok: true,
            scheduled: true,
            ..
        }) => {
            ctx.store
                .autopilot_scheduled(log, candidate.id, mode, slot)
                .await?;
            tracing::info!(draft = candidate.id.to_string(), %slot, "autopilot scheduled a post on X");
            Ok(Tick::Scheduled {
                draft: candidate.id.0,
                at: slot,
            })
        }
        Ok(composed) => fail(ctx, log, composed.note).await,
        Err(HandsError::Wall) => fail(ctx, log, "X is showing its login page".to_owned()).await,
        Err(HandsError::Other(error)) => {
            // Comma may have scheduled it before the answer was lost, so look before resuming.
            fail(
                ctx,
                log,
                format!(
                    "{error} (check X's scheduled list for a post of this text before resuming)"
                ),
            )
            .await
        }
    }
}

async fn fail(ctx: &Ctx<'_>, log: i64, why: String) -> Result<Tick, StoreError> {
    ctx.store.autopilot_failed(log, why.clone()).await?;
    ctx.store
        .pause_autopilot(Channel::Posts, format!("scheduling failed: {why}"))
        .await?;
    Ok(Tick::Failed(why))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_source_decides_how_a_post_goes_out() {
        assert_eq!(
            kind_of(Some("backlog://build-in-public/3")),
            SourceKind::Episode
        );
        assert_eq!(kind_of(Some("https://x.com/a/status/1")), SourceKind::XPost);
        assert_eq!(
            kind_of(Some("https://techcrunch.com/story")),
            SourceKind::News
        );
        assert_eq!(kind_of(None), SourceKind::News);
    }
}

#[cfg(test)]
mod pass_tests {
    use std::sync::Mutex;

    use async_trait::async_trait;
    use chrono::TimeZone;
    use futures_util::stream;
    use serde_json::{Value, json};

    use super::*;
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};
    use crate::store::{DraftId, DraftStatus};

    /// Answers the claim check and the second reader, and remembers what each was for.
    struct Scripted {
        unsupported: bool,
        mute: bool,
        seen: Mutex<Vec<Purpose>>,
    }

    #[async_trait]
    impl ModelClient for Scripted {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            self.seen.lock().unwrap().push(request.task);
            let system = request.messages[0].text();
            let answer = if system.starts_with("You fact-check one X post") {
                if self.unsupported {
                    json!({"claims": [{"claim": "it shipped on Mars", "evidence": ""}]})
                } else {
                    json!({"claims": []})
                }
            } else {
                json!({"unsupported": false, "would_mute": self.mute, "could_embarrass": false, "why": "reads as bait"})
            };
            let events = [
                Ok(ChatEvent::TextDelta(answer.to_string())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    /// Records what Comma would be asked, and answers like Comma does.
    struct Fake {
        requests: Mutex<Vec<Value>>,
        answer: Mutex<Result<Composed, String>>,
    }

    impl Fake {
        fn scheduling() -> Self {
            Self {
                requests: Mutex::new(Vec::new()),
                answer: Mutex::new(Ok(Composed {
                    ok: true,
                    note: "Scheduled on X".into(),
                    scheduled: true,
                    sent: false,
                })),
            }
        }
    }

    #[async_trait]
    impl Hands for Fake {
        async fn compose(&self, request: Value) -> Result<Composed, HandsError> {
            self.requests.lock().unwrap().push(request);
            let answer = self.answer.lock().unwrap().clone();
            answer.map_err(HandsError::Other)
        }
    }

    const SCORES: &str = r#"{"hook":9,"specificity":9,"context":9,"voice":9,"shareability":8,"replyability":8,"risk":1,"grounding":10,"media":0}"#;

    async fn episode_draft(store: &Store, text: &str) -> i64 {
        let text = text.to_owned();
        store
            .call(move |conn| {
                conn.execute(
                    "INSERT INTO stories (id, title, first_seen_at) VALUES (1, 'Episode 1', ?1)",
                    [Utc::now() - TimeDelta::days(30)],
                )?;
                conn.execute(
                    "INSERT INTO news_items (story_id, source, url, title, summary)
                     VALUES (1, 'build-in-public', 'backlog://build-in-public/1', 'Episode 1',
                             'Asterick schedules posts through the X scheduler.')",
                    [],
                )?;
                conn.execute(
                    "INSERT INTO drafts (text, status, created_at, story_id, score, scores)
                     VALUES (?1, 'proposed', ?2, 1, 8.6, ?3)",
                    rusqlite::params![text, Utc::now(), SCORES],
                )?;
                Ok(conn.last_insert_rowid())
            })
            .await
            .unwrap()
    }

    fn ist_morning() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 12, 10, 0, 0).unwrap() - TimeDelta::minutes(330)
    }

    const TEXT: &str = "Episode 1: Asterick now schedules its own posts through the X scheduler and I only watch the list.";

    struct Setup {
        store: Store,
        fake: Fake,
        model: Scripted,
        http: reqwest::Client,
        handle: OwnHandle,
        settings: Settings,
    }

    impl Setup {
        async fn new(text: &str) -> Self {
            let store = Store::open_in_memory().unwrap();
            episode_draft(&store, text).await;
            Self {
                store,
                fake: Fake::scheduling(),
                model: Scripted {
                    unsupported: false,
                    mute: false,
                    seen: Mutex::new(Vec::new()),
                },
                http: reqwest::Client::new(),
                handle: OwnHandle::from("me"),
                settings: Settings::default(),
            }
        }

        async fn tick(&self) -> Tick {
            let ctx = Ctx {
                model: &self.model,
                store: &self.store,
                hands: &self.fake,
                http: &self.http,
                handle: &self.handle,
                settings: &self.settings,
            };
            tick(&ctx, ist_morning()).await.unwrap()
        }
    }

    #[tokio::test]
    async fn a_draft_that_clears_every_check_is_scheduled_through_comma() {
        let setup = Setup::new(TEXT).await;
        let Tick::Scheduled { at, .. } = setup.tick().await else {
            panic!("expected a scheduled post");
        };
        // 10:00 IST plus the hour's lead, on the quarter mark.
        assert_eq!(at, ist_morning() + TimeDelta::minutes(60));
        {
            let requests = setup.fake.requests.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert_eq!(requests[0]["autopilot"], "posts");
            assert_eq!(requests[0]["mode"], "post");
            assert_eq!(requests[0]["text"], TEXT);
            assert_eq!(requests[0]["schedule_at"], "2026-12-12T05:30:00Z");
        }
        // Claims were checked against the source and a second reader looked, on the public lane.
        assert_eq!(
            *setup.model.seen.lock().unwrap(),
            [Purpose::Post, Purpose::Check]
        );
        let rows = setup.store.autopilot_scheduled_list().await.unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].checks.iter().all(|check| check.passed));
        assert!(
            rows[0]
                .checks
                .iter()
                .any(|check| check.name == "claims_verified")
        );
        assert!(
            rows[0]
                .checks
                .iter()
                .any(|check| check.name == "reader_mute")
        );
        // Approved by the autopilot and looked for at its time, and gone from the Queue.
        let draft = setup.store.draft(DraftId(1)).await.unwrap();
        assert_eq!(draft.status, DraftStatus::Approved);
        assert!(setup.store.open_drafts().await.unwrap().is_empty());
        // The day's next post waits three hours, and the story is taken.
        assert!(matches!(setup.tick().await, Tick::Idle(_)));
        assert_eq!(setup.fake.requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn the_switch_and_the_config_stop_it_before_anything_is_touched() {
        let mut setup = Setup::new(TEXT).await;
        setup
            .store
            .set_autopilot_off(Channel::Posts, true)
            .await
            .unwrap();
        assert!(matches!(setup.tick().await, Tick::Off(why) if why == "switched off"));
        setup
            .store
            .set_autopilot_off(Channel::Posts, false)
            .await
            .unwrap();
        setup
            .store
            .pause_autopilot(Channel::Posts, "X wall".into())
            .await
            .unwrap();
        assert!(matches!(setup.tick().await, Tick::Off(why) if why.contains("X wall")));
        setup.store.resume_autopilot(Channel::Posts).await.unwrap();
        setup.settings.posts.enabled = false;
        assert!(matches!(setup.tick().await, Tick::Off(_)));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        assert!(setup.model.seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_editors_marks_decide_nothing() {
        let setup = Setup::new(TEXT).await;
        setup
            .store
            .call(|conn| {
                conn.execute("UPDATE drafts SET score = 2.0, scores = NULL", [])?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(matches!(setup.tick().await, Tick::Scheduled { .. }));
    }

    async fn trusted_reviewer(store: &Store, standing: f64) {
        store
            .save_reviewer_run(crate::store::NewReviewerRun {
                judge: "judge route".into(),
                pairs: 40,
                correct: 31,
                bar: 0.7,
                trusted: true,
                pass_score: 0.6,
                detail: json!({}),
                summary: "Reviewer right on 31 of 40".into(),
            })
            .await
            .unwrap();
        store
            .save_standing(
                DraftId(1),
                crate::store::Standing {
                    score: standing,
                    beat: 0,
                    of: 12,
                    lines: vec!["beat 3 of 3 drafts you turned down".into()],
                    judged_at: Utc::now(),
                },
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_trusted_reviewer_keeps_back_a_draft_under_its_pass_mark() {
        let setup = Setup::new(TEXT).await;
        trusted_reviewer(&setup.store, 0.3).await;
        assert!(matches!(
            setup.tick().await,
            Tick::Idle("the reviewer passed none of the waiting drafts")
        ));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        assert!(setup.model.seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_trusted_reviewer_chooses_the_draft_and_says_why_in_the_log() {
        let setup = Setup::new(TEXT).await;
        trusted_reviewer(&setup.store, 0.75).await;
        assert!(matches!(setup.tick().await, Tick::Scheduled { .. }));
        let rows = setup.store.autopilot_scheduled_list().await.unwrap();
        let reviewer = rows[0]
            .checks
            .iter()
            .find(|check| check.name == "reviewer")
            .unwrap();
        assert!(reviewer.detail.starts_with("The reviewer put it above "));
        assert!(
            reviewer
                .detail
                .contains("beat 3 of 3 drafts you turned down")
        );
    }

    #[tokio::test]
    async fn bait_is_stopped_by_the_house_rules() {
        let setup = Setup::new(
            "Episode 1: Asterick now schedules its own posts through the X scheduler. Thoughts?",
        )
        .await;
        assert!(matches!(
            setup.tick().await,
            Tick::Idle("no draft is waiting that clears the checks")
        ));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_second_reader_can_stop_a_draft_and_it_is_not_asked_again() {
        let mut setup = Setup::new(TEXT).await;
        setup.model.mute = true;
        assert!(matches!(setup.tick().await, Tick::Idle(_)));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        let log = setup.store.autopilot_log(5).await.unwrap();
        assert_eq!(log[0].status, "skipped");
        assert!(log[0].detail.as_deref().unwrap().starts_with("reader_mute"));
        assert!(
            setup
                .store
                .autopilot_post_candidates()
                .await
                .unwrap()
                .is_empty()
        );
        let calls = setup.model.seen.lock().unwrap().len();
        assert!(matches!(setup.tick().await, Tick::Idle(_)));
        assert_eq!(
            setup.model.seen.lock().unwrap().len(),
            calls,
            "no repeat of the model checks"
        );
    }

    #[tokio::test]
    async fn an_unsupported_claim_stops_it() {
        let mut setup = Setup::new(TEXT).await;
        setup.model.unsupported = true;
        assert!(matches!(setup.tick().await, Tick::Idle(_)));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        let log = setup.store.autopilot_log(5).await.unwrap();
        assert!(
            log[0]
                .detail
                .as_deref()
                .unwrap()
                .starts_with("claims_verified")
        );
    }

    #[tokio::test]
    async fn a_failed_press_pauses_the_channel_and_returns_the_draft() {
        let setup = Setup::new(TEXT).await;
        *setup.fake.answer.lock().unwrap() = Ok(Composed {
            ok: false,
            note: "Not scheduled: the calendar is not open.".into(),
            scheduled: false,
            sent: false,
        });
        assert!(matches!(setup.tick().await, Tick::Failed(_)));
        let state = setup.store.autopilot_state(Channel::Posts).await.unwrap();
        assert!(state.paused.unwrap().contains("calendar"));
        assert_eq!(
            setup.store.draft(DraftId(1)).await.unwrap().status,
            DraftStatus::Proposed
        );
        // Paused: the next pass does nothing at all.
        assert!(matches!(setup.tick().await, Tick::Off(_)));
        assert_eq!(setup.fake.requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_lost_answer_asks_you_to_look_at_x_before_resuming() {
        let setup = Setup::new(TEXT).await;
        *setup.fake.answer.lock().unwrap() = Err("connection reset".into());
        assert!(matches!(setup.tick().await, Tick::Failed(why) if why.contains("scheduled list")));
        assert!(
            setup
                .store
                .autopilot_state(Channel::Posts)
                .await
                .unwrap()
                .paused
                .is_some()
        );
    }
}
