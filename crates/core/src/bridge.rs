//! Client for Comma, the browser extension, reached through the job engine's `/v1/comma/call`.

use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tokio::time::Instant;

#[derive(Debug, thiserror::Error)]
pub enum BridgeError {
    #[error("browser bridge unreachable: {0}")]
    Transport(#[from] reqwest::Error),
    #[error("browser tool failed: {0}")]
    Tool(String),
    #[error("unexpected browser tool output: {0}")]
    Decode(#[from] serde_json::Error),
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

/// A named caller of Comma. Each name gets its own browser tab, and Comma runs one call at a
/// time per name, so two callers never move each other's page.
#[derive(Clone)]
pub struct BridgeClient {
    http: reqwest::Client,
    endpoint: Arc<str>,
    client: &'static str,
    /// When the last X read was sent. Shared by every clone, so all callers take turns.
    last_x_read: Arc<Mutex<Option<Instant>>>,
}

impl BridgeClient {
    pub fn new(http: reqwest::Client, endpoint: impl Into<Arc<str>>) -> Self {
        Self {
            http,
            endpoint: endpoint.into(),
            client: "asterick",
            last_x_read: Arc::new(Mutex::new(None)),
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
        let reply = self
            .http
            .post(&*self.endpoint)
            .timeout(PING_TIMEOUT)
            .header("x-applyer", "1")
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
        let mut last_x_read = if tool == "x_read_timeline" {
            let mut last = self.last_x_read.lock().await;
            if let Some(at) = *last {
                tokio::time::sleep_until(at + X_READ_SPACING).await;
            }
            *last = Some(Instant::now());
            Some(last)
        } else {
            None
        };
        let reply: Reply = self
            .http
            .post(&*self.endpoint)
            .timeout(CALL_TIMEOUT)
            .header("x-applyer", "1")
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
