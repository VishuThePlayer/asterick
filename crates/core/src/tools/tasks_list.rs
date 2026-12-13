use std::fmt::Write as _;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Tool, ToolError, ToolOutput};
use crate::model::ToolSpec;
use crate::store::{Store, TaskFilter};

const DEFAULT_LIMIT: usize = 15;
const MAX_LIMIT: usize = 50;
const MAX_LINE: usize = 160;

/// Lists Asterick's background tasks: what is queued, running, done or failed.
pub struct TasksList {
    store: Store,
}

impl TasksList {
    #[must_use]
    pub fn new(store: Store) -> Self {
        Self { store }
    }
}

#[derive(Deserialize)]
struct Args {
    /// `active` (queued or running), `queued`, `running`, `done` or `failed`.
    state: Option<String>,
    limit: Option<usize>,
}

fn short(text: &str) -> String {
    let line = text.lines().next().unwrap_or_default();
    if line.chars().count() <= MAX_LINE {
        return line.to_owned();
    }
    let mut out: String = line.chars().take(MAX_LINE).collect();
    out.push_str("...");
    out
}

#[async_trait]
impl Tool for TasksList {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "tasks_list",
            description: "List Asterick's background tasks, newest first: kind, state, title \
                          and progress or error.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "state": { "type": "string", "enum": ["active", "queued", "running", "done", "failed"] },
                    "limit": { "type": "integer", "minimum": 1, "maximum": MAX_LIMIT }
                }
            }),
        }
    }

    async fn call(&self, arguments: Value) -> Result<ToolOutput, ToolError> {
        let args: Args = serde_json::from_value(arguments)?;
        let tasks = self
            .store
            .tasks(TaskFilter {
                state: args.state,
                limit: Some(args.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT)),
                ..TaskFilter::default()
            })
            .await?;
        if tasks.is_empty() {
            return Ok("no tasks".to_owned().into());
        }
        let mut text = String::new();
        for task in tasks {
            write!(
                text,
                "#{} {} [{}] {}, made {}",
                task.id,
                task.kind,
                task.state.as_str(),
                short(&task.title),
                task.created_at.format("%d %b %H:%M UTC")
            )
            .ok();
            if let Some(note) = task.error.as_deref().or(task.progress.as_deref()) {
                write!(text, ": {}", short(note)).ok();
            }
            text.push('\n');
        }
        Ok(text.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn no_tasks_says_so() {
        let store = Store::open_in_memory().unwrap();
        let tool = TasksList::new(store);
        assert_eq!(tool.call(json!({})).await.unwrap().text, "no tasks");
    }
}
