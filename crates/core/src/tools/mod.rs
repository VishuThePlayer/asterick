//! Tools the model can call, and the registry that dispatches them.

mod save_draft;
mod web_search;
mod x_manager;
mod x_read_timeline;

use std::collections::BTreeMap;
use std::sync::Arc;

use async_trait::async_trait;
use serde_json::Value;

use crate::bridge::BridgeError;
use crate::model::{Source, ToolCall, ToolSpec};
use crate::store::StoreError;

pub use save_draft::SaveDraft;
pub use web_search::WebSearch;
pub use x_manager::{DraftStory, Drafts, NewsTop, PostStats, RememberRule};
pub use x_read_timeline::XReadTimeline;

#[derive(Debug, thiserror::Error)]
pub enum ToolError {
    #[error("invalid arguments: {0}")]
    Arguments(#[from] serde_json::Error),
    #[error(transparent)]
    Bridge(#[from] BridgeError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Engine(#[from] crate::engine::pipeline::PipelineError),
}

/// What a tool hands back: text for the model, and any pages it drew on for the user.
#[derive(Debug, Clone, Default)]
pub struct ToolOutput {
    pub text: String,
    pub sources: Vec<Source>,
}

impl From<String> for ToolOutput {
    fn from(text: String) -> Self {
        Self {
            text,
            sources: Vec::new(),
        }
    }
}

/// The result of one dispatched call; failures are output too, so the model can correct itself.
#[derive(Debug, Clone)]
pub struct Dispatched {
    pub ok: bool,
    pub output: ToolOutput,
}

#[async_trait]
pub trait Tool: Send + Sync {
    fn spec(&self) -> ToolSpec;
    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError>;
}

#[derive(Default)]
pub struct ToolRegistry {
    tools: BTreeMap<&'static str, Arc<dyn Tool>>,
}

impl ToolRegistry {
    pub fn register(&mut self, tool: Arc<dyn Tool>) {
        self.tools.insert(tool.spec().name, tool);
    }

    #[must_use]
    pub fn specs(&self) -> Vec<ToolSpec> {
        self.tools.values().map(|tool| tool.spec()).collect()
    }

    /// Failures are returned as text so the model can correct itself instead of the run ending.
    pub async fn dispatch(&self, call: &ToolCall) -> Dispatched {
        let Some(tool) = self.tools.get(call.name.as_str()) else {
            let known: Vec<_> = self.tools.keys().copied().collect();
            let text = format!(
                "error: no tool named {}; available: {}",
                call.name,
                known.join(", ")
            );
            return Dispatched {
                ok: false,
                output: text.into(),
            };
        };
        let result = match serde_json::from_str(&call.arguments) {
            Ok(arguments) => tool.call(arguments).await,
            Err(error) => Err(ToolError::Arguments(error)),
        };
        match result {
            Ok(output) => Dispatched { ok: true, output },
            Err(error) => {
                tracing::debug!(tool = call.name, %error, "tool call failed");
                Dispatched {
                    ok: false,
                    output: format!("error: {error}").into(),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    struct Echo;

    #[async_trait]
    impl Tool for Echo {
        fn spec(&self) -> ToolSpec {
            ToolSpec {
                name: "echo",
                description: "Echo text.",
                parameters: json!({}),
            }
        }

        async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
            Ok(arguments.to_string().into())
        }
    }

    fn registry() -> ToolRegistry {
        let mut registry = ToolRegistry::default();
        registry.register(Arc::new(Echo));
        registry
    }

    fn call(name: &str, arguments: &str) -> ToolCall {
        ToolCall {
            id: "1".into(),
            name: name.into(),
            arguments: arguments.into(),
        }
    }

    #[tokio::test]
    async fn dispatches_by_name() {
        assert_eq!(
            registry()
                .dispatch(&call("echo", r#"{"a":1}"#))
                .await
                .output
                .text,
            r#"{"a":1}"#
        );
    }

    #[tokio::test]
    async fn unknown_tool_and_bad_json_become_model_visible_errors() {
        let registry = registry();
        assert_eq!(
            registry.dispatch(&call("nope", "{}")).await.output.text,
            "error: no tool named nope; available: echo"
        );
        assert!(
            registry
                .dispatch(&call("echo", "{bad"))
                .await
                .output
                .text
                .starts_with("error: invalid arguments")
        );
    }
}
