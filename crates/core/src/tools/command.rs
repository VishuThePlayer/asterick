//! `run_command`: one command in the chat's working directory, after the gate allowed exactly
//! that line, with its output streamed to the terminal pane.
//!
//! Every command asks him first, with only Allow once and Deny; a protected one is refused.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Notify, mpsc};

use super::spawn::{CommandSpec, Spawner, Stop};
use super::{Effect, Tool, ToolCtx, ToolError, ToolOutput};
use crate::agent::AgentEvent;
use crate::chat::{Action, Refused};
use crate::model::ToolSpec;
use crate::store::SessionId;

/// The timeout when the model gives none, and the most it may ask for.
const DEFAULT_TIMEOUT_S: u64 = 120;
const MAX_TIMEOUT_S: u64 = 600;

/// The commands running now, so the pane's Stop button can end one and let the turn go on.
#[derive(Debug, Default)]
pub struct Stops {
    running: Mutex<HashMap<(SessionId, String), Arc<Notify>>>,
}

impl Stops {
    /// Ends the command tool call `call` of `session` is running; false when none is.
    pub fn stop(&self, session: SessionId, call: &str) -> bool {
        let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        running
            .get(&(session, call.to_owned()))
            .inspect(|notify| notify.notify_one())
            .is_some()
    }

    fn register(&self, ctx: &ToolCtx) -> Arc<Notify> {
        let notify = Arc::new(Notify::new());
        self.running
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert((ctx.session, ctx.call_id.clone()), Arc::clone(&notify));
        notify
    }

    fn forget(&self, ctx: &ToolCtx) {
        self.running
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&(ctx.session, ctx.call_id.clone()));
    }
}

/// Ends when he presses Stop in the pane, or when nobody reads the run's events any more
/// (the composer's Stop, or the tab closing).
fn watch<'a>(notify: &'a Notify, ctx: &'a ToolCtx) -> Stop<'a> {
    Box::pin(async move {
        tokio::select! {
            () = notify.notified() => {}
            () = ctx.events.closed() => {}
        }
    })
}

pub struct RunCommand {
    spawner: Arc<dyn Spawner>,
    stops: Arc<Stops>,
}

impl RunCommand {
    #[must_use]
    pub fn new(spawner: Arc<dyn Spawner>, stops: Arc<Stops>) -> Self {
        Self { spawner, stops }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    command: String,
    timeout_s: Option<u64>,
}

/// What the model is told about `run_command`, including how it behaves on Windows.
pub const COMMAND_NOTE: &str = "Run one command line in the chat's working directory with bash, no input and no \
    keys in its environment. The user is asked first. Output comes back as the exit code, the time, and the start \
    and end of what it printed. On Windows this is Git Bash: POSIX syntax, paths like /c/coding/app, no cmd \
    built-ins (use `cmd //c` for those). The command and everything it starts are stopped when it ends, times out \
    or is stopped, so `&`, `nohup` and `start` leave nothing running: use start_process for a server, a watcher or \
    a tunnel. Never say a URL is up unless a tool result shows it answered (check_url).";

fn error(text: impl std::fmt::Display) -> ToolOutput {
    format!("error: {text}").into()
}

#[async_trait]
impl Tool for RunCommand {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "run_command",
            description: COMMAND_NOTE,
            parameters: json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "The command line, such as `cargo test`." },
                    "timeout_s": { "type": "integer", "minimum": 1, "maximum": MAX_TIMEOUT_S, "description": "Seconds before it is stopped; 120 when left out." }
                },
                "required": ["command"]
            }),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Run
    }

    async fn call_in(&self, ctx: &ToolCtx, arguments: Value) -> Result<ToolOutput, ToolError> {
        let Arguments { command, timeout_s } = serde_json::from_value(arguments)?;
        let Some(cwd) = ctx.workdir.clone() else {
            return Ok(error(
                "no working directory is set for this chat; ask the user to pick one with the folder chip",
            ));
        };
        let action = Action::Command {
            line: command.clone(),
        };
        let permit = match ctx.settle(action).await {
            Ok(permit) => permit,
            // Refused by a rule (a protected command, Plan mode): it counts as a no, so a model
            // that keeps trying ends its turn.
            Err(Refused::Rule(why)) => {
                return Ok(ToolOutput {
                    text: format!("error: not run, and it will not be: {why}"),
                    denied: true,
                    ..ToolOutput::default()
                });
            }
            Err(no) => {
                return Ok(ToolOutput {
                    text: format!("error: {no}"),
                    denied: true,
                    ..ToolOutput::default()
                });
            }
        };
        let timeout = timeout_s
            .unwrap_or(DEFAULT_TIMEOUT_S)
            .clamp(1, MAX_TIMEOUT_S);
        let spec = CommandSpec {
            line: command,
            cwd,
            timeout: Duration::from_secs(timeout),
        };
        let (out, mut chunks) = mpsc::channel(16);
        let events = ctx.events.clone();
        let id = ctx.call_id.clone();
        // Each piece of output goes to the pane as it comes. If the page reads slowly this
        // waits, the pipe fills and the child waits too; the timeout still runs.
        let forward = async move {
            while let Some(chunk) = chunks.recv().await {
                let event = AgentEvent::CommandOutput {
                    id: id.clone(),
                    chunk,
                };
                if events.send(event).await.is_err() {
                    // Nobody is reading; keep draining so the command is not held up.
                    while chunks.recv().await.is_some() {}
                }
            }
        };
        let notify = self.stops.register(ctx);
        let (finished, ()) = tokio::join!(
            self.spawner.run(&permit, &spec, out, watch(&notify, ctx)),
            forward
        );
        self.stops.forget(ctx);
        match finished {
            Ok(finished) => Ok(finished.for_model.into()),
            Err(failed) => Ok(error(format!("the command could not run: {failed}"))),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::path::PathBuf;

    #[test]
    fn the_spec_says_how_windows_behaves_and_where_servers_go() {
        assert!(COMMAND_NOTE.contains("Git Bash"));
        assert!(COMMAND_NOTE.contains("start_process"));
    }

    use super::*;
    use crate::chat::{Closed, Gate, Permit};
    use crate::tools::spawn::{Ended, Finished};

    /// Records every command it is asked to run; prints two pieces, or waits for Stop.
    #[derive(Default)]
    struct Fake {
        ran: Mutex<Vec<CommandSpec>>,
    }

    impl Fake {
        fn ran(&self) -> Vec<CommandSpec> {
            self.ran.lock().unwrap().clone()
        }
    }

    #[async_trait]
    impl Spawner for Fake {
        async fn run(
            &self,
            permit: &Permit,
            spec: &CommandSpec,
            out: mpsc::Sender<String>,
            stop: Stop<'_>,
        ) -> io::Result<Finished> {
            assert!(permit.covers_command(&spec.line));
            self.ran.lock().unwrap().push(spec.clone());
            if spec.line == "wait" {
                stop.await;
                return Ok(Finished {
                    ended: Ended::Stopped,
                    seconds: 0.1,
                    for_model: "stopped by the user".into(),
                });
            }
            out.send("one\n".into()).await.unwrap();
            out.send("two\n".into()).await.unwrap();
            Ok(Finished {
                ended: Ended::Exit(Some(0)),
                seconds: 0.1,
                for_model: "exit 0 in 0.1 s\none\ntwo\n".into(),
            })
        }
    }

    struct Answers(Result<(), fn() -> Refused>);

    #[async_trait]
    impl Gate for Answers {
        async fn settle(&self, _: &ToolCtx, action: Action) -> Result<Permit, Refused> {
            match self.0 {
                Ok(()) => Ok(Permit::for_test(action)),
                Err(no) => Err(no()),
            }
        }
    }

    fn tool() -> (RunCommand, Arc<Fake>, Arc<Stops>) {
        let fake = Arc::new(Fake::default());
        let stops = Arc::new(Stops::default());
        let tool = RunCommand::new(Arc::clone(&fake) as Arc<dyn Spawner>, Arc::clone(&stops));
        (tool, fake, stops)
    }

    fn chat(gate: Arc<dyn Gate>) -> (ToolCtx, mpsc::Receiver<AgentEvent>) {
        let (mut ctx, events) = ToolCtx::for_test(Some(PathBuf::from("c:/coding/repo")));
        ctx.gate = gate;
        (ctx, events)
    }

    #[tokio::test]
    async fn a_denied_command_never_runs() {
        let (tool, fake, _) = tool();
        let (ctx, _events) = chat(Arc::new(Answers(Err(|| Refused::Denied))));
        let output = tool
            .call_in(&ctx, json!({ "command": "echo hi > made.txt" }))
            .await
            .unwrap();
        assert!(output.denied);
        assert!(output.text.starts_with("error: the user said no"));

        let (ctx, _events) = chat(Arc::new(Answers(Err(|| Refused::TimedOut))));
        assert!(
            tool.call_in(&ctx, json!({ "command": "ls" }))
                .await
                .unwrap()
                .denied
        );

        // Today's gate refuses every command without asking.
        let (ctx, _events) = chat(Arc::new(Closed::default()));
        let output = tool
            .call_in(&ctx, json!({ "command": "ls" }))
            .await
            .unwrap();
        assert!(output.denied);
        assert_eq!(
            output.text,
            format!(
                "error: not run, and it will not be: {}",
                crate::chat::gate::NO_HANDS
            )
        );

        // No working directory: it is not even asked.
        let (mut bare, _events) = chat(Arc::new(Answers(Ok(()))));
        bare.workdir = None;
        let output = tool
            .call_in(&bare, json!({ "command": "ls" }))
            .await
            .unwrap();
        assert!(output.text.starts_with("error: no working directory"));

        assert!(fake.ran().is_empty());
    }

    #[tokio::test]
    async fn an_allowed_command_streams_to_the_pane_and_answers_the_model() {
        let (tool, fake, _) = tool();
        let (ctx, mut events) = chat(Arc::new(Answers(Ok(()))));
        let output = tool
            .call_in(&ctx, json!({ "command": "cargo test", "timeout_s": 5 }))
            .await
            .unwrap();
        assert_eq!(output.text, "exit 0 in 0.1 s\none\ntwo\n");
        let mut chunks = Vec::new();
        while let Ok(AgentEvent::CommandOutput { id, chunk }) = events.try_recv() {
            assert_eq!(id, "c1");
            chunks.push(chunk);
        }
        assert_eq!(chunks, ["one\n", "two\n"]);
        let ran = fake.ran();
        assert_eq!(ran[0].line, "cargo test");
        assert_eq!(ran[0].cwd, PathBuf::from("c:/coding/repo"));
        assert_eq!(ran[0].timeout, Duration::from_secs(5));
    }

    #[tokio::test]
    async fn the_timeout_is_clamped() {
        let (tool, fake, _) = tool();
        let (ctx, _events) = chat(Arc::new(Answers(Ok(()))));
        for timeout_s in [json!(0), json!(9999), Value::Null] {
            tool.call_in(&ctx, json!({ "command": "ls", "timeout_s": timeout_s }))
                .await
                .unwrap();
        }
        let seconds: Vec<u64> = fake
            .ran()
            .iter()
            .map(|spec| spec.timeout.as_secs())
            .collect();
        assert_eq!(seconds, [1, 600, 120]);
    }

    #[tokio::test]
    async fn the_pane_s_stop_ends_only_that_command() {
        let (tool, _, stops) = tool();
        let (ctx, _events) = chat(Arc::new(Answers(Ok(()))));
        let press = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            assert!(!stops.stop(ctx.session, "another call"));
            assert!(stops.stop(ctx.session, "c1"));
        };
        let (output, ()) = tokio::join!(tool.call_in(&ctx, json!({ "command": "wait" })), press);
        assert_eq!(output.unwrap().text, "stopped by the user");
        assert!(!stops.stop(ctx.session, "c1"));
    }

    #[tokio::test]
    async fn closing_the_event_stream_stops_the_command() {
        let (tool, _, _) = tool();
        let (ctx, events) = chat(Arc::new(Answers(Ok(()))));
        drop(events);
        let output = tool
            .call_in(&ctx, json!({ "command": "wait" }))
            .await
            .unwrap();
        assert_eq!(output.text, "stopped by the user");
    }
}
