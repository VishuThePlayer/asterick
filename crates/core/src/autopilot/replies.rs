//! The replies channel: answers a fresh post from a watched account on its own, only where every
//! check says it makes sense, at a pace that protects the account from mutes. Replies cannot be
//! scheduled on X, so this is the one place the autopilot presses a send control: Comma's Reply,
//! and only for a call that carries the replies token (see `grantFor` in Comma).

use chrono::{DateTime, TimeDelta, Utc};

use super::posts::blocked;
use super::{
    Channel, Check, Composed, Hands, HandsError, ReplyInput, Settings, first_failed, reader,
    reply_checks, reply_pacing, reply_request,
};
use crate::bridge::{BridgeClient, BridgeError};
use crate::engine::checks;
use crate::engine::reply::{self, ReplyError, Suggestions};
use crate::model::{Labelled, Lane, ModelClient, Purpose};
use crate::privacy;
use crate::skills::SkillLibrary;
use crate::store::{FreshPost, NewEntryOwned, OwnHandle, Store, StoreError};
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
    /// The press failed and the channel paused itself.
    Failed(String),
}

/// The fresh post to look at next: from a watched account, not being worked on by the user, not
/// looked at before, young enough. The most viewed first, as that is where a reply is read.
async fn pick(ctx: &Ctx<'_>, now: DateTime<Utc>) -> Result<Option<FreshPost>, StoreError> {
    let max_age = TimeDelta::minutes(ctx.settings.replies.max_age_minutes);
    let mut best: Option<FreshPost> = None;
    for post in ctx.store.fresh_posts(ctx.handle.clone()).await? {
        let age = now - post.posted_at;
        if post.suggest.is_some()
            || post.quote.is_some()
            || post.reply.is_some()
            || age > max_age
            || age < TimeDelta::zero()
            || ctx.store.autopilot_seen_parent(post.id.clone()).await?
        {
            continue;
        }
        if best
            .as_ref()
            .is_none_or(|top| post.views.unwrap_or(0) > top.views.unwrap_or(0))
        {
            best = Some(post);
        }
    }
    Ok(best)
}

/// One pass: sends at most one reply.
///
/// # Errors
/// The database failed.
/// Write rounds per post: a rejected reply is written twice more before the post is skipped (the
/// user's rule, 2026-12-12). Each round asks for fresh options.
const ROUNDS: u32 = 3;
/// Checks no rewrite can pass.
const UNFIXABLE: [&str; 5] = [
    "in_time",
    "understood",
    "not_sensitive",
    "one_per_thread",
    "target",
];

pub async fn tick(ctx: &Ctx<'_>, now: DateTime<Utc>) -> Result<Tick, StoreError> {
    let settings = &ctx.settings.replies;
    if let Some(why) = blocked(ctx.store, ctx.settings, Channel::Replies).await? {
        return Ok(Tick::Off(why));
    }
    let recent: Vec<DateTime<Utc>> = ctx
        .store
        .autopilot_replies_since(now - TimeDelta::hours(1))
        .await?
        .into_iter()
        .map(|(at, _)| at)
        .collect();
    if let Some(why) = reply_pacing(now, &recent, settings) {
        return Ok(Tick::Idle(why));
    }
    let Some(post) = pick(ctx, now).await? else {
        return Ok(Tick::Idle("no fresh post to look at"));
    };
    let candidate = ctx.store.candidate_post(post.id.clone()).await?;
    if candidate.as_ref().is_none_or(|stored| stored.is_reply) {
        return skipped(
            ctx,
            &post,
            "",
            vec![Check::new(
                "target",
                false,
                "it is a reply to someone, or no longer stored",
            )],
        )
        .await;
    }
    let thread_replied = ctx
        .store
        .replied_under(ctx.handle.clone(), post.id.clone())
        .await?;

    let writer = Labelled::new(ctx.model, Lane::Background, "Autopilot: writing a reply")
        .task(Purpose::Reply);
    for round in 1..=ROUNDS {
        let suggestions = match reply::suggest_for_candidate(
            &writer, ctx.http, ctx.bridge, ctx.store, ctx.skills, ctx.handle, &post.id,
        )
        .await
        {
            Ok(suggestions) => suggestions,
            Err(ReplyError::Bridge(error)) => return bridge_trouble(ctx, &error).await,
            Err(ReplyError::Write(error)) => {
                tracing::warn!(%error, post = post.id, "autopilot could not write a reply");
                return Ok(Tick::Idle("the reply writer could not run"));
            }
            Err(error) => {
                return skipped(
                    ctx,
                    &post,
                    "",
                    vec![Check::new("writer", false, error.to_string())],
                )
                .await;
            }
        };
        if let Some(tick) = judge(ctx, &post, &suggestions, thread_replied, round == ROUNDS).await?
        {
            return Ok(tick);
        }
        tracing::info!(post = post.id, round, "autopilot writes the reply again");
    }
    Ok(Tick::Idle("every round was rejected"))
}

/// A check the writer can fix by writing again; the others (too old, media it cannot see, a
/// sensitive post, already answered) skip the post at once.
fn rewritable(found: &[Check]) -> bool {
    first_failed(found).is_some_and(|check| !UNFIXABLE.contains(&check.name.as_str()))
}

async fn bridge_trouble(ctx: &Ctx<'_>, error: &BridgeError) -> Result<Tick, StoreError> {
    if error.is_wall() {
        let why = "X is showing its login page".to_owned();
        ctx.store
            .pause_autopilot(Channel::Replies, why.clone())
            .await?;
        return Ok(Tick::Failed(why));
    }
    // A busy or over-budget read, or Comma being away, is not the post's fault: try it again later.
    tracing::debug!(%error, "autopilot waits to read a thread");
    Ok(Tick::Idle("X cannot be read right now"))
}

/// `None` asks for another round: every option failed a check the writer can fix, and this was
/// not the last round.
async fn judge(
    ctx: &Ctx<'_>,
    post: &FreshPost,
    suggestions: &Suggestions,
    thread_replied: bool,
    last: bool,
) -> Result<Option<Tick>, StoreError> {
    let never = ctx.store.never_mention().await?;
    let recent = ctx.store.autopilot_recent_reply_texts(20).await?;
    let age = Utc::now() - post.posted_at;
    let mut first_try: Option<Vec<Check>> = None;
    let mut chosen: Option<(&str, Vec<Check>)> = None;
    for option in &suggestions.replies {
        let house_rules = checks::check_fixed(&option.text)
            .err()
            .map(|rejection| rejection.to_string())
            .or_else(|| privacy::violation(&option.text, &never));
        let found = reply_checks(
            &ReplyInput {
                reply: &option.text,
                kind: &option.kind,
                post_text: &post.text,
                notes: &suggestions.notes,
                age,
                thread_replied,
                copied_from: None,
                house_rules,
                recent_replies: &recent,
            },
            &ctx.settings.replies,
        );
        if first_failed(&found).is_none() {
            chosen = Some((option.text.as_str(), found));
            break;
        }
        first_try.get_or_insert(found);
    }
    let Some((text, mut found)) = chosen else {
        let found = first_try.unwrap_or_else(|| {
            vec![Check::new(
                "options",
                false,
                "every option failed the house rules or the fact check",
            )]
        });
        if !last && rewritable(&found) {
            return Ok(None);
        }
        return skipped(ctx, post, "", found).await.map(Some);
    };
    let text = text.to_owned();

    let reader_model =
        Labelled::new(ctx.model, Lane::Background, "Autopilot: second reader").task(Purpose::Check);
    let shown = format!("@{}: {}", post.handle, post.text);
    match reader::read_reply(&reader_model, &shown, &text).await {
        Ok(more) => found.extend(more),
        Err(error) => {
            tracing::warn!(%error, post = post.id, "autopilot's second reader could not answer");
            return Ok(Some(Tick::Idle("the second reader could not run")));
        }
    }
    if first_failed(&found).is_some() {
        if !last && rewritable(&found) {
            return Ok(None);
        }
        return skipped(ctx, post, &text, found).await.map(Some);
    }
    send(ctx, post, text, found).await.map(Some)
}

async fn skipped(
    ctx: &Ctx<'_>,
    post: &FreshPost,
    text: &str,
    found: Vec<Check>,
) -> Result<Tick, StoreError> {
    let why = first_failed(&found).map_or_else(
        || "it failed a check".to_owned(),
        |check| format!("{}: {}", check.name, check.detail),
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
            detail: Some(why.clone()),
        })
        .await?;
    Ok(Tick::Skipped {
        post_id: post.id.clone(),
        why,
    })
}

async fn send(
    ctx: &Ctx<'_>,
    post: &FreshPost,
    text: String,
    found: Vec<Check>,
) -> Result<Tick, StoreError> {
    // The wait for the models took time: the post must still be fresh, and pacing must still allow it.
    let now = Utc::now();
    let max_age = TimeDelta::minutes(ctx.settings.replies.max_age_minutes);
    if now - post.posted_at > max_age {
        return Ok(Tick::Idle(
            "the post got too old while the reply was checked",
        ));
    }
    let recent: Vec<DateTime<Utc>> = ctx
        .store
        .autopilot_replies_since(now - TimeDelta::hours(1))
        .await?
        .into_iter()
        .map(|(at, _)| at)
        .collect();
    if let Some(why) = reply_pacing(now, &recent, &ctx.settings.replies) {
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
    match ctx.hands.compose(reply_request(&post.id, &text)).await {
        Ok(Composed { sent: true, .. }) => {
            ctx.store
                .autopilot_reply_sent(log, post.id.clone(), text)
                .await?;
            tracing::info!(post = post.id, handle = post.handle, "autopilot replied");
            Ok(Tick::Sent {
                post_id: post.id.clone(),
            })
        }
        Ok(composed) if composed.note.contains("stayed open") => {
            // Pressed, but X did not close the composer: it may have gone out. Look for it, and
            // pause, since a reply that did not close may mean X is refusing them.
            ctx.store
                .autopilot_reply_sent(log, post.id.clone(), text)
                .await?;
            let why = format!("X did not confirm the reply: {}", composed.note);
            ctx.store
                .pause_autopilot(Channel::Replies, why.clone())
                .await?;
            Ok(Tick::Failed(why))
        }
        Ok(composed) => fail(ctx, log, composed.note).await,
        Err(HandsError::Wall) => fail(ctx, log, "X is showing its login page".to_owned()).await,
        Err(HandsError::Other(error)) => fail(ctx, log, error).await,
    }
}

async fn fail(ctx: &Ctx<'_>, log: i64, why: String) -> Result<Tick, StoreError> {
    ctx.store.autopilot_failed(log, why.clone()).await?;
    ctx.store
        .pause_autopilot(Channel::Replies, format!("sending a reply failed: {why}"))
        .await?;
    Ok(Tick::Failed(why))
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;
    use chrono::Utc;
    use futures_util::stream;
    use serde_json::{Value, json};

    use super::*;
    use crate::autopilot::ReplySettings;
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

    const GOOD: &str = "the 7B size is what makes it usable on a laptop GPU";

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
        }
    }

    fn suggestions(post: &FreshPost, kind: &str, text: &str, notes: &[&str]) -> Suggestions {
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
            }],
            rejected: Vec::new(),
            notes: notes.iter().map(|note| (*note).to_owned()).collect(),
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

        fn ctx(&self) -> Ctx<'_> {
            Ctx {
                model: &self.model,
                store: &self.store,
                hands: &self.fake,
                bridge: &self.bridge,
                http: &self.http,
                skills: &self.skills,
                handle: &self.handle,
                settings: &self.settings,
            }
        }

        async fn judge(&self, post: &FreshPost, suggestions: &Suggestions) -> Tick {
            judge(&self.ctx(), post, suggestions, false, true)
                .await
                .unwrap()
                .unwrap()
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
        assert!(
            log[0]
                .checks
                .iter()
                .any(|check| check.name == "reader_adds")
        );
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
        // The second reader calls it spam, or the post sensitive.
        let setup = Setup::new(answers(true, false));
        let good = suggestions(&post, "add", GOOD, &[]);
        assert!(
            matches!(setup.judge(&post, &good).await, Tick::Skipped { why, .. } if why.starts_with("reader_spam"))
        );
        let setup = Setup::new(answers(false, true));
        assert!(
            matches!(setup.judge(&post, &good).await, Tick::Skipped { why, .. } if why.starts_with("reader_sensitive"))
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
}
