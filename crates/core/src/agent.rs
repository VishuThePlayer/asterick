//! The agent loop: render context, call the model, run requested tools, repeat.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use futures_util::StreamExt;
use serde::Serialize;
use tokio::sync::mpsc;

use crate::chat::{Choice, Gate, Mode, claims};
use crate::context::{self, Budget};
use crate::model::{
    ChatEvent, ChatRequest, FinishReason, Lane, Message, ModelClient, ModelError, Purpose, Source,
    Thinking, ToolCall,
};
use crate::providers::HopSpec;
use crate::prompt::Prompt;
use crate::store::{ChatChoice, ChatSetup, ReplyMeta, SessionId, Store, StoreError};
use crate::tools::{Dispatched, PLAN_NOTE, ToolCtx, ToolRegistry};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    /// Which model is answering ("provider:model") and whether it was given the tools. Sent once
    /// per reply, before its text.
    Served {
        model: String,
        tools: bool,
    },
    TextDelta {
        text: String,
    },
    ToolStarted {
        id: String,
        name: String,
        /// The raw JSON arguments, so the UI can show what the tool was asked.
        arguments: String,
    },
    ToolFinished {
        id: String,
        ok: bool,
        output: String,
        sources: Vec<Source>,
    },
    /// The reply stopped at the output limit with its continues used up; the UI offers
    /// Continue. Sent just before `finished`.
    Truncated,
    /// He asked for files or commands in a chat with no working folder: the UI offers Pick a
    /// folder. At most once per turn.
    NoFolder,
    /// A tool asks him before it reads, edits or runs something. `id` is known only to him and
    /// the server; the model never sees it.
    PermissionAsked {
        id: String,
        tool: String,
        /// Written by the server from the action, never by the model.
        summary: String,
        /// The diff, the full path or the command.
        detail: String,
        choices: Vec<Choice>,
        warning: Option<String>,
    },
    /// The question `id` was answered, or ran out of time; `label` is the line the card folds to.
    PermissionSettled {
        id: String,
        choice: Choice,
        label: String,
    },
    /// Output of the command a tool call is running, for the terminal pane.
    CommandOutput {
        /// The tool call's id.
        id: String,
        chunk: String,
    },
    Finished {
        /// Whole tokens per second over the reply's generation, when the model reported usage.
        tokens_per_second: Option<u32>,
    },
    Error {
        message: String,
    },
}

/// Where a chat's requests go, from what it was set to in the picker.
struct Route {
    task: Purpose,
    pin: Option<HopSpec>,
    thinking: Option<Thinking>,
    /// The working directory and mode, read again at the start of every step.
    setup: ChatSetup,
}

impl Route {
    /// A locked chat is private work on the local model alone; otherwise Auto walks the chat
    /// route and a picked model is asked alone, with the picked thinking level.
    fn of(choice: &ChatChoice) -> Self {
        if choice.private {
            return Self {
                task: Purpose::PrivateChat,
                pin: None,
                thinking: None,
                setup: ChatSetup::default(),
            };
        }
        let pin = (choice.model != "auto")
            .then(|| choice.model.parse::<HopSpec>().ok())
            .flatten();
        Self {
            task: Purpose::Chat,
            thinking: pin.as_ref().and_then(|_| Thinking::named(&choice.thinking)),
            pin,
            setup: ChatSetup::default(),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum AgentError {
    #[error(transparent)]
    Model(#[from] ModelError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("the model returned an empty response")]
    EmptyResponse,
    #[error("there is no cut-off reply to continue")]
    NothingToContinue,
    #[error("stopped after {0} steps without finishing")]
    StepLimit(u32),
    #[error("the client disconnected")]
    Disconnected,
}

/// How often a reply stopped at the output limit is asked to carry on before the turn ends
/// with a Continue button.
pub const CONTINUES: u32 = 3;

/// What a model stopped at the output limit is asked, after its own words so far.
const CARRY_ON: &str = "Continue exactly where you stopped, mid-word or mid-line if that is \
                        where it was. Do not repeat anything and do not add a preamble.";

/// The fastest rate believed; anything above it is a timing that went wrong.
const MAX_RATE: u32 = 2_000;

/// The result of a call made twice already in one turn, which is not run again.
const REPEATED: &str = "error: you already made this call twice";
/// The result of a call after one that ended the turn.
const NOT_RUN: &str = "error: not run, because the turn ended";
/// After this many refusals in one turn it ends: he said no, so the model stops asking.
const DENIALS: u32 = 2;

/// What the model produced over the steps of one reply.
struct Generated {
    tokens: u32,
    seconds: f64,
    /// The model last announced in a `served` event, and whether it had the tools.
    served: Option<(String, bool)>,
    started: Instant,
    /// Seconds already spent on the reply before this run, when it is continued.
    earlier: u32,
    /// How often each call (name and arguments) was asked for in this turn.
    asked: HashMap<(String, String), u32>,
    /// Calls he refused in this turn.
    denied: u32,
    /// Tool calls run in this turn.
    called: usize,
    /// The model was told once already that its reply claimed a change no tool made.
    nudged: bool,
    /// `NoFolder` was sent in this turn.
    no_folder: bool,
}

impl Generated {
    fn new() -> Self {
        Self {
            tokens: 0,
            seconds: 0.0,
            served: None,
            started: Instant::now(),
            earlier: 0,
            asked: HashMap::new(),
            denied: 0,
            called: 0,
            nudged: false,
            no_folder: false,
        }
    }

    /// Counts `call`; true on its third time or later in this turn.
    fn repeated(&mut self, call: &ToolCall) -> bool {
        // The same arguments in another order or spacing are the same call.
        let arguments = serde_json::from_str::<serde_json::Value>(&call.arguments)
            .map_or_else(|_| call.arguments.clone(), |value| value.to_string());
        let count = self.asked.entry((call.name.clone(), arguments)).or_default();
        *count += 1;
        *count > 2
    }

    /// None when the timing or the count is missing, or the rate is not believable: a reply
    /// that arrives in one piece has next to no time between its first word and its end.
    fn tokens_per_second(&self) -> Option<u32> {
        // Rounded to a whole number, which is all the screen shows.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        (self.seconds > 0.0 && self.tokens > 0)
            .then(|| (f64::from(self.tokens) / self.seconds).round() as u32)
            .filter(|rate| *rate <= MAX_RATE)
    }

    /// How the reply went, stored on its last message; unknown when no model said who it was.
    fn meta(&self, truncated: bool) -> Option<ReplyMeta> {
        let (model, tools) = self.served.clone()?;
        let seconds = u32::try_from(self.started.elapsed().as_secs()).unwrap_or(u32::MAX);
        Some(ReplyMeta {
            model,
            tools,
            seconds: self.earlier.saturating_add(seconds),
            tokens_per_second: self.tokens_per_second(),
            truncated,
        })
    }
}

enum Step {
    Continue,
    /// The reply is done; `truncated` when it still stopped at the limit after the continues.
    Finished {
        truncated: bool,
    },
}

/// One model response, read to its end.
struct Response {
    text: String,
    calls: Vec<ToolCall>,
    finish: FinishReason,
}

pub struct Agent {
    pub model: Arc<dyn ModelClient>,
    pub tools: ToolRegistry,
    pub store: Store,
    pub prompt: Prompt,
    pub budget: Budget,
    pub max_steps: u32,
    /// Every read, edit and command of a tool goes through it.
    pub gate: Arc<dyn Gate>,
}

impl Agent {
    /// Runs until the model answers without calling tools. Every message is appended to the
    /// session log as it is produced, so an interrupted run loses nothing already done.
    /// `note` is context for this run only, such as a state brief computed from the database.
    pub async fn run(
        &self,
        session: SessionId,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        self.run_with(session, None, note, events).await
    }

    /// The same, answering `user`, which is written to the session log only once a model has
    /// taken the request: a message no model would answer is not left in the chat.
    pub async fn answer(
        &self,
        session: SessionId,
        user: Message,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        self.run_with(session, Some(user), note, events).await
    }

    /// Carries on the session's last reply where it was cut off, for the Continue button. The
    /// new words join that reply's message, so it reads as one answer.
    pub async fn continue_reply(
        &self,
        session: SessionId,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let mut generated = Generated::new();
        let mut route = Route::of(&self.store.chat_choice(session).await?);
        route.setup = self.store.chat_setup(session).await?;
        let mut timed = self.store.session_messages_timed(session).await?;
        let Some(last) = timed.pop() else {
            return Err(AgentError::NothingToContinue);
        };
        let Message::Assistant {
            content,
            tool_calls,
        } = last.message
        else {
            return Err(AgentError::NothingToContinue);
        };
        if !tool_calls.is_empty() {
            return Err(AgentError::NothingToContinue);
        }
        if let Some(reply) = &last.reply {
            generated.earlier = reply.seconds;
            generated.served = Some((reply.model.clone(), reply.tools));
            // Said again, so the live footer names the model before any reload.
            let served = AgentEvent::Served {
                model: reply.model.clone(),
                tools: reply.tools,
            };
            emit(events, served).await?;
        }
        let log: Vec<Message> = timed.into_iter().map(|timed| timed.message).collect();
        let mut text = content;
        let mut finish = FinishReason::Length;
        for _ in 0..CONTINUES {
            let more = self
                .carry_on(&log, &text, &route, note, events, &mut generated)
                .await?;
            text.push_str(&more.text);
            finish = more.finish;
            if finish != FinishReason::Length {
                break;
            }
        }
        let truncated = finish == FinishReason::Length;
        let reply = Message::Assistant {
            content: text,
            tool_calls: Vec::new(),
        };
        self.store
            .replace_last(session, reply, generated.meta(truncated))
            .await?;
        self.finish(events, &generated, truncated).await
    }

    /// Writes an artifact's files into the chat's working folder, as a turn of its own: one
    /// `write_file` call per file, through the same permissions as any edit, stored as calls and
    /// results so the model knows the files now exist. `files` are (path, content).
    pub async fn save_files(
        &self,
        session: SessionId,
        files: Vec<(String, String)>,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let mut generated = Generated::new();
        let mut route = Route::of(&self.store.chat_choice(session).await?);
        route.setup = self.store.chat_setup(session).await?;
        let batch = uuid::Uuid::new_v4().simple().to_string();
        let calls: Vec<ToolCall> = files
            .into_iter()
            .enumerate()
            .map(|(index, (path, content))| ToolCall {
                id: format!("save-{}-{index}", &batch[..8]),
                name: "write_file".to_owned(),
                arguments: serde_json::json!({ "path": path, "content": content }).to_string(),
            })
            .collect();
        let text = match calls.len() {
            1 => "Saving the artifact's file to the working folder.".to_owned(),
            count => format!("Saving the artifact's {count} files to the working folder."),
        };
        emit(events, AgentEvent::TextDelta { text: text.clone() }).await?;
        let message = Message::Assistant {
            content: text,
            tool_calls: calls.clone(),
        };
        self.store.append(session, message).await?;
        self.run_calls(session, &route, calls, events, &mut generated)
            .await?;
        self.finish(events, &generated, false).await
    }

    async fn run_with(
        &self,
        session: SessionId,
        mut pending: Option<Message>,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let mut generated = Generated::new();
        let mut route = Route::of(&self.store.chat_choice(session).await?);
        for _ in 0..self.max_steps {
            let step = self.step(session, &mut route, &mut pending, note, events, &mut generated);
            if let Step::Finished { truncated } = step.await? {
                return self.finish(events, &generated, truncated).await;
            }
        }
        Err(AgentError::StepLimit(self.max_steps))
    }

    async fn finish(
        &self,
        events: &mpsc::Sender<AgentEvent>,
        generated: &Generated,
        truncated: bool,
    ) -> Result<(), AgentError> {
        if truncated {
            emit(events, AgentEvent::Truncated).await?;
        }
        let finished = AgentEvent::Finished {
            tokens_per_second: generated.tokens_per_second(),
        };
        emit(events, finished).await
    }

    async fn step(
        &self,
        session: SessionId,
        route: &mut Route,
        pending: &mut Option<Message>,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
        generated: &mut Generated,
    ) -> Result<Step, AgentError> {
        route.setup = self.store.chat_setup(session).await?;
        let route: &Route = route;
        let mut log = self.store.session_messages(session).await?;
        log.extend(pending.clone());
        let mut response = self
            .generate(&log, route, Some((session, pending)), note, events, generated)
            .await?;
        // Stopped at the output limit: the same route is asked to go on from its last word.
        let mut continues = 0;
        while response.finish == FinishReason::Length {
            // A call cut off part-way cannot be run.
            response.calls.clear();
            if continues == CONTINUES {
                break;
            }
            continues += 1;
            let more = self
                .carry_on(&log, &response.text, route, note, events, generated)
                .await?;
            response.text.push_str(&more.text);
            response.calls = more.calls;
            response.finish = more.finish;
        }
        let Response {
            text,
            calls,
            finish,
        } = response;
        if text.is_empty() && calls.is_empty() {
            return Err(AgentError::EmptyResponse);
        }

        if calls.is_empty() {
            let (text, retry) = self.check_claims(text, events, generated).await?;
            if retry {
                // Kept with its warning, so the retry (and he) can see what was claimed.
                let reply = Message::Assistant {
                    content: text,
                    tool_calls: Vec::new(),
                };
                self.store.append(session, reply).await?;
                return Ok(Step::Continue);
            }
            let truncated = finish == FinishReason::Length;
            let reply = Message::Assistant {
                content: text,
                tool_calls: Vec::new(),
            };
            self.store
                .append_reply(session, reply, generated.meta(truncated))
                .await?;
            return Ok(Step::Finished { truncated });
        }
        let reply = Message::Assistant {
            content: text,
            tool_calls: calls.clone(),
        };
        self.store.append(session, reply).await?;

        if self.run_calls(session, route, calls, events, generated).await? {
            return Ok(Step::Finished { truncated: false });
        }
        Ok(Step::Continue)
    }

    /// A reply in a turn that ran no tool, yet says it made a file, ran a command or started a
    /// server, gets a visible warning. When the model had the tools it is asked once more, in
    /// the same turn, to do it with them: true then.
    async fn check_claims(
        &self,
        mut text: String,
        events: &mpsc::Sender<AgentEvent>,
        generated: &mut Generated,
    ) -> Result<(String, bool), AgentError> {
        if generated.called > 0 || !claims::claims_action(&text) {
            return Ok((text, false));
        }
        let had_tools = generated.served.as_ref().is_some_and(|(_, tools)| *tools);
        let retry = had_tools && !generated.nudged;
        generated.nudged |= retry;
        let mut warning = format!("\n\n> **{}**", claims::WARNING);
        if retry {
            warning.push_str("\n\n");
        }
        text.push_str(&warning);
        emit(events, AgentEvent::TextDelta { text: warning }).await?;
        Ok((text, retry))
    }

    /// Runs one response's calls in order and stores each result; true when the turn ends.
    async fn run_calls(
        &self,
        session: SessionId,
        route: &Route,
        calls: Vec<ToolCall>,
        events: &mpsc::Sender<AgentEvent>,
        generated: &mut Generated,
    ) -> Result<bool, AgentError> {
        let count = calls.len();
        generated.called += count;
        let mut ended = false;
        for (index, call) in calls.into_iter().enumerate() {
            emit(
                events,
                AgentEvent::ToolStarted {
                    id: call.id.clone(),
                    name: call.name.clone(),
                    arguments: call.arguments.clone(),
                },
            )
            .await?;
            let Dispatched { ok, output } = if ended {
                // Every call still gets a result, which the model's next request needs.
                refused(NOT_RUN)
            } else if generated.repeated(&call) {
                refused(REPEATED)
            } else {
                let ctx = ToolCtx {
                    session,
                    call_id: call.id.clone(),
                    tool: call.name.clone(),
                    workdir: route.setup.workdir.clone(),
                    mode: route.setup.mode,
                    events: events.clone(),
                    gate: Arc::clone(&self.gate),
                };
                self.tools.dispatch_in(&ctx, &call).await
            };
            if output.denied {
                generated.denied += 1;
            }
            ended |= output.ends_turn || generated.denied >= DENIALS;
            emit(
                events,
                AgentEvent::ToolFinished {
                    id: call.id.clone(),
                    ok,
                    output: output.text.clone(),
                    sources: output.sources.clone(),
                },
            )
            .await?;
            let result = Message::Tool {
                tool_call_id: call.id,
                content: output.text,
                sources: output.sources,
            };
            // A turn that ends on a tool keeps its footer on the last result.
            let meta = (ended && index + 1 == count)
                .then(|| generated.meta(false))
                .flatten();
            self.store.append_reply(session, result, meta).await?;
        }
        Ok(ended)
    }

    /// Asks for the rest of `so_far`, which stopped at the output limit after `log`.
    async fn carry_on(
        &self,
        log: &[Message],
        so_far: &str,
        route: &Route,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
        generated: &mut Generated,
    ) -> Result<Response, AgentError> {
        let mut asked = log.to_vec();
        asked.push(Message::Assistant {
            content: so_far.to_owned(),
            tool_calls: Vec::new(),
        });
        asked.push(Message::User {
            content: CARRY_ON.to_owned(),
        });
        self.generate(&asked, route, None, note, events, generated)
            .await
    }

    /// One request on `log`, streamed to `events` and read to its end. A pending user message
    /// is written to its session once a model has taken the request.
    async fn generate(
        &self,
        log: &[Message],
        route: &Route,
        pending: Option<(SessionId, &mut Option<Message>)>,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
        generated: &mut Generated,
    ) -> Result<Response, AgentError> {
        let specs = self.tools.specs_for(route.setup.mode);
        let mut notes: Vec<&str> = vec![note];
        if route.setup.mode == Mode::Plan {
            notes.push(PLAN_NOTE);
        }
        if generated.nudged {
            notes.push(claims::NUDGE);
        }
        if needs_folder(route, &specs, log) {
            notes.push(claims::NO_FOLDER);
            if !generated.no_folder {
                generated.no_folder = true;
                emit(events, AgentEvent::NoFolder).await?;
            }
        }
        notes.retain(|note| !note.is_empty());
        let note = notes.join("\n");
        let messages = context::render_with_note(&self.prompt.render(), log, &note, self.budget);
        let request = ChatRequest {
            messages: &messages,
            tools: &specs,
            max_tokens: self.budget.output,
            json: false,
            lane: Lane::Interactive,
            label: "Chat reply",
            task: route.task,
            pin: route.pin.clone(),
            thinking: route.thinking,
        };
        let mut stream = self.model.chat(request).await?;
        if let Some((session, pending)) = pending
            && let Some(user) = pending.take()
        {
            self.store.append(session, user).await?;
        }

        let mut text = String::new();
        let mut calls = Vec::new();
        let mut finish = FinishReason::Stop;
        let mut first_delta = None;
        while let Some(event) = stream.next().await {
            match event? {
                // Said again when a later step is answered by another model, so the footer
                // names the one that finished the reply.
                ChatEvent::Served { model, tools } => {
                    let named = Some((model.clone(), tools));
                    if generated.served != named {
                        generated.served = named;
                        emit(events, AgentEvent::Served { model, tools }).await?;
                    }
                }
                ChatEvent::TextDelta(delta) => {
                    first_delta.get_or_insert_with(Instant::now);
                    text.push_str(&delta);
                    emit(events, AgentEvent::TextDelta { text: delta }).await?;
                }
                ChatEvent::ToolCall(call) => calls.push(call),
                ChatEvent::Done {
                    finish: reason,
                    usage,
                } => {
                    if let Some(usage) = usage
                        && let Some(first) = first_delta
                    {
                        generated.tokens += usage.completion_tokens;
                        generated.seconds += first.elapsed().as_secs_f64();
                    }
                    finish = reason;
                    break;
                }
            }
        }
        // Release the model before running tools: a tool that writes with the model itself
        // (draft_story) would otherwise wait forever on the one-generation-at-a-time gate.
        drop(stream);
        Ok(Response {
            text,
            calls,
            finish,
        })
    }
}

/// A chat with tools and no working folder, whose last request asks for files or commands.
fn needs_folder(route: &Route, specs: &[crate::model::ToolSpec], log: &[Message]) -> bool {
    route.task.is_chat()
        && route.setup.workdir.is_none()
        && !specs.is_empty()
        && log
            .iter()
            .rev()
            .find_map(|message| match message {
                Message::User { content } => Some(content.as_str()),
                _ => None,
            })
            .is_some_and(claims::asks_for_action)
}

fn refused(text: &str) -> Dispatched {
    Dispatched {
        ok: false,
        output: text.to_owned().into(),
    }
}

async fn emit(events: &mpsc::Sender<AgentEvent>, event: AgentEvent) -> Result<(), AgentError> {
    events
        .send(event)
        .await
        .map_err(|_| AgentError::Disconnected)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;
    use futures_util::stream;
    use serde_json::{Value, json};

    use super::*;
    use crate::model::{ChatStream, ToolCall, ToolSpec};
    use crate::skills::SkillLibrary;
    use crate::tools::{Tool, ToolError, ToolOutput};

    #[test]
    fn a_chat_goes_where_its_picker_says() {
        let choice = |model: &str, thinking: &str, private: bool| ChatChoice {
            model: model.into(),
            thinking: thinking.into(),
            private,
            mode: Mode::Ask,
        };
        let auto = Route::of(&choice("auto", "high", false));
        assert_eq!((auto.task, auto.pin, auto.thinking), (Purpose::Chat, None, None));
        let neon = Route::of(&choice("relay:gemini-web:Neon", "high", false));
        assert_eq!(neon.pin, Some("relay:gemini-web:Neon".parse().unwrap()));
        assert_eq!(neon.thinking, Some(Thinking::High));
        // A locked chat is the local model's alone, whatever was picked.
        let locked = Route::of(&choice("relay:claude:sonnet", "high", true));
        assert_eq!(
            (locked.task, locked.pin, locked.thinking),
            (Purpose::PrivateChat, None, None)
        );
    }

    #[test]
    fn an_unbelievable_rate_is_not_shown() {
        let rate = |tokens, seconds| {
            let mut generated = Generated::new();
            generated.tokens = tokens;
            generated.seconds = seconds;
            generated.tokens_per_second()
        };
        assert_eq!(rate(1_420, 1.0), Some(1_420));
        // A reply that came in one piece: next to no time between its first word and its end.
        assert_eq!(rate(245, 0.000_008), None);
        assert_eq!(rate(0, 2.0), None);
        assert_eq!(rate(100, 0.0), None);
    }

    /// Replays one scripted response per request.
    struct Scripted(Mutex<Vec<Vec<ChatEvent>>>);

    #[async_trait]
    impl ModelClient for Scripted {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let mut script = self.0.lock().unwrap();
            let events = script.remove(0);
            Ok(Box::pin(stream::iter(events.into_iter().map(Ok))))
        }
    }

    struct Clock;

    #[async_trait]
    impl Tool for Clock {
        fn spec(&self) -> ToolSpec {
            ToolSpec {
                name: "clock",
                description: "Current time.",
                parameters: json!({}),
            }
        }

        async fn call(&self, _: Value) -> Result<ToolOutput, ToolError> {
            Ok(String::from("12:00").into())
        }
    }

    fn done(finish: FinishReason) -> ChatEvent {
        ChatEvent::Done {
            finish,
            usage: None,
        }
    }

    async fn setup(script: Vec<Vec<ChatEvent>>) -> (Agent, SessionId) {
        let store = Store::open_in_memory().unwrap();
        let session = store.create_session().await.unwrap();
        store
            .append(
                session,
                Message::User {
                    content: "time?".into(),
                },
            )
            .await
            .unwrap();
        let mut tools = ToolRegistry::default();
        tools.register(Arc::new(Clock));
        let agent = Agent {
            model: Arc::new(Scripted(Mutex::new(script))),
            tools,
            store,
            prompt: Prompt::new("be brief".into(), Arc::new(SkillLibrary::empty()), None),
            budget: Budget {
                window: 4_000,
                output: 500,
            },
            max_steps: 4,
            gate: Arc::new(crate::chat::Closed::default()),
        };
        (agent, session)
    }

    async fn collect(
        agent: &Agent,
        session: SessionId,
    ) -> (Result<(), AgentError>, Vec<AgentEvent>) {
        let (sender, mut receiver) = mpsc::channel(32);
        let result = agent.run(session, "", &sender).await;
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        (result, events)
    }

    #[tokio::test]
    async fn calls_a_tool_then_answers() {
        let call = ToolCall {
            id: "c1".into(),
            name: "clock".into(),
            arguments: "{}".into(),
        };
        let (agent, session) = setup(vec![
            vec![ChatEvent::ToolCall(call), done(FinishReason::ToolCalls)],
            vec![
                ChatEvent::TextDelta("It is 12:00.".into()),
                done(FinishReason::Stop),
            ],
        ])
        .await;

        let (result, events) = collect(&agent, session).await;
        result.unwrap();
        assert_eq!(
            events,
            vec![
                AgentEvent::ToolStarted {
                    id: "c1".into(),
                    name: "clock".into(),
                    arguments: "{}".into(),
                },
                AgentEvent::ToolFinished {
                    id: "c1".into(),
                    ok: true,
                    output: "12:00".into(),
                    sources: Vec::new(),
                },
                AgentEvent::TextDelta {
                    text: "It is 12:00.".into()
                },
                AgentEvent::Finished {
                    tokens_per_second: None
                },
            ]
        );
        let log = agent.store.session_messages(session).await.unwrap();
        assert_eq!(
            log[2],
            Message::Tool {
                tool_call_id: "c1".into(),
                content: "12:00".into(),
                sources: Vec::new(),
            }
        );
        assert_eq!(log.len(), 4);
    }

    struct Down;

    #[async_trait]
    impl ModelClient for Down {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            Err(ModelError::Unavailable(
                "no provider on the chat route is available".into(),
            ))
        }
    }

    #[tokio::test]
    async fn the_message_is_kept_only_once_a_model_takes_it_and_served_goes_out_once() {
        let served = || ChatEvent::Served {
            model: "relay:claude:sonnet".into(),
            tools: false,
        };
        let call = ToolCall {
            id: "c1".into(),
            name: "clock".into(),
            arguments: "{}".into(),
        };
        let (mut agent, session) = setup(vec![
            vec![
                served(),
                ChatEvent::ToolCall(call),
                done(FinishReason::ToolCalls),
            ],
            vec![
                served(),
                ChatEvent::TextDelta("Noon.".into()),
                done(FinishReason::Stop),
            ],
        ])
        .await;
        let question = || Message::User {
            content: "and now?".into(),
        };
        let (sender, mut receiver) = mpsc::channel(32);
        agent
            .answer(session, question(), "", &sender)
            .await
            .unwrap();
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        let served_events = events
            .iter()
            .filter(|event| matches!(event, AgentEvent::Served { .. }))
            .count();
        assert_eq!(served_events, 1);
        assert_eq!(
            events[0],
            AgentEvent::Served {
                model: "relay:claude:sonnet".into(),
                tools: false
            }
        );
        let log = agent.store.session_messages(session).await.unwrap();
        assert_eq!(log[1], question());
        assert_eq!(log.len(), 5);

        // No model takes it: the message is not left in the chat.
        agent.model = Arc::new(Down);
        let (sender, _receiver) = mpsc::channel(32);
        let failed = agent.answer(session, question(), "", &sender).await;
        assert!(matches!(failed, Err(AgentError::Model(_))));
        assert_eq!(
            agent.store.session_messages(session).await.unwrap().len(),
            5
        );
    }

    /// A tool that generates with the same model, like `draft_story`.
    struct Writer(Arc<dyn ModelClient>);

    #[async_trait]
    impl Tool for Writer {
        fn spec(&self) -> ToolSpec {
            ToolSpec {
                name: "writer",
                description: "Writes with the model.",
                parameters: json!({}),
            }
        }

        async fn call(&self, _: Value) -> Result<ToolOutput, ToolError> {
            let messages = [Message::User {
                content: "write".into(),
            }];
            let request = ChatRequest {
                messages: &messages,
                tools: &[],
                max_tokens: 10,
                json: false,
                lane: Lane::Interactive,
                label: "Drafting a story",
                task: Purpose::Other,
                pin: None,
                thinking: None,
            };
            let mut stream = self.0.chat(request).await.unwrap();
            let mut text = String::new();
            while let Some(event) = stream.next().await {
                if let Ok(ChatEvent::TextDelta(delta)) = event {
                    text.push_str(&delta);
                }
            }
            Ok(text.into())
        }
    }

    #[tokio::test]
    async fn a_tool_can_use_the_gated_model_the_agent_uses() {
        let call = ToolCall {
            id: "w1".into(),
            name: "writer".into(),
            arguments: "{}".into(),
        };
        let scripted = Scripted(Mutex::new(vec![
            vec![ChatEvent::ToolCall(call), done(FinishReason::ToolCalls)],
            vec![
                ChatEvent::TextDelta("a draft".into()),
                done(FinishReason::Stop),
            ],
            vec![
                ChatEvent::TextDelta("Done.".into()),
                done(FinishReason::Stop),
            ],
        ]));
        let (_, temperature) = tokio::sync::watch::channel(Some(70));
        let gated: Arc<dyn ModelClient> = Arc::new(crate::model::GatedModel::new(
            Arc::new(scripted),
            temperature,
        ));
        let (mut agent, session) = setup(Vec::new()).await;
        agent.model = Arc::clone(&gated);
        agent.tools.register(Arc::new(Writer(gated)));

        let finished =
            tokio::time::timeout(std::time::Duration::from_secs(5), collect(&agent, session)).await;
        let (result, _) = finished.expect("the agent deadlocked on the model gate");
        result.unwrap();
    }

    #[tokio::test]
    async fn an_empty_response_is_an_error() {
        let (agent, session) = setup(vec![vec![done(FinishReason::Stop)]]).await;
        assert!(matches!(
            collect(&agent, session).await.0,
            Err(AgentError::EmptyResponse)
        ));
    }

    /// Replays a script and keeps what each request asked.
    struct Asked {
        script: Mutex<Vec<Vec<ChatEvent>>>,
        seen: Mutex<Vec<Vec<Message>>>,
    }

    #[async_trait]
    impl ModelClient for Asked {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            self.seen.lock().unwrap().push(request.messages.to_vec());
            let events = self.script.lock().unwrap().remove(0);
            Ok(Box::pin(stream::iter(events.into_iter().map(Ok))))
        }
    }

    fn asked(script: Vec<Vec<ChatEvent>>) -> Arc<Asked> {
        Arc::new(Asked {
            script: Mutex::new(script),
            seen: Mutex::new(Vec::new()),
        })
    }

    fn served(model: &str) -> ChatEvent {
        ChatEvent::Served {
            model: model.into(),
            tools: true,
        }
    }

    fn cut(text: &str) -> Vec<ChatEvent> {
        vec![
            ChatEvent::TextDelta(text.into()),
            done(FinishReason::Length),
        ]
    }

    /// `events`, announced as served by `model`.
    fn by(model: &str, mut events: Vec<ChatEvent>) -> Vec<ChatEvent> {
        events.insert(0, served(model));
        events
    }

    async fn answered(agent: &Agent, session: SessionId) -> Vec<AgentEvent> {
        let (sender, mut receiver) = mpsc::channel(64);
        let question = Message::User {
            content: "write it all".into(),
        };
        agent.answer(session, question, "", &sender).await.unwrap();
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        events
    }

    #[tokio::test]
    async fn a_long_answer_continues_instead_of_failing() {
        let (mut agent, session) = setup(Vec::new()).await;
        let model = asked(vec![
            by("groq:openai/gpt-oss-120b", cut("fn main() {\n    let n")),
            vec![
                ChatEvent::TextDelta(" = 1;\n}\n".into()),
                done(FinishReason::Stop),
            ],
        ]);
        agent.model = model.clone();
        let events = answered(&agent, session).await;
        assert!(!events.iter().any(|event| matches!(
            event,
            AgentEvent::Error { .. } | AgentEvent::Truncated
        )));
        assert!(matches!(events.last(), Some(AgentEvent::Finished { .. })));

        // The same model was shown its own words and asked to go on from there.
        let seen = model.seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 2);
        let n = seen[1].len();
        assert_eq!(
            seen[1][n - 2],
            Message::Assistant {
                content: "fn main() {\n    let n".into(),
                tool_calls: Vec::new(),
            }
        );
        assert_eq!(seen[1][n - 1].text(), CARRY_ON);

        // One reply, whole, with no trace of the request to continue.
        let log = agent.store.session_messages_timed(session).await.unwrap();
        assert_eq!(log.len(), 3, "the question, its answer, nothing else");
        assert_eq!(log[2].message.text(), "fn main() {\n    let n = 1;\n}\n");
        let reply = log[2].reply.clone().unwrap();
        assert_eq!(reply.model, "groq:openai/gpt-oss-120b");
        assert!(!reply.truncated);
    }

    #[tokio::test]
    async fn continue_stops_after_three_and_offers_a_button() {
        let (mut agent, session) = setup(Vec::new()).await;
        agent.model = asked(vec![
            by("relay:claude:sonnet", cut("a")),
            cut("b"),
            cut("c"),
            cut("d"),
        ]);
        let events = answered(&agent, session).await;
        let n = events.len();
        assert_eq!(events[n - 2], AgentEvent::Truncated);
        assert!(matches!(events[n - 1], AgentEvent::Finished { .. }));
        let log = agent.store.session_messages_timed(session).await.unwrap();
        assert_eq!(log.last().unwrap().message.text(), "abcd");
        assert!(log.last().unwrap().reply.as_ref().unwrap().truncated);

        // Continue adds the rest to that same message.
        let model = asked(vec![vec![
            ChatEvent::TextDelta("e".into()),
            done(FinishReason::Stop),
        ]]);
        agent.model = model.clone();
        let (sender, mut receiver) = mpsc::channel(64);
        agent.continue_reply(session, "", &sender).await.unwrap();
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        assert_eq!(
            events,
            vec![
                AgentEvent::Served {
                    model: "relay:claude:sonnet".into(),
                    tools: true
                },
                AgentEvent::TextDelta { text: "e".into() },
                AgentEvent::Finished {
                    tokens_per_second: None
                },
            ]
        );
        let seen = model.seen.lock().unwrap().clone();
        let asked_with = &seen[0];
        assert_eq!(asked_with[asked_with.len() - 2].text(), "abcd");
        let log = agent.store.session_messages_timed(session).await.unwrap();
        assert_eq!(log.len(), 3);
        let last = log.last().unwrap();
        assert_eq!(last.message.text(), "abcde");
        let reply = last.reply.as_ref().unwrap();
        assert_eq!(reply.model, "relay:claude:sonnet");
        assert!(!reply.truncated);

        // Nothing cut off to continue: it says so.
        let (sender, _receiver) = mpsc::channel(8);
        agent
            .store
            .append(
                session,
                Message::User {
                    content: "thanks".into(),
                },
            )
            .await
            .unwrap();
        assert!(matches!(
            agent.continue_reply(session, "", &sender).await,
            Err(AgentError::NothingToContinue)
        ));
    }

    #[tokio::test]
    async fn the_model_that_finished_the_reply_is_kept_on_it_for_after_a_reload() {
        let call = ToolCall {
            id: "c1".into(),
            name: "clock".into(),
            arguments: "{}".into(),
        };
        let (mut agent, session) = setup(Vec::new()).await;
        // Groq takes the tool step; its key then rests and Claude writes the answer.
        agent.model = asked(vec![
            vec![
                served("groq:openai/gpt-oss-120b"),
                ChatEvent::ToolCall(call),
                done(FinishReason::ToolCalls),
            ],
            vec![
                served("relay:claude:sonnet"),
                ChatEvent::TextDelta("Noon.".into()),
                done(FinishReason::Stop),
            ],
        ]);
        let events = answered(&agent, session).await;
        let named: Vec<_> = events
            .iter()
            .filter_map(|event| match event {
                AgentEvent::Served { model, .. } => Some(model.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(named, ["groq:openai/gpt-oss-120b", "relay:claude:sonnet"]);
        let log = agent.store.session_messages_timed(session).await.unwrap();
        // The question once; the footer only on the message that ends the reply.
        let questions = log
            .iter()
            .filter(|timed| timed.message == Message::User { content: "write it all".into() })
            .count();
        assert_eq!(questions, 1);
        assert!(log[..log.len() - 1].iter().all(|timed| timed.reply.is_none()));
        let reply = log.last().unwrap().reply.clone().unwrap();
        assert_eq!(reply.model, "relay:claude:sonnet");
        // It goes out with the message, and the model is never sent it.
        let sent = serde_json::to_value(log.last().unwrap()).unwrap();
        assert_eq!(sent["reply"]["model"], "relay:claude:sonnet");
        let plain = agent.store.session_messages(session).await.unwrap();
        assert_eq!(
            plain.last().unwrap(),
            &Message::Assistant {
                content: "Noon.".into(),
                tool_calls: Vec::new()
            }
        );
    }

    /// Answers with `ends_turn` or `denied` set, as a plan or a refusal will.
    struct Flagged {
        name: &'static str,
        ends_turn: bool,
        denied: bool,
    }

    #[async_trait]
    impl Tool for Flagged {
        fn spec(&self) -> ToolSpec {
            ToolSpec {
                name: self.name,
                description: "Flags.",
                parameters: json!({}),
            }
        }

        async fn call(&self, _: Value) -> Result<ToolOutput, ToolError> {
            Ok(ToolOutput {
                text: format!("{} done", self.name),
                ends_turn: self.ends_turn,
                denied: self.denied,
                ..ToolOutput::default()
            })
        }
    }

    fn calling(names: &[&str]) -> Vec<ChatEvent> {
        let mut events: Vec<ChatEvent> = names
            .iter()
            .enumerate()
            .map(|(index, name)| {
                ChatEvent::ToolCall(ToolCall {
                    id: format!("{name}{index}"),
                    name: (*name).into(),
                    arguments: "{}".into(),
                })
            })
            .collect();
        events.insert(0, served("groq:openai/gpt-oss-120b"));
        events.push(done(FinishReason::ToolCalls));
        events
    }

    fn results(events: &[AgentEvent]) -> Vec<String> {
        events
            .iter()
            .filter_map(|event| match event {
                AgentEvent::ToolFinished { output, .. } => Some(output.clone()),
                _ => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn a_call_that_ends_the_turn_ends_it_and_keeps_the_footer() {
        let (mut agent, session) = setup(vec![calling(&["plan", "clock"])]).await;
        agent.tools.register(Arc::new(Flagged {
            name: "plan",
            ends_turn: true,
            denied: false,
        }));
        let (result, events) = collect(&agent, session).await;
        result.unwrap();
        // The call after it is answered, not run, and no model is asked again.
        assert_eq!(results(&events), ["plan done", NOT_RUN]);
        assert!(matches!(events.last(), Some(AgentEvent::Finished { .. })));
        let log = agent.store.session_messages_timed(session).await.unwrap();
        assert!(matches!(log.last().unwrap().message, Message::Tool { .. }));
        assert_eq!(
            log.last().unwrap().reply.as_ref().unwrap().model,
            "groq:openai/gpt-oss-120b"
        );
    }

    #[tokio::test]
    async fn two_refusals_end_the_turn() {
        let (mut agent, session) = setup(vec![
            calling(&["ask"]),
            calling(&["ask", "clock"]),
        ])
        .await;
        agent.tools.register(Arc::new(Flagged {
            name: "ask",
            ends_turn: false,
            denied: true,
        }));
        let (result, events) = collect(&agent, session).await;
        result.unwrap();
        assert_eq!(results(&events), ["ask done", "ask done", NOT_RUN]);
        assert!(events.iter().all(|event| !matches!(
            event,
            AgentEvent::ToolFinished { ok: true, .. }
        )));
    }

    #[tokio::test]
    async fn the_same_call_a_third_time_is_not_run() {
        let call = |id: &str, arguments: &str| {
            ChatEvent::ToolCall(ToolCall {
                id: id.into(),
                name: "clock".into(),
                arguments: arguments.into(),
            })
        };
        let (agent, session) = setup(vec![
            vec![call("a", "{}"), call("b", "{ }"), done(FinishReason::ToolCalls)],
            vec![call("c", "{}"), done(FinishReason::ToolCalls)],
            vec![ChatEvent::TextDelta("Noon.".into()), done(FinishReason::Stop)],
        ])
        .await;
        let (result, events) = collect(&agent, session).await;
        result.unwrap();
        assert_eq!(results(&events), ["12:00", "12:00", REPEATED]);
    }

    const CLAIM: &str = "I have created the animated opening in `HelloAnimated.jsx`.";

    fn served_with(tools: bool) -> ChatEvent {
        ChatEvent::Served {
            model: "relay:gemini-web:Neon".into(),
            tools,
        }
    }

    fn said(text: &str) -> Vec<ChatEvent> {
        vec![ChatEvent::TextDelta(text.into()), done(FinishReason::Stop)]
    }

    fn notes(seen: &[Message]) -> String {
        seen.iter()
            .filter_map(|message| match message {
                Message::System { content } => Some(content.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn warned(events: &[AgentEvent]) -> usize {
        events
            .iter()
            .filter(|event| matches!(event, AgentEvent::TextDelta { text } if text.contains(claims::WARNING)))
            .count()
    }

    #[tokio::test]
    async fn a_claim_without_a_tool_is_warned_and_retried_once_with_the_tools() {
        let (mut agent, session) = setup(Vec::new()).await;
        let call = ToolCall {
            id: "c1".into(),
            name: "clock".into(),
            arguments: "{}".into(),
        };
        let mut first = said(CLAIM);
        first.insert(0, served_with(true));
        let model = asked(vec![
            first,
            vec![ChatEvent::ToolCall(call), done(FinishReason::ToolCalls)],
            said("Done: it is 12:00."),
        ]);
        agent.model = model.clone();
        let events = answered(&agent, session).await;
        assert_eq!(warned(&events), 1);
        {
            let seen = model.seen.lock().unwrap();
            assert_eq!(seen.len(), 3);
            assert!(!notes(&seen[0]).contains(claims::NUDGE));
            assert!(notes(&seen[1]).contains(claims::NUDGE));
        }
        let log = agent.store.session_messages(session).await.unwrap();
        let claimed = log.iter().any(|message| matches!(message, Message::Assistant { content, .. } if content.starts_with(CLAIM) && content.contains(claims::WARNING)));
        assert!(claimed, "the claim is kept with its warning");
        // The final answer came after a tool ran: no second warning.
        assert!(matches!(log.last(), Some(Message::Assistant { content, .. }) if content == "Done: it is 12:00."));
    }

    #[tokio::test]
    async fn a_claim_is_retried_at_most_once_and_never_without_tools() {
        let (mut agent, session) = setup(Vec::new()).await;
        let mut first = said(CLAIM);
        first.insert(0, served_with(true));
        // Claims again on the retry: warned again, and the turn ends.
        agent.model = asked(vec![first, said(CLAIM)]);
        let events = answered(&agent, session).await;
        assert_eq!(warned(&events), 2);

        let (mut agent, session) = setup(Vec::new()).await;
        let mut only = said(CLAIM);
        only.insert(0, served_with(false));
        // Without tools there is nothing to retry with: one response, one warning.
        agent.model = asked(vec![only]);
        let events = answered(&agent, session).await;
        assert_eq!(warned(&events), 1);
    }

    #[tokio::test]
    async fn a_plain_explanation_is_not_warned() {
        let (mut agent, session) = setup(Vec::new()).await;
        agent.model = asked(vec![said("You can create `App.jsx` with the code below.")]);
        assert_eq!(warned(&answered(&agent, session).await), 0);
    }

    #[tokio::test]
    async fn a_request_for_files_without_a_folder_is_told_to_ask_for_one() {
        let (mut agent, session) = setup(Vec::new()).await;
        let model = asked(vec![said("Pick a folder first."), said("ok")]);
        agent.model = model.clone();
        let (sender, mut receiver) = mpsc::channel(64);
        let ask = Message::User {
            content: "scaffold a react project and run it".into(),
        };
        agent.answer(session, ask, "", &sender).await.unwrap();
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        assert_eq!(events.iter().filter(|event| **event == AgentEvent::NoFolder).count(), 1);
        assert!(notes(&model.seen.lock().unwrap()[0]).contains(claims::NO_FOLDER));

        // A question needs no folder.
        let events = answered(&agent, session).await;
        assert!(!events.contains(&AgentEvent::NoFolder));
        assert!(!notes(&model.seen.lock().unwrap()[1]).contains(claims::NO_FOLDER));
    }

    #[tokio::test]
    async fn save_files_is_a_turn_of_write_file_calls_that_the_log_keeps() {
        let (agent, session) = setup(Vec::new()).await;
        let (sender, mut receiver) = mpsc::channel(64);
        let files = vec![("src/App.jsx".to_owned(), "export default 1;".to_owned())];
        agent.save_files(session, files, &sender).await.unwrap();
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        assert!(events.iter().any(|event| matches!(event, AgentEvent::ToolStarted { name, .. } if name == "write_file")));
        assert!(matches!(events.last(), Some(AgentEvent::Finished { .. })));
        let log = agent.store.session_messages(session).await.unwrap();
        let Some(Message::Assistant { tool_calls, .. }) = log.iter().rev().find(|message| matches!(message, Message::Assistant { .. })) else {
            panic!("no assistant message");
        };
        assert_eq!(tool_calls.len(), 1);
        assert!(tool_calls[0].arguments.contains("src/App.jsx"));
        // Its result is stored, so the next request sees what happened.
        assert!(matches!(log.last(), Some(Message::Tool { .. })));
    }
}
