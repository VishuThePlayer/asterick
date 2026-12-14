//! Client for Comma, the browser extension, reached through the job engine's `/v1/comma/call`.

use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::{Mutex, watch};
use tokio::time::Instant;

use crate::store::{ReadLog, ReadMeter, ReadOutcome, ReadPurpose, Store};
use crate::xlab::Timeline;

/// The job engine treats a state-changing call without `x-asterick: 1` as a cross-site request,
/// so every call to it goes through this.
pub fn for_job_engine(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    request.header("x-asterick", "1")
}

#[derive(Debug, thiserror::Error)]
pub enum BridgeError {
    #[error("browser bridge unreachable: {0}")]
    Transport(#[from] reqwest::Error),
    #[error("browser tool failed: {0}")]
    Tool(String),
    #[error("unexpected browser tool output: {0}")]
    Decode(#[from] serde_json::Error),
    #[error("{0}")]
    OverBudget(String),
}

/// Lower-case pieces of a failure that says the way to the browser broke for a moment (a reload of
/// the extension, a restart of the job engine, a dropped connection), not that the page is bad.
pub const TEMPORARY_MARKERS: &[&str] = &[
    "failed to fetch",
    "fast path unavailable",
    "fetch failed",
    "networkerror",
    "network error",
    "bridge unreachable",
    "connection refused",
    "connection reset",
    "connection closed",
    "timed out",
    "extension not connected",
    "no extension connected",
    "extension is not connected",
    "econnrefused",
    "econnreset",
];

/// Whether a read's failure text is one of the temporary kind: retry soon, never count it against
/// the account.
#[must_use]
pub fn looks_temporary(text: &str) -> bool {
    let lowered = text.to_lowercase();
    TEMPORARY_MARKERS
        .iter()
        .any(|marker| lowered.contains(marker))
}

impl BridgeError {
    /// The failure is the bridge's, for now, and says nothing about the page.
    #[must_use]
    pub fn is_temporary(&self) -> bool {
        match self {
            Self::Transport(_) => true,
            Self::Tool(text) => looks_temporary(text),
            Self::Decode(_) | Self::OverBudget(_) => false,
        }
    }
}

#[derive(Deserialize)]
struct Reply {
    text: String,
    #[serde(default, rename = "isError")]
    is_error: bool,
}

/// Longer than the slowest browser tool (an X read waiting its turn behind another, then
/// scrolling), so a hung call is cut off instead of holding the caller forever.
const CALL_TIMEOUT: Duration = Duration::from_secs(160);
const PING_TIMEOUT: Duration = Duration::from_secs(5);

/// The extension spaces X reads 30 s apart; a little slack avoids queueing there.
const X_READ_SPACING: Duration = Duration::from_secs(32);

/// The user lifted the daily read budget on 2026-12-12: the 32 s spacing between reads is the real
/// pace (at most about 2,700 a day). These ceilings only stop a runaway loop from reading all day.
/// Reads nobody pressed a button for stop at this many in 24 hours, leaving room for the user's own.
pub const SCHEDULED_READS_PER_DAY: u32 = 1_200;
/// No X read at all, whoever asked, past this many in 24 hours.
pub const READS_PER_DAY: u32 = 1_500;

/// Why an X read is made and who asked for it. Reads the user asked for go ahead of scheduled
/// ones and may use the budget they leave.
#[derive(Debug, Clone, Copy)]
pub struct XRead {
    pub purpose: ReadPurpose,
    pub by_user: bool,
}

impl XRead {
    #[must_use]
    pub fn scheduled(purpose: ReadPurpose) -> Self {
        Self {
            purpose,
            by_user: false,
        }
    }

    #[must_use]
    pub fn by_user(purpose: ReadPurpose) -> Self {
        Self {
            purpose,
            by_user: true,
        }
    }
}

/// Counts a user read from the moment it is asked for until it is answered.
struct WaitingUser(Arc<watch::Sender<usize>>);

impl Drop for WaitingUser {
    fn drop(&mut self) {
        self.0.send_modify(|waiting| *waiting -= 1);
    }
}

/// A named caller of Comma. Each name gets its own browser tab, and Comma runs one call at a
/// time per name, so two callers never move each other's page.
#[derive(Clone)]
pub struct BridgeClient {
    http: reqwest::Client,
    endpoint: Arc<str>,
    client: &'static str,
    /// When the last X read was sent. Shared by every clone, so all callers take turns.
    last_x_read: Arc<Mutex<Option<Instant>>>,
    /// How many reads the user asked for are not answered yet.
    waiting_users: Arc<watch::Sender<usize>>,
    /// Where every X read is recorded and counted. Without one, reads are not limited.
    ledger: Option<Store>,
}

impl BridgeClient {
    pub fn new(http: reqwest::Client, endpoint: impl Into<Arc<str>>) -> Self {
        Self {
            http,
            endpoint: endpoint.into(),
            client: "asterick",
            last_x_read: Arc::new(Mutex::new(None)),
            waiting_users: Arc::new(watch::channel(0).0),
            ledger: None,
        }
    }

    /// Records and limits every X read made through this client and its clones.
    #[must_use]
    pub fn with_ledger(self, ledger: Store) -> Self {
        Self {
            ledger: Some(ledger),
            ..self
        }
    }

    /// The same connection under another caller name (lowercase letters, digits and `-`).
    #[must_use]
    pub fn named(&self, client: &'static str) -> Self {
        Self {
            client,
            ..self.clone()
        }
    }

    /// Whether the extension is connected and answering.
    pub async fn is_connected(&self) -> bool {
        let reply = for_job_engine(self.http.post(&*self.endpoint))
            .timeout(PING_TIMEOUT)
            .json(&json!({ "tool": "tabs_list", "args": {}, "client": self.client }))
            .send()
            .await;
        match reply {
            Ok(response) => response
                .json::<Reply>()
                .await
                .is_ok_and(|reply| !reply.is_error),
            Err(_) => false,
        }
    }

    /// Reads an X page. Every X read goes through here: it is counted against the daily budget
    /// and recorded, and a scheduled read waits while one the user asked for is waiting.
    pub async fn read_timeline(
        &self,
        read: XRead,
        url: &str,
        scrolls: u8,
        fast_only: bool,
    ) -> Result<Timeline, BridgeError> {
        let args = json!({ "url": url, "scrolls": scrolls, "fast_only": fast_only });
        self.read("x_read_timeline", args, read, url, fast_only)
            .await
    }

    /// Runs a saved search through Comma's `x_search`, as a read like any other: paced, counted
    /// and recorded.
    pub async fn search(
        &self,
        read: XRead,
        query: &str,
        latest: bool,
        max: u32,
    ) -> Result<Timeline, BridgeError> {
        let mode = if latest { "latest" } else { "top" };
        let args = json!({ "query": query, "mode": mode, "max": max });
        self.read("x_search", args, read, &format!("search: {query}"), false)
            .await
    }

    async fn read(
        &self,
        tool: &str,
        args: Value,
        read: XRead,
        url: &str,
        fast_only: bool,
    ) -> Result<Timeline, BridgeError> {
        let _waiting = if read.by_user {
            self.waiting_users.send_modify(|waiting| *waiting += 1);
            Some(WaitingUser(Arc::clone(&self.waiting_users)))
        } else {
            self.yield_to_users().await;
            None
        };
        if let Some(refusal) = self.refusal(read).await {
            self.record(read, url, None, 0, ReadOutcome::OverBudget)
                .await;
            return Err(BridgeError::OverBudget(refusal));
        }
        let result: Result<Timeline, BridgeError> = self.call(tool, args).await;
        let (via, posts) = result.as_ref().map_or((None, 0), |timeline| {
            (timeline.via.as_deref(), timeline.posts.len())
        });
        self.record(read, url, via, posts, outcome_of(&result, fast_only))
            .await;
        result
    }

    /// Returns once no read the user asked for is waiting.
    async fn yield_to_users(&self) {
        let mut waiting = self.waiting_users.subscribe();
        // The sender lives in `self`, so it cannot close while this waits.
        let _ = waiting.wait_for(|waiting| *waiting == 0).await;
    }

    /// Why this read must not be made, or `None` when the budget allows it.
    async fn refusal(&self, read: XRead) -> Option<String> {
        let ledger = self.ledger.as_ref()?;
        let ReadMeter {
            total, scheduled, ..
        } = match ledger.x_read_meter().await {
            Ok(meter) => meter,
            Err(error) => {
                tracing::warn!(%error, "cannot count X reads; reading anyway");
                return None;
            }
        };
        if total >= READS_PER_DAY {
            Some(format!(
                "X read limit reached: {total} reads in the last 24 hours, the most Asterick makes. Try again later."
            ))
        } else if !read.by_user && scheduled >= SCHEDULED_READS_PER_DAY {
            Some(format!(
                "scheduled X reads paused: {scheduled} in the last 24 hours; the rest is kept for reads you ask for"
            ))
        } else {
            None
        }
    }

    async fn record(
        &self,
        read: XRead,
        url: &str,
        via: Option<&str>,
        posts: usize,
        outcome: ReadOutcome,
    ) {
        let Some(ledger) = &self.ledger else { return };
        let entry = ReadLog {
            purpose: read.purpose,
            by_user: read.by_user,
            url: url.to_owned(),
            via: via.map(str::to_owned),
            posts,
            outcome,
        };
        if let Err(error) = ledger.log_x_read(entry).await {
            tracing::warn!(%error, "cannot record an X read");
        }
    }

    /// Runs `tool` in the user's browser and parses its text output as JSON.
    pub async fn call<T: DeserializeOwned>(
        &self,
        tool: &str,
        args: Value,
    ) -> Result<T, BridgeError> {
        Ok(serde_json::from_str(&self.call_text(tool, args).await?)?)
    }

    /// Runs `tool` in the user's browser and returns its text output as is.
    pub async fn call_text(&self, tool: &str, args: Value) -> Result<String, BridgeError> {
        // Holding the lock across the call queues concurrent X reads behind each other.
        let mut last_x_read = if matches!(tool, "x_read_timeline" | "x_search") {
            let mut last = self.last_x_read.lock().await;
            if let Some(at) = *last {
                tokio::time::sleep_until(at + X_READ_SPACING).await;
            }
            *last = Some(Instant::now());
            Some(last)
        } else {
            None
        };
        let reply: Reply = for_job_engine(self.http.post(&*self.endpoint))
            .timeout(CALL_TIMEOUT)
            .json(&json!({ "tool": tool, "args": args, "client": self.client }))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        if let Some(last) = last_x_read.as_mut() {
            **last = Some(Instant::now());
        }
        if reply.is_error {
            return Err(BridgeError::Tool(reply.text));
        }
        Ok(reply.text)
    }
}

impl BridgeError {
    /// X sent the browser to its login page.
    #[must_use]
    pub fn is_wall(&self) -> bool {
        matches!(self, Self::Tool(text) if text.contains("login"))
    }
}

/// How a read ended, for the ledger.
fn outcome_of(result: &Result<Timeline, BridgeError>, fast_only: bool) -> ReadOutcome {
    match result {
        Ok(timeline) if timeline.stopped_by_wall => ReadOutcome::Wall,
        Ok(_) => ReadOutcome::Ok,
        Err(BridgeError::Transport(_)) => ReadOutcome::BridgeDown,
        Err(BridgeError::Tool(text)) if text.starts_with("Too many X reads") => ReadOutcome::Busy,
        Err(error) if error.is_wall() => ReadOutcome::Wall,
        Err(BridgeError::Tool(_)) if fast_only => ReadOutcome::NoFastPath,
        Err(BridgeError::Tool(_) | BridgeError::Decode(_)) => ReadOutcome::Error,
        Err(BridgeError::OverBudget(_)) => ReadOutcome::OverBudget,
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use wiremock::matchers::method;
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;

    #[test]
    fn a_bridge_that_was_briefly_down_is_temporary_and_a_bad_page_is_not() {
        let tool = |text: &str| BridgeError::Tool(text.to_owned());
        assert!(tool("fast path unavailable: Failed to fetch").is_temporary());
        assert!(tool("NetworkError when attempting to fetch resource").is_temporary());
        assert!(!tool("no such account").is_temporary());
        assert!(!BridgeError::OverBudget("Too many X reads".into()).is_temporary());
    }

    const TIMELINE: &str = r#"{"captured_at":"2026-12-10T08:00:00Z","profile_followers":null,
        "stopped_by_wall":false,"via":"html","posts":[]}"#;

    async fn extension(text: &str, is_error: bool) -> MockServer {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({ "text": text, "isError": is_error })),
            )
            .mount(&server)
            .await;
        server
    }

    async fn log(store: &Store, by_user: bool, count: u32) {
        for _ in 0..count {
            store
                .log_x_read(ReadLog {
                    purpose: ReadPurpose::News,
                    by_user,
                    url: "https://x.com/a".into(),
                    via: Some("html".into()),
                    posts: 1,
                    outcome: ReadOutcome::Ok,
                })
                .await
                .unwrap();
        }
    }

    fn client(server: &MockServer, store: &Store) -> BridgeClient {
        BridgeClient::new(reqwest::Client::new(), server.uri()).with_ledger(store.clone())
    }

    #[tokio::test]
    async fn every_read_lands_in_the_ledger() {
        let server = extension(TIMELINE, false).await;
        let store = Store::open_in_memory().unwrap();
        let bridge = client(&server, &store);
        bridge
            .read_timeline(
                XRead::scheduled(ReadPurpose::News),
                "https://x.com/a",
                0,
                false,
            )
            .await
            .unwrap();
        let meter = store.x_read_meter().await.unwrap();
        assert_eq!((meter.total, meter.scheduled, meter.in_tab), (1, 1, 0));
    }

    #[tokio::test]
    async fn a_login_wall_is_recorded_as_a_wall() {
        let server = extension("X showed a login wall", true).await;
        let store = Store::open_in_memory().unwrap();
        let bridge = client(&server, &store);
        let read = bridge
            .read_timeline(
                XRead::scheduled(ReadPurpose::News),
                "https://x.com/a",
                0,
                false,
            )
            .await;
        assert!(matches!(read, Err(BridgeError::Tool(_))));
        assert_eq!(store.x_read_meter().await.unwrap().walls, 1);
    }

    #[tokio::test]
    async fn scheduled_reads_stop_at_their_ceiling_but_the_users_do_not() {
        let server = extension(TIMELINE, false).await;
        let store = Store::open_in_memory().unwrap();
        log(&store, false, SCHEDULED_READS_PER_DAY).await;
        let bridge = client(&server, &store);

        let scheduled = bridge
            .read_timeline(
                XRead::scheduled(ReadPurpose::News),
                "https://x.com/a",
                0,
                false,
            )
            .await;
        assert!(matches!(scheduled, Err(BridgeError::OverBudget(_))));
        assert_eq!(server.received_requests().await.unwrap().len(), 0);

        bridge
            .read_timeline(
                XRead::by_user(ReadPurpose::Verify),
                "https://x.com/me",
                1,
                true,
            )
            .await
            .unwrap();
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn nothing_is_read_past_85_in_a_day() {
        let server = extension(TIMELINE, false).await;
        let store = Store::open_in_memory().unwrap();
        log(&store, false, SCHEDULED_READS_PER_DAY).await;
        log(&store, true, READS_PER_DAY - SCHEDULED_READS_PER_DAY).await;
        let bridge = client(&server, &store);
        let read = bridge
            .read_timeline(
                XRead::by_user(ReadPurpose::ReplyThread),
                "https://x.com/a/status/1",
                1,
                false,
            )
            .await;
        let Err(BridgeError::OverBudget(message)) = read else {
            panic!("the read was not refused");
        };
        assert!(message.contains(&READS_PER_DAY.to_string()), "{message}");
        assert_eq!(server.received_requests().await.unwrap().len(), 0);
    }

    #[tokio::test]
    async fn a_scheduled_read_steps_aside_for_a_waiting_user_read() {
        let bridge = BridgeClient::new(reqwest::Client::new(), "http://127.0.0.1:1");
        bridge.waiting_users.send_modify(|waiting| *waiting += 1);
        let waiting = WaitingUser(Arc::clone(&bridge.waiting_users));

        let mut scheduled = std::pin::pin!(bridge.yield_to_users());
        let early = tokio::time::timeout(Duration::from_millis(50), &mut scheduled).await;
        assert!(
            early.is_err(),
            "the scheduled read went ahead of the user's"
        );

        drop(waiting);
        tokio::time::timeout(Duration::from_secs(1), scheduled)
            .await
            .unwrap();
    }
}
