use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Effect, Tool, ToolError, ToolOutput};
use crate::model::ToolSpec;
use crate::store::Store;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    text: String,
    hook_type: Option<String>,
}

/// Saves a post draft for the user to review. The model cannot approve or publish.
pub struct SaveDraft {
    store: Store,
}

impl SaveDraft {
    #[must_use]
    pub fn new(store: Store) -> Self {
        Self { store }
    }
}

#[async_trait]
impl Tool for SaveDraft {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "save_draft",
            description: "Save one X post draft for the user to review. Call once per draft. \
                          The user approves and posts; you cannot.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "text": { "type": "string", "maxLength": 280 },
                    "hook_type": {
                        "type": "string",
                        "description": "e.g. question, hot_take, list, story, reaction, launch"
                    }
                },
                "required": ["text"]
            }),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Change
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let Arguments { text, hook_type } = serde_json::from_value(arguments)?;
        let id = self.store.create_draft(text, hook_type).await?;
        Ok(format!("saved draft {id}; the user will review it").into())
    }
}
