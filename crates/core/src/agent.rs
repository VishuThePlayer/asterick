//! The agent loop: render context, call the model, run requested tools, repeat.

use std::sync::Arc;
use std::time::Instant;

use futures_util::StreamExt;
use serde::Serialize;
use tokio::sync::mpsc;

use crate::context::{self, Budget};
use crate::model::{
    ChatEvent, ChatRequest, FinishReason, Lane, Message, ModelClient, ModelError, Purpose, Source,
    Thinking,
};
use crate::providers::HopSpec;
use crate::prompt::Prompt;
use crate::store::{ChatChoice, SessionId, Store, StoreError};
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
    #[error("the response was cut off at the output limit")]
    OutputTruncated,
    #[error("stopped after {0} steps without finishing")]
    StepLimit(u32),
    #[error("the client disconnected")]
    Disconnected,
}

/// What the model produced over the steps of one reply.
#[derive(Default)]
struct Generated {
    tokens: u32,
    seconds: f64,
    /// Whether this reply's `served` event has gone out.
    served: bool,
}

impl Generated {
    fn tokens_per_second(&self) -> Option<u32> {
        // Rounded to a whole number, which is all the screen shows.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        (self.seconds > 0.0).then(|| (f64::from(self.tokens) / self.seconds).round() as u32)
    }
}

enum Step {
    Continue,
    Finished,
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

    async fn run_with(
        &self,
        session: SessionId,
        mut pending: Option<Message>,
        note: &str,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let mut generated = Generated::default();
        let route = Route::of(&self.store.chat_choice(session).await?);
        for _ in 0..self.max_steps {
            let step = self.step(session, &route, &mut pending, note, events, &mut generated);
            if let Step::Finished = step.await? {
                let finished = AgentEvent::Finished {
                    tokens_per_second: generated.tokens_per_second(),
                };
                return emit(events, finished).await;
            }
        }
        Err(AgentError::StepLimit(self.max_steps))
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
        let messages = context::render_with_note(&self.prompt.render(), &log, note, self.budget);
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
        if let Some(user) = pending.take() {
            self.store.append(session, user).await?;
        }

        let mut text = String::new();
        let mut calls = Vec::new();
        let mut first_delta = None;
        while let Some(event) = stream.next().await {
            match event? {
                ChatEvent::Served { model, tools } => {
                    if !generated.served {
                        generated.served = true;
                        emit(events, AgentEvent::Served { model, tools }).await?;
                    }
                }
                ChatEvent::TextDelta(delta) => {
                    first_delta.get_or_insert_with(Instant::now);
                    text.push_str(&delta);
                    emit(events, AgentEvent::TextDelta { text: delta }).await?;
                }
                ChatEvent::ToolCall(call) => calls.push(call),
                ChatEvent::Done { finish, usage } => {
                    if let Some(usage) = usage
                        && let Some(first) = first_delta
                    {
                        generated.tokens += usage.completion_tokens;
                        generated.seconds += first.elapsed().as_secs_f64();
                    }
                    if finish == FinishReason::Length {
                        return Err(AgentError::OutputTruncated);
                    }
                    break;
                }
            }
        }
        // Release the model before running tools: a tool that writes with the model itself
        // (draft_story) would otherwise wait forever on the one-generation-at-a-time gate.
        drop(stream);
        if text.is_empty() && calls.is_empty() {
            return Err(AgentError::EmptyResponse);
        }

        let reply = Message::Assistant {
            content: text,
            tool_calls: calls.clone(),
        };
        self.store.append(session, reply).await?;
        if calls.is_empty() {
            return Ok(Step::Finished);
        }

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
    async fn empty_and_truncated_responses_are_errors() {
        let (agent, session) = setup(vec![vec![done(FinishReason::Stop)]]).await;
        assert!(matches!(
            collect(&agent, session).await.0,
            Err(AgentError::EmptyResponse)
        ));

        let (agent, session) = setup(vec![vec![
            ChatEvent::TextDelta("a".into()),
            done(FinishReason::Length),
        ]])
        .await;
        assert!(matches!(
            collect(&agent, session).await.0,
            Err(AgentError::OutputTruncated)
        ));
    }
}
