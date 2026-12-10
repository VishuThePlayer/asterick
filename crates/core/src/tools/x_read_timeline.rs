use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::bridge::BridgeClient;
use crate::model::ToolSpec;
use crate::store::Store;
use crate::xlab::Timeline;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    url: String,
    scrolls: u8,
}

/// Reads posts and metrics from an X page in the user's browser and stores them.
pub struct XReadTimeline {
    bridge: BridgeClient,
    store: Store,
}

impl XReadTimeline {
    #[must_use]
    pub fn new(bridge: BridgeClient, store: Store) -> Self {
        Self { bridge, store }
    }
}

#[async_trait]
impl Tool for XReadTimeline {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "x_read_timeline",
            description: "Read posts and their metrics from an x.com profile or search URL and \
                          save them. Read-only. Returns counts, not post text.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "url": { "type": "string" },
                    "scrolls": { "type": "integer", "minimum": 1, "maximum": 10 }
                },
                "required": ["url", "scrolls"]
            }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let Arguments { url, scrolls } = serde_json::from_value(arguments)?;
        let timeline: Timeline = self
            .bridge
            .call(
                "x_read_timeline",
                json!({ "url": url, "scrolls": scrolls.clamp(1, 10) }),
            )
            .await?;
        let seen = timeline.posts.len();
        let walled = timeline.stopped_by_wall;
        let new = self.store.record_timeline(timeline).await?.len();
        Ok(format!("read {seen} posts, {new} new; stopped by login wall: {walled}").into())
    }
}
