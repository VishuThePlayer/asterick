use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::bridge::BridgeClient;
use crate::engine::reply;
use crate::model::{Source, ToolSpec};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    query: String,
}

/// Searches the web in the user's browser (a background tab) for context on a topic.
pub struct WebSearch {
    bridge: BridgeClient,
}

impl WebSearch {
    #[must_use]
    pub fn new(bridge: BridgeClient) -> Self {
        Self { bridge }
    }
}

#[async_trait]
impl Tool for WebSearch {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "web_search",
            description: "Search the web for current context on a topic, launch or person. \
                          Returns titles, links and snippets.",
            parameters: json!({
                "type": "object",
                "properties": { "query": { "type": "string" } },
                "required": ["query"]
            }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let Arguments { query } = serde_json::from_value(arguments)?;
        let results = reply::web_search(&self.bridge, &query).await?;
        let lines: Vec<String> = results
            .iter()
            .map(|result| format!("- {} ({}): {}", result.title, result.url, result.snippet))
            .collect();
        Ok(ToolOutput {
            text: if lines.is_empty() {
                "no results".to_owned()
            } else {
                lines.join("\n")
            },
            sources: results
                .into_iter()
                .map(|result| Source {
                    title: result.title,
                    url: result.url,
                })
                .collect(),
            ..ToolOutput::default()
        })
    }
}
