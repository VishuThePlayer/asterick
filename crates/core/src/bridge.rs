//! Client for the browser extension, reached through Applyer's bridge endpoint.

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

/// Longer than the slowest browser tool (an X read with scrolling), so a hung call is cut off
/// instead of holding the X-read turn forever.
const CALL_TIMEOUT: Duration = Duration::from_secs(100);
const PING_TIMEOUT: Duration = Duration::from_secs(5);

/// The extension refuses X reads closer together than 30 s; a little slack avoids the edge.
const X_READ_SPACING: Duration = Duration::from_secs(32);

#[derive(Clone)]
pub struct BridgeClient {
    http: reqwest::Client,
    endpoint: String,
    /// When the last X read was sent. Shared by every clone, so all callers take turns.
    last_x_read: Arc<Mutex<Option<Instant>>>,
}

impl BridgeClient {
    /// Whether the extension is connected and answering.
    pub async fn is_connected(&self) -> bool {
        let reply = self
            .http
            .post(&self.endpoint)
            .timeout(PING_TIMEOUT)
            .header("x-applyer", "1")
            .json(&json!({ "tool": "tabs_list", "args": {} }))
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

    pub fn new(http: reqwest::Client, endpoint: impl Into<String>) -> Self {
        Self {
            http,
            endpoint: endpoint.into(),
            last_x_read: Arc::new(Mutex::new(None)),
        }
    }

    /// Runs `tool` in the user's browser and parses its text output as JSON.
    pub async fn call<T: DeserializeOwned>(
        &self,
        tool: &str,
        args: Value,
    ) -> Result<T, BridgeError> {
        // Holding the lock across the call queues concurrent X reads behind each other.
        let mut last_x_read = if tool.starts_with("x_") {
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
            .post(&self.endpoint)
            .timeout(CALL_TIMEOUT)
            .header("x-applyer", "1")
            .json(&json!({ "tool": tool, "args": args }))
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
        Ok(serde_json::from_str(&reply.text)?)
    }
}
