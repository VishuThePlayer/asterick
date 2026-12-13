//! The agent loop: render context, call the model, run requested tools, repeat.

use std::sync::Arc;
use std::time::Instant;

use futures_util::StreamExt;
use serde::Serialize;
use tokio::sync::mpsc;

use crate::context::{self, Budget};
use crate::model::{
    ChatEvent, ChatRequest, FinishReason, Lane, Message, ModelClient, ModelError, Purpose, Source,
    Thinking, ToolCall,
};
use crate::providers::HopSpec;
use crate::prompt::Prompt;
use crate::store::{ChatChoice, ReplyMeta, SessionId, Store, StoreError};
use crate::tools::{Dispatched, ToolRegistry};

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
            };
        }
        let pin = (choice.model != "auto")
            .then(|| choice.model.parse::<HopSpec>().ok())
            .flatten();
        Self {
            task: Purpose::Chat,
            thinking: pin.as_ref().and_then(|_| Thinking::named(&choice.thinking)),
            pin,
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

/// What the model produced over the steps of one reply.
struct Generated {
    tokens: u32,
    seconds: f64,
    /// The model last announced in a `served` event, and whether it had the tools.
    served: Option<(String, bool)>,
    started: Instant,
    /// Seconds already spent on the reply before this run, when it is continued.
    earlier: u32,
}

impl Generated {
    fn new() -> Self {
        Self {
            tokens: 0,
            seconds: 0.0,
            served: None,
            started: Instant::now(),
            earlier: 0,
        }
    }

    fn tokens_per_second(&self) -> Option<u32> {
        // Rounded to a whole number, which is all the screen shows.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        (self.seconds > 0.0).then(|| (f64::from(self.tokens) / self.seconds).round() as u32)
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
        let route = Route::of(&self.store.chat_choice(session).await?);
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

    async fn run_with(
        &self,
        session: SessionId,
        mut pending: Option<Message>,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let mut generated = Generated::new();
        let route = Route::of(&self.store.chat_choice(session).await?);
        for _ in 0..self.max_steps {
            let step = self.step(session, &route, &mut pending, note, events, &mut generated);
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
        route: &Route,
        pending: &mut Option<Message>,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
        generated: &mut Generated,
    ) -> Result<Step, AgentError> {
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

        for call in calls {
            emit(
                events,
                AgentEvent::ToolStarted {
                    id: call.id.clone(),
                    name: call.name.clone(),
                    arguments: call.arguments.clone(),
                },
            )
            .await?;
            let Dispatched { ok, output } = self.tools.dispatch(&call).await;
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
            self.store
                .append(
                    session,
                    Message::Tool {
                        tool_call_id: call.id,
                        content: output.text,
                        sources: output.sources,
                    },
                )
                .await?;
        }
        Ok(Step::Continue)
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
        let messages = context::render_with_note(&self.prompt.render(), log, note, self.budget);
        let specs = self.tools.specs();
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
}
