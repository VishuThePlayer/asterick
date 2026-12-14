//! Tools the model can call, and the registry that dispatches them.

mod code;
mod command;
mod edit;
mod image;
mod process;
pub(crate) mod fs;
mod projects;
mod propose_plan;
mod read_skill;
mod read_web_page;
mod save_draft;
mod spawn;
mod tasks_list;
mod web_search;
mod x_manager;
mod x_read_timeline;
mod x_status;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use async_trait::async_trait;
use serde_json::Value;
use tokio::sync::mpsc;

use crate::agent::AgentEvent;
use crate::bridge::BridgeError;
use crate::chat::{Gate, Mode};
use crate::model::{Source, ToolCall, ToolSpec};
use crate::store::{SessionId, StoreError};

pub use code::{Glob, Grep, ListDir, ReadFile};
pub use edit::{BatchWrite, EditFile, WriteFile, write_batch};
pub use image::{CHIP_CALL, GENERATE_IMAGE, GenerateImage};
pub use command::{RunCommand, Stops};
pub use process::{CheckUrl, ProcessStatus, StartProcess, StopProcess};
pub use crate::processes::{Detached, Entry as ProcessEntry, Launcher, Processes, checked_line};
pub use projects::{ProjectActivity, ProjectsList};
pub use propose_plan::{PLAN_NOTE, ProposePlan};
pub use read_skill::ReadSkill;
pub use read_web_page::ReadWebPage;
pub use save_draft::SaveDraft;
pub use spawn::{CommandSpec, Ended, Finished, GIT_BASH, Shell, Spawner, Stop, git_aliases};
pub use tasks_list::TasksList;
pub use web_search::WebSearch;
pub use x_manager::{DraftStory, Drafts, NewsTop, PostStats, RememberRule};
pub use x_read_timeline::XReadTimeline;
pub use x_status::XStatus;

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
    #[error("this tool runs only inside a chat")]
    NeedsChat,
}

/// What a tool hands back: text for the model, and any pages it drew on for the user.
#[derive(Debug, Clone, Default)]
pub struct ToolOutput {
    pub text: String,
    pub sources: Vec<Source>,
    /// The turn ends after this call, as after a plan put in front of him.
    pub ends_turn: bool,
    /// He said no (or nobody answered). Two in one turn end it: the model stops asking.
    pub denied: bool,
}

impl From<String> for ToolOutput {
    fn from(text: String) -> Self {
        Self {
            text,
            ..Self::default()
        }
    }
}

/// What a tool does to the world, which decides the modes it is offered and runs in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    /// Looks only.
    Read,
    /// Changes Asterick's own data: drafts, rules.
    Change,
    /// Edits files.
    Edit,
    /// Runs a program.
    Run,
}

/// One call's surroundings, built by the agent for each call.
pub struct ToolCtx {
    pub session: SessionId,
    pub call_id: String,
    pub tool: String,
    /// The chat's working directory, when he picked one.
    pub workdir: Option<PathBuf>,
    pub mode: Mode,
    /// The run's event stream, for a question to him or a command's output.
    pub events: mpsc::Sender<AgentEvent>,
    /// Every read, edit and command goes through it.
    pub gate: Arc<dyn Gate>,
    /// Said on the permission card, written by the server (an artifact saved incomplete).
    pub warning: Option<String>,
    /// How long this call has waited on the gate, in ms: the time he took to answer is not
    /// the tool's own, so its card and its `ms` leave it out.
    pub waited: Arc<AtomicU64>,
}

impl ToolCtx {
    /// A context in Ask mode with the closed gate, and the receiver of its events.
    ///
    /// # Panics
    ///
    /// Never: session 1 is a valid id.
    #[cfg(test)]
    #[must_use]
    pub fn for_test(workdir: Option<PathBuf>) -> (Self, mpsc::Receiver<AgentEvent>) {
        let (events, receiver) = mpsc::channel(64);
        let ctx = Self {
            session: serde_json::from_value(Value::from(1)).unwrap(),
            call_id: "c1".into(),
            tool: "test".into(),
            workdir,
            mode: Mode::Ask,
            events,
            gate: Arc::new(crate::chat::Closed::default()),
            warning: None,
            waited: Arc::default(),
        };
        (ctx, receiver)
    }

    /// Asks the gate, and counts the time spent there (a question to him) as waiting.
    pub async fn settle(
        &self,
        action: crate::chat::Action,
    ) -> Result<crate::chat::Permit, crate::chat::Refused> {
        let asked = std::time::Instant::now();
        let settled = self.gate.settle(self, action).await;
        let ms = u64::try_from(asked.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.waited.fetch_add(ms, Ordering::Relaxed);
        settled
    }
}

/// The name a call gets when the model wrote a tool block that could not be read; its
/// arguments say what was wrong, and that is the whole result.
pub const INVALID_TOOL_BLOCK: &str = "invalid_tool_block";
/// The one tool Plan mode runs besides the readers, and only Plan mode offers.
const PROPOSE_PLAN: &str = propose_plan::NAME;

/// The result of one dispatched call; failures are output too, so the model can correct itself.
#[derive(Debug, Clone)]
pub struct Dispatched {
    pub ok: bool,
    pub output: ToolOutput,
}

/// A tool implements `call`, or `call_in` when it needs the chat it runs in.
#[async_trait]
pub trait Tool: Send + Sync {
    fn spec(&self) -> ToolSpec;

    fn effect(&self) -> Effect {
        Effect::Read
    }

    async fn call(&self, _arguments: Value) -> Result<ToolOutput, ToolError> {
        Err(ToolError::NeedsChat)
    }

    async fn call_in(&self, _ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        self.call(arguments).await
    }
}

#[derive(Default)]
pub struct ToolRegistry {
    tools: BTreeMap<&'static str, Arc<dyn Tool>>,
}

impl ToolRegistry {
    pub fn register(&mut self, tool: Arc<dyn Tool>) {
        self.tools.insert(tool.spec().name, tool);
    }

    /// The tools offered in `mode`: in Plan mode the model is not told the others exist.
    #[must_use]
    pub fn specs_for(&self, mode: Mode) -> Vec<ToolSpec> {
        self.tools
            .iter()
            .filter(|(name, tool)| offered(mode, name, tool.effect()))
            .map(|(_, tool)| tool.spec())
            .collect()
    }

    /// What the tool named `name` does, when there is one.
    #[must_use]
    pub fn effect_of(&self, name: &str) -> Option<Effect> {
        self.tools.get(name).map(|tool| tool.effect())
    }

    /// Failures are returned as text so the model can correct itself instead of the run ending.
    pub async fn dispatch_in(&self, ctx: &ToolCtx, call: &ToolCall) -> Dispatched {
        if call.name == INVALID_TOOL_BLOCK {
            return failed(format!("error: {}", call.arguments));
        }
        let Some(tool) = self.tools.get(call.name.as_str()) else {
            let known: Vec<_> = self
                .tools
                .iter()
                .filter(|(name, tool)| offered(ctx.mode, name, tool.effect()))
                .map(|(name, _)| *name)
                .collect();
            return failed(format!(
                "error: no tool named {}; available: {}",
                call.name,
                known.join(", ")
            ));
        };
        // Refused even when the model sends a call it was not offered.
        if !offered(ctx.mode, &call.name, tool.effect()) {
            let why = if ctx.mode == Mode::Plan {
                "error: this chat is in Plan mode: read, then call propose_plan"
            } else {
                "error: propose_plan is for Plan mode; this chat is not in it"
            };
            return failed(why.to_owned());
        }
        let result = match serde_json::from_str(&call.arguments) {
            Ok(arguments) => tool.call_in(ctx, arguments).await,
            Err(error) => Err(ToolError::Arguments(error)),
        };
        match result {
            Ok(output) => Dispatched {
                ok: !output.denied,
                output,
            },
            Err(error) => {
                tracing::debug!(tool = call.name, %error, "tool call failed");
                failed(format!("error: {error}"))
            }
        }
    }
}

fn offered(mode: Mode, name: &str, effect: Effect) -> bool {
    if name == PROPOSE_PLAN {
        mode == Mode::Plan
    } else {
        mode.permits(effect)
    }
}

fn failed(text: String) -> Dispatched {
    Dispatched {
        ok: false,
        output: text.into(),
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

    /// Changes Asterick's own data.
    struct Save;

    #[async_trait]
    impl Tool for Save {
        fn spec(&self) -> ToolSpec {
            ToolSpec {
                name: "save",
                description: "Save.",
                parameters: json!({}),
            }
        }

        fn effect(&self) -> Effect {
            Effect::Change
        }

        async fn call(&self, _: Value) -> Result<ToolOutput, ToolError> {
            Ok(String::from("saved").into())
        }
    }

    /// Answers with the chat's tool name, so it shows `call_in` got the context.
    struct Named;

    #[async_trait]
    impl Tool for Named {
        fn spec(&self) -> ToolSpec {
            ToolSpec {
                name: "named",
                description: "Name.",
                parameters: json!({}),
            }
        }

        async fn call_in(&self, ctx: &ToolCtx, _: Value) -> Result<ToolOutput, ToolError> {
            Ok(ctx.tool.clone().into())
        }
    }

    fn registry() -> ToolRegistry {
        let mut registry = ToolRegistry::default();
        registry.register(Arc::new(Echo));
        registry.register(Arc::new(Save));
        registry.register(Arc::new(Named));
        registry
    }

    async fn dispatch(registry: &ToolRegistry, call: &ToolCall) -> Dispatched {
        let (ctx, _events) = ToolCtx::for_test(None);
        registry.dispatch_in(&ctx, call).await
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
        let registry = registry();
        assert_eq!(
            dispatch(&registry, &call("echo", r#"{"a":1}"#))
                .await
                .output
                .text,
            r#"{"a":1}"#
        );
        assert_eq!(
            dispatch(&registry, &call("named", "{}")).await.output.text,
            "test"
        );
    }

    #[tokio::test]
    async fn unknown_tool_and_bad_json_become_model_visible_errors() {
        let registry = registry();
        assert_eq!(
            dispatch(&registry, &call("nope", "{}")).await.output.text,
            "error: no tool named nope; available: echo, named, save"
        );
        assert!(
            dispatch(&registry, &call("echo", "{bad"))
                .await
                .output
                .text
                .starts_with("error: invalid arguments")
        );
        let bad = dispatch(&registry, &call(INVALID_TOOL_BLOCK, "the JSON did not parse")).await;
        assert!(!bad.ok);
        assert_eq!(bad.output.text, "error: the JSON did not parse");
    }

    #[tokio::test]
    async fn plan_mode_neither_offers_nor_runs_a_change() {
        let registry = registry();
        let names = |mode| -> Vec<&str> {
            registry.specs_for(mode).iter().map(|spec| spec.name).collect()
        };
        assert_eq!(names(Mode::Ask), ["echo", "named", "save"]);
        assert_eq!(names(Mode::Plan), ["echo", "named"]);
        let (mut ctx, _events) = ToolCtx::for_test(None);
        ctx.mode = Mode::Plan;
        let refused = registry.dispatch_in(&ctx, &call("save", "{}")).await;
        assert!(!refused.ok);
        assert_eq!(
            refused.output.text,
            "error: this chat is in Plan mode: read, then call propose_plan"
        );
        ctx.mode = Mode::Ask;
        assert!(registry.dispatch_in(&ctx, &call("save", "{}")).await.ok);
    }

    /// A gate that takes its time, as he does when asked.
    struct Slow;

    #[async_trait]
    impl Gate for Slow {
        async fn settle(
            &self,
            _: &ToolCtx,
            _: crate::chat::Action,
        ) -> Result<crate::chat::Permit, crate::chat::Refused> {
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            Err(crate::chat::Refused::Denied)
        }
    }

    #[tokio::test]
    async fn time_spent_at_the_gate_is_counted_as_waiting() {
        let (mut ctx, _events) = ToolCtx::for_test(None);
        ctx.gate = Arc::new(Slow);
        let action = crate::chat::Action::Command { line: "ls".into() };
        assert!(ctx.settle(action.clone()).await.is_err());
        assert!(ctx.settle(action).await.is_err());
        assert!(ctx.waited.load(Ordering::Relaxed) >= 80);
    }
}
