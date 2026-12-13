//! The search watch: saved X searches run on a schedule, and the fresh posts they find become
//! reply candidates like a watched account's (same freshness limit, velocity score, per-author
//! penalty and checks, all of which sit after the candidates). Nothing here replies or posts.
//!
//! Two backends run a search. `web` asks Comma for X's own search, in his logged-in browser, as a
//! paced read counted against the read budget. `xai` asks xAI's X Search tool, billed per post
//! fetched and held to a daily cap. When the web path fails twice in a row the watch uses xAI,
//! if its key is set, and tries the web path again after [`WEB_RETRY`].

use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};

use crate::bridge::{BridgeClient, BridgeError, XRead};
use crate::engine::authors;
use crate::store::{NewCall, Outcome, OwnHandle, ReadPurpose, Store, StoreError};
use crate::xai::{self, KEY_ENV, Mode, XaiClient, XaiError};
use crate::xlab::{SEARCH_PAGE_PREFIX, Timeline};

/// The web path is tried again this long after it gave way to xAI.
const WEB_RETRY: TimeDelta = TimeDelta::hours(3);
/// Failures of the web path in a row before xAI takes over.
const WEB_FAILURES: u32 = 2;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    #[default]
    Web,
    Xai,
}

/// `[x_search]` in `asterick.toml`.
#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub enabled: bool,
    /// `web` (his own browser through Comma) or `xai` (xAI's X Search tool).
    pub backend: Backend,
    /// Minutes between runs of one search.
    pub every_minutes: i64,
    /// Posts asked for in one run.
    pub per_call: u32,
    /// Posts xAI may fetch in 24 hours, which is what it bills.
    pub daily_post_cap: u32,
    /// The xAI model that runs the tool.
    pub model: String,
    /// The searches saved the first time Asterick runs, with X's own operators.
    pub queries: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            backend: Backend::Web,
            every_minutes: 20,
            per_call: 40,
            daily_post_cap: 1_500,
            model: "grok-4.7".to_owned(),
            queries: [
                "local llm min_faves:20 lang:en",
                "ollama OR llama.cpp OR mlx min_faves:15 lang:en",
                "claude code min_faves:30 lang:en",
                "ai agents min_faves:50 lang:en",
                "rust lang:en min_faves:20",
                "crypto min_faves:100 lang:en",
            ]
            .map(str::to_owned)
            .to_vec(),
        }
    }
}

/// Why the watch is not running, for Setup.
#[must_use]
pub fn off_reason(settings: &Settings, xai_key_set: bool) -> Option<String> {
    if !settings.enabled {
        Some("Switched off in asterick.toml ([x_search] enabled = false).".to_owned())
    } else if settings.backend == Backend::Xai && !xai_key_set {
        Some(format!(
            "The xAI backend needs {KEY_ENV}, which is not set, so searches are off. Create an API key at console.x.ai (it needs a payment method), set it as a user environment variable and restart Asterick."
        ))
    } else {
        None
    }
}

/// Shown in Setup when X refuses the web search for a reason we will not work around.
pub const X_BLOCKED: &str = "X now requires a request header we don't forge. Web search is off; add an xAI key (XAI_API_KEY) to use the xAI backend.";

/// Whether a web-search failure from Comma means X demands something we do not send: it names
/// the `x-client-transaction-id` header, or answered 400, 403 or 404 to the search itself (Comma
/// has already read X's scripts again and retried once by then). A login wall is not this.
#[must_use]
pub fn blocked_by_x(error: &str) -> Option<&'static str> {
    let error = error.to_ascii_lowercase();
    let refused = ["400", "403", "404"]
        .iter()
        .any(|code| error.contains(&format!("x answered {code} to the search")));
    (error.contains("x-client-transaction-id") || refused).then_some(X_BLOCKED)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Idle {
    /// The reply loop is switched off, so nothing it would feed is made.
    ReplyLoopOff,
    /// The reading window (`[reply_first]`) is closed: the search watch reads only inside it.
    OutsideHours,
    /// X showed a wall to the reply loop recently.
    Paused,
    NothingDue,
    /// The read budget or the daily xAI cap is spent.
    OverBudget,
    /// xAI is the backend and its key is not set.
    NoKey,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    Idle(Idle),
    Ran {
        query: String,
        backend: Backend,
        posts: usize,
        candidates: usize,
    },
    Failed {
        query: String,
        reason: String,
    },
}

pub struct Watch {
    settings: Settings,
    bridge: BridgeClient,
    xai: Option<XaiClient>,
    web_failures: u32,
    web_retry_at: Option<DateTime<Utc>>,
    /// The reading window; `None` reads at any hour.
    reading: Option<authors::Schedule>,
}

impl Watch {
    #[must_use]
    pub fn new(settings: Settings, bridge: BridgeClient, xai: Option<XaiClient>) -> Self {
        Self {
            settings,
            bridge,
            xai,
            web_failures: 0,
            web_retry_at: None,
            reading: None,
        }
    }

    /// Reads only inside `reading`'s hours.
    #[must_use]
    pub fn within(mut self, reading: authors::Schedule) -> Self {
        self.reading = Some(reading);
        self
    }

    fn backend(&self, now: DateTime<Utc>) -> Backend {
        let fallen_back = self.web_failures >= WEB_FAILURES
            && self.xai.is_some()
            && self.web_retry_at.is_some_and(|at| now < at);
        if self.settings.backend == Backend::Xai || fallen_back {
            Backend::Xai
        } else {
            Backend::Web
        }
    }

    /// One tick: runs the search whose turn it is, if the watch may run now.
    ///
    /// # Errors
    /// The database failed.
    pub async fn run_next(
        &mut self,
        store: &Store,
        own: &OwnHandle,
        now: DateTime<Utc>,
    ) -> Result<Step, StoreError> {
        if authors::is_switched_off(store).await? {
            return Ok(Step::Idle(Idle::ReplyLoopOff));
        }
        if self.reading.is_some_and(|window| !window.is_open(now)) {
            return Ok(Step::Idle(Idle::OutsideHours));
        }
        let backend = self.backend(now);
        if backend == Backend::Xai && self.xai.is_none() {
            return Ok(Step::Idle(Idle::NoKey));
        }
        if backend == Backend::Web && authors::pause_now(store).await? != authors::Pause::Running {
            return Ok(Step::Idle(Idle::Paused));
        }
        if backend == Backend::Xai
            && store.xai_fetched_today(now).await?.0 >= self.settings.daily_post_cap
        {
            return Ok(Step::Idle(Idle::OverBudget));
        }
        let Some(search) = store.due_search(now).await? else {
            return Ok(Step::Idle(Idle::NothingDue));
        };
        let found = match backend {
            Backend::Web => self.run_web(&search.query).await,
            Backend::Xai => self.run_xai(store, &search.query, now).await,
        };
        match found {
            Ok(mut timeline) => {
                if backend == Backend::Web {
                    self.web_failures = 0;
                }
                timeline.page = format!("{SEARCH_PAGE_PREFIX}{}", search.query);
                let read = store
                    .record_search_page(search.id, timeline, own.clone())
                    .await?;
                if !read.authors.is_empty() {
                    store
                        .suggest_authors(
                            read.authors,
                            format!("found by the search \"{}\"", search.query),
                            own.clone(),
                        )
                        .await?;
                }
                Ok(Step::Ran {
                    query: search.query,
                    backend,
                    posts: read.posts,
                    candidates: read.candidates,
                })
            }
            Err(Failure::OverBudget) => Ok(Step::Idle(Idle::OverBudget)),
            Err(Failure::Failed(reason)) => {
                if backend == Backend::Web {
                    self.web_failures += 1;
                    if self.web_failures == WEB_FAILURES {
                        self.web_retry_at = Some(now + WEB_RETRY);
                    }
                }
                store.search_failed(search.id, reason.clone(), now).await?;
                Ok(Step::Failed {
                    query: search.query,
                    reason,
                })
            }
        }
    }

    async fn run_web(&self, query: &str) -> Result<Timeline, Failure> {
        let read = XRead::scheduled(ReadPurpose::Search);
        match self
            .bridge
            .search(read, query, true, self.settings.per_call)
            .await
        {
            Ok(timeline) if timeline.stopped_by_wall => {
                Err(Failure::Failed("X showed a wall".to_owned()))
            }
            Ok(timeline) => Ok(timeline),
            Err(BridgeError::OverBudget(_)) => Err(Failure::OverBudget),
            Err(error) => Err(Failure::Failed(
                blocked_by_x(&error.to_string())
                    .map_or_else(|| error.to_string(), |_| X_BLOCKED.to_owned()),
            )),
        }
    }

    async fn run_xai(
        &self,
        store: &Store,
        query: &str,
        now: DateTime<Utc>,
    ) -> Result<Timeline, Failure> {
        let Some(client) = &self.xai else {
            return Err(Failure::Failed(format!("{KEY_ENV} is not set")));
        };
        let started = std::time::Instant::now();
        let result = client
            .search(query, Mode::Latest, self.settings.per_call, now)
            .await;
        let call = NewCall {
            provider: "xai",
            model: client.model().to_owned(),
            task: "x_search",
            key: KEY_ENV.to_owned(),
            outcome: outcome_of(&result),
            latency_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            step: None,
        };
        let id = store.record_call(call).await?;
        let found = result.map_err(|error| Failure::Failed(error.to_string()))?;
        store
            .set_call_fetched(id, found.posts_fetched, found.profiles_fetched)
            .await?;
        Ok(Timeline {
            page: String::new(),
            via: Some("xai".to_owned()),
            captured_at: now,
            profile_followers: None,
            stopped_by_wall: false,
            posts: found.posts,
        })
    }
}

enum Failure {
    OverBudget,
    Failed(String),
}

impl From<StoreError> for Failure {
    fn from(error: StoreError) -> Self {
        Self::Failed(error.to_string())
    }
}

fn outcome_of(result: &Result<xai::Found, XaiError>) -> Outcome {
    match result {
        Ok(_) => Outcome::Ok,
        Err(XaiError::Status { status: 429, .. }) => Outcome::RateLimited,
        Err(XaiError::Status { status, .. }) if *status >= 500 => Outcome::ServerError,
        Err(XaiError::Transport(error)) if error.is_timeout() => Outcome::Timeout,
        Err(XaiError::Transport(error)) if error.is_connect() => Outcome::Down,
        Err(_) => Outcome::Error,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use wiremock::matchers::method;
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;

    const EPOCH_MS: i64 = 1_288_834_974_657;

    /// A status id made `minutes` before `now`.
    fn id_at(now: DateTime<Utc>, minutes: i64) -> String {
        (((now - TimeDelta::minutes(minutes)).timestamp_millis() - EPOCH_MS) << 22).to_string()
    }

    fn xai_answer(now: DateTime<Utc>, posts_fetched: u64) -> Value {
        let posts = json!([
            { "id": id_at(now, 5), "handle": "alice", "name": "Alice", "text": "Qwen on a laptop",
              "likes": 40, "views": 3000, "replies": 2, "followers": 9000 },
            { "id": id_at(now, 6), "handle": "alice", "text": "a second post by alice" },
            { "id": id_at(now, 200), "handle": "bob", "text": "too old to answer" },
            { "id": id_at(now, 3), "handle": "tiny", "text": "few followers", "followers": 40 }
        ]);
        json!({
            "output": [{ "type": "message", "content": [{ "text": posts.to_string() }] }],
            "usage": { "server_side_tool_usage_details": { "x_posts_fetched": posts_fetched } }
        })
    }

    async fn xai_server(body: Value) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(&server)
            .await;
        server
    }

    fn settings(backend: Backend, cap: u32) -> Settings {
        Settings {
            backend,
            daily_post_cap: cap,
            queries: vec!["rust lang:en min_faves:20".to_owned()],
            ..Settings::default()
        }
    }

    async fn watch(server: &MockServer, backend: Backend, cap: u32) -> (Watch, Store) {
        let store = Store::open_in_memory().unwrap();
        store
            .seed_searches(vec!["rust lang:en min_faves:20".to_owned()], 20)
            .await
            .unwrap();
        let bridge = BridgeClient::new(reqwest::Client::new(), "http://127.0.0.1:1");
        let client = XaiClient::new(reqwest::Client::new(), &server.uri(), "key", "grok-4.7");
        (
            Watch::new(settings(backend, cap), bridge, Some(client)),
            store,
        )
    }

    #[tokio::test]
    async fn an_xai_run_makes_candidates_records_its_cost_and_suggests_the_author() {
        // Ahead of the clock, so a search saved a moment ago is due even on a slow machine.
        let now = Utc::now() + TimeDelta::minutes(10);
        let server = xai_server(xai_answer(now, 30)).await;
        let (mut watch, store) = watch(&server, Backend::Xai, 1_500).await;
        let step = watch.run_next(&store, &"me".into(), now).await.unwrap();
        // alice's two posts keep their place as one author's candidates; bob is too old and
        // tiny is under 500 followers.
        assert_eq!(
            step,
            Step::Ran {
                query: "rust lang:en min_faves:20".into(),
                backend: Backend::Xai,
                posts: 2,
                candidates: 2
            }
        );
        let fresh = store.fresh_posts("me".into()).await.unwrap();
        assert_eq!(fresh.len(), 2);
        assert!(fresh.iter().all(|post| post.handle == "alice"));
        assert_eq!(store.xai_fetched_today(now).await.unwrap(), (30, 0));
        let search = &store.searches().await.unwrap()[0];
        assert_eq!(
            (search.runs, search.posts_found, search.candidates_made),
            (1, 2, 2)
        );
        let panel = store.authors_panel("me".into()).await.unwrap();
        assert!(
            panel
                .suggested
                .iter()
                .any(|author| author.handle == "alice")
        );
        // Seen through a search, and young: it counts in the search column.
        let by = store
            .fresh_by_source(now + TimeDelta::minutes(1))
            .await
            .unwrap();
        assert!(by.search > 0.0 && by.watched == 0.0 && by.feed == 0.0);
        // Not due again for a gap.
        let again = watch.run_next(&store, &"me".into(), now).await.unwrap();
        assert_eq!(again, Step::Idle(Idle::NothingDue));
    }

    #[tokio::test]
    async fn a_skipped_author_never_becomes_a_candidate_or_a_suggestion_from_any_source() {
        let now = Utc::now() + TimeDelta::minutes(10);
        let server = xai_server(xai_answer(now, 30)).await;
        let (mut watch, store) = watch(&server, Backend::Xai, 1_500).await;
        store
            .sync_config_skips(vec!["@Alice".to_owned()])
            .await
            .unwrap();
        // Matched whatever the case, and the account cannot be added to the watched list.
        assert!(store.add_author("alice".into(), "me".into()).await.is_err());
        let step = watch.run_next(&store, &"me".into(), now).await.unwrap();
        let Step::Ran {
            posts, candidates, ..
        } = step
        else {
            panic!("{step:?}");
        };
        assert_eq!((posts, candidates), (2, 0));
        assert!(store.fresh_posts("me".into()).await.unwrap().is_empty());
        let panel = store.authors_panel("me".into()).await.unwrap();
        assert!(panel.suggested.is_empty());

        // From asterick.toml the entry stays; one added on the page can be removed.
        assert!(store.unskip_author("alice".into()).await.is_err());
        store.skip_author("bob".into(), false).await.unwrap();
        store.unskip_author("bob".into()).await.unwrap();
        assert_eq!(store.skipped_authors().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn skipping_an_author_hides_the_candidates_already_found() {
        let now = Utc::now() + TimeDelta::minutes(10);
        let server = xai_server(xai_answer(now, 30)).await;
        let (mut watch, store) = watch(&server, Backend::Xai, 1_500).await;
        watch.run_next(&store, &"me".into(), now).await.unwrap();
        let fresh = store.fresh_posts("me".into()).await.unwrap();
        assert_eq!(fresh.len(), 2);
        let id = fresh[0].id.clone();
        store.skip_author("ALICE".into(), false).await.unwrap();
        // The list, the fetch behind every suggestion, quote and send, all refuse.
        assert!(store.fresh_posts("me".into()).await.unwrap().is_empty());
        assert!(store.candidate_post(id).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn the_daily_cap_stops_xai_runs_before_a_call_is_made() {
        // Ahead of the clock, so a search saved a moment ago is due even on a slow machine.
        let now = Utc::now() + TimeDelta::minutes(10);
        let server = xai_server(xai_answer(now, 100)).await;
        let (mut watch, store) = watch(&server, Backend::Xai, 100).await;
        assert!(matches!(
            watch.run_next(&store, &"me".into(), now).await.unwrap(),
            Step::Ran { .. }
        ));
        // 100 fetched is the cap: the next due run waits for the day to move on.
        let later = now + TimeDelta::minutes(25);
        let step = watch.run_next(&store, &"me".into(), later).await.unwrap();
        assert_eq!(step, Step::Idle(Idle::OverBudget));
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
        let tomorrow = now + TimeDelta::hours(25);
        assert!(matches!(
            watch
                .run_next(&store, &"me".into(), tomorrow)
                .await
                .unwrap(),
            Step::Ran { .. }
        ));
    }

    #[tokio::test]
    async fn without_a_key_the_xai_backend_is_off_and_says_why() {
        let store = Store::open_in_memory().unwrap();
        store
            .seed_searches(vec!["rust".to_owned()], 20)
            .await
            .unwrap();
        let bridge = BridgeClient::new(reqwest::Client::new(), "http://127.0.0.1:1");
        let mut watch = Watch::new(settings(Backend::Xai, 1_500), bridge, None);
        let step = watch
            .run_next(&store, &"me".into(), Utc::now())
            .await
            .unwrap();
        assert_eq!(step, Step::Idle(Idle::NoKey));
        let why = off_reason(&settings(Backend::Xai, 1_500), false).unwrap();
        assert!(why.contains("XAI_API_KEY"), "{why}");
        assert_eq!(off_reason(&settings(Backend::Xai, 1_500), true), None);
        assert_eq!(off_reason(&settings(Backend::Web, 1_500), false), None);
    }

    #[test]
    fn x_demanding_a_header_is_told_apart_from_a_wall() {
        for blocked in [
            "browser tool failed: X answered 404 to the search",
            "browser tool failed: X answered 403 to the search",
            "browser tool failed: X answered 400 to the search",
            "X says: missing x-Client-Transaction-Id header",
        ] {
            assert_eq!(blocked_by_x(blocked), Some(X_BLOCKED), "{blocked}");
        }
        for other in [
            "X showed a wall",
            "X refused the session (403): login wall",
            "X rate limit exceeded (429)",
            "X answered 500 to the search",
            "browser bridge unreachable: connection refused",
        ] {
            assert_eq!(blocked_by_x(other), None, "{other}");
        }
    }

    #[tokio::test]
    async fn a_blocked_web_search_stores_the_plain_message() {
        let now = Utc::now() + TimeDelta::minutes(10);
        let comma = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "text": "X answered 404 to the search", "isError": true
            })))
            .mount(&comma)
            .await;
        let store = Store::open_in_memory().unwrap();
        store
            .seed_searches(vec!["rust".to_owned()], 20)
            .await
            .unwrap();
        let bridge = BridgeClient::new(reqwest::Client::new(), comma.uri());
        let mut watch = Watch::new(settings(Backend::Web, 1_500), bridge, None);
        let step = watch.run_next(&store, &"me".into(), now).await.unwrap();
        assert!(matches!(step, Step::Failed { ref reason, .. } if reason == X_BLOCKED));
        let search = &store.searches().await.unwrap()[0];
        assert_eq!(search.last_error.as_deref(), Some(X_BLOCKED));
    }

    #[tokio::test]
    async fn the_search_watch_reads_only_inside_the_reading_hours() {
        // Noon, far enough ahead that a saved search is due, and clear of midnight.
        let now = DateTime::parse_from_rfc3339("2030-01-01T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let server = xai_server(xai_answer(now, 30)).await;
        let (watch, store) = watch(&server, Backend::Xai, 1_500).await;
        let local = now.time();
        let window = |opens: chrono::NaiveTime, closes: chrono::NaiveTime| authors::Schedule {
            cadence: TimeDelta::minutes(20),
            opens,
            closes,
            zone: chrono::FixedOffset::east_opt(0).unwrap(),
        };
        // A window that closed an hour ago: nothing is read, and the search stays due.
        let hour = TimeDelta::hours(1);
        let mut closed = watch.within(window(local - TimeDelta::hours(3), local - hour));
        assert_eq!(
            closed.run_next(&store, &"me".into(), now).await.unwrap(),
            Step::Idle(Idle::OutsideHours)
        );
        assert!(store.due_search(now).await.unwrap().is_some());
        // One that holds the moment lets it run.
        closed.reading = Some(window(local - hour, local + hour));
        assert!(matches!(
            closed.run_next(&store, &"me".into(), now).await.unwrap(),
            Step::Ran { .. }
        ));
    }

    #[tokio::test]
    async fn the_web_path_runs_through_comma_and_two_failures_fall_back_to_xai() {
        // Ahead of the clock, so a search saved a moment ago is due even on a slow machine.
        let now = Utc::now() + TimeDelta::minutes(10);
        let comma = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "text": "X showed a login wall", "isError": true
            })))
            .mount(&comma)
            .await;
        let xai = xai_server(xai_answer(now, 10)).await;
        let store = Store::open_in_memory().unwrap();
        store
            .seed_searches(vec!["rust".to_owned()], 20)
            .await
            .unwrap();
        let bridge = BridgeClient::new(reqwest::Client::new(), comma.uri());
        let client = XaiClient::new(reqwest::Client::new(), &xai.uri(), "key", "grok-4.7");
        let mut watch = Watch::new(settings(Backend::Web, 1_500), bridge, Some(client));
        // A failed run backs the search off: the gap doubles from 20 to 40 minutes.
        assert!(matches!(
            watch.run_next(&store, &"me".into(), now).await.unwrap(),
            Step::Failed { .. }
        ));
        let search = &store.searches().await.unwrap()[0];
        assert_eq!(search.gap_minutes, 40);
        assert_eq!(watch.backend(now), Backend::Web);
        watch.web_failures = WEB_FAILURES;
        watch.web_retry_at = Some(now + WEB_RETRY);
        assert_eq!(watch.backend(now), Backend::Xai);
        assert_eq!(watch.backend(now + WEB_RETRY), Backend::Web);
    }
}
