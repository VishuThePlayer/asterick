//! The posts channel: picks a draft that clears the gate in force and has Comma put it on X,
//! through X's own "Schedule post" a safe hour ahead or, when `press = "post"`, at once. A draft
//! first rests in Suggestions, where Hold is one tap.
//!
//! The gate has two modes. Until the reviewer has been measured and is trusted, pass/fail checks
//! and the second reader decide alone, the newest draft goes first and at most
//! `interim_per_day` posts go out a day. Once it is trusted, the reviewer chooses which of the
//! passing drafts goes out (or none), and `per_day` is the pace.

use chrono::{DateTime, TimeDelta, Utc};
use serde_json::Value;

use super::gate::{self, Mode};
use super::safety::{self, ChannelMode, MAX_WAITING};
use super::{
    Channel, Check, Composed, Hands, HandsError, PostInput, Press, SLOT, Settings, SourceKind,
    first_failed, may_post_now, plan_slot, post_checks, post_request, reader, schedule_request,
};
use crate::engine::checks;
use crate::engine::dedupe::Corpus;
use crate::engine::material;
use crate::engine::mix;
use crate::engine::reviewer;
use crate::engine::verify;
use crate::model::{Labelled, Lane, ModelClient, Purpose};
use crate::privacy;
use crate::shiplog::timing::{self, Timing};
use crate::store::{DraftId, LogRow, NewEntryOwned, OwnHandle, PostCandidate, Store, StoreError};
use crate::trace::{self, Kind, Line, State};
use crate::xlab::publish::{PublishMode, x_status_id};

/// Stored posts a draft is compared with for copied wording.
const COPY_WINDOW: TimeDelta = TimeDelta::days(30);
/// Drafts that get the model checks in one pass: they cost calls, and one post at a time is enough.
const EXPENSIVE_PER_PASS: usize = 2;
/// How far ahead a free minute to post is looked for, for the Automation page.
const LOOK_AHEAD: TimeDelta = TimeDelta::hours(36);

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
    /// Comma pressed Post; the post is looked for on his profile.
    Posted {
        draft: i64,
    },
    /// The draft cleared every check and waits for his approval.
    Drafted {
        draft: i64,
    },
    /// A dry run: the press would have happened, and nothing was pressed.
    DryRun {
        draft: i64,
    },
    /// The press failed and the channel paused itself.
    Failed(String),
}

#[must_use]
pub fn kind_of(source_url: Option<&str>) -> SourceKind {
    match source_url {
        Some(url)
            if url.starts_with(crate::store::EPISODE_URL_PREFIX)
                || url.starts_with(crate::store::MADE_URL_PREFIX) =>
        {
            SourceKind::Episode
        }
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

/// When the next automatic post can go out under the gate in force: a schedule slot, or for the
/// Post press the first free minute. `None` when nothing fits in the next day and a half.
///
/// # Errors
/// The database failed.
pub async fn next_slot(
    store: &Store,
    handle: &OwnHandle,
    settings: &Settings,
    now: DateTime<Utc>,
) -> Result<Option<DateTime<Utc>>, StoreError> {
    let posts = &settings.posts;
    let per_day = gate::current(store, posts).await?.per_day(posts);
    let busy = store
        .autopilot_busy_times(handle.clone(), now - TimeDelta::days(2))
        .await?;
    let timing = timing(store, handle, posts).await?;
    Ok(first_slot(now, &busy, posts, per_day, &timing))
}

/// The first minute a post may go out under the press in force, looking a day and a half ahead.
fn first_slot(
    now: DateTime<Utc>,
    busy: &[DateTime<Utc>],
    posts: &super::PostSettings,
    per_day: u32,
    timing: &Timing,
) -> Option<DateTime<Utc>> {
    match posts.press {
        Press::Schedule => plan_slot(now, busy, posts, per_day, timing),
        Press::Post => {
            let mut at = now;
            while at <= now + LOOK_AHEAD && !may_post_now(at, busy, posts, per_day, timing) {
                at += SLOT;
            }
            (at <= now + LOOK_AHEAD).then_some(at)
        }
    }
}

/// When the next post about his own projects can go out: they have their own count a day and
/// their own gap, apart from the other originals. `None` when nothing fits in the next day and
/// a half.
///
/// # Errors
/// The database failed.
pub async fn next_project_slot(
    store: &Store,
    handle: &OwnHandle,
    settings: &Settings,
    now: DateTime<Utc>,
) -> Result<Option<DateTime<Utc>>, StoreError> {
    let busy = store
        .autopilot_project_times(now - TimeDelta::days(2))
        .await?;
    let timing = timing(store, handle, &settings.posts).await?;
    let posts = settings.posts.for_projects();
    Ok(first_slot(
        now,
        &busy,
        &posts,
        posts.project_per_day,
        &timing,
    ))
}

/// His best hours and days, from what his own posts earned.
///
/// # Errors
/// The database failed.
pub async fn timing(
    store: &Store,
    handle: &OwnHandle,
    settings: &super::PostSettings,
) -> Result<Timing, StoreError> {
    let samples = store.posting_samples(handle.clone()).await?;
    Ok(timing::learn(&samples, settings.utc_offset_minutes))
}

/// "Sat 19:30" in his own clock.
fn local_when(at: DateTime<Utc>, offset_minutes: i32) -> String {
    (at + TimeDelta::minutes(i64::from(offset_minutes)))
        .format("%a %H:%M")
        .to_string()
}

/// The pass/fail checks a draft needs before any model is asked. None of them is a mark out of
/// ten.
async fn cheap_checks(
    ctx: &Ctx<'_>,
    candidate: &PostCandidate,
    corpus: &Corpus,
    never: &crate::privacy::NeverMention,
    slot: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Result<(SourceKind, Vec<Check>), StoreError> {
    let settings = &ctx.settings.posts;
    let kind = kind_of(candidate.source_url.as_deref());
    let taken = match candidate.story_id {
        Some(story) => ctx.store.autopilot_story_taken(story, candidate.id).await?,
        None => false,
    };
    let house_rules = checks::check_fixed(&candidate.text)
        .err()
        .map(|rejection| rejection.to_string())
        .or_else(|| privacy::violation(&candidate.text, never));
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
        rested: now - candidate.created_at,
        held: candidate.held,
    };
    let mut found = post_checks(&input, settings);
    // A week-plan post or the thread waits for the day it was planned for.
    if let Some(story) = candidate.story_id
        && let Some(made) = ctx.store.made_for_story(story).await?
        && let Some(not_before) = made.not_before
    {
        let when = local_when(not_before, settings.utc_offset_minutes);
        found.push(Check::new(
            "planned_day",
            slot >= not_before,
            format!("planned for {when}"),
        ));
    }
    if kind == SourceKind::XPost {
        found.push(source_post_check(ctx.store, candidate.source_url.as_deref()).await?);
    }
    Ok((kind, found))
}

/// The minute the next post of a class may go out, under the press in force.
fn free_slot(
    now: DateTime<Utc>,
    busy: &[DateTime<Utc>],
    settings: &super::PostSettings,
    per_day: u32,
    timing: &Timing,
) -> Option<DateTime<Utc>> {
    match settings.press {
        Press::Schedule => plan_slot(now, busy, settings, per_day, timing),
        Press::Post => may_post_now(now, busy, settings, per_day, timing).then_some(now),
    }
}

/// The next free minute for an original that is not about his projects, and for one that is.
/// Posts about his own projects have their own count and gap, so a news or remix original never
/// takes their slots, and they never take the others'.
async fn class_slots(
    ctx: &Ctx<'_>,
    now: DateTime<Utc>,
    per_day: u32,
) -> Result<(Option<DateTime<Utc>>, Option<DateTime<Utc>>), StoreError> {
    let settings = &ctx.settings.posts;
    let mut busy = ctx
        .store
        .autopilot_busy_times(ctx.handle.clone(), now - TimeDelta::days(2))
        .await?;
    let project_busy = ctx
        .store
        .autopilot_project_times(now - TimeDelta::days(2))
        .await?;
    for time in &project_busy {
        if let Some(at) = busy.iter().position(|other| other == time) {
            busy.swap_remove(at);
        }
    }
    let timing = timing(ctx.store, ctx.handle, settings).await?;
    let slot = free_slot(now, &busy, settings, per_day, &timing);
    let project_slot = free_slot(
        now,
        &project_busy,
        &settings.for_projects(),
        settings.project_per_day,
        &timing,
    );
    Ok((slot, project_slot))
}

/// One pass: puts at most one post on X.
///
/// # Errors
/// The database failed.
pub async fn tick(ctx: &Ctx<'_>, now: DateTime<Utc>) -> Result<Tick, StoreError> {
    let settings = &ctx.settings.posts;
    if let Some(why) = blocked(ctx.store, ctx.settings, Channel::Posts).await? {
        return Ok(Tick::Off(why));
    }
    let mode = safety::mode_of(ctx.store, ctx.settings, Channel::Posts).await?;
    if mode == ChannelMode::Off {
        return Ok(Tick::Off("switched off".to_owned()));
    }
    if mode == ChannelMode::Draft
        && ctx.store.autopilot_waiting(Channel::Posts, now).await? >= MAX_WAITING
    {
        return Ok(Tick::Idle("five drafts are waiting for you"));
    }
    let gate = gate::current(ctx.store, settings).await?;
    let per_day = gate.per_day(settings);
    let (slot, project_slot) = class_slots(ctx, now, per_day).await?;
    if slot.is_none() && project_slot.is_none() {
        return Ok(Tick::Idle(match settings.press {
            Press::Schedule => "no free slot in the next day and a half",
            Press::Post => {
                "not a minute to post: outside his best hours, too soon after the last, or the day is full"
            }
        }));
    }
    let candidates = ctx.store.autopilot_post_candidates().await?;
    if candidates.is_empty() {
        return Ok(Tick::Idle("no draft is waiting"));
    }
    let known = ctx.store.recent_post_texts(COPY_WINDOW).await?;
    let corpus = Corpus::new(known.iter().map(|(id, text)| (id.as_str(), text.as_str())));
    let never = ctx.store.never_mention().await?;

    // The cheap checks come first, for every draft; the best ones get the model checks.
    let mut ready = Vec::new();
    for candidate in candidates {
        let project = kind_of(candidate.source_url.as_deref()) == SourceKind::Episode;
        let Some(slot) = (if project { project_slot } else { slot }) else {
            continue;
        };
        let (kind, found) = cheap_checks(ctx, &candidate, &corpus, &never, slot, now).await?;
        if first_failed(&found).is_none() {
            ready.push((candidate, kind, found, slot));
        }
    }
    // The bucket of the week's content mix furthest under its share goes first, then the newest
    // story, then the writer's own order; the editor's marks decide nothing here.
    let mix = ctx
        .store
        .autopilot_mix_counts(now - TimeDelta::days(7))
        .await?;
    let wanted = |draft: &PostCandidate| {
        draft
            .mix_bucket
            .as_deref()
            .map_or(0.0, |bucket| mix::wanted(&mix, bucket))
    };
    ready.sort_by(|left, right| {
        wanted(&right.0)
            .total_cmp(&wanted(&left.0))
            .then(right.0.story_started.cmp(&left.0.story_started))
            .then(left.0.id.0.cmp(&right.0.id.0))
    });
    if ready.is_empty() {
        return Ok(Tick::Idle("no draft clears the checks"));
    }
    if gate.mode == Mode::Full {
        // The reviewer chooses among the drafts that passed, or says none is good enough.
        let passing: Vec<PostCandidate> = ready.iter().map(|(draft, ..)| draft.clone()).collect();
        match review_step(ctx, &passing).await? {
            Some((chosen, why)) => {
                ready.retain(|(draft, ..)| draft.id == chosen);
                for (_, _, found, _) in &mut ready {
                    found.push(Check::new("reviewer", true, why.clone()));
                }
            }
            None => return Ok(Tick::Idle("the reviewer passed none of the waiting drafts")),
        }
    }
    for (candidate, kind, found, slot) in ready.into_iter().take(EXPENSIVE_PER_PASS) {
        let trace_id = format!("draft:{}", candidate.id);
        let done = trace::scope(
            ctx.store,
            trace_id,
            consider(ctx, &candidate, (kind, mode), slot, found),
        )
        .await?;
        if let Some(tick) = done {
            return Ok(tick);
        }
    }
    Ok(Tick::Idle("the model checks stopped every draft"))
}

/// The reviewer's choice among the drafts that passed, as a Review step on the drafts'
/// timelines. Its model calls are recorded under the newest draft it has not judged yet; each
/// draft judged in this pass gets the step with its own standing, and so does the one chosen.
/// `None` when it chose none or could not run.
async fn review_step(
    ctx: &Ctx<'_>,
    passing: &[PostCandidate],
) -> Result<Option<(DraftId, String)>, StoreError> {
    let started = Utc::now();
    // Only a draft without a standing costs model calls; the step for them opens under the first.
    let lead = passing.iter().find(|draft| draft.reviewer.is_none());
    let (lead_step, picked) = match lead {
        Some(lead) => {
            trace::scope(ctx.store, format!("draft:{}", lead.id), async {
                let step = trace::begin(Kind::Review).await;
                (
                    Some(step),
                    reviewer::pick(ctx.model, ctx.store, passing).await,
                )
            })
            .await
        }
        None => (None, reviewer::pick(ctx.model, ctx.store, passing).await),
    };
    let mut lead_step = lead_step;
    let chosen = match picked {
        Ok(chosen) => chosen,
        Err(error) => {
            tracing::warn!(%error, "autopilot's reviewer could not run");
            if let Some(step) = lead_step {
                step.end(
                    State::Failed,
                    format!("The reviewer could not run: {error}"),
                    None,
                    vec![],
                )
                .await;
            }
            return Ok(None);
        }
    };
    for draft in passing {
        let is_lead = lead.is_some_and(|lead| lead.id == draft.id);
        let was_chosen = chosen.as_ref().is_some_and(|(id, _)| *id == draft.id);
        // The standing it was given now, or the one it kept from an earlier pass.
        let standing = ctx.store.autopilot_candidate(draft.id).await?.reviewer;
        let fresh = standing
            .as_ref()
            .is_some_and(|standing| standing.judged_at >= started);
        if !(is_lead || was_chosen || fresh) {
            continue;
        }
        let (state, summary) = match (&chosen, &standing) {
            (Some((_, why)), _) if was_chosen => (State::Ok, format!("Chosen to go out. {why}")),
            (_, Some(standing)) => (
                State::Failed,
                format!("Not chosen. {}", reviewer::why(standing)),
            ),
            (_, None) => (
                State::Skipped,
                "Not compared: too few drafts you decided on to compare it with".to_owned(),
            ),
        };
        let lines = standing
            .iter()
            .flat_map(|standing| standing.lines.iter())
            .map(|line| Line::new(None, "standing", line.clone()))
            .collect();
        let step = if is_lead { lead_step.take() } else { None };
        trace::scope(ctx.store, format!("draft:{}", draft.id), async {
            let step = match step {
                Some(step) => step,
                None => trace::begin(Kind::Review).await,
            };
            step.end(state, summary, None, lines).await;
        })
        .await;
    }
    Ok(chosen)
}

/// The checks as one step: "9 of 9 passed", or the first that failed.
pub(super) async fn checks_step(found: &[Check]) {
    let step = trace::begin(Kind::Checks).await;
    let lines = found
        .iter()
        .map(|check| Line::new(Some(check.passed), check.name.clone(), check.detail.clone()))
        .collect();
    match first_failed(found) {
        Some(failed) => {
            step.end(
                State::Failed,
                format!("Failed: {}", failed.detail),
                Some(&failed.name),
                lines,
            )
            .await;
        }
        None => {
            step.end(
                State::Ok,
                format!("{0} of {0} passed", found.len()),
                None,
                lines,
            )
            .await;
        }
    }
}

/// The model checks for one draft that passed the cheap ones, then the press. `None` when the
/// draft was stopped and the next may be looked at.
async fn consider(
    ctx: &Ctx<'_>,
    candidate: &PostCandidate,
    (kind, how): (SourceKind, ChannelMode),
    slot: DateTime<Utc>,
    mut found: Vec<Check>,
) -> Result<Option<Tick>, StoreError> {
    checks_step(&found).await;
    match model_checks(ctx, candidate).await {
        Ok(more) => found.extend(more),
        Err(error) => {
            tracing::warn!(
                draft = candidate.id.to_string(),
                error,
                "autopilot could not run the model checks"
            );
            return Ok(Some(Tick::Idle("the model checks could not run")));
        }
    }
    if let Some(failed) = first_failed(&found) {
        let detail = format!("{}: {}", failed.name, failed.detail);
        let plain = failed.detail.clone();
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
        trace::event(Kind::Action, State::Skipped, format!("Skipped: {plain}")).await;
        return Ok(None);
    }
    if let Some(why) = why_not_auto(ctx.settings, how, kind, candidate.total) {
        return draft_it(ctx, candidate, found, &why).await.map(Some);
    }
    go_out(ctx, candidate, kind, slot, found).await.map(Some)
}

/// Why a post cannot go out on its own, or `None` when it can: only a post about his own projects
/// that clears the bar, on a channel set to Auto. Anything else waits for his approval.
fn why_not_auto(
    settings: &Settings,
    mode: ChannelMode,
    kind: SourceKind,
    total: Option<f64>,
) -> Option<String> {
    if mode != ChannelMode::Auto {
        return Some("the channel is on Draft".to_owned());
    }
    if kind != SourceKind::Episode {
        return Some("only posts about your own projects go out on their own".to_owned());
    }
    let bar = settings.posts.auto_min_score;
    match total {
        Some(total) if total >= bar => None,
        Some(total) => Some(format!("its mark {total:.1} is under the {bar:.1} bar")),
        None => Some("it has no mark out of ten".to_owned()),
    }
}

/// Leaves the draft for him: logged as `skipped` with an `approval` check, so Today shows it with
/// Send, which has Comma schedule it at least an hour ahead. The draft itself is unchanged.
async fn draft_it(
    ctx: &Ctx<'_>,
    candidate: &PostCandidate,
    mut found: Vec<Check>,
    why: &str,
) -> Result<Tick, StoreError> {
    if ctx
        .store
        .autopilot_waiting(Channel::Posts, Utc::now())
        .await?
        >= MAX_WAITING
    {
        return Ok(Tick::Idle("five drafts are waiting for you"));
    }
    found.push(Check::new(
        "approval",
        true,
        format!("waits for your approval: {why}"),
    ));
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
            detail: Some(format!("waiting for your approval ({why})")),
        })
        .await?;
    trace::event(
        Kind::Action,
        State::Skipped,
        format!("Drafted for your approval: {why}"),
    )
    .await;
    Ok(Tick::Drafted {
        draft: candidate.id.0,
    })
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

/// "The source: techcrunch.com", for the read step.
fn source_words(url: Option<&str>) -> String {
    match url {
        Some(url) if material::is_x_post(url) => "The post on X it reacts to".to_owned(),
        Some(url) if url.starts_with(crate::store::EPISODE_URL_PREFIX) => {
            "The episode's facts".to_owned()
        }
        Some(url) => url::Url::parse(url)
            .ok()
            .and_then(|parsed| parsed.host_str().map(str::to_owned))
            .map_or_else(
                || "The source".to_owned(),
                |host| format!("The source: {}", host.trim_start_matches("www.")),
            ),
        None => "The source".to_owned(),
    }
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
    let read = trace::begin(Kind::Read).await;
    let source = material::gather(ctx.http, &items).await;
    let words = source_words(candidate.source_url.as_deref());
    if source.has_article {
        read.end(State::Ok, words, None, vec![]).await;
    } else {
        read.end(
            State::Failed,
            format!("Could not read it again: {}", words.to_lowercase()),
            Some("source_readable"),
            vec![],
        )
        .await;
    }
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
    let step = trace::begin(Kind::Checks).await;
    match verify::unsupported_claim(&writer, &source.text, &candidate.text).await {
        Ok(None) => {
            step.end(
                State::Ok,
                "Every claim is backed by the source",
                None,
                vec![],
            )
            .await;
            checks.push(Check::new(
                "claims_verified",
                true,
                "every claim is backed by the source",
            ));
        }
        Ok(Some(claim)) => {
            let detail = format!("\"{claim}\" is not in the source");
            step.end(
                State::Failed,
                format!("Failed: {detail}"),
                Some("claims_verified"),
                vec![],
            )
            .await;
            checks.push(Check::new("claims_verified", false, detail));
        }
        Err(error) => {
            step.end(State::Failed, "The claim check could not run", None, vec![])
                .await;
            return Err(error.to_string());
        }
    }
    let reader_model =
        Labelled::new(ctx.model, Lane::Background, "Autopilot: second reader").task(Purpose::Check);
    let step = trace::begin(Kind::Reader).await;
    match reader::read_post(&reader_model, &source.text, &candidate.text).await {
        Ok(more) => {
            reader_step_end(
                step,
                &more,
                "Agrees: backed by the source, no reason to mute, nothing embarrassing",
            )
            .await;
            checks.extend(more);
        }
        Err(error) => {
            step.end(State::Failed, "Could not answer", None, vec![])
                .await;
            return Err(error.to_string());
        }
    }
    Ok(checks)
}

/// Ends a second reader's step with its answers.
async fn reader_step_end(step: trace::Step, answers: &[Check], agrees: &str) {
    let lines = answers
        .iter()
        .map(|check| Line::new(Some(check.passed), check.name.clone(), check.detail.clone()))
        .collect();
    match first_failed(answers) {
        Some(failed) => {
            step.end(
                State::Failed,
                format!("Disagrees: {}", failed.detail),
                Some(&failed.name),
                lines,
            )
            .await;
        }
        None => step.end(State::Ok, agrees, None, lines).await,
    }
}

/// How the draft goes out, and the request that has Comma do it.
fn request_for(
    candidate: &PostCandidate,
    kind: SourceKind,
    press: Press,
    slot: DateTime<Utc>,
) -> (PublishMode, Value) {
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
    let mut request = match press {
        Press::Schedule => schedule_request(&candidate.text, quote_url, gif, slot),
        Press::Post => post_request(&candidate.text, quote_url, gif),
    };
    if candidate.media_kind.as_deref() == Some("file")
        && let Some(path) = candidate.media_query.as_deref()
    {
        match super::media_upload(path) {
            Ok(media) => request["media"] = media,
            Err(why) => tracing::warn!(path, why, "the draft's file is left off"),
        }
    }
    (mode, request)
}

/// What Comma said, as the outcome of one press.
enum Pressed {
    Scheduled,
    Posted,
    /// It did not work, in Comma's words; `wall` when X showed its login page.
    Failed {
        why: String,
        wall: bool,
    },
    /// A dry run: nothing was pressed.
    Dry,
}

async fn press_with(hands: &dyn Hands, press: Press, request: Value) -> Pressed {
    match (press, hands.compose(request).await) {
        (
            Press::Schedule,
            Ok(Composed {
                ok: true,
                scheduled: true,
                ..
            }),
        ) => Pressed::Scheduled,
        (
            Press::Post,
            Ok(Composed {
                ok: true,
                sent: true,
                ..
            }),
        ) => Pressed::Posted,
        (_, Ok(composed)) => Pressed::Failed {
            why: composed.note,
            wall: false,
        },
        (_, Err(HandsError::DryRun)) => Pressed::Dry,
        (_, Err(HandsError::Wall)) => Pressed::Failed {
            why: "X is showing its login page".to_owned(),
            wall: true,
        },
        // Comma may have pressed before the answer was lost, so look before resuming.
        (Press::Schedule, Err(HandsError::Other(error))) => Pressed::Failed {
            why: format!(
                "{error} (check X's scheduled list for a post of this text before resuming)"
            ),
            wall: false,
        },
        (Press::Post, Err(HandsError::Other(error))) => Pressed::Failed {
            why: format!("{error} (check your profile for a post of this text before resuming)"),
            wall: false,
        },
    }
}

fn press_name(press: Press) -> &'static str {
    match press {
        Press::Schedule => "Schedule",
        Press::Post => "Post",
    }
}

async fn go_out(
    ctx: &Ctx<'_>,
    candidate: &PostCandidate,
    kind: SourceKind,
    slot: DateTime<Utc>,
    found: Vec<Check>,
) -> Result<Tick, StoreError> {
    let press = ctx.settings.posts.press;
    let (mode, request) = request_for(candidate, kind, press, slot);
    let log = ctx
        .store
        .autopilot_begin_post(candidate, mode, slot, found)
        .await?;
    match press_with(ctx.hands, press, request).await {
        Pressed::Scheduled => {
            ctx.store
                .autopilot_scheduled(log, candidate.id, mode, slot)
                .await?;
            let when = local_when(slot, ctx.settings.posts.utc_offset_minutes);
            trace::event(
                Kind::Action,
                State::Ok,
                format!("Scheduled on X for {when}"),
            )
            .await;
            tracing::info!(draft = candidate.id.to_string(), %slot, "autopilot scheduled a post on X");
            Ok(Tick::Scheduled {
                draft: candidate.id.0,
                at: slot,
            })
        }
        Pressed::Posted => {
            ctx.store
                .autopilot_posted_now(log, candidate.id, mode)
                .await?;
            trace::event(Kind::Action, State::Ok, "Posted it on X").await;
            tracing::info!(draft = candidate.id.to_string(), "autopilot posted on X");
            Ok(Tick::Posted {
                draft: candidate.id.0,
            })
        }
        Pressed::Dry => {
            dry_run(
                ctx.store,
                log,
                press,
                slot,
                ctx.settings.posts.utc_offset_minutes,
            )
            .await?;
            Ok(Tick::DryRun {
                draft: candidate.id.0,
            })
        }
        Pressed::Failed { why, .. } => fail(ctx, log, press, why).await,
    }
}

/// A dry run reached the press: the row says what would have happened, and nothing else changes.
async fn dry_run(
    store: &Store,
    log: i64,
    press: Press,
    slot: DateTime<Utc>,
    offset_minutes: i32,
) -> Result<(), StoreError> {
    let would = match press {
        Press::Schedule => {
            let clock = (slot + TimeDelta::minutes(i64::from(offset_minutes)))
                .format("%H:%M")
                .to_string();
            format!("would have scheduled for {clock}")
        }
        Press::Post => "would have posted it now".to_owned(),
    };
    store
        .autopilot_dry(log, Check::new("dry_run", true, would.clone()))
        .await?;
    trace::event(Kind::Action, State::Skipped, format!("Dry run: {would}")).await;
    Ok(())
}

async fn fail(ctx: &Ctx<'_>, log: i64, press: Press, why: String) -> Result<Tick, StoreError> {
    ctx.store.autopilot_failed(log, why.clone()).await?;
    trace::event(
        Kind::Action,
        State::Failed,
        super::press_failure(press_name(press), &why),
    )
    .await;
    let reason = match press {
        Press::Schedule => format!("scheduling failed: {why}"),
        Press::Post => format!("posting failed: {why}"),
    };
    trace::event(
        Kind::Pause,
        State::Failed,
        format!("Posts paused itself: {reason}. Resume at the top."),
    )
    .await;
    ctx.store.pause_autopilot(Channel::Posts, reason).await?;
    Ok(Tick::Failed(why))
}

/// Why Schedule now or Post now did not happen.
#[derive(Debug, thiserror::Error)]
pub enum ActError {
    #[error(transparent)]
    Store(#[from] StoreError),
    /// A check stopped it before anything was pressed.
    #[error("{0}")]
    Refused(String),
    /// Comma could not press.
    #[error("{0}")]
    Press(String),
}

/// Schedule now or Post now, pressed by him: approves the draft with `text` (its own when `None`)
/// and has Comma schedule it at the next free slot, with no daily cap, or post it at once. Only
/// the house rules are checked; the rest is his call. A failed press pauses the channel only for
/// a login wall.
///
/// # Errors
/// The house rules refused the text, Comma could not press, or the database failed.
pub async fn press_for_you(
    ctx: &Ctx<'_>,
    draft: DraftId,
    text: Option<String>,
    press: Press,
    now: DateTime<Utc>,
) -> Result<LogRow, ActError> {
    let mut candidate = ctx.store.autopilot_candidate(draft).await?;
    let text = text.unwrap_or_else(|| candidate.text.clone());
    let never = ctx.store.never_mention().await?;
    let house_rules = checks::check_fixed(&text)
        .err()
        .map(|rejection| rejection.to_string())
        .or_else(|| privacy::violation(&text, &never));
    if let Some(why) = house_rules {
        return Err(ActError::Refused(format!("Not sent to X: {why}")));
    }
    let found = vec![Check::new(
        "house_rules",
        true,
        "no bait, link, hashtag or never-mention term",
    )];
    let settings = &ctx.settings.posts;
    let slot = match press {
        Press::Post => now,
        Press::Schedule => {
            let busy = ctx
                .store
                .autopilot_busy_times(ctx.handle.clone(), now - TimeDelta::days(2))
                .await?;
            plan_slot(now, &busy, settings, u32::MAX, &Timing::any()).ok_or_else(|| {
                ActError::Refused("no free slot on X in the next day and a half".to_owned())
            })?
        }
    };
    ctx.store.approve_draft(draft, text.clone()).await?;
    candidate.text = text;
    let kind = kind_of(candidate.source_url.as_deref());
    let (mode, request) = request_for(&candidate, kind, press, slot);
    let trace_id = format!("draft:{draft}");
    let work = async {
        let log = ctx
            .store
            .autopilot_begin_own_post(&candidate, mode, slot, found)
            .await?;
        match press_with(ctx.hands, press, request).await {
            Pressed::Scheduled => {
                ctx.store
                    .autopilot_scheduled(log, draft, mode, slot)
                    .await?;
                let when = local_when(slot, settings.utc_offset_minutes);
                trace::event(
                    Kind::Action,
                    State::Ok,
                    format!("You scheduled it on X for {when}"),
                )
                .await;
            }
            Pressed::Posted => {
                ctx.store.autopilot_posted_now(log, draft, mode).await?;
                trace::event(Kind::Action, State::Ok, "You posted it on X").await;
            }
            Pressed::Dry => {
                dry_run(ctx.store, log, press, slot, settings.utc_offset_minutes).await?;
                return Err(ActError::Refused(
                    "Dry run: nothing was pressed on X".to_owned(),
                ));
            }
            Pressed::Failed { why, wall } => {
                ctx.store.autopilot_failed(log, why.clone()).await?;
                trace::event(
                    Kind::Action,
                    State::Failed,
                    super::press_failure(press_name(press), &why),
                )
                .await;
                if wall {
                    ctx.store
                        .pause_autopilot(Channel::Posts, why.clone())
                        .await?;
                    trace::event(
                        Kind::Pause,
                        State::Failed,
                        format!("Posts paused itself: {why}. Resume at the top."),
                    )
                    .await;
                }
                return Err(ActError::Press(why));
            }
        }
        Ok(log)
    };
    let log = trace::scope(ctx.store, trace_id, work).await?;
    ctx.store
        .autopilot_row(log)
        .await?
        .ok_or_else(|| ActError::Refused("the log row is gone".to_owned()))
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
    use crate::autopilot::DryHands;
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
                // It has rested in Suggestions long enough by the morning the tests run at.
                conn.execute(
                    "INSERT INTO drafts (text, status, created_at, story_id, score, scores)
                     VALUES (?1, 'proposed', ?2, 1, 8.6, ?3)",
                    rusqlite::params![text, ist_morning() - TimeDelta::hours(1), SCORES],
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
            // These tests are about what Auto does; Draft has its own below.
            store
                .set_autopilot_mode(Channel::Posts, ChannelMode::Auto)
                .await
                .unwrap();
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
                conn.execute("UPDATE drafts SET score = 8.6, scores = NULL", [])?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(matches!(setup.tick().await, Tick::Scheduled { .. }));
        // The work is recorded under the draft: checks, the source read, claims, the reader, the press.
        let steps = setup.store.steps_of(vec!["draft:1".into()]).await.unwrap();
        let kinds: Vec<&str> = steps.iter().map(|step| step.kind.as_str()).collect();
        assert_eq!(kinds, ["checks", "read", "checks", "reader", "action"]);
        assert!(steps[4].summary.starts_with("Scheduled on X for"));
    }

    #[tokio::test]
    async fn a_young_or_held_draft_waits_in_suggestions() {
        let setup = Setup::new(TEXT).await;
        setup
            .store
            .call(|conn| {
                conn.execute(
                    "UPDATE drafts SET created_at = ?1",
                    [ist_morning() - TimeDelta::minutes(10)],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(matches!(
            setup.tick().await,
            Tick::Idle("no draft clears the checks")
        ));
        setup
            .store
            .call(|conn| {
                conn.execute(
                    "UPDATE drafts SET created_at = ?1",
                    [ist_morning() - TimeDelta::hours(2)],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        setup.store.hold_draft(DraftId(1), true).await.unwrap();
        assert!(matches!(
            setup.tick().await,
            Tick::Idle("no draft clears the checks")
        ));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        assert!(setup.model.seen.lock().unwrap().is_empty());
        setup.store.hold_draft(DraftId(1), false).await.unwrap();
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
                    beat: 3,
                    of: 4,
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
    async fn the_post_press_posts_at_once_and_is_looked_for_after() {
        let mut setup = Setup::new(TEXT).await;
        setup.settings.posts.press = Press::Post;
        *setup.fake.answer.lock().unwrap() = Ok(Composed {
            ok: true,
            note: "Posted".into(),
            scheduled: false,
            sent: true,
        });
        assert!(matches!(setup.tick().await, Tick::Posted { draft: 1 }));
        {
            let requests = setup.fake.requests.lock().unwrap();
            assert_eq!(requests[0]["press"], "post");
            assert_eq!(requests[0]["autopilot"], "posts");
            assert!(requests[0].get("schedule_at").is_none());
        }
        let log = setup.store.autopilot_log(1).await.unwrap();
        assert_eq!(log[0].status, "sent");
        // One automatic post a day under the interim gate.
        assert!(matches!(setup.tick().await, Tick::Idle(_)));
    }

    #[tokio::test]
    async fn schedule_now_is_his_and_skips_the_rest_and_the_gate() {
        let setup = Setup::new(TEXT).await;
        setup
            .store
            .call(|conn| {
                conn.execute(
                    "UPDATE drafts SET created_at = ?1, score = 2.0",
                    [Utc::now()],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let ctx = Ctx {
            model: &setup.model,
            store: &setup.store,
            hands: &setup.fake,
            http: &setup.http,
            handle: &setup.handle,
            settings: &setup.settings,
        };
        let row = press_for_you(
            &ctx,
            DraftId(1),
            Some(format!("{TEXT} Edited.")),
            Press::Schedule,
            ist_morning(),
        )
        .await
        .unwrap();
        assert_eq!(row.actor, "you");
        assert_eq!(row.status, "scheduled");
        assert!(row.text.ends_with("Edited."));
        assert!(
            setup.model.seen.lock().unwrap().is_empty(),
            "no model is asked"
        );
        // The edit is his decision, kept for the learner.
        let draft = setup.store.draft(DraftId(1)).await.unwrap();
        assert!(draft.text.ends_with("Edited."));
        // Bait is still refused before anything is pressed.
        let refused = press_for_you(
            &ctx,
            DraftId(1),
            Some("Thoughts?".into()),
            Press::Post,
            ist_morning(),
        )
        .await;
        assert!(matches!(refused, Err(ActError::Refused(_))));
        assert_eq!(setup.fake.requests.lock().unwrap().len(), 1);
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
        // The reviewer's choice is a step on the draft's timeline, before its checks.
        let steps = setup.store.steps_of(vec!["draft:1".into()]).await.unwrap();
        assert_eq!(steps[0].kind, "review");
        assert!(steps[0].summary.starts_with("Chosen to go out."));
    }

    #[tokio::test]
    async fn bait_is_stopped_by_the_house_rules() {
        let setup = Setup::new(
            "Episode 1: Asterick now schedules its own posts through the X scheduler. Thoughts?",
        )
        .await;
        assert!(matches!(
            setup.tick().await,
            Tick::Idle("no draft clears the checks")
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

    #[tokio::test]
    async fn draft_mode_leaves_the_post_for_his_approval_once() {
        let setup = Setup::new(TEXT).await;
        setup
            .store
            .set_autopilot_mode(Channel::Posts, ChannelMode::Draft)
            .await
            .unwrap();
        assert!(matches!(setup.tick().await, Tick::Drafted { draft: 1 }));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        let log = setup.store.autopilot_log(5).await.unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].status, "skipped");
        assert_eq!(log[0].draft_id, Some(1));
        assert!(log[0].checks.iter().any(|check| check.name == "approval"));
        // The draft is untouched, and the next pass does not write a second row for it.
        assert_eq!(
            setup
                .store
                .autopilot_candidate(DraftId(1))
                .await
                .unwrap()
                .text,
            TEXT
        );
        assert!(matches!(setup.tick().await, Tick::Idle(_)));
        assert_eq!(setup.store.autopilot_log(5).await.unwrap().len(), 1);
        assert_eq!(
            setup
                .store
                .autopilot_waiting(Channel::Posts, ist_morning())
                .await
                .unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn draft_mode_stops_writing_while_five_wait() {
        let setup = Setup::new(TEXT).await;
        setup
            .store
            .set_autopilot_mode(Channel::Posts, ChannelMode::Draft)
            .await
            .unwrap();
        for number in 0..5 {
            let id = setup
                .store
                .call(move |conn| {
                    conn.execute(
                        "INSERT INTO drafts (text, status, created_at, story_id)
                         VALUES (?1, 'proposed', ?2, 1)",
                        rusqlite::params![format!("waiting {number}"), Utc::now()],
                    )?;
                    Ok(conn.last_insert_rowid())
                })
                .await
                .unwrap();
            setup
                .store
                .autopilot_skipped(NewEntryOwned {
                    channel: Channel::Posts,
                    draft_id: Some(DraftId(id)),
                    story_id: Some(1),
                    parent_id: None,
                    parent_handle: None,
                    text: format!("waiting {number}"),
                    mode: PublishMode::Post,
                    score: None,
                    checks: vec![Check::new("approval", true, "waits")],
                    detail: None,
                })
                .await
                .unwrap();
        }
        assert_eq!(
            setup.tick().await,
            Tick::Idle("five drafts are waiting for you")
        );
        assert!(setup.model.seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn auto_sends_only_a_project_post_that_clears_the_bar() {
        let setup = Setup::new(TEXT).await;
        setup
            .store
            .call(|conn| {
                conn.execute("UPDATE drafts SET score = 8.4", [])?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(matches!(setup.tick().await, Tick::Drafted { .. }));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        let detail = setup.store.autopilot_log(1).await.unwrap().remove(0).detail;
        assert!(detail.unwrap().contains("under the 8.5 bar"));
        let settings = Settings::default();
        assert!(
            why_not_auto(&settings, ChannelMode::Auto, SourceKind::News, Some(9.5))
                .unwrap()
                .contains("your own projects")
        );
        assert!(
            why_not_auto(&settings, ChannelMode::Auto, SourceKind::Episode, Some(8.5)).is_none()
        );
        assert!(
            why_not_auto(
                &settings,
                ChannelMode::Draft,
                SourceKind::Episode,
                Some(9.9)
            )
            .is_some()
        );
    }

    #[tokio::test]
    async fn a_dry_run_writes_what_it_would_have_scheduled_and_changes_nothing() {
        let setup = Setup::new(TEXT).await;
        let ctx = Ctx {
            model: &setup.model,
            store: &setup.store,
            hands: &DryHands,
            http: &setup.http,
            handle: &setup.handle,
            settings: &setup.settings,
        };
        assert!(matches!(
            tick(&ctx, ist_morning()).await.unwrap(),
            Tick::DryRun { draft: 1 }
        ));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        let log = setup.store.autopilot_log(5).await.unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].status, "skipped");
        let dry = log[0]
            .checks
            .iter()
            .find(|check| check.name == "dry_run")
            .unwrap();
        // 10:00 IST plus the hour's lead.
        assert_eq!(dry.detail, "would have scheduled for 11:00");
        // The draft is still a suggestion, the channel runs, and nothing is asked again.
        let draft = setup.store.autopilot_candidate(DraftId(1)).await.unwrap();
        assert_eq!(draft.text, TEXT);
        let state = setup.store.autopilot_state(Channel::Posts).await.unwrap();
        assert!(state.paused.is_none());
        assert!(matches!(
            tick(&ctx, ist_morning()).await.unwrap(),
            Tick::Idle(_)
        ));
        assert_eq!(setup.store.autopilot_log(5).await.unwrap().len(), 1);
        // His own Schedule now is dry too, and leaves the draft as it was.
        let refused = press_for_you(&ctx, DraftId(1), None, Press::Schedule, ist_morning()).await;
        assert!(matches!(refused, Err(ActError::Refused(why)) if why.starts_with("Dry run")));
        let draft = setup.store.autopilot_candidate(DraftId(1)).await.unwrap();
        let status = setup
            .store
            .call(|conn| {
                Ok(
                    conn.query_row("SELECT status FROM drafts WHERE id = 1", [], |row| {
                        row.get::<_, String>(0)
                    })?,
                )
            })
            .await
            .unwrap();
        assert_eq!(status, "proposed", "{draft:?}");
    }
}
