//! The replies channel: answers a fresh post from a watched account on its own, only where every
//! check says it makes sense, at a pace that protects the account from mutes. Replies cannot be
//! scheduled on X, so Comma presses Reply, and only for a call that carries the replies token (see
//! `grantFor` in Comma). He can press Send now on an option himself; that goes the same way.

use std::sync::{Mutex, PoisonError};

use chrono::{DateTime, TimeDelta, Utc};
use futures_util::{StreamExt, stream};

use super::posts::{blocked, checks_step};
use serde_json::{Value, json};

use super::safety::{self, ChannelMode, MAX_WAITING};
use super::{
    Channel, Check, Composed, Hands, HandsError, ReplyInput, ReplySettings, Settings,
    author_pacing, first_failed, reply_checks, reply_pacing, reply_request, target_score,
};
use crate::bridge::{BridgeClient, BridgeError};
use crate::engine::checks;
use crate::engine::his_voice;
use crate::engine::reply::{self, ReplyError, Suggestions};
use crate::engine::verify::{self, Verdict};
use crate::engine::write::WriteError;
use crate::model::{Avoiding, Labelled, Lane, ModelClient, Pinned, Purpose};
use crate::privacy;
use crate::providers::{HopSpec, NO_JUDGE, strength};
use crate::skills::SkillLibrary;
use crate::store::{FreshPost, LogRow, NewEntryOwned, OwnHandle, Store, StoreError};
use crate::trace::{self, Kind, State};
use crate::xlab::publish::PublishMode;

/// What the replies autopilot needs to run one pass.
pub struct Ctx<'a> {
    pub model: &'a dyn ModelClient,
    pub store: &'a Store,
    pub hands: &'a dyn Hands,
    pub bridge: &'a BridgeClient,
    pub http: &'a reqwest::Client,
    pub skills: &'a SkillLibrary,
    pub handle: &'a OwnHandle,
    pub settings: &'a Settings,
    /// Replies that cleared every check and wait for the pace to allow them.
    pub ready: &'a Ready,
    /// The reading window (`[reply_first]`): Draft mode writes only inside it. `None` is any hour.
    pub reading: Option<crate::engine::authors::Schedule>,
}

/// Replies that cleared every check while another went out, kept for the next passes. A pass
/// judges several posts at once when the reply route starts in the cloud, but sends one; the rest
/// go when the pace allows, if their post is still fresh and nobody has answered it. Kept in
/// memory only: after a restart those posts are judged again.
#[derive(Default)]
pub struct Ready(Mutex<Vec<Passed>>);

/// A reply that cleared every check, with the checks and what it is measured by once sent.
#[derive(Clone)]
struct Passed {
    post: FreshPost,
    text: String,
    found: Vec<Check>,
    made: Made,
    /// What the pass meant to do with it; `send` decides again right before the press.
    route: Route,
}

/// How a reply was made: its kind, the rounds it took and the writer and judge steps of each.
#[derive(Clone, Default)]
struct Made {
    kind: String,
    rounds: u32,
    writer_steps: Vec<i64>,
    judge_steps: Vec<i64>,
}

impl Ready {
    fn take(&self) -> Vec<Passed> {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }

    fn keep(&self, passed: Vec<Passed>) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .extend(passed);
    }

    fn ids(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .map(|passed| passed.post.id.clone())
            .collect()
    }
}

/// What a pass did.
#[derive(Debug, PartialEq, Eq)]
pub enum Tick {
    /// The channel is not running, and why.
    Off(String),
    /// Nothing to do this time, and why.
    Idle(&'static str),
    /// A fresh post failed a check, so nothing was sent for it.
    Skipped {
        post_id: String,
        why: String,
    },
    Sent {
        post_id: String,
    },
    /// The reply cleared every check and waits for his Send.
    Drafted {
        post_id: String,
    },
    /// A dry run: the reply would have gone out, and nothing was pressed.
    DryRun {
        post_id: String,
    },
    /// The press failed and the channel paused itself.
    Failed(String),
}

/// How a reply that cleared every check leaves: pressed by the autopilot, or left for his Send.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Route {
    Auto,
    Draft,
}

/// What a pass may do: the mode, how many more drafts may wait, and the replies sent in the last
/// day or so (when and to whom), which the limits count.
#[derive(Clone, Copy)]
struct Pass<'a> {
    mode: ChannelMode,
    room: usize,
    sent: &'a [(DateTime<Utc>, String)],
}

impl Pass<'_> {
    /// Why a reply under this post cannot go out on its own, or `None` when it can. `flagged` is
    /// whether the post's account or search has the auto-reply flag.
    fn why_not_auto(
        &self,
        settings: &ReplySettings,
        (handle, flagged): (&str, bool),
        now: DateTime<Utc>,
    ) -> Option<String> {
        if self.mode != ChannelMode::Auto {
            return Some("the channel is on Draft".to_owned());
        }
        if !flagged && !settings.auto_reply_any {
            return Some("its account or search is not on the auto-reply list".to_owned());
        }
        author_pacing(now, self.sent, handle, settings).map(str::to_owned)
    }

    /// The route for a post: Auto only where the mode, the flag and the author's limit all allow.
    fn route(&self, settings: &ReplySettings, target: (&str, bool), now: DateTime<Utc>) -> Route {
        if self.why_not_auto(settings, target, now).is_none() {
            Route::Auto
        } else {
            Route::Draft
        }
    }
}

/// The settings a reply is checked against: the post may be as old as a draft allows when the
/// reply is only a draft.
fn settings_for(settings: &ReplySettings, route: Route) -> ReplySettings {
    let mut settings = settings.clone();
    if route == Route::Draft {
        settings.max_age_minutes = settings.max_age_minutes.max(settings.draft_max_age_minutes);
    }
    settings
}

/// Whether the autopilot may look at a fresh post now: not being worked on by the user, not
/// looked at before, young enough for what it may become. A reply goes out on its own only under
/// a post whose account or search has the auto-reply flag, within 30 minutes of the post;
/// any other post can only become a draft, within two hours, while fewer than five wait.
async fn eligible(
    ctx: &Ctx<'_>,
    post: &FreshPost,
    now: DateTime<Utc>,
    pass: Pass<'_>,
) -> Result<bool, StoreError> {
    let settings = &ctx.settings.replies;
    let route = pass.route(settings, (&post.handle, post.auto_ok), now);
    if route == Route::Draft && pass.room == 0 {
        return Ok(false);
    }
    let max_age = TimeDelta::minutes(settings_for(settings, route).max_age_minutes);
    let age = now - post.posted_at;
    if post.suggest.is_some()
        || post.quote.is_some()
        || post.reply.is_some()
        || age > max_age
        || age < TimeDelta::zero()
        || !reaches_enough(post, &ctx.settings.replies)
    {
        return Ok(false);
    }
    if ctx.store.author_skipped(post.handle.clone()).await?
        || settings
            .skip_authors
            .iter()
            .any(|skip| skip.eq_ignore_ascii_case(&post.handle))
    {
        return Ok(false);
    }
    Ok(!ctx.store.autopilot_seen_parent(post.id.clone()).await?)
}

/// Whether the post has the reach a reply needs: enough views, or an author with enough followers.
/// A post below it is left alone for now, not skipped: it may still take off.
fn reaches_enough(post: &FreshPost, settings: &ReplySettings) -> bool {
    post.views.unwrap_or(0) >= settings.min_views
        || post.followers.unwrap_or(0) >= settings.min_followers
}

/// Up to `limit` fresh posts from watched accounts to look at next, leaving out `skip`, best
/// [`target_score`] first. `sent` is the author of each reply sent in the last hour.
async fn pick(
    ctx: &Ctx<'_>,
    fresh: &[FreshPost],
    now: DateTime<Utc>,
    pass: Pass<'_>,
    limit: usize,
    skip: &[String],
) -> Result<Vec<FreshPost>, StoreError> {
    let mut picked = Vec::new();
    for post in fresh {
        if !skip.contains(&post.id) && eligible(ctx, post, now, pass).await? {
            picked.push(post.clone());
        }
    }
    let hour: Vec<String> = pass
        .sent
        .iter()
        .filter(|(at, _)| now - *at < TimeDelta::hours(1))
        .map(|(_, handle)| handle.clone())
        .collect();
    Ok(best_targets(picked, now, &hour, limit))
}

/// The posts by [`target_score`], best first.
fn best_targets(
    posts: Vec<FreshPost>,
    now: DateTime<Utc>,
    sent: &[String],
    limit: usize,
) -> Vec<FreshPost> {
    let mut scored: Vec<(f64, FreshPost)> = posts
        .into_iter()
        .map(|post| {
            let to_author = sent
                .iter()
                .filter(|handle| handle.eq_ignore_ascii_case(&post.handle))
                .count();
            let score = target_score(
                post.views.unwrap_or(0),
                post.replies.unwrap_or(0),
                (now - post.posted_at).num_minutes(),
                to_author,
                post.follows_me,
            );
            (score, post)
        })
        .collect();
    scored.sort_by(|left, right| right.0.total_cmp(&left.0));
    scored
        .into_iter()
        .take(limit)
        .map(|(_, post)| post)
        .collect()
}

/// Write rounds per post: the second is told each option the first turned down and why
/// (`docs/design/reply-pipeline-v2.md`). The post is read once for both.
const ROUNDS: u32 = 2;
/// Fewer of his lines than this are too few to rewrite against.
const MIN_VOICE_LINES: usize = 4;
/// Checks no rewrite can pass.
const UNFIXABLE: [&str; 6] = [
    "in_time",
    "judge_strength",
    "understood",
    "not_sensitive",
    "one_per_thread",
    "target",
];

/// How far back the replies already sent are counted: more than his day, whatever his zone.
const SENT_LOOKBACK: TimeDelta = TimeDelta::hours(30);

/// One pass: sends at most one reply on its own, and leaves drafts for him up to the five that
/// may wait.
///
/// # Errors
/// The database failed.
pub async fn tick(ctx: &Ctx<'_>, now: DateTime<Utc>) -> Result<Tick, StoreError> {
    let settings = &ctx.settings.replies;
    if let Some(why) = blocked(ctx.store, ctx.settings, Channel::Replies).await? {
        return Ok(Tick::Off(why));
    }
    let mode = safety::mode_of(ctx.store, ctx.settings, Channel::Replies).await?;
    if mode == ChannelMode::Off {
        return Ok(Tick::Off("switched off".to_owned()));
    }
    let sent = ctx
        .store
        .autopilot_replies_since(now - SENT_LOOKBACK)
        .await?;
    if mode == ChannelMode::Auto {
        let times: Vec<DateTime<Utc>> = sent.iter().map(|(at, _)| *at).collect();
        if let Some(why) = reply_pacing(now, &times, settings) {
            return Ok(Tick::Idle(why));
        }
    }
    let waiting = ctx.store.autopilot_waiting(Channel::Replies, now).await?;
    let pass = Pass {
        mode,
        room: MAX_WAITING.saturating_sub(waiting),
        sent: &sent,
    };
    if mode == ChannelMode::Draft && ctx.reading.is_some_and(|window| !window.is_open(now)) {
        return Ok(Tick::Idle("outside the reading hours"));
    }
    if mode == ChannelMode::Draft && pass.room == 0 {
        return Ok(Tick::Idle("five drafts are waiting for you"));
    }
    let fresh = ctx.store.fresh_posts_all(ctx.handle.clone()).await?;
    // A reply that passed in an earlier pass goes first, while its post is still open to it.
    let mut waiting = Vec::new();
    for passed in ctx.ready.take() {
        if let Some(post) = fresh.iter().find(|post| post.id == passed.post.id)
            && eligible(ctx, post, now, pass).await?
            && !ctx
                .store
                .replied_under(ctx.handle.clone(), post.id.clone())
                .await?
        {
            waiting.push(passed);
        }
    }
    if !waiting.is_empty() {
        return dispatch(ctx, waiting, pass.room).await;
    }
    // No judge strong enough answered a moment ago: writing more replies now would only leave
    // more of them unjudged. The alert stays up and the next try waits.
    if let Some(alert) = ctx.store.autopilot_no_judge(Channel::Replies).await?
        && now - alert.at < JUDGE_RETRY
    {
        return Ok(Tick::Idle(
            "no judge strong enough is available; replies wait",
        ));
    }
    let at_once = ctx.model.parallel(Purpose::Reply);
    let posts = pick(ctx, &fresh, now, pass, at_once, &ctx.ready.ids()).await?;
    if posts.is_empty() {
        return Ok(Tick::Idle("no fresh post to look at"));
    }
    let working: Vec<_> = posts
        .iter()
        .map(|post| {
            trace::scope(
                ctx.store,
                format!("reply:{}", post.id),
                work_on(ctx, post, pass, now),
            )
        })
        .collect();
    let worked: Vec<Result<Worked, StoreError>> = stream::iter(working)
        .buffer_unordered(at_once)
        .collect()
        .await;
    let mut passed = Vec::new();
    let mut ticks = Vec::new();
    for result in worked {
        match result? {
            Worked::Passed(one) => passed.push(*one),
            Worked::Done(tick) => ticks.push(tick),
        }
    }
    // A failure (a login wall) says more than a skip, and a skip more than an idle pass.
    ticks.sort_by_key(|tick| match tick {
        Tick::Failed(_) => 0,
        Tick::Skipped { .. } => 1,
        _ => 2,
    });
    if passed.is_empty() {
        return Ok(ticks
            .into_iter()
            .next()
            .unwrap_or(Tick::Idle("every round was rejected")));
    }
    if let Some(why) = blocked(ctx.store, ctx.settings, Channel::Replies).await? {
        // Paused while the posts were judged; the replies keep while their posts are fresh.
        ctx.ready.keep(passed);
        return Ok(ticks.into_iter().next().unwrap_or(Tick::Off(why)));
    }
    dispatch(ctx, passed, pass.room).await
}

/// Sends the best of the replies meant to go out on its own, and leaves the others for him as
/// drafts, as many as may wait.
async fn dispatch(ctx: &Ctx<'_>, passed: Vec<Passed>, room: usize) -> Result<Tick, StoreError> {
    let (autos, drafts): (Vec<Passed>, Vec<Passed>) =
        passed.into_iter().partition(|one| one.route == Route::Auto);
    let mut drafted = None;
    for one in drafts.into_iter().take(room) {
        let post_id = one.post.id.clone();
        let tick = send_best(ctx, vec![one]).await?;
        if matches!(tick, Tick::Drafted { .. }) {
            drafted = Some(Tick::Drafted { post_id });
        }
    }
    if autos.is_empty() {
        return Ok(drafted.unwrap_or(Tick::Idle("no reply is waiting")));
    }
    send_best(ctx, autos).await
}

/// Sends the reply under the freshest post and keeps the rest for later passes, while their
/// posts stay young enough.
async fn send_best(ctx: &Ctx<'_>, mut passed: Vec<Passed>) -> Result<Tick, StoreError> {
    passed.sort_by_key(|one| std::cmp::Reverse(one.post.posted_at));
    let mut passed = passed.into_iter();
    let Some(best) = passed.next() else {
        return Ok(Tick::Idle("no reply is waiting"));
    };
    ctx.ready.keep(passed.collect());
    let trace_id = format!("reply:{}", best.post.id);
    trace::scope(
        ctx.store,
        trace_id,
        send(ctx, &best.post, best.text, best.found, &best.made),
    )
    .await
}

/// What the work on one post came to.
enum Worked {
    /// Sent nothing: skipped, failed or idle.
    Done(Tick),
    /// A reply cleared every check and may be sent.
    Passed(Box<Passed>),
}

/// The write rounds for one post, then a reply that passed or the skip.
#[allow(
    clippy::too_many_lines,
    reason = "one post's whole pass: worth, gather, the rounds, the verdict"
)]
async fn work_on(
    ctx: &Ctx<'_>,
    post: &FreshPost,
    pass: Pass<'_>,
    now: DateTime<Utc>,
) -> Result<Worked, StoreError> {
    let route = pass.route(&ctx.settings.replies, (&post.handle, post.auto_ok), now);
    let candidate = ctx.store.candidate_post(post.id.clone()).await?;
    if candidate.as_ref().is_none_or(|stored| stored.is_reply) {
        return skipped(
            ctx,
            post,
            "",
            vec![Check::new(
                "target",
                false,
                "it is a reply to someone, or no longer stored",
            )],
        )
        .await
        .map(Worked::Done);
    }
    let thread_replied = ctx
        .store
        .replied_under(ctx.handle.clone(), post.id.clone())
        .await?;

    if let Some(tick) = not_worth_it(ctx, post).await? {
        return Ok(Worked::Done(tick));
    }

    let writer = Labelled::new(ctx.model, Lane::Background, "Autopilot: writing a reply")
        .task(Purpose::Reply);
    // The thread, the pictures and the search are read once, for every round.
    let gathered =
        match reply::gather_candidate(&writer, ctx.http, ctx.bridge, ctx.store, &post.id).await {
            Ok(gathered) => gathered,
            Err(ReplyError::Bridge(error)) => {
                return bridge_trouble(ctx, &error).await.map(Worked::Done);
            }
            Err(error) => {
                return skipped(
                    ctx,
                    post,
                    "",
                    vec![Check::new("target", false, error.to_string())],
                )
                .await
                .map(Worked::Done);
            }
        };
    let mut feedback = String::new();
    let mut made = Made::default();
    for round in 1..=ROUNDS {
        trace::round(round);
        made.rounds = round;
        let suggestions = match reply::write_and_judge(
            &writer, ctx.store, ctx.skills, &gathered, &feedback,
        )
        .await
        {
            Ok(suggestions) => suggestions,
            Err(ReplyError::Write(error)) => {
                tracing::warn!(%error, post = post.id, "autopilot could not write a reply");
                return run_failed(ctx, post, &error.to_string())
                    .await
                    .map(Worked::Done);
            }
            // The options are written and no model that may judge them answered: left for him,
            // with the reason, and the alert goes up.
            Err(ReplyError::Judge(WriteError::Model(error))) => {
                tracing::warn!(%error, post = post.id, "no judge strong enough for a reply");
                return no_judge(ctx, post, no_judge_words(&error.to_string()))
                    .await
                    .map(Worked::Done);
            }
            Err(ReplyError::Judge(error)) => {
                return run_failed(ctx, post, &format!("the judge's answer could not be read: {error}"))
                    .await
                    .map(Worked::Done);
            }
            Err(error) => {
                return skipped(
                    ctx,
                    post,
                    "",
                    vec![Check::new("writer", false, error.to_string())],
                )
                .await
                .map(Worked::Done);
            }
        };
        made.writer_steps.extend(suggestions.step);
        made.judge_steps.extend(suggestions.judge_step);
        // Each round's options are kept, so the card shows what the newest round wrote.
        let kept = suggestions
            .replies
            .iter()
            .map(|option| (option.kind.clone(), option.text.clone()))
            .collect();
        ctx.store
            .save_reply_options(post.id.clone(), kept, suggestions.step)
            .await?;
        let judging = Judging {
            post,
            gathered: &gathered,
            thread_replied,
            last: round == ROUNDS,
            route,
        };
        match judge(ctx, &judging, &suggestions).await? {
            Judged::Again(why) => feedback = why,
            Judged::Done(tick) => return Ok(Worked::Done(tick)),
            Judged::Passed { text, kind, found } => {
                made.kind = kind;
                return Ok(Worked::Passed(Box::new(Passed {
                    post: post.clone(),
                    text,
                    found,
                    made,
                    route,
                })));
            }
        }
        tracing::info!(post = post.id, round, "autopilot writes the reply again");
    }
    Ok(Worked::Done(Tick::Idle("every round was rejected")))
}

/// The step that reads "is it worth a reply?" before the second reader's route does. Not Claude.
const WORTH_FIRST: &str = "gemini:gemini-3.5-flash";

/// Before anything is written: is there a reply worth sending under the post? A model that wrote
/// nothing decides, and skip is the default. `Some` is the skip, logged with its reason.
async fn not_worth_it(ctx: &Ctx<'_>, post: &FreshPost) -> Result<Option<Tick>, StoreError> {
    let reader = Labelled::new(ctx.model, Lane::Background, "Autopilot: worth a reply?")
        .task(Purpose::Check);
    // Flash reads first: the question is cheap, and Claude's plan is spared the calls that end in
    // a skip. When Flash cannot answer (no quota, no key, a bad answer) the second reader's own
    // route reads it, as before. There is no cap on either.
    let first = WORTH_FIRST.parse::<HopSpec>().ok().map(|step| Pinned::new(&reader, step));
    let read = match &first {
        Some(flash) => {
            match verify::worth_replying(flash, &post.text, post.quoted_text.as_deref()).await {
                Ok(worth) => Ok(worth),
                Err(error) => {
                    tracing::debug!(post = post.id, %error, "Flash could not read worth; the route does");
                    verify::worth_replying(&reader, &post.text, post.quoted_text.as_deref()).await
                }
            }
        }
        None => verify::worth_replying(&reader, &post.text, post.quoted_text.as_deref()).await,
    };
    match read {
        Ok(worth) if worth.reply => Ok(None),
        Ok(worth) => {
            tracing::info!(post = post.id, why = worth.reason, "not worth a reply");
            let found = vec![Check::new(
                "worth",
                false,
                format!("not worth a reply: {}", worth.reason),
            )];
            skipped(ctx, post, "", found).await.map(Some)
        }
        Err(error) => run_failed(ctx, post, &error.to_string()).await.map(Some),
    }
}

/// A check the writer can fix by writing again; the others (too old, media it cannot see, a
/// sensitive post, already answered) skip the post at once.
fn rewritable(found: &[Check]) -> bool {
    first_failed(found).is_some_and(|check| !UNFIXABLE.contains(&check.name.as_str()))
}

async fn bridge_trouble(ctx: &Ctx<'_>, error: &BridgeError) -> Result<Tick, StoreError> {
    if error.is_wall() {
        let why = "X is showing its login page".to_owned();
        pause(ctx, why.clone()).await?;
        return Ok(Tick::Failed(why));
    }
    // A busy or over-budget read, or Comma being away, is not the post's fault: try it again later.
    tracing::debug!(%error, "autopilot waits to read a thread");
    Ok(Tick::Idle("X cannot be read right now"))
}

async fn pause(ctx: &Ctx<'_>, reason: String) -> Result<(), StoreError> {
    trace::event(
        Kind::Pause,
        State::Failed,
        format!("Replies paused itself: {reason}. Resume at the top."),
    )
    .await;
    ctx.store.pause_autopilot(Channel::Replies, reason).await
}

/// What code and the judge made of one round's options.
enum Judged {
    /// Every option failed a check the writer can fix, and this was not the last round: the
    /// options and why each was turned down, for the next round.
    Again(String),
    /// Skipped.
    Done(Tick),
    /// The first option that cleared every check: reactions first, questions last.
    Passed {
        text: String,
        kind: String,
        found: Vec<Check>,
    },
}

/// How long the channel waits before it writes again after no judge strong enough answered.
pub const JUDGE_RETRY: TimeDelta = TimeDelta::minutes(15);

/// Why the judge that ran may not be trusted with this writer's options, if so: a judge is never
/// weaker than the writer (with Sonnet writing it is Opus), and a light model never judges. The
/// router already keeps a judge's request from such a model; this is the same rule read back
/// from the ledger, which names what really answered.
fn weak_judge(writer: Option<&str>, judge: Option<&str>) -> Option<String> {
    let judge = judge?;
    (!strength::may_judge(writer, judge)).then(|| {
        format!(
            "the judge that answered ({judge}) is weaker than the writer ({}), and a judge must be at least as strong as the writer; the reply is left for you",
            writer.unwrap_or("unknown")
        )
    })
}

/// The router's "no judge" error as the card and the alert say it: without the router's own
/// lead-in, and saying what happens to the reply.
fn no_judge_words(error: &str) -> String {
    let said = error
        .rsplit_once("no provider can take this request: ")
        .map_or(error, |(_, said)| said);
    if said.starts_with(NO_JUDGE) {
        format!("{said}; the reply is left for you")
    } else {
        format!("the judge could not run ({said}); the reply is left for you")
    }
}

/// No model that may judge this writer's options answered: the options stay on the card for
/// him, the row says why, and the channel's alert goes up (once, however many posts it meets).
async fn no_judge(ctx: &Ctx<'_>, post: &FreshPost, why: String) -> Result<Tick, StoreError> {
    ctx.store
        .autopilot_set_no_judge(Channel::Replies, why.clone())
        .await?;
    let found = vec![Check::new("judge_strength", false, why)];
    checks_step(&found).await;
    skipped(ctx, post, "", found).await
}

/// The post a round's options are judged for.
struct Judging<'a> {
    post: &'a FreshPost,
    gathered: &'a reply::Gathered,
    thread_replied: bool,
    last: bool,
    route: Route,
}

/// Which kind of option goes first: a short reaction is what does well under a fresh post.
fn kind_order(kind: &str) -> u8 {
    match kind {
        "reaction" => 0,
        "take" | "add" => 1,
        _ => 2,
    }
}

/// The order options are tried in. A reply meant to go out on its own tries the kinds that may
/// first, so a reaction (draft only) is used only when nothing else passes.
fn option_order(kind: &str, route: Route, settings: &ReplySettings) -> (bool, u8) {
    let blocked =
        route == Route::Auto && !settings.auto_kinds.iter().any(|allowed| allowed == kind);
    (blocked, kind_order(kind))
}

async fn judge(
    ctx: &Ctx<'_>,
    judging: &Judging<'_>,
    suggestions: &Suggestions,
) -> Result<Judged, StoreError> {
    let post = judging.post;
    let never = ctx.store.never_mention().await?;
    let recent = ctx.store.autopilot_recent_reply_texts(20).await?;
    let age = Utc::now() - post.posted_at;
    let source = judging.gathered.source();
    let first_frame_only = judging.gathered.seen.text.contains("first frame only");
    let mut options: Vec<&reply::Suggestion> = suggestions.replies.iter().collect();
    options.sort_by_key(|option| option_order(&option.kind, judging.route, &ctx.settings.replies));
    let his = his_voice::pick_lines(ctx.store.his_replies().await?, his_voice::SHOWN);
    let ledger_model = |step: Option<i64>| async move {
        match step {
            Some(id) => ctx.store.model_on_step(id).await.ok().flatten(),
            None => None,
        }
    };
    let (writer_model, judge_model) = (
        ledger_model(suggestions.step).await,
        ledger_model(suggestions.judge_step).await,
    );
    if let Some(why) = weak_judge(writer_model.as_deref(), judge_model.as_deref()) {
        return no_judge(ctx, post, why).await.map(Judged::Done);
    }
    // A judge strong enough answered: the alert, if one was up, comes down.
    ctx.store.autopilot_clear_no_judge(Channel::Replies).await?;
    let checked_with = settings_for(&ctx.settings.replies, judging.route);
    let check = |text: &str, option: &reply::Suggestion| {
        let house_rules = checks::check_fixed(text)
            .and_then(|()| checks::check_names(text, &source))
            .err()
            .map(|rejection| rejection.to_string())
            .or_else(|| privacy::violation(text, &never));
        reply_checks(
            &ReplyInput {
                reply: text,
                kind: &option.kind,
                post_text: &post.text,
                source: &source,
                notes: &suggestions.notes,
                first_frame_only,
                verdict: &option.verdict,
                post_sensitive: suggestions.post_sensitive,
                age,
                thread_replied: judging.thread_replied,
                copied_from: None,
                house_rules,
                recent_replies: &recent,
            },
            &checked_with,
        )
    };
    let mut first_try: Option<Vec<Check>> = None;
    let mut turned_down: Vec<String> = suggestions
        .rejected
        .iter()
        .map(|rejected| format!("- \"{}\": {}", rejected.text, rejected.reason))
        .collect();
    for option in options {
        let found = check(&option.text, option);
        match first_failed(&found) {
            None => {
                // The best option goes through the voice pass, unless it already sounds like him.
                let (text, found) = voice_pass(ctx, suggestions, post, option, &his, |text| {
                    check(text, option)
                })
                .await
                .unwrap_or_else(|| (option.text.clone(), found));
                checks_step(&found).await;
                return Ok(Judged::Passed {
                    text,
                    kind: option.kind.clone(),
                    found,
                });
            }
            Some(failed) => {
                turned_down.push(format!("- \"{}\": {}", option.text, failed.detail));
            }
        }
        first_try.get_or_insert(found);
    }
    let found = first_try.unwrap_or_else(|| {
        vec![Check::new(
            "options",
            false,
            suggestions.rejected.first().map_or_else(
                || "the writer gave no option".to_owned(),
                |rejected| format!("every option was dropped, first: {}", rejected.reason),
            ),
        )]
    });
    checks_step(&found).await;
    if !judging.last && rewritable(&found) {
        return Ok(Judged::Again(turned_down.join("\n")));
    }
    skipped(ctx, post, "", found).await.map(Judged::Done)
}

/// One rewrite of a passing option to sound like him, by the strongest model on the `check`
/// route that did not write it, when it does not already match his lines. The rewrite is used
/// only if it still clears every check; otherwise `None` and the original goes.
async fn voice_pass(
    ctx: &Ctx<'_>,
    suggestions: &Suggestions,
    post: &FreshPost,
    option: &reply::Suggestion,
    his: &[String],
    check: impl Fn(&str) -> Vec<Check>,
) -> Option<(String, Vec<Check>)> {
    if his.len() < MIN_VOICE_LINES || his_voice::fit(&option.text, his) >= his_voice::ON_VOICE {
        return None;
    }
    let avoid = match suggestions.step {
        Some(id) => ctx.store.model_on_step(id).await.ok().flatten(),
        None => None,
    };
    let reader =
        Labelled::new(ctx.model, Lane::Background, "Autopilot: in his voice").task(Purpose::Check);
    let avoiding = avoid.map(|avoid| Avoiding::new(&reader, avoid));
    let model: &dyn ModelClient = match &avoiding {
        Some(avoiding) => avoiding,
        None => &reader,
    };
    let voiced = match verify::in_his_voice(model, &post.text, &option.text, his).await {
        Ok(text) if !text.is_empty() && text != option.text => text,
        Ok(_) => return None,
        Err(error) => {
            tracing::warn!(%error, post = post.id, "the voice pass could not run");
            return None;
        }
    };
    // Nothing new in it: no figure the source lacks, and every check still passes.
    let found = check(&voiced);
    if first_failed(&found).is_some() {
        tracing::info!(
            post = post.id,
            "the voice pass broke a check; the original goes"
        );
        return None;
    }
    Some((voiced, found))
}

async fn skipped(
    ctx: &Ctx<'_>,
    post: &FreshPost,
    text: &str,
    found: Vec<Check>,
) -> Result<Tick, StoreError> {
    let failed = first_failed(&found);
    let why = failed.map_or_else(
        || "it failed a check".to_owned(),
        |check| format!("{}: {}", check.name, check.detail),
    );
    let plain = failed.map_or_else(
        || "it failed a check".to_owned(),
        |check| check.detail.clone(),
    );
    ctx.store
        .autopilot_skipped(NewEntryOwned {
            channel: Channel::Replies,
            draft_id: None,
            story_id: None,
            parent_id: Some(post.id.clone()),
            parent_handle: Some(post.handle.clone()),
            text: text.to_owned(),
            mode: PublishMode::Reply,
            score: None,
            checks: found,
            detail: Some(plain.clone()),
        })
        .await?;
    trace::event(Kind::Action, State::Skipped, format!("Skipped: {plain}")).await;
    Ok(Tick::Skipped {
        post_id: post.id.clone(),
        why,
    })
}

/// The writer or the judge could not run: one `failed` row with the reason.
async fn run_failed(ctx: &Ctx<'_>, post: &FreshPost, reason: &str) -> Result<Tick, StoreError> {
    let why = format!("the reply writer or judge could not run: {reason}");
    ctx.store
        .autopilot_run_failed(NewEntryOwned {
            channel: Channel::Replies,
            draft_id: None,
            story_id: None,
            parent_id: Some(post.id.clone()),
            parent_handle: Some(post.handle.clone()),
            text: String::new(),
            mode: PublishMode::Reply,
            score: None,
            checks: vec![Check::new("run", false, reason)],
            detail: Some(why.clone()),
        })
        .await?;
    trace::event(Kind::Action, State::Failed, format!("Failed: {why}")).await;
    Ok(Tick::Skipped {
        post_id: post.id.clone(),
        why,
    })
}

/// Whether the reply to this post would be one the autopilot never sends: the author is on the
/// never-reply list, in the file or in Setup. Asked again right before the press.
async fn never_reply(ctx: &Ctx<'_>, post: &FreshPost) -> Result<bool, StoreError> {
    Ok(ctx.store.author_skipped(post.handle.clone()).await?
        || ctx
            .settings
            .replies
            .skip_authors
            .iter()
            .any(|skip| skip.eq_ignore_ascii_case(&post.handle)))
}

/// Leaves the reply for him: logged as `skipped` with an `approval` check, so Today shows it with
/// Send. `why` says why it was not sent on its own.
async fn draft_it(
    ctx: &Ctx<'_>,
    post: &FreshPost,
    text: String,
    mut found: Vec<Check>,
    (made, why): (&Made, &str),
    now: DateTime<Utc>,
) -> Result<Tick, StoreError> {
    let waiting = ctx.store.autopilot_waiting(Channel::Replies, now).await?;
    if waiting >= MAX_WAITING {
        return Ok(Tick::Idle("five drafts are waiting for you"));
    }
    found.push(Check::new(
        "approval",
        true,
        format!("waits for your Send: {why}"),
    ));
    let log = ctx
        .store
        .autopilot_skipped(NewEntryOwned {
            channel: Channel::Replies,
            draft_id: None,
            story_id: None,
            parent_id: Some(post.id.clone()),
            parent_handle: Some(post.handle.clone()),
            text,
            mode: PublishMode::Reply,
            score: None,
            checks: found,
            detail: Some(format!("waiting for your approval ({why})")),
        })
        .await?;
    let meta = meta_of(ctx.store, post, made, now).await?;
    ctx.store.autopilot_set_meta(log, meta).await?;
    trace::event(
        Kind::Action,
        State::Skipped,
        format!("Drafted for your approval: {why}"),
    )
    .await;
    Ok(Tick::Drafted {
        post_id: post.id.clone(),
    })
}

/// A dry run reached the press: the row becomes a `skipped` one that says what would have gone out.
async fn dry_run(
    ctx: &Ctx<'_>,
    log: i64,
    post: &FreshPost,
    text: &str,
) -> Result<Tick, StoreError> {
    let would = format!("would have replied under @{}: {text}", post.handle);
    ctx.store
        .autopilot_dry(log, Check::new("dry_run", true, would.clone()))
        .await?;
    trace::event(Kind::Action, State::Skipped, format!("Dry run: {would}")).await;
    Ok(Tick::DryRun {
        post_id: post.id.clone(),
    })
}

#[allow(
    clippy::too_many_lines,
    reason = "the last checks, the log row and what the press answered, in the order they happen"
)]
async fn send(
    ctx: &Ctx<'_>,
    post: &FreshPost,
    text: String,
    found: Vec<Check>,
    made: &Made,
) -> Result<Tick, StoreError> {
    let text = match checks::plain_typography(&text) {
        Ok(text) => text,
        Err(why) => {
            return skipped(ctx, post, &text, vec![Check::new("clean", false, why)]).await;
        }
    };
    // The second never-reply check, right before anything is pressed or drafted.
    if never_reply(ctx, post).await? {
        return skipped(
            ctx,
            post,
            &text,
            vec![Check::new(
                "never_reply",
                false,
                format!("@{} is on the never-reply list", post.handle),
            )],
        )
        .await;
    }
    // The wait for the models took time: the mode, the flag and the pacing are read again.
    let now = Utc::now();
    let autonomy = safety::mode_of(ctx.store, ctx.settings, Channel::Replies).await?;
    if autonomy == ChannelMode::Off {
        return Ok(Tick::Off(
            "switched off while the reply was checked".to_owned(),
        ));
    }
    let settings = &ctx.settings.replies;
    let sent = ctx
        .store
        .autopilot_replies_since(now - SENT_LOOKBACK)
        .await?;
    let pass = Pass {
        mode: autonomy,
        room: MAX_WAITING,
        sent: &sent,
    };
    let flagged = ctx.store.auto_reply_allowed(post.id.clone()).await?;
    let mut why_draft = pass.why_not_auto(settings, (&post.handle, flagged), now);
    if why_draft.is_none() && !settings.auto_kinds.contains(&made.kind) {
        why_draft = Some(format!("a {} is never sent on its own", made.kind));
    }
    if let Some(why) = why_draft {
        return draft_it(ctx, post, text, found, (made, &why), now).await;
    }
    if now - post.posted_at > TimeDelta::minutes(settings.max_age_minutes) {
        return Ok(Tick::Idle(
            "the post got too old while the reply was checked",
        ));
    }
    let times: Vec<DateTime<Utc>> = sent.iter().map(|(at, _)| *at).collect();
    if let Some(why) = reply_pacing(now, &times, settings) {
        return Ok(Tick::Idle(why));
    }
    let log = ctx
        .store
        .autopilot_begin_reply(NewEntryOwned {
            channel: Channel::Replies,
            draft_id: None,
            story_id: None,
            parent_id: Some(post.id.clone()),
            parent_handle: Some(post.handle.clone()),
            text: text.clone(),
            mode: PublishMode::Reply,
            score: None,
            checks: found,
            detail: None,
        })
        .await?;
    let meta = meta_of(ctx.store, post, made, now).await?;
    ctx.store.autopilot_set_meta(log, meta).await?;
    match ctx.hands.compose(reply_request(&post.id, &text)).await {
        Ok(Composed { sent: true, .. }) => {
            ctx.store
                .autopilot_reply_sent(log, post.id.clone(), text, None)
                .await?;
            trace::event(Kind::Action, State::Ok, "Sent the reply").await;
            tracing::info!(post = post.id, handle = post.handle, "autopilot replied");
            Ok(Tick::Sent {
                post_id: post.id.clone(),
            })
        }
        Ok(composed) if composed.note.contains("stayed open") => {
            // Pressed, but X did not close the composer: it may have gone out. Look for it, and
            // pause, since a reply that did not close may mean X is refusing them.
            ctx.store
                .autopilot_reply_sent(log, post.id.clone(), text, None)
                .await?;
            trace::event(
                Kind::Action,
                State::Ok,
                "Pressed Reply; X did not confirm it",
            )
            .await;
            let why = format!("X did not confirm the reply: {}", composed.note);
            pause(ctx, why.clone()).await?;
            Ok(Tick::Failed(why))
        }
        Ok(composed) => fail(ctx, log, composed.note).await,
        Err(HandsError::DryRun) => dry_run(ctx, log, post, &text).await,
        Err(HandsError::Wall) => fail(ctx, log, "X is showing its login page".to_owned()).await,
        Err(HandsError::Other(error)) => fail(ctx, log, error).await,
    }
}

/// What a sent reply is measured by later: its kind, how long after the post it went, the post's
/// views and replies then, the writer and judge models, the rounds and the model calls.
async fn meta_of(
    store: &Store,
    post: &FreshPost,
    made: &Made,
    now: DateTime<Utc>,
) -> Result<Value, StoreError> {
    let model_of = |steps: &[i64]| steps.last().copied();
    let writer = match model_of(&made.writer_steps) {
        Some(step) => store.model_on_step(step).await?,
        None => None,
    };
    let judge = match model_of(&made.judge_steps) {
        Some(step) => store.model_on_step(step).await?,
        None => None,
    };
    let steps: Vec<i64> = made
        .writer_steps
        .iter()
        .chain(&made.judge_steps)
        .copied()
        .collect();
    let calls = store.calls_on_steps(steps).await?;
    Ok(json!({
        "kind": made.kind,
        "lag_minutes": (now - post.posted_at).num_minutes(),
        "parent_views": post.views,
        "parent_replies": post.replies,
        "writer": writer,
        "judge": judge,
        "rounds": made.rounds,
        "calls": calls,
    }))
}

async fn fail(ctx: &Ctx<'_>, log: i64, why: String) -> Result<Tick, StoreError> {
    ctx.store.autopilot_failed(log, why.clone()).await?;
    trace::event(
        Kind::Action,
        State::Failed,
        super::press_failure("Reply", &why),
    )
    .await;
    pause(ctx, format!("sending a reply failed: {why}")).await?;
    Ok(Tick::Failed(why))
}

/// Why Send now did not send.
#[derive(Debug, thiserror::Error)]
pub enum SendError {
    #[error(transparent)]
    Store(#[from] StoreError),
    /// A check stopped it before anything was pressed.
    #[error("{0}")]
    Refused(String),
    /// Comma could not press Reply.
    #[error("{0}")]
    Press(String),
}

/// What Send now needs: no model, no reads.
pub struct SendCtx<'a> {
    pub store: &'a Store,
    pub hands: &'a dyn Hands,
    pub handle: &'a OwnHandle,
}

/// Send now, pressed by him on an option. Only `clean` and `one_per_thread` are checked: the age,
/// the pacing and the second reader are his call. It is logged as his and counts toward pacing. A
/// failed press pauses the channel only for a login wall.
///
/// # Errors
/// A check refused it, Comma could not press, or the database failed.
#[allow(
    clippy::too_many_lines,
    reason = "the checks, the log row and the press, in the order they happen"
)]
pub async fn send_for_you(
    ctx: &SendCtx<'_>,
    post_id: &str,
    text: &str,
    suggestion_id: Option<i64>,
) -> Result<LogRow, SendError> {
    let Some(post) = ctx.store.candidate_post(post_id.to_owned()).await? else {
        return Err(SendError::Refused(
            "that post is no longer in the list".to_owned(),
        ));
    };
    // The second never-reply check, right before the press.
    if ctx.store.author_skipped(post.handle.clone()).await? {
        return Err(SendError::Refused(format!(
            "Not sent: @{} is on the never-reply list",
            post.handle
        )));
    }
    let never = ctx.store.never_mention().await?;
    let house_rules = checks::check_fixed(text)
        .and_then(|()| checks::check_names(text, &post.text))
        .err()
        .map(|rejection| rejection.to_string())
        .or_else(|| privacy::violation(text, &never));
    let thread_replied = ctx
        .store
        .replied_under(ctx.handle.clone(), post_id.to_owned())
        .await?;
    let found: Vec<Check> = reply_checks(
        &ReplyInput {
            reply: text,
            kind: "take",
            post_text: &post.text,
            source: &post.text,
            notes: &[],
            first_frame_only: false,
            verdict: &Verdict::default(),
            post_sensitive: Some(false),
            age: TimeDelta::zero(),
            thread_replied,
            copied_from: None,
            house_rules,
            recent_replies: &[],
        },
        &super::ReplySettings::default(),
    )
    .into_iter()
    .filter(|check| check.name == "clean" || check.name == "one_per_thread")
    .collect();
    if let Some(failed) = first_failed(&found) {
        return Err(SendError::Refused(format!("Not sent: {}", failed.detail)));
    }
    let trace_id = format!("reply:{post_id}");
    let work = async {
        let log = ctx
            .store
            .autopilot_begin_reply(NewEntryOwned {
                channel: Channel::Replies,
                draft_id: None,
                story_id: None,
                parent_id: Some(post_id.to_owned()),
                parent_handle: Some(post.handle.clone()),
                text: text.to_owned(),
                mode: PublishMode::Reply,
                score: None,
                checks: found,
                detail: None,
            })
            .await?;
        ctx.store.autopilot_by_you(log).await?;
        let (why, wall) = match ctx.hands.compose(reply_request(post_id, text)).await {
            Err(HandsError::DryRun) => {
                let would = format!("would have replied under @{}: {text}", post.handle);
                ctx.store
                    .autopilot_dry(log, Check::new("dry_run", true, would.clone()))
                    .await?;
                trace::event(Kind::Action, State::Skipped, format!("Dry run: {would}")).await;
                return Err(SendError::Refused(format!(
                    "Dry run: nothing was sent; {would}"
                )));
            }
            Ok(Composed { sent: true, .. }) => {
                ctx.store
                    .autopilot_reply_sent(log, post_id.to_owned(), text.to_owned(), suggestion_id)
                    .await?;
                trace::event(Kind::Action, State::Ok, "You sent the reply").await;
                return Ok(log);
            }
            Ok(composed) => (composed.note, false),
            Err(HandsError::Wall) => ("X is showing its login page".to_owned(), true),
            Err(HandsError::Other(error)) => (error, false),
        };
        ctx.store.autopilot_failed(log, why.clone()).await?;
        trace::event(
            Kind::Action,
            State::Failed,
            super::press_failure("Reply", &why),
        )
        .await;
        if wall {
            ctx.store
                .pause_autopilot(Channel::Replies, why.clone())
                .await?;
            trace::event(
                Kind::Pause,
                State::Failed,
                format!("Replies paused itself: {why}. Resume at the top."),
            )
            .await;
        }
        Err(SendError::Press(why))
    };
    let log = trace::scope(ctx.store, trace_id, work).await?;
    ctx.store
        .autopilot_row(log)
        .await?
        .ok_or_else(|| SendError::Refused("the log row is gone".to_owned()))
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;
    use chrono::{Timelike, Utc};
    use futures_util::stream;
    use serde_json::{Value, json};

    use super::*;
    use crate::autopilot::ReplySettings;
    use crate::autopilot::safety::ChannelMode;
    use crate::engine::reply::{PostPreview, Suggestion};
    use crate::model::{ChatEvent, ChatRequest, ChatStream, FinishReason, ModelError};

    /// The second reader, answering as told.
    struct Reader {
        answers: Value,
    }

    #[async_trait]
    impl ModelClient for Reader {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            assert_eq!(
                request.task,
                Purpose::Check,
                "the second reader is public work"
            );
            let events = [
                Ok(ChatEvent::TextDelta(self.answers.to_string())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    struct Fake {
        requests: Mutex<Vec<Value>>,
        answer: Mutex<Result<Composed, String>>,
    }

    #[async_trait]
    impl Hands for Fake {
        async fn compose(&self, request: Value) -> Result<Composed, HandsError> {
            self.requests.lock().unwrap().push(request);
            let answer = self.answer.lock().unwrap().clone();
            answer.map_err(HandsError::Other)
        }
    }

    const GOOD: &str = "The 7B size is what makes it usable on a laptop GPU";

    fn answers(spam: bool, sensitive: bool) -> Value {
        json!({"makes_sense": true, "adds_something": true, "spam": spam, "sensitive": sensitive, "why": "reads as noise"})
    }

    fn fresh(text: &str) -> FreshPost {
        FreshPost {
            id: "500".to_owned(),
            handle: "xenovacom".to_owned(),
            text: text.to_owned(),
            posted_at: Utc::now() - TimeDelta::minutes(12),
            expires_at: Utc::now() + TimeDelta::minutes(100),
            views: Some(4_000),
            replies: Some(3),
            followers: Some(90_000),
            suggested: false,
            replies_sent: 0,
            median_views: None,
            max_views: None,
            suggest: None,
            quote: None,
            reply: None,
            images: 0,
            quoted_id: None,
            quoted_handle: None,
            quoted_text: None,
            card: None,
            options: Vec::new(),
            held: None,
            pictures: Vec::new(),
            describe: None,
            auto_ok: true,
            follows_me: false,
        }
    }

    const FITS: Verdict = Verdict {
        unsupported: None,
        fits: Some(true),
        noise: Some(false),
        understood: Some(true),
        sensible: Some(true),
        spelling: None,
        why: String::new(),
    };

    fn suggestions(post: &FreshPost, kind: &str, text: &str, notes: &[&str]) -> Suggestions {
        judged(post, (kind, text), notes, FITS, Some(false))
    }

    /// Options as the judge left them: its verdict on the one option, and on the post.
    fn judged(
        post: &FreshPost,
        (kind, text): (&str, &str),
        notes: &[&str],
        verdict: Verdict,
        post_sensitive: Option<bool>,
    ) -> Suggestions {
        Suggestions {
            post: PostPreview {
                id: post.id.clone(),
                handle: post.handle.clone(),
                text: post.text.clone(),
                views: None,
                replies: None,
            },
            replies: vec![Suggestion {
                kind: kind.to_owned(),
                text: text.to_owned(),
                intent_url: String::new(),
                verdict,
            }],
            rejected: Vec::new(),
            notes: notes.iter().map(|note| (*note).to_owned()).collect(),
            post_sensitive,
            step: None,
            judge_step: None,
        }
    }

    /// What was read about the post, with nothing seen or searched.
    fn gathered(post: &FreshPost) -> reply::Gathered {
        let read: crate::xlab::Post = serde_json::from_value(json!({
            "id": post.id, "handle": post.handle, "author": post.handle, "created_at": null,
            "text": post.text, "replies": null, "reposts": null, "likes": null,
            "bookmarks": null, "views": null, "media_type": "none", "has_link": false,
            "is_repost": false, "is_reply": false, "quoted_id": null, "is_ad": false
        }))
        .unwrap();
        reply::Gathered {
            post: read,
            others: Vec::new(),
            context: Vec::new(),
            seen: crate::engine::seen::Seen::default(),
        }
    }

    struct Setup {
        store: Store,
        fake: Fake,
        model: Reader,
        http: reqwest::Client,
        bridge: BridgeClient,
        skills: SkillLibrary,
        handle: OwnHandle,
        settings: Settings,
        ready: Ready,
    }

    impl Setup {
        fn new(answers: Value) -> Self {
            let http = reqwest::Client::new();
            Self {
                store: Store::open_in_memory().unwrap(),
                fake: Fake {
                    requests: Mutex::new(Vec::new()),
                    answer: Mutex::new(Ok(Composed {
                        ok: true,
                        note: "Reply sent.".into(),
                        scheduled: false,
                        sent: true,
                    })),
                },
                model: Reader { answers },
                bridge: BridgeClient::new(http.clone(), "http://127.0.0.1:1"),
                http,
                skills: SkillLibrary::open(Vec::new()),
                handle: OwnHandle::from("me"),
                ready: Ready::default(),
                // Round the clock, so the tests do not depend on the hour they run.
                settings: Settings {
                    replies: ReplySettings {
                        window_start: "00:00".to_owned(),
                        window_end: "24:00".to_owned(),
                        ..ReplySettings::default()
                    },
                    ..Settings::default()
                },
            }
        }

        /// The model as the second reader sees it: asked on the `check` route.
        fn reader(&self) -> Labelled<'_> {
            Labelled::new(&self.model, Lane::Background, "test").task(Purpose::Check)
        }

        fn ctx(&self) -> Ctx<'_> {
            self.ctx_with(&self.fake)
        }

        fn ctx_with<'a>(&'a self, hands: &'a dyn Hands) -> Ctx<'a> {
            Ctx {
                model: &self.model,
                store: &self.store,
                hands,
                bridge: &self.bridge,
                http: &self.http,
                skills: &self.skills,
                handle: &self.handle,
                settings: &self.settings,
                ready: &self.ready,
                reading: None,
            }
        }

        /// Puts the channel on Auto and flags the account of each post (`xenovacom`), as the
        /// stored candidates the autopilot reads.
        async fn arm(&self, ids: &[&str]) {
            self.store
                .set_autopilot_mode(Channel::Replies, ChannelMode::Auto)
                .await
                .unwrap();
            for id in ids {
                crate::engine::reply::tests::candidate(&self.store, id, 2).await;
            }
            self.flag("xenovacom", true).await;
        }

        async fn flag(&self, handle: &'static str, on: bool) {
            self.store
                .call(move |conn| {
                    conn.execute(
                        "INSERT OR IGNORE INTO niche_authors (handle, status, added_at)
                         VALUES (?1, 'active', '2026-12-01T00:00:00Z')",
                        [handle],
                    )?;
                    conn.execute(
                        "UPDATE niche_authors SET auto_reply = ?2 WHERE handle = ?1",
                        rusqlite::params![handle, on],
                    )?;
                    Ok(())
                })
                .await
                .unwrap();
        }

        /// Judges one round as the last, and sends what passes, on Auto.
        async fn judge(&self, post: &FreshPost, suggestions: &Suggestions) -> Tick {
            self.arm(&[&post.id]).await;
            self.judge_as(post, suggestions).await
        }

        /// The same in whatever mode the channel is in.
        async fn judge_as(&self, post: &FreshPost, suggestions: &Suggestions) -> Tick {
            self.judge_with(&self.fake, post, suggestions).await
        }

        async fn judge_with(
            &self,
            hands: &dyn Hands,
            post: &FreshPost,
            suggestions: &Suggestions,
        ) -> Tick {
            let ctx = self.ctx_with(hands);
            let gathered = gathered(post);
            let judging = Judging {
                post,
                gathered: &gathered,
                thread_replied: false,
                last: true,
                route: Route::Auto,
            };
            match judge(&ctx, &judging, suggestions).await.unwrap() {
                Judged::Done(tick) => tick,
                Judged::Passed { text, kind, found } => {
                    let made = Made {
                        kind,
                        ..Made::default()
                    };
                    send(&ctx, post, text, found, &made).await.unwrap()
                }
                Judged::Again(_) => panic!("the last round asked for another"),
            }
        }
    }

    #[tokio::test]
    async fn a_reply_that_clears_every_check_is_sent_with_the_replies_token() {
        let setup = Setup::new(answers(false, false));
        let post = fresh("Qwen released a new 7B model today");
        let tick = setup
            .judge(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert_eq!(
            tick,
            Tick::Sent {
                post_id: "500".into()
            }
        );
        {
            let requests = setup.fake.requests.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert_eq!(requests[0]["autopilot"], "replies");
            assert_eq!(requests[0]["mode"], "reply");
            assert_eq!(requests[0]["in_reply_to"], "500");
            assert_eq!(requests[0]["text"], GOOD);
        }
        // Verified by the ordinary reply attempt, and logged with every check.
        let attempt = setup.store.reply_attempt("500".into()).await.unwrap();
        assert!(attempt.is_some());
        let log = setup.store.autopilot_log(5).await.unwrap();
        assert_eq!(log[0].status, "sent");
        assert!(log[0].checks.iter().all(|check| check.passed));
        assert!(log[0].checks.iter().any(|check| check.name == "judge_fits"));
        // The same post is never looked at twice, and a reply under it is remembered.
        assert!(
            setup
                .store
                .autopilot_seen_parent("500".into())
                .await
                .unwrap()
        );
        assert!(
            setup
                .store
                .replied_under(setup.handle.clone(), "500".into())
                .await
                .unwrap()
        );
        assert!(
            !setup
                .store
                .replied_under(setup.handle.clone(), "501".into())
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn each_failed_check_leaves_the_post_to_you_and_sends_nothing() {
        let post = fresh("Qwen released a new 7B model today");
        // A picture the writer could not see.
        let setup = Setup::new(answers(false, false));
        let blind = suggestions(&post, "add", GOOD, &["has an image I can't see"]);
        assert!(
            matches!(setup.judge(&post, &blind).await, Tick::Skipped { why, .. } if why.starts_with("understood"))
        );
        // Nothing but "Real".
        let setup = Setup::new(answers(false, false));
        let empty = suggestions(&post, "add", "Real", &[]);
        assert!(
            matches!(setup.judge(&post, &empty).await, Tick::Skipped { why, .. } if why.starts_with("adds_something"))
        );
        // The judge calls it noise, or the post sensitive.
        let setup = Setup::new(answers(false, false));
        let spam = Verdict {
            noise: Some(true),
            ..FITS
        };
        let noisy = judged(&post, ("add", GOOD), &[], spam, Some(false));
        assert!(
            matches!(setup.judge(&post, &noisy).await, Tick::Skipped { why, .. } if why.starts_with("judge_noise"))
        );
        let setup = Setup::new(answers(false, false));
        let touchy = judged(&post, ("add", GOOD), &[], FITS, Some(true));
        assert!(
            matches!(setup.judge(&post, &touchy).await, Tick::Skipped { why, .. } if why.starts_with("not_sensitive"))
        );
        // A sensitive post, by keyword, before any model is asked.
        let setup = Setup::new(answers(false, false));
        let grief = fresh("RIP to a legend, he died today");
        let tick = setup
            .judge(&grief, &suggestions(&grief, "add", GOOD, &[]))
            .await;
        assert!(matches!(tick, Tick::Skipped { why, .. } if why.starts_with("not_sensitive")));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        let log = setup.store.autopilot_log(5).await.unwrap();
        assert_eq!(log[0].status, "skipped");
        assert!(
            setup
                .store
                .autopilot_seen_parent("500".into())
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn a_run_that_dies_because_a_model_could_not_answer_leaves_a_failed_row() {
        let setup = Setup::new(answers(false, false));
        let post = fresh("Qwen released a new 7B model today");
        let tick = run_failed(&setup.ctx(), &post, "no model had room")
            .await
            .unwrap();
        assert!(matches!(tick, Tick::Skipped { .. }));
        let log = setup.store.autopilot_log(10).await.unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].status, "failed");
        assert_eq!(log[0].parent_id.as_deref(), Some(post.id.as_str()));
        assert!(
            log[0]
                .detail
                .as_deref()
                .is_some_and(|detail| detail.contains("no model had room"))
        );
        // The channel itself keeps running: a model being away is not a press that failed.
        assert!(
            setup
                .store
                .autopilot_state(Channel::Replies)
                .await
                .unwrap()
                .paused
                .is_none()
        );
    }

    #[tokio::test]
    async fn a_failed_reply_press_pauses_the_channel() {
        let setup = Setup::new(answers(false, false));
        *setup.fake.answer.lock().unwrap() = Err("Comma is away".into());
        let post = fresh("Qwen released a new 7B model today");
        let tick = setup
            .judge(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert!(matches!(tick, Tick::Failed(_)));
        assert!(
            setup
                .store
                .autopilot_state(Channel::Replies)
                .await
                .unwrap()
                .paused
                .is_some()
        );
        assert_eq!(
            setup.store.autopilot_log(1).await.unwrap()[0].status,
            "failed"
        );
        assert!(
            setup
                .store
                .reply_attempt("500".into())
                .await
                .unwrap()
                .is_none()
        );
    }

    #[tokio::test]
    async fn send_now_is_his_counts_toward_pacing_and_shows_its_work() {
        let setup = Setup::new(answers(false, false));
        crate::engine::reply::tests::candidate(&setup.store, "77", 2).await;
        let send = SendCtx {
            store: &setup.store,
            hands: &setup.fake,
            handle: &setup.handle,
        };
        let row = send_for_you(&send, "77", GOOD, None).await.unwrap();
        assert_eq!(row.actor, "you");
        assert_eq!(row.status, "sent");
        assert_eq!(
            setup.fake.requests.lock().unwrap()[0]["autopilot"],
            "replies"
        );
        let recent = setup
            .store
            .autopilot_replies_since(Utc::now() - TimeDelta::hours(1))
            .await
            .unwrap();
        assert_eq!(recent.len(), 1, "it counts toward pacing");
        let steps = setup.store.steps_of(vec!["reply:77".into()]).await.unwrap();
        assert!(
            steps
                .iter()
                .any(|step| step.summary == "You sent the reply")
        );
        // A second reply under the same post is refused before anything is pressed.
        let again = send_for_you(&send, "77", "a different reply that adds detail", None).await;
        assert!(matches!(again, Err(SendError::Refused(_))));
        assert_eq!(setup.fake.requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_failed_send_now_does_not_pause_the_channel_unless_x_walls() {
        let setup = Setup::new(answers(false, false));
        crate::engine::reply::tests::candidate(&setup.store, "77", 2).await;
        *setup.fake.answer.lock().unwrap() = Err("Comma is away".into());
        let send = SendCtx {
            store: &setup.store,
            hands: &setup.fake,
            handle: &setup.handle,
        };
        assert!(matches!(
            send_for_you(&send, "77", GOOD, None).await,
            Err(SendError::Press(_))
        ));
        let state = setup.store.autopilot_state(Channel::Replies).await.unwrap();
        assert!(state.paused.is_none());
    }

    #[tokio::test]
    async fn the_best_of_several_passed_replies_goes_and_the_rest_wait_for_the_pace() {
        let setup = Setup::new(answers(false, false));
        let passed = |id: &str, views: i64| {
            let mut post = fresh("Qwen released a new 7B model today");
            post.id = id.to_owned();
            post.views = Some(views);
            Passed {
                post,
                text: GOOD.to_owned(),
                found: Vec::new(),
                made: Made {
                    kind: "take".to_owned(),
                    ..Made::default()
                },
                route: Route::Auto,
            }
        };
        setup.arm(&["1", "2"]).await;
        let mut fresher = passed("2", 100);
        fresher.post.posted_at = Utc::now() - TimeDelta::minutes(3);
        let sent = send_best(&setup.ctx(), vec![passed("1", 9_000), fresher])
            .await
            .unwrap();
        assert_eq!(
            sent,
            Tick::Sent {
                post_id: "2".into()
            }
        );
        assert_eq!(setup.ready.ids(), ["1"]);
        // The pace now says no, and the one that waits is not sent.
        assert!(matches!(
            tick(&setup.ctx(), Utc::now()).await.unwrap(),
            Tick::Idle(_)
        ));
        assert_eq!(setup.fake.requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn the_obama_reply_that_dragged_tech_in_is_skipped() {
        let setup = Setup::new(answers(false, false));
        let post = fresh(
            "BREAKING: Obama says America's past 'national unity' was because it excluded women, minorities, and poor people",
        );
        let sent = "as a dev, i see the same pattern in tech cultures\u{2014}team talks about unity while ignoring underrepresented voices.";
        let forced = Verdict {
            fits: Some(false),
            why: "it drags tech into a post about politics".to_owned(),
            ..FITS
        };
        let tick = setup
            .judge(
                &post,
                &judged(&post, ("take", sent), &[], forced, Some(false)),
            )
            .await;
        assert!(
            matches!(&tick, Tick::Skipped { why, .. } if why.starts_with("judge_fits")),
            "{tick:?}"
        );
        assert!(setup.fake.requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_reply_goes_out_with_plain_spaces() {
        let setup = Setup::new(answers(false, false));
        let post = fresh("Principal of the 7B crypto fund is due Dec 2, about 200 k in total");
        let text = "Principal due dec 2\u{202F}and 200\u{202F}k is a heavy bill for a fund";
        let tick = setup
            .judge(&post, &suggestions(&post, "take", text, &[]))
            .await;
        assert!(matches!(tick, Tick::Sent { .. }), "{tick:?}");
        let requests = setup.fake.requests.lock().unwrap();
        assert_eq!(
            requests[0]["text"],
            "Principal due dec 2 and 200 k is a heavy bill for a fund"
        );
    }

    /// The two one-line posts the autopilot answered on 2026-12-12 with an airport and a stay.
    fn one_liner(id: &str, text: &str, views: i64) -> FreshPost {
        let mut post = fresh(text);
        post.id = id.to_owned();
        post.handle = "ramxcodes".to_owned();
        post.views = Some(views);
        post.followers = Some(1_200);
        post
    }

    #[test]
    fn a_post_under_the_reach_is_left_alone_and_a_big_one_is_not() {
        let settings = ReplySettings::default();
        let hyderabad = one_liner("1", "Hyderabad is inside me", 66);
        let indore = one_liner("2", "Indore I'm leaving outside of you", 170);
        assert!(!reaches_enough(&hyderabad, &settings));
        assert!(!reaches_enough(&indore, &settings));
        // 1,000 views, or 5,000 followers, is enough.
        let mut seen = indore.clone();
        seen.views = Some(1_000);
        assert!(reaches_enough(&seen, &settings));
        let mut known = hyderabad;
        known.followers = Some(5_000);
        assert!(reaches_enough(&known, &settings));
        assert!(reaches_enough(
            &fresh("Qwen released a new 7B model today"),
            &settings
        ));
    }

    #[tokio::test]
    async fn the_two_one_liners_are_not_worth_a_reply_and_a_clear_angle_is() {
        let skip = json!({"decision": "skip", "angle": "", "reason": "a mood line about a city"});
        for text in [
            "Hyderabad is inside me",
            "Indore I'm leaving outside of you",
        ] {
            let setup = Setup::new(skip.clone());
            let worth = verify::worth_replying(&setup.reader(), text, None)
                .await
                .unwrap();
            assert!(!worth.reply, "{text}");
            assert_eq!(worth.reason, "a mood line about a city");
        }
        // "reply" with no angle is still a skip: skip is the default.
        let vague = Setup::new(json!({"decision": "reply", "angle": "", "reason": ""}));
        let worth = verify::worth_replying(&vague.reader(), "Hyderabad is inside me", None)
            .await
            .unwrap();
        assert!(!worth.reply);
        let clear = Setup::new(json!({"decision": "reply", "angle": "the 7B size", "reason": ""}));
        let worth = verify::worth_replying(&clear.reader(), "Qwen released a new 7B model", None)
            .await
            .unwrap();
        assert_eq!((worth.reply, worth.reason.as_str()), (true, "the 7B size"));
    }

    /// A second reader that records which step each request was pinned to, and refuses a pinned
    /// request when told Flash is out.
    struct Pins {
        asked: Mutex<Vec<Option<String>>>,
        flash_down: bool,
        answers: Value,
    }

    #[async_trait]
    impl ModelClient for Pins {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let pin = request.pin.as_ref().map(|spec| format!("{}:{}", spec.provider.as_str(), spec.model));
            self.asked.lock().unwrap().push(pin.clone());
            if self.flash_down && pin.is_some() {
                return Err(ModelError::Unavailable("out of quota".to_owned()));
            }
            let events = [
                Ok(ChatEvent::TextDelta(self.answers.to_string())),
                Ok(ChatEvent::Done {
                    finish: FinishReason::Stop,
                    usage: None,
                }),
            ];
            Ok(Box::pin(stream::iter(events)))
        }
    }

    #[tokio::test]
    async fn worth_asks_flash_first_and_the_route_only_when_flash_cannot() {
        let skip = json!({"decision": "skip", "angle": "", "reason": "nothing to add"});
        let setup = Setup::new(skip.clone());
        let post = fresh(KALSHI);
        for (flash_down, expected) in [
            (false, vec![Some("gemini:gemini-3.5-flash")]),
            (true, vec![Some("gemini:gemini-3.5-flash"), None]),
        ] {
            let pins = Pins { asked: Mutex::new(Vec::new()), flash_down, answers: skip.clone() };
            let ctx = Ctx { model: &pins, ..setup.ctx() };
            let tick = not_worth_it(&ctx, &post).await.unwrap();
            assert!(matches!(tick, Some(Tick::Skipped { .. })), "{tick:?}");
            let asked = pins.asked.lock().unwrap().clone();
            let expected: Vec<Option<String>> = expected.into_iter().map(|step| step.map(str::to_owned)).collect();
            assert_eq!(asked, expected, "flash_down {flash_down}");
        }
    }

    #[test]
    fn the_first_worth_reader_is_never_claude() {
        assert!(!WORTH_FIRST.contains("claude"));
        assert!(!crate::providers::is_haiku(WORTH_FIRST));
        assert!(WORTH_FIRST.parse::<HopSpec>().is_ok());
    }

    const KALSHI: &str =
        "JUST IN: Southwest Airlines now has 111 planes equipped with SpaceX's Starlink";

    #[tokio::test]
    async fn a_bare_headline_with_nothing_to_add_is_not_worth_a_reply() {
        let skip = json!({"decision": "skip", "angle": "", "reason": "a bare number in a headline, nothing to add"});
        let setup = Setup::new(skip);
        let post = fresh(KALSHI);
        let tick = not_worth_it(&setup.ctx(), &post).await.unwrap();
        assert!(
            matches!(tick, Some(Tick::Skipped { ref why, .. }) if why.starts_with("worth")),
            "{tick:?}"
        );
        let rule = include_str!("../../prompts/worth.md");
        assert!(rule.contains("bare number or headline"));
    }

    #[tokio::test]
    async fn the_kalshi_awe_reply_is_skipped_and_a_specific_one_goes() {
        let post = fresh(KALSHI);
        let setup = Setup::new(answers(false, false));
        // His catchphrase is his own style; what fails is the empty awe.
        for text in [
            "111 planes is a crazy number",
            "Wadu heck 111 planes is a crazy number",
        ] {
            let awe = suggestions(&post, "reaction", text, &[]);
            let tick = setup.judge(&post, &awe).await;
            assert!(
                matches!(&tick, Tick::Skipped { why, .. } if why.starts_with("says_something")),
                "{text}: {tick:?}"
            );
        }
        let lost = Verdict {
            understood: Some(false),
            ..FITS
        };
        let confused = judged(
            &post,
            (
                "reaction",
                "barely an eighth of the fleet, curious how long the rest takes",
            ),
            &[],
            lost,
            Some(false),
        );
        let setup = Setup::new(answers(false, false));
        assert!(
            matches!(setup.judge(&post, &confused).await, Tick::Skipped { why, .. } if why.starts_with("judge_understood"))
        );
        let random = Verdict {
            sensible: Some(false),
            ..FITS
        };
        let odd = judged(
            &post,
            ("reaction", "Wadu heck airports are always packed"),
            &[],
            random,
            Some(false),
        );
        let setup = Setup::new(answers(false, false));
        assert!(
            matches!(setup.judge(&post, &odd).await, Tick::Skipped { why, .. } if why.starts_with("judge_sensible"))
        );
        let good = suggestions(
            &post,
            "reaction",
            "Wadu heck barely an eighth of the fleet, curious how long the rest takes",
            &[],
        );
        let setup = Setup::new(answers(false, false));
        let tick = setup.judge(&post, &good).await;
        assert!(!matches!(tick, Tick::Skipped { .. }), "{tick:?}");
    }

    #[test]
    fn a_judge_is_never_weaker_than_the_writer_and_a_light_one_never_judges() {
        const SONNET: &str = "relay:claude:sonnet";
        const OPUS: &str = "relay:claude:opus";
        const FLASH: &str = "gemini:gemini-3.5-flash";
        // With Sonnet writing, the judge is Opus: nothing else on a route is strong enough.
        assert!(weak_judge(Some(SONNET), Some(OPUS)).is_none());
        for weaker in [
            FLASH,
            "comma:gemini-web:Neon",
            "groq:openai/gpt-oss-120b",
            "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
            "gemini:gemini-3.1-flash-lite",
            "relay:claude:haiku",
        ] {
            let why = weak_judge(Some(SONNET), Some(weaker)).expect(weaker);
            assert!(
                why.contains(weaker) && why.contains(SONNET) && why.contains("left for you"),
                "{why}"
            );
        }
        // A light model never judges, whoever wrote (old ledger rows still name Haiku).
        for light in ["relay:claude:haiku", "gemini:gemini-3.1-flash-lite", "glm:glm-5.2"] {
            assert!(weak_judge(Some(FLASH), Some(light)).is_some(), "{light}");
            assert!(weak_judge(Some("gemini:gemini-3.1-flash-lite"), Some(light)).is_some());
        }
        // A full-size writer takes any full-size judge.
        assert!(weak_judge(Some(FLASH), Some("groq:openai/gpt-oss-120b")).is_none());
        assert!(weak_judge(Some(FLASH), Some(SONNET)).is_none());
        assert!(weak_judge(Some(FLASH), None).is_none());
    }

    #[test]
    fn the_no_judge_reason_reads_plainly() {
        let routers = format!(
            "no provider can take this request: {NO_JUDGE} relay:claude:sonnet could answer (relay:claude:opus rate limited; gemini:gemini-3.5-flash is too weak to judge it)"
        );
        let said = no_judge_words(&routers);
        assert!(said.starts_with(NO_JUDGE), "{said}");
        assert!(said.contains("relay:claude:opus rate limited") && said.ends_with("the reply is left for you"));
        assert_eq!(
            no_judge_words("Relay is not running"),
            "the judge could not run (Relay is not running); the reply is left for you"
        );
    }

    #[tokio::test]
    async fn no_judge_strong_enough_is_one_alert_and_a_wait_not_a_run_of_silent_skips() {
        let post = fresh("the smaller regional airports are packed this week");
        let setup = Setup::new(answers(false, false));
        setup.arm(&[&post.id]).await;
        let ctx = setup.ctx();
        assert_eq!(setup.store.autopilot_no_judge(Channel::Replies).await.unwrap(), None);
        let why = "no judge at least as strong as relay:claude:sonnet could answer (relay:claude:opus rate limited); the reply is left for you";
        let tick = no_judge(&ctx, &post, why.to_owned()).await.unwrap();
        assert!(
            matches!(&tick, Tick::Skipped { why: said, .. } if said.starts_with("judge_strength") && said.contains("relay:claude:opus rate limited")),
            "{tick:?}"
        );
        let alert = setup
            .store
            .autopilot_no_judge(Channel::Replies)
            .await
            .unwrap()
            .expect("the alert is up");
        assert_eq!((alert.left, alert.why.as_str()), (1, why));
        // The next pass writes nothing: it waits, and says why.
        let waiting = tick_at(&ctx, Utc::now()).await;
        assert!(
            matches!(waiting, Tick::Idle(why) if why.contains("no judge strong enough")),
            "{waiting:?}"
        );
        // A second one in the same spell counts up and keeps when the spell began.
        no_judge(&ctx, &post, why.to_owned()).await.unwrap();
        let again = setup.store.autopilot_no_judge(Channel::Replies).await.unwrap().unwrap();
        assert_eq!((again.left, again.since), (2, alert.since));
        // After the wait it tries again (here there is no fresh post to try).
        let later = tick_at(&ctx, Utc::now() + JUDGE_RETRY + TimeDelta::minutes(1)).await;
        assert!(
            !matches!(later, Tick::Idle(why) if why.contains("no judge strong enough")),
            "{later:?}"
        );
        // A judge strong enough answers: the alert comes down.
        let good = suggestions(
            &post,
            "reaction",
            "Wadu heck the smaller regional airports are packed",
            &[],
        );
        let _ = setup.judge_as(&post, &good).await;
        assert_eq!(setup.store.autopilot_no_judge(Channel::Replies).await.unwrap(), None);
    }

    async fn tick_at(ctx: &Ctx<'_>, now: DateTime<Utc>) -> Tick {
        tick(ctx, now).await.unwrap()
    }

    #[tokio::test]
    async fn the_replies_that_invented_an_airport_and_a_stay_fail_the_judge() {
        let cases = [
            (
                "Hyderabad is inside me",
                "Hyderabad airport baggage claim is always so chaotic",
                "an airport and a baggage claim",
            ),
            (
                "Indore I'm leaving outside of you",
                "Indore is honestly a great place to stay",
                "staying in Indore",
            ),
        ];
        for (text, reply, invented) in cases {
            let judge = Setup::new(json!({
                "post_sensitive": false,
                "replies": [{"index": 0, "claims": [], "fits": true, "noise": false, "invents": invented, "why": ""}]
            }));
            let judged = verify::judge_replies(&judge.reader(), text, &[reply], &[])
                .await
                .unwrap();
            let verdict = judged.replies[0].clone();
            assert_eq!(
                verdict.unsupported.as_deref(),
                Some(format!("brings in {invented}").as_str())
            );

            // And the autopilot's own judging turns that verdict into a skip, not a send.
            let post = one_liner("1", text, 4_000);
            let tick = judge
                .judge(&post, &judged_options(&post, reply, verdict))
                .await;
            assert!(matches!(tick, Tick::Skipped { .. }), "{tick:?}");
            assert!(judge.fake.requests.lock().unwrap().is_empty());
        }
        // A reply that stays inside the post reports nothing invented.
        let honest = Setup::new(json!({
            "post_sensitive": false,
            "replies": [{"index": 0, "claims": [], "fits": true, "noise": false, "invents": null, "why": ""}]
        }));
        let judged = verify::judge_replies(
            &honest.reader(),
            "Hyderabad is inside me",
            &["Inside you is a lot of city"],
            &[],
        )
        .await
        .unwrap();
        assert_eq!(judged.replies[0].unsupported, None);
    }

    /// One option judged as the verdict says.
    fn judged_options(post: &FreshPost, text: &str, verdict: Verdict) -> Suggestions {
        judged(post, ("reaction", text), &[], verdict, Some(false))
    }

    #[test]
    fn the_freshest_post_wins_over_a_big_one_whose_author_was_just_answered() {
        let now = Utc::now();
        let mut kalshi = fresh("Kalshi odds on the 2027 launch jump");
        kalshi.handle = "Kalshi".into();
        kalshi.views = Some(20_000);
        kalshi.replies = Some(0);
        kalshi.posted_at = now - TimeDelta::minutes(25);
        let mut small = fresh("Qwen released a new 7B model today");
        small.id = "501".into();
        small.views = Some(1_500);
        small.replies = Some(0);
        small.posted_at = now - TimeDelta::minutes(4);
        let answered = ["kalshi".to_owned(), "Kalshi".to_owned()];
        let picked = best_targets(vec![kalshi.clone(), small], now, &answered, 1);
        assert_eq!(picked[0].id, "501");
        let alone = best_targets(vec![kalshi], now, &[], 1);
        assert_eq!(alone[0].handle, "Kalshi");
    }

    #[tokio::test]
    async fn the_switch_and_pacing_stop_a_pass_before_any_post_is_read() {
        let mut setup = Setup::new(answers(false, false));
        setup
            .store
            .set_autopilot_off(Channel::Replies, true)
            .await
            .unwrap();
        assert!(
            matches!(tick(&setup.ctx(), Utc::now()).await.unwrap(), Tick::Off(why) if why == "switched off")
        );
        setup
            .store
            .set_autopilot_off(Channel::Replies, false)
            .await
            .unwrap();
        setup.settings.replies.enabled = false;
        assert!(matches!(
            tick(&setup.ctx(), Utc::now()).await.unwrap(),
            Tick::Off(_)
        ));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
    }

    /// The checks of the newest log row, by name.
    async fn newest_checks(setup: &Setup) -> Vec<Check> {
        setup.store.autopilot_log(1).await.unwrap().remove(0).checks
    }

    /// A different post by the same flagged account.
    fn post_numbered(id: &str) -> FreshPost {
        let mut post = fresh("Qwen released a new 7B model today");
        post.id = id.to_owned();
        post
    }

    async fn waiting(setup: &Setup) -> usize {
        setup
            .store
            .autopilot_waiting(Channel::Replies, Utc::now())
            .await
            .unwrap()
    }

    const OTHER: &str = "Running it quantized is what makes it fit a laptop GPU";

    #[tokio::test]
    async fn the_gap_stops_a_second_send_right_behind_the_first() {
        let mut setup = Setup::new(answers(false, false));
        // Several to one author a day, so only the pace is in the way.
        setup.settings.replies.per_author_per_day = 5;
        let first = post_numbered("500");
        let second = post_numbered("501");
        setup.arm(&["500", "501"]).await;
        assert!(matches!(
            setup
                .judge_as(&first, &suggestions(&first, "add", GOOD, &[]))
                .await,
            Tick::Sent { .. }
        ));
        let again = suggestions(&second, "take", OTHER, &[]);
        assert_eq!(
            setup.judge_as(&second, &again).await,
            Tick::Idle("too soon after the last reply")
        );
        assert_eq!(setup.fake.requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn quiet_hours_stop_a_send() {
        let mut setup = Setup::new(answers(false, false));
        // A window that does not hold this minute.
        let minute = (Utc::now() + TimeDelta::minutes(330)).hour() * 60;
        let (from, until) = if minute < 720 {
            ("13:00", "14:00")
        } else {
            ("02:00", "03:00")
        };
        setup.settings.replies.window_start = from.to_owned();
        setup.settings.replies.window_end = until.to_owned();
        let post = post_numbered("500");
        let tick = setup
            .judge(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert_eq!(tick, Tick::Idle("outside the sending hours"));
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        // In Draft, the same reply is written for him: the hours limit sends, not drafts.
        setup
            .store
            .set_autopilot_mode(Channel::Replies, ChannelMode::Draft)
            .await
            .unwrap();
        let tick = setup
            .judge_as(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert!(matches!(tick, Tick::Drafted { .. }), "{tick:?}");
    }

    #[tokio::test]
    async fn draft_mode_writes_only_inside_the_reading_hours() {
        let setup = Setup::new(answers(false, false));
        setup.arm(&["500"]).await;
        setup
            .store
            .set_autopilot_mode(Channel::Replies, ChannelMode::Draft)
            .await
            .unwrap();
        let noon = DateTime::parse_from_rfc3339("2026-12-13T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let window = |opens: &str, closes: &str| crate::engine::authors::Schedule {
            cadence: TimeDelta::minutes(20),
            opens: chrono::NaiveTime::parse_from_str(opens, "%H:%M").unwrap(),
            closes: chrono::NaiveTime::parse_from_str(closes, "%H:%M").unwrap(),
            zone: chrono::FixedOffset::east_opt(0).unwrap(),
        };
        let mut ctx = setup.ctx();
        ctx.reading = Some(window("02:00", "03:00"));
        assert_eq!(
            tick(&ctx, noon).await.unwrap(),
            Tick::Idle("outside the reading hours")
        );
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        // Inside the window the same pass gets past the hours check.
        ctx.reading = Some(window("11:00", "13:00"));
        assert_ne!(
            tick(&ctx, noon).await.unwrap(),
            Tick::Idle("outside the reading hours")
        );
    }

    #[tokio::test]
    async fn the_daily_cap_stops_a_send() {
        let mut setup = Setup::new(answers(false, false));
        setup.settings.replies.per_day = 1;
        setup.settings.replies.per_hour = 1;
        let first = post_numbered("500");
        setup.arm(&["500"]).await;
        assert!(matches!(
            setup
                .judge_as(&first, &suggestions(&first, "add", GOOD, &[]))
                .await,
            Tick::Sent { .. }
        ));
        // A whole pass stops before it reads a post.
        assert!(matches!(
            tick(&setup.ctx(), Utc::now()).await.unwrap(),
            Tick::Idle("the hour's replies are used")
        ));
        setup.settings.replies.per_hour = 5;
        setup.settings.replies.min_gap_minutes = 0;
        setup.settings.replies.max_gap_minutes = 0;
        assert!(matches!(
            tick(&setup.ctx(), Utc::now()).await.unwrap(),
            Tick::Idle("the day's replies are used")
        ));
        assert_eq!(setup.fake.requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn one_reply_to_an_author_a_day_and_the_second_is_a_draft() {
        let setup = Setup::new(answers(false, false));
        setup.arm(&["500", "501"]).await;
        let first = post_numbered("500");
        let second = post_numbered("501");
        setup
            .judge_as(&first, &suggestions(&first, "add", GOOD, &[]))
            .await;
        let tick = setup
            .judge_as(&second, &suggestions(&second, "take", OTHER, &[]))
            .await;
        assert!(matches!(tick, Tick::Drafted { .. }), "{tick:?}");
        assert_eq!(setup.fake.requests.lock().unwrap().len(), 1);
        let detail = setup.store.autopilot_log(1).await.unwrap().remove(0).detail;
        assert!(
            detail
                .unwrap()
                .contains("already replied to this author today")
        );
    }

    #[tokio::test]
    async fn an_account_without_the_auto_flag_only_gets_a_draft() {
        let setup = Setup::new(answers(false, false));
        let post = post_numbered("500");
        setup.arm(&["500"]).await;
        setup.flag("xenovacom", false).await;
        let tick = setup
            .judge_as(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert!(matches!(tick, Tick::Drafted { .. }), "{tick:?}");
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        let log = setup.store.autopilot_log(1).await.unwrap().remove(0);
        assert_eq!(log.status, "skipped");
        assert_eq!(log.text, GOOD);
        assert!(
            newest_checks(&setup)
                .await
                .iter()
                .any(|check| check.name == "approval")
        );
        // With no room for drafts, the post is not even looked at.
        let mut unflagged = post.clone();
        unflagged.auto_ok = false;
        let none = Vec::new();
        let pass = Pass {
            mode: ChannelMode::Auto,
            room: 0,
            sent: &none,
        };
        assert!(
            !eligible(&setup.ctx(), &unflagged, Utc::now(), pass)
                .await
                .unwrap()
        );
    }

    #[test]
    fn auto_reply_any_sends_an_unlisted_post_but_keeps_the_other_gates() {
        let none = Vec::new();
        let auto = Pass { mode: ChannelMode::Auto, room: 5, sent: &none };
        let now = Utc::now();
        let listed_only = ReplySettings::default();
        assert!(auto.why_not_auto(&listed_only, ("someone", false), now).is_some());
        let any = ReplySettings { auto_reply_any: true, ..ReplySettings::default() };
        assert_eq!(auto.why_not_auto(&any, ("someone", false), now), None);
        let draft = Pass { mode: ChannelMode::Draft, room: 5, sent: &none };
        assert!(draft.why_not_auto(&any, ("someone", false), now).is_some());
    }

    #[tokio::test]
    async fn a_mutual_without_the_auto_flag_still_only_gets_a_draft() {
        let setup = Setup::new(answers(false, false));
        let mut post = post_numbered("500");
        post.follows_me = true;
        setup.arm(&["500"]).await;
        setup.flag("xenovacom", false).await;
        setup
            .store
            .set_follows_me("xenovacom".into(), true)
            .await
            .unwrap();
        let tick = setup
            .judge_as(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert!(matches!(tick, Tick::Drafted { .. }), "{tick:?}");
        assert!(setup.fake.requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_search_flag_allows_an_untracked_author_only_while_it_is_on() {
        let setup = Setup::new(answers(false, false));
        let post = post_numbered("500");
        setup.arm(&["500"]).await;
        // The author is not watched at all: only the search can allow the post.
        let id = setup
            .store
            .call(|conn| {
                conn.execute("DELETE FROM niche_authors WHERE handle = 'xenovacom'", [])?;
                conn.execute(
                    "INSERT INTO x_searches (query, added_at, auto_reply) VALUES ('rust', '2026-12-01T00:00:00Z', 1)",
                    [],
                )?;
                let id = conn.last_insert_rowid();
                conn.execute("UPDATE reply_candidates SET via_search = ?1", [id])?;
                Ok(id)
            })
            .await
            .unwrap();
        let tick = setup
            .judge_as(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert!(matches!(tick, Tick::Sent { .. }), "{tick:?}");
        // Switch the search's flag off and the same post is only a draft.
        setup.store.set_search_auto(id, false).await.unwrap();
        assert!(!setup.store.auto_reply_allowed("500".into()).await.unwrap());
    }

    #[tokio::test]
    async fn a_search_flag_never_overrides_a_watched_account_switched_off() {
        let setup = Setup::new(answers(false, false));
        let post = post_numbered("500");
        setup.arm(&["500"]).await;
        // Like @sama: watched, switched off, and found by a search that is on.
        setup.flag("xenovacom", false).await;
        setup
            .store
            .call(|conn| {
                conn.execute(
                    "INSERT INTO x_searches (query, added_at, auto_reply) VALUES ('claude code', '2026-12-01T00:00:00Z', 1)",
                    [],
                )?;
                let id = conn.last_insert_rowid();
                conn.execute("UPDATE reply_candidates SET via_search = ?1", [id])?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(!setup.store.auto_reply_allowed("500".into()).await.unwrap());
        let tick = setup
            .judge_as(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert!(!matches!(tick, Tick::Sent { .. }), "{tick:?}");
        assert!(setup.fake.requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_reaction_is_a_draft_in_auto_and_other_kinds_are_sent() {
        let setup = Setup::new(answers(false, false));
        let post = post_numbered("500");
        let tick = setup
            .judge(&post, &suggestions(&post, "reaction", GOOD, &[]))
            .await;
        assert!(matches!(tick, Tick::Drafted { .. }), "{tick:?}");
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        for (id, kind) in [("501", "take"), ("502", "question")] {
            let setup = Setup::new(answers(false, false));
            let post = post_numbered(id);
            let text = if kind == "question" {
                "Does the 7B size fit a laptop GPU when quantized?"
            } else {
                GOOD
            };
            let tick = setup
                .judge(&post, &suggestions(&post, kind, text, &[]))
                .await;
            assert!(matches!(tick, Tick::Sent { .. }), "{kind}: {tick:?}");
        }
    }

    #[tokio::test]
    async fn a_post_by_ramxcodes_never_reaches_compose() {
        let setup = Setup::new(answers(false, false));
        setup
            .store
            .skip_author("ramxcodes".into(), true)
            .await
            .unwrap();
        let mut post = post_numbered("500");
        post.handle = "ramxcodes".to_owned();
        setup.arm(&["500"]).await;
        let none = Vec::new();
        let pass = Pass {
            mode: ChannelMode::Auto,
            room: 5,
            sent: &none,
        };
        assert!(
            !eligible(&setup.ctx(), &post, Utc::now(), pass)
                .await
                .unwrap()
        );
        // Even if something hands it to the press, the second check stops it.
        let tick = setup
            .judge_as(&post, &suggestions(&post, "add", GOOD, &[]))
            .await;
        assert!(
            matches!(&tick, Tick::Skipped { why, .. } if why.starts_with("never_reply")),
            "{tick:?}"
        );
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        // And Send now, which has no pacing of its own, refuses the same way.
        crate::engine::reply::tests::candidate(&setup.store, "77", 2).await;
        setup
            .store
            .call(|conn| {
                conn.execute(
                    "INSERT INTO skipped_authors (handle, added_at) VALUES ('xenovacom', '2026-12-01T00:00:00Z')",
                    [],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let send = SendCtx {
            store: &setup.store,
            hands: &setup.fake,
            handle: &setup.handle,
        };
        assert!(send_for_you(&send, "77", GOOD, None).await.is_err());
        assert!(setup.fake.requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn draft_mode_logs_approval_rows_and_stops_at_five_waiting() {
        let setup = Setup::new(answers(false, false));
        // Draft is the default mode.
        for number in 0..5 {
            let post = post_numbered(&format!("60{number}"));
            let tick = setup
                .judge_as(&post, &suggestions(&post, "add", GOOD, &[]))
                .await;
            assert!(matches!(tick, Tick::Drafted { .. }), "{number}: {tick:?}");
        }
        let log = setup.store.autopilot_log(10).await.unwrap();
        assert_eq!(log.len(), 5);
        for row in &log {
            assert_eq!(row.status, "skipped");
            assert!(row.checks.iter().any(|check| check.name == "approval"));
            assert_eq!(row.text, GOOD);
        }
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        assert_eq!(waiting(&setup).await, 5);
        // The sixth is not written, and a whole pass stops before it reads anything.
        let sixth = post_numbered("605");
        assert_eq!(
            setup
                .judge_as(&sixth, &suggestions(&sixth, "add", GOOD, &[]))
                .await,
            Tick::Idle("five drafts are waiting for you")
        );
        assert_eq!(
            tick(&setup.ctx(), Utc::now()).await.unwrap(),
            Tick::Idle("five drafts are waiting for you")
        );
        // Sending one of them (his Send) makes room again.
        crate::engine::reply::tests::candidate(&setup.store, "600", 2).await;
        let send = SendCtx {
            store: &setup.store,
            hands: &setup.fake,
            handle: &setup.handle,
        };
        send_for_you(&send, "600", GOOD, None).await.unwrap();
        assert_eq!(waiting(&setup).await, 4);
    }

    #[tokio::test]
    async fn a_dry_run_writes_the_dry_run_row_and_calls_nothing() {
        let setup = Setup::new(answers(false, false));
        let post = post_numbered("500");
        setup.arm(&["500"]).await;
        let tick = setup
            .judge_with(
                &crate::autopilot::DryHands,
                &post,
                &suggestions(&post, "add", GOOD, &[]),
            )
            .await;
        assert_eq!(
            tick,
            Tick::DryRun {
                post_id: "500".into()
            }
        );
        assert!(setup.fake.requests.lock().unwrap().is_empty());
        let log = setup.store.autopilot_log(5).await.unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].status, "skipped");
        let dry = log[0]
            .checks
            .iter()
            .find(|check| check.name == "dry_run")
            .unwrap();
        assert!(
            dry.detail
                .starts_with("would have replied under @xenovacom")
        );
        // No pause, and the post is not looked at again.
        let state = setup.store.autopilot_state(Channel::Replies).await.unwrap();
        assert!(state.paused.is_none());
        assert!(
            setup
                .store
                .autopilot_seen_parent("500".into())
                .await
                .unwrap()
        );
        // Send now is dry too.
        crate::engine::reply::tests::candidate(&setup.store, "77", 2).await;
        let send = SendCtx {
            store: &setup.store,
            hands: &crate::autopilot::DryHands,
            handle: &setup.handle,
        };
        assert!(matches!(
            send_for_you(&send, "77", GOOD, None).await,
            Err(SendError::Refused(why)) if why.starts_with("Dry run")
        ));
        assert!(
            setup
                .store
                .autopilot_state(Channel::Replies)
                .await
                .unwrap()
                .paused
                .is_none()
        );
    }
}
