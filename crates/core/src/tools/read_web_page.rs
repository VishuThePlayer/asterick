use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::bridge::BridgeClient;
use crate::model::{Source, ToolSpec};

/// Enough for a long news article; the agent can ask for more when a page is cut short.
const DEFAULT_CHARS: u32 = 6_000;
const MAX_CHARS: u32 = 15_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    url: String,
    max_chars: Option<u32>,
}

/// Opens a page in the user's browser and returns only its readable text: title, byline and
/// body, without menus, ads or comments.
pub struct ReadWebPage {
    bridge: BridgeClient,
}

impl ReadWebPage {
    #[must_use]
    pub fn new(bridge: BridgeClient) -> Self {
        Self { bridge }
    }
}

#[async_trait]
impl Tool for ReadWebPage {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "read_web_page",
            description: "Read the main text of a web page (an article, a blog post, release \
                          notes) in the user's browser. Use it on a link from web_search when \
                          the snippet is not enough.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "url": { "type": "string" },
                    "max_chars": { "type": "integer", "description": "default 6000, at most 15000" }
                },
                "required": ["url"]
            }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let Arguments { url, max_chars } = serde_json::from_value(arguments)?;
        let limit = max_chars.unwrap_or(DEFAULT_CHARS).min(MAX_CHARS);
        let text = self
            .bridge
            .call_text("read_article", json!({ "url": url, "max_chars": limit }))
            .await?;
        let title = text
            .lines()
            .find_map(|line| line.strip_prefix("Title: "))
            .unwrap_or(&url)
            .to_owned();
        Ok(ToolOutput {
            text,
            sources: vec![Source { title, url }],
            ..ToolOutput::default()
        })
    }
}
