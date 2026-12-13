//! `propose_plan`: Plan mode's one tool besides the readers. It writes nothing; the plan is the
//! call itself, which the page draws as a card with Approve, Edit and Reject, and the turn ends
//! there so nothing happens before he decides.

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::model::ToolSpec;

pub const NAME: &str = "propose_plan";
const WITH_THE_USER: &str = "The plan is with the user. Stop here.";

/// What Plan mode adds to the run's note.
pub const PLAN_NOTE: &str = "You are in Plan mode. Explore with the read tools, then call \
                             propose_plan once. You cannot edit files or run commands here.";

pub struct ProposePlan;

/// The files and commands are for his card, which reads them from the stored call.
#[derive(Deserialize)]
struct Arguments {
    title: String,
    steps: Vec<String>,
}

#[async_trait]
impl Tool for ProposePlan {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: NAME,
            description: "Put a plan in front of the user: a title, the steps, the files it \
                          would change and the commands it would run. Nothing is changed; the \
                          user approves, edits or rejects it.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "steps": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
                    "files": { "type": "array", "items": { "type": "string" } },
                    "commands": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["title", "steps"]
            }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let Arguments { title, steps } = serde_json::from_value(arguments)?;
        if title.trim().is_empty() || steps.iter().all(|step| step.trim().is_empty()) {
            return Ok("error: a plan needs a title and at least one step"
                .to_owned()
                .into());
        }
        Ok(ToolOutput {
            text: WITH_THE_USER.to_owned(),
            ends_turn: true,
            ..ToolOutput::default()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_plan_writes_nothing_and_ends_the_turn() {
        let output = ProposePlan
            .call(json!({ "title": "Dark mode", "steps": ["add a toggle"], "files": ["ui/x.tsx"] }))
            .await
            .unwrap();
        assert!(output.ends_turn);
        assert_eq!(output.text, WITH_THE_USER);
        let empty = ProposePlan
            .call(json!({ "title": "x", "steps": [] }))
            .await
            .unwrap();
        assert!(!empty.ends_turn);
        assert!(empty.text.starts_with("error:"));
    }
}
