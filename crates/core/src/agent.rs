//! The agent loop: render context, call the model, run requested tools, repeat.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use futures_util::StreamExt;
use serde::Serialize;
use tokio::sync::mpsc;

use crate::chat::{Build, Choice, Gate, Mode, claims};
use crate::context::{self, Budget};
use crate::model::{
    ChatEvent, ChatRequest, FinishReason, Lane, Message, ModelClient, ModelError, Purpose, Source,
    Thinking, ToolCall,
};
use crate::providers::HopSpec;
use crate::prompt::Prompt;
use crate::store::{
    ChatChoice, ChatSetup, ImageSource, ReplyMeta, ReplyNote, SessionId, Store, StoreError,
};
use crate::images::ChatImages;
use crate::tools::{
    BatchWrite, CHIP_CALL, Dispatched, Effect, GENERATE_IMAGE, PLAN_NOTE, ToolCtx, ToolRegistry,
    write_batch,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    /// Which model is answering ("provider:model") and whether it was given the tools. Sent once
    /// per reply, before its text.
    Served {
        model: String,
        tools: bool,
        /// What the Build chip came to for this reply: `artifact` or `files`. Chats only.
        #[serde(skip_serializing_if = "Option::is_none")]
        build: Option<Build>,
    },
    TextDelta {
        text: String,
    },
    /// Gemini web's final answer did not start with what was streamed: the step's text so far
    /// (`replaced`, which ends the reply's text) becomes `text`.
    TextReplace {
        replaced: String,
        text: String,
    },
    /// Where a Gemini web request is before its text comes: queued (with `ahead`), opening,
    /// typing, sent, answering. A status line only; never stored.
    Progress {
        stage: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        ahead: Option<u32>,
        /// For `cooldown`: when the request is sent again by itself (RFC 3339).
        #[serde(skip_serializing_if = "Option::is_none")]
        until: Option<String>,
    },
    /// The pages the model grounded its own answer on, with no tool call (Gemini's search).
    Sources {
        sources: Vec<Source>,
    },
    /// One quiet line under the answer: another model answered, the thinking level was not
    /// applied, older output was shortened, it queued.
    Note {
        code: String,
        text: String,
    },
    /// A picture request began. `id` names the card; `started_at` lets a page opened mid-run
    /// show the true elapsed time.
    ImageStarted {
        id: String,
        call_id: String,
        prompt: String,
        aspect: Option<String>,
        count: u32,
        started_at: String,
        /// The median of the last ten runs, when there were three or more: "usually about 40 s".
        typical_ms: Option<u64>,
        from_image: Option<String>,
        version_of: Option<String>,
        source: ImageSource,
    },
    /// Where it is, as far as is truly known: queued, sending, drawing, fetching, saving.
    ImageStage {
        id: String,
        stage: String,
        at: String,
        /// Requests ahead of it, while queued.
        ahead: Option<u32>,
    },
    ImageDone {
        id: String,
        images: Vec<DrawnImage>,
        /// Asked for but not made, each with its reason.
        missing: Vec<ImageMissing>,
    },
    ImageFailed {
        id: String,
        code: String,
        message: String,
        action: Option<String>,
        retry_at: Option<String>,
        chat_url: Option<String>,
        /// Gemini's own words: its refusal, or its text instead of a picture.
        detail: Option<String>,
        /// The prompt reached Gemini, so the request was used up.
        sent: bool,
        /// The step asked to draw (`comma:aistudio:gemini-nano-banana-3`), so the card opens the
        /// right site; none for a picture inside an answer.
        model: Option<String>,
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
        /// The tool's own time, without any wait for his answer to a permission question.
        /// None for a call that was not run.
        #[serde(skip_serializing_if = "Option::is_none")]
        ms: Option<u64>,
    },
    /// The reply stopped at the output limit with its continues used up; the UI offers
    /// Continue. Sent just before `finished`.
    Truncated,
    /// He asked for files or commands in a chat with no working folder: the UI offers Pick a
    /// folder. At most once per turn. `missing` names the folder he had picked when it no
    /// longer exists on disk.
    NoFolder {
        #[serde(skip_serializing_if = "Option::is_none")]
        missing: Option<String>,
    },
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
        /// For a batch (Save to folder): every file, marked when it exists, with its diff.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        files: Vec<AskedFile>,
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
        /// For the action card, when the failure was typed (`not_logged_in`, `relay_down`...).
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        action: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        retry_at: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        chat_url: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        choices: Vec<String>,
    },
}

/// One file of a batch question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AskedFile {
    pub path: String,
    pub exists: bool,
    pub added: usize,
    pub removed: usize,
    /// Empty for a picture.
    pub diff: String,
    pub binary: bool,
    pub bytes: usize,
}

/// A drawn picture as the card needs it: `tiny` is a data URL under 1 KB for the blur-up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DrawnImage {
    pub image_id: String,
    pub width: u32,
    pub height: u32,
    pub tiny: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ImageMissing {
    pub code: String,
    pub message: String,
}

impl AgentEvent {
    /// The run's failure, with what to do about it when the error was typed.
    #[must_use]
    pub fn failure(error: &AgentError) -> Self {
        let typed = match error {
            AgentError::Model(model) => model.typed(),
            _ => None,
        };
        let typed = typed.unwrap_or_default();
        let some = |text: String| (!text.is_empty()).then_some(text);
        Self::Error {
            message: error.to_string(),
            code: some(typed.code),
            action: typed.action,
            retry_at: typed.retry_at,
            chat_url: typed.chat_url,
            choices: typed.choices,
        }
    }
}

/// Where a chat's requests go, from what it was set to in the picker.
struct Route {
    task: Purpose,
    pin: Option<HopSpec>,
    thinking: Option<Thinking>,
    /// The Build chip: Auto, Artifact or Files.
    build: Build,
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
                build: choice.build,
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
            build: choice.build,
            setup: ChatSetup::default(),
        }
    }

    /// Gemini web at thinking High, which answers without tools.
    fn neon_high(&self) -> bool {
        self.thinking == Some(Thinking::High)
            && self
                .pin
                .as_ref()
                .is_some_and(|pin| pin.model.starts_with("gemini-web"))
    }

    /// For a request to change the project that this Artifact reply cannot carry out: the note's
    /// code, what the model is told and what he is told.
    fn build_switch(&self) -> (&'static str, &'static str, &'static str) {
        if self.neon_high() {
            (
                BUILD_HIGH_CODE,
                claims::PROJECT_IN_ARTIFACT,
                "Neon on High has no tools, so nothing in the folder was changed. Switch thinking to Low to let it edit the project.",
            )
        } else {
            (
                BUILD_SWITCH_CODE,
                claims::PROJECT_IN_ARTIFACT,
                "Build is set to Artifact, so nothing in the folder was changed. Switch Build to Files to let it edit the project.",
            )
        }
    }

    /// What the Build chip comes to for a request whose last words from him are `asked`. A
    /// picked mode always holds. On Auto, a question is never a build, nor is anything that does
    /// not ask for something to be made. A build is an Artifact at Neon High (no tools there);
    /// with a folder set it is Files, unless he asks only to see it; with no folder it is Files
    /// when it must run something (which raises the Pick a folder card), else an Artifact.
    fn build_for(&self, asked: &str) -> Option<Build> {
        match self.build {
            Build::Auto => {
                let building = claims::changes_project(asked)
                    || claims::self_contained(asked)
                    || claims::asks_for_action(asked)
                    || claims::wants_to_see(asked);
                if claims::is_question(asked) || !building {
                    None
                } else if self.neon_high() {
                    Some(Build::Artifact)
                } else if self.setup.workdir.is_some() {
                    Some(if claims::only_show(asked) {
                        Build::Artifact
                    } else {
                        Build::Files
                    })
                } else if claims::needs_hands(asked) {
                    Some(Build::Files)
                } else {
                    Some(Build::Artifact)
                }
            }
            picked => Some(picked),
        }
    }
}

/// The stored note that brings back the Pick a folder card on a saved reply.
pub const NO_FOLDER_CODE: &str = "no_folder";
/// The same, for a folder that was picked and has since been deleted.
pub const MISSING_FOLDER_CODE: &str = "workdir_missing";
/// The note with a one-tap switch to Files, when he asked to change the project in Artifact mode.
pub const BUILD_SWITCH_CODE: &str = "build_switch";
/// The same at Neon High, which has no tools in any mode: the way out is thinking Low.
pub const BUILD_HIGH_CODE: &str = "build_switch_high";

/// What a model in Artifact mode is told: whole files as named fences, nothing described that
/// is not there. Canvas is allowed for Gemini web: Comma reads it back into files.
pub const ARTIFACT_NOTE: &str = "Build mode is Artifact: give complete files. Put each in its \
own fenced block whose info string names it, like ```tsx title=\"src/App.tsx\"```. For a page \
or a component, one self-contained file is best (an index.html with its CSS and script inside, \
or one App.jsx with a default export). Do not describe files you have not included, and do not \
say you saved or created anything: he previews and saves the files himself.";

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
/// What `generate_image` is told in a chat locked to this machine.
const LOCKED_NO_PICTURES: &str = "error: this chat is locked to this machine, and pictures are \
                                  drawn by Gemini in the cloud, so none can be made here";

/// What the model produced over the steps of one reply.
struct Generated {
    tokens: u32,
    seconds: f64,
    /// The model last announced in a `served` event, and whether it had the tools.
    served: Option<(String, bool)>,
    started: Instant,
    /// Seconds already spent on the reply before this run, when it is continued.
    earlier: u32,
    /// The models' own time: each step from its request to its last word, with no tool and
    /// no wait for him in it. `earlier_model` is what a continued reply had already.
    model: std::time::Duration,
    earlier_model: u32,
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
    /// The notes said in this turn (code, text), kept with the reply.
    notes: Vec<(String, String)>,
    /// What the Build chip came to, when the request was a build ask.
    build: Option<Build>,
    /// The chat's working folder, when it was set but no longer exists on disk.
    workdir_missing: Option<String>,
    /// How many steps sent their timings in this turn.
    timed_steps: u32,
    /// The pages the answer was grounded on, kept with the reply for its Search slip.
    sources: Vec<Source>,
    /// Addresses a tool fetched in this turn that answered 2xx or 3xx (`checked: <url> <status>`).
    checked: Vec<String>,
}

impl Generated {
    fn new() -> Self {
        Self {
            tokens: 0,
            seconds: 0.0,
            served: None,
            started: Instant::now(),
            earlier: 0,
            model: std::time::Duration::ZERO,
            earlier_model: 0,
            asked: HashMap::new(),
            denied: 0,
            called: 0,
            nudged: false,
            no_folder: false,
            notes: Vec::new(),
            build: None,
            workdir_missing: None,
            timed_steps: 0,
            sources: Vec::new(),
            checked: Vec::new(),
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
            model_seconds: Some(
                self.earlier_model
                    .saturating_add(u32::try_from(self.model.as_secs()).unwrap_or(u32::MAX)),
            ),
            tokens_per_second: self.tokens_per_second(),
            truncated,
            notes: self
                .notes
                .iter()
                .map(|(code, text)| ReplyNote {
                    code: code.clone(),
                    text: text.clone(),
                })
                .collect(),
            // Pictures are kept on the step that drew them (`pictures`), not here.
            images: Vec::new(),
            build: self.build,
            sources: self.sources.clone(),
        })
    }
}

/// One draw per request. A step whose answer already holds pictures (Gemini drew in its own
/// chat) does not also call `generate_image`, which would draw the same thing a second time; and
/// the same `generate_image` call twice in one step is drawn once.
fn one_draw(calls: Vec<ToolCall>, answer_drew: bool) -> Vec<ToolCall> {
    let mut seen = HashSet::new();
    calls
        .into_iter()
        .filter(|call| {
            if call.name != GENERATE_IMAGE {
                return true;
            }
            if answer_drew {
                tracing::info!(call = call.id, "dropped a second draw: the answer already drew");
                return false;
            }
            let arguments = serde_json::from_str::<serde_json::Value>(&call.arguments)
                .map_or_else(|_| call.arguments.clone(), |value| value.to_string());
            seen.insert(arguments)
        })
        .collect()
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
    /// Addresses of pictures the model drew inside its answer.
    pictures: Vec<String>,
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
    /// Pictures: none when no image model is on the image route.
    pub images: Option<Arc<ChatImages>>,
    /// Where the content before each edit is kept for his Undo button.
    pub undo: PathBuf,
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
            generated.earlier_model = reply.model_seconds.unwrap_or(reply.seconds);
            generated.served = Some((reply.model.clone(), reply.tools));
            // Said again, so the live footer names the model before any reload.
            let served = AgentEvent::Served {
                model: reply.model.clone(),
                tools: reply.tools,
                build: None,
            };
            emit(events, served).await?;
        }
        // Earlier versions of an answer are not part of what the model is told.
        let log: Vec<Message> = timed.into_iter().filter(|timed| !timed.superseded).map(|timed| timed.message).collect();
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
    /// `write_file` call per file, stored as calls and results so the model knows the files now
    /// exist, and one permission question for the whole batch listing every path. `files` are
    /// (path, content); `incomplete` says so on the card (a Canvas read only in part).
    pub async fn save_files(
        &self,
        session: SessionId,
        files: Vec<(String, String)>,
        incomplete: bool,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let files = files
            .into_iter()
            .map(|(path, content)| (path, content.into_bytes()))
            .collect();
        let warning = incomplete.then(|| {
            "Only part of this artifact could be read; the files may be incomplete.".to_owned()
        });
        let text = "Saving the artifact to the working folder.";
        self.write_turn(session, text, files, warning, events).await
    }

    /// Saves a picture of the chat into the working folder as `images/<name>.<ext>`, through
    /// the same one-question batch. A name already taken gets `-2`, `-3`: a picture is never
    /// written over another file.
    pub async fn save_image(
        &self,
        session: SessionId,
        image: &str,
        name: Option<&str>,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let images = self.images.as_ref().ok_or_else(|| {
            AgentError::Store(StoreError::Invalid("pictures are not set up here".to_owned()))
        })?;
        let (row, bytes) = images.bytes_of(session, image).await?;
        let workdir = self.store.chat_setup(session).await?.workdir;
        let ext = row.path.rsplit('.').next().unwrap_or("png").to_owned();
        let stem = crate::artifacts::file_stem(name.unwrap_or(&row.prompt), &row.id);
        let mut path = format!("images/{stem}.{ext}");
        if let Some(dir) = &workdir {
            let mut n = 2;
            while dir.join(&path).exists() {
                path = format!("images/{stem}-{n}.{ext}");
                n += 1;
            }
        }
        let text = "Saving the picture to the working folder.";
        self.write_turn(session, text, vec![(path, bytes)], None, events)
            .await
    }

    /// A turn of `write_file` calls, one per file, settled by one question.
    async fn write_turn(
        &self,
        session: SessionId,
        text: &str,
        files: Vec<(String, Vec<u8>)>,
        warning: Option<String>,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let generated = Generated::new();
        let setup = self.store.chat_setup(session).await?;
        let batch = uuid::Uuid::new_v4().simple().to_string();
        let writes: Vec<BatchWrite> = files
            .into_iter()
            .enumerate()
            .map(|(index, (path, bytes))| BatchWrite {
                call_id: format!("save-{}-{index}", &batch[..8]),
                path,
                bytes,
            })
            .collect();
        // The stored call says what was written; a picture's bytes are named, never inlined.
        let calls: Vec<ToolCall> = writes
            .iter()
            .map(|write| ToolCall {
                id: write.call_id.clone(),
                name: "write_file".to_owned(),
                arguments: match std::str::from_utf8(&write.bytes) {
                    Ok(content) => serde_json::json!({ "path": write.path, "content": content }),
                    Err(_) => serde_json::json!({ "path": write.path, "content": format!("({} bytes of a picture)", write.bytes.len()) }),
                }
                .to_string(),
            })
            .collect();
        emit(events, AgentEvent::TextDelta { text: text.to_owned() }).await?;
        let message = Message::Assistant {
            content: text.to_owned(),
            tool_calls: calls.clone(),
        };
        self.store.append(session, message).await?;
        for call in &calls {
            emit(
                events,
                AgentEvent::ToolStarted {
                    id: call.id.clone(),
                    name: call.name.clone(),
                    arguments: call.arguments.clone(),
                },
            )
            .await?;
        }
        let ctx = ToolCtx {
            session,
            call_id: batch.clone(),
            tool: "write_file".to_owned(),
            workdir: setup.workdir,
            mode: setup.mode,
            events: events.clone(),
            gate: Arc::clone(&self.gate),
            warning,
            waited: Arc::default(),
        };
        let results = write_batch(&ctx, &self.undo, writes).await;
        for (call, result) in calls.into_iter().zip(results) {
            let (ok, text) = match result {
                Ok(output) => (!output.denied, output.text),
                Err(error) => (false, format!("error: {error}")),
            };
            self.store
                .append(
                    session,
                    Message::Tool {
                        tool_call_id: call.id.clone(),
                        content: text.clone(),
                        sources: Vec::new(),
                    },
                )
                .await?;
            emit(
                events,
                AgentEvent::ToolFinished {
                    id: call.id,
                    ok,
                    output: text,
                    sources: Vec::new(),
                    ms: None,
                },
            )
            .await?;
        }
        self.finish(events, &generated, false).await
    }

    /// The Image chip: draws `args` with no chat-model step. The turn is stored as his message,
    /// a `generate_image` call and its result, so the log reads as if a model had called it.
    pub async fn draw_turn(
        &self,
        session: SessionId,
        args: crate::images::DrawArgs,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<(), AgentError> {
        let mut generated = Generated::new();
        let choice = self.store.chat_choice(session).await?;
        let mut route = Route::of(&choice);
        route.setup = self.store.chat_setup(session).await?;
        if route.task == Purpose::PrivateChat {
            return Err(AgentError::Store(StoreError::Invalid(
                LOCKED_NO_PICTURES.trim_start_matches("error: ").to_owned(),
            )));
        }
        if self.images.is_none() {
            return Err(AgentError::Store(StoreError::Invalid(
                "no image model is on the image route ([routing] image = [\"comma:gemini-web\"])"
                    .to_owned(),
            )));
        }
        let shown = match &args.from_image {
            Some(id) => format!("{} (from {id})", args.prompt.trim()),
            None => args.prompt.trim().to_owned(),
        };
        // Try again on a failed drawing: the question stays where it is, the failed call and its
        // result become an earlier version.
        if args.again && failed_draw_after(&self.store.session_messages(session).await?, &shown) {
            self.store.supersede_answer(session).await?;
        } else {
            self.store
                .append(session, Message::User { content: shown })
                .await?;
        }
        let call = ToolCall {
            id: format!("{CHIP_CALL}{}", &uuid::Uuid::new_v4().simple().to_string()[..12]),
            name: GENERATE_IMAGE.to_owned(),
            arguments: serde_json::to_string(&serde_json::json!({
                "prompt": args.prompt,
                "aspect_ratio": args.aspect_ratio,
                "count": args.count,
                "from_image": args.from_image,
                "reference_images": args.reference_images,
                "version_of": args.version_of,
                "source": "chip",
            }))
            .map_err(ModelError::from)?,
        };
        self.store
            .append(
                session,
                Message::Assistant {
                    content: String::new(),
                    tool_calls: vec![call.clone()],
                },
            )
            .await?;
        self.run_calls(session, &route, vec![call], events, &mut generated)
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
        // A folder deleted after it was picked: no tool may use it, and he is asked for another.
        if let Some(dir) = route.setup.workdir.clone()
            && !tokio::fs::metadata(&dir)
                .await
                .is_ok_and(|meta| meta.is_dir())
        {
            generated.workdir_missing = Some(dir.display().to_string());
            route.setup.workdir = None;
        }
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
            pictures,
        } = response;
        if text.is_empty() && calls.is_empty() && pictures.is_empty() {
            return Err(AgentError::EmptyResponse);
        }
        // Pictures the model drew in its answer become a card like any other, kept on this step's
        // message so the card comes back in the place it was drawn.
        let mut drawn = None;
        if !pictures.is_empty()
            && let Some(images) = &self.images
        {
            drawn = Some(images.keep_answer(session, &pictures, events).await);
        }
        let calls = one_draw(calls, drawn.is_some());

        if calls.is_empty() {
            let asked = last_user(&log).unwrap_or_default();
            let (text, retry) = self.check_claims(text, asked, events, generated).await?;
            if retry {
                // Kept with its warning, so the retry (and he) can see what was claimed.
                let reply = Message::Assistant {
                    content: text,
                    tool_calls: Vec::new(),
                };
                self.store.append_step(session, reply, None, drawn).await?;
                return Ok(Step::Continue);
            }
            let truncated = finish == FinishReason::Length;
            let reply = Message::Assistant {
                content: text,
                tool_calls: Vec::new(),
            };
            self.store
                .append_step(session, reply, generated.meta(truncated), drawn)
                .await?;
            return Ok(Step::Finished { truncated });
        }
        let reply = Message::Assistant {
            content: text,
            tool_calls: calls.clone(),
        };
        self.store.append_step(session, reply, None, drawn).await?;

        if self.run_calls(session, route, calls, events, generated).await? {
            return Ok(Step::Finished { truncated: false });
        }
        Ok(Step::Continue)
    }

    /// A reply in a turn that ran no tool, yet says it made a file, ran a command or started a
    /// server, gets a visible warning. When the model had the tools it is asked once more, in
    /// the same turn, to do it with them: true then. Only a turn he asked to make, change or run
    /// something in (`asked`) is checked: an answer to a question is never warned about.
    async fn check_claims(
        &self,
        mut text: String,
        asked: &str,
        events: &mpsc::Sender<AgentEvent>,
        generated: &mut Generated,
    ) -> Result<(String, bool), AgentError> {
        // A URL said to be up that no tool fetched gets a quiet note, not the bold warning.
        let unchecked = claims::unchecked_urls(&text, &generated.checked);
        if !unchecked.is_empty() {
            let words = format!("Not checked: {} {} not fetched.", unchecked.join(", "), if unchecked.len() == 1 { "was" } else { "were" });
            keep_note(events, generated, "url_unchecked".to_owned(), words).await?;
        }
        let wanted_action = generated.build.is_some()
            || claims::asks_to_do(asked)
            || (claims::needs_hands(asked) && !claims::is_question(asked));
        if generated.called > 0 || !wanted_action || !claims::claims_action(&text) {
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
            let begun = Instant::now();
            let waited = Arc::new(std::sync::atomic::AtomicU64::new(0));
            // Only a call that was dispatched has a time of its own.
            let mut ran = false;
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
                    warning: None,
                    waited: Arc::clone(&waited),
                };
                if route.task == Purpose::PrivateChat && call.name == GENERATE_IMAGE {
                    refused(LOCKED_NO_PICTURES)
                } else {
                    ran = true;
                    self.tools.dispatch_in(&ctx, &call).await
                }
            };
            let ms = ran.then(|| {
                tool_ms(
                    begun.elapsed(),
                    waited.load(std::sync::atomic::Ordering::Relaxed),
                )
            });
            if output.denied {
                generated.denied += 1;
            }
            generated.checked.extend(answered_urls(&output.text));
            ended |= output.ends_turn || generated.denied >= DENIALS;
            let finished = AgentEvent::ToolFinished {
                id: call.id.clone(),
                ok,
                output: output.text.clone(),
                sources: output.sources.clone(),
                ms,
            };
            let result = Message::Tool {
                tool_call_id: call.id,
                content: output.text,
                sources: output.sources,
            };
            // A turn that ends on a tool keeps its footer on the last result.
            let meta = (ended && index + 1 == count)
                .then(|| generated.meta(false))
                .flatten();
            // Stored before it is shown: a Stop that closes the stream mid-call (a picture
            // cancelled) still leaves the result in the log.
            self.store.append_reply(session, result, meta).await?;
            emit(events, finished).await?;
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

    /// A short Gemini cooldown on a request he is waiting on is waited out once, with the
    /// countdown shown, and the request sent again. Anything else is the error it was.
    async fn wait_out(
        &self,
        error: ModelError,
        request: &ChatRequest<'_>,
        events: &mpsc::Sender<AgentEvent>,
    ) -> Result<crate::model::ChatStream, AgentError> {
        let Some(until) = short_cooldown(&error, request.lane) else {
            return Err(error.into());
        };
        let wait = (until - chrono::Utc::now()).to_std().unwrap_or_default();
        let until = Some(until.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
        let stage = "cooldown".to_owned();
        emit(events, AgentEvent::Progress { stage, ahead: None, until }).await?;
        tokio::time::sleep(wait).await;
        Ok(self.model.chat(request.clone()).await?)
    }

    /// The tools a request is offered. Artifact mode writes nothing and runs nothing: the files
    /// come in the answer and he saves them. A locked chat draws no pictures: only cloud models
    /// draw.
    fn specs_for(&self, route: &Route, artifact: bool) -> Vec<crate::model::ToolSpec> {
        let mut specs = self.tools.specs_for(route.setup.mode);
        specs.retain(|spec| {
            let hands = matches!(self.tools.effect_of(spec.name), Some(Effect::Edit | Effect::Run));
            let picture = spec.name == GENERATE_IMAGE;
            (!artifact || !hands) && (route.task != Purpose::PrivateChat || !picture)
        });
        specs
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
        let asked = last_user(log).unwrap_or_default();
        let build = route
            .task
            .is_chat()
            .then(|| route.build_for(asked))
            .flatten();
        let artifact = build == Some(Build::Artifact);
        generated.build = build;
        let specs = self.specs_for(route, artifact);
        let note = step_note(route, &specs, log, artifact, note, events, generated).await?;
        // An older copy of a file a later answer revised is sent as one line.
        let compacted = crate::artifacts::compact_history(log);
        let messages =
            context::render_with_note(&self.prompt.render(), &compacted, &note, self.budget);
        let request = ChatRequest {
            messages: &messages,
            tools: &specs,
            max_tokens: self.budget.output,
            json: false,
            schema: None,
            lane: Lane::Interactive,
            label: "Chat reply",
            task: route.task,
            pin: route.pin.clone(),
            thinking: route.thinking,
        };
        // The model's time runs from the request (left to right: the clock is read first).
        let (asked_at, mut stream) = (Instant::now(), self.model.chat(request.clone()).await?);
        if let Some((session, pending)) = pending
            && let Some(user) = pending.take()
        {
            self.store.append(session, user).await?;
        }

        let mut text = String::new();
        let mut calls = Vec::new();
        let mut pictures = Vec::new();
        let mut finish = FinishReason::Stop;
        let mut first_delta = None;
        let mut waited = false;
        while let Some(event) = stream.next().await {
            let event = match event {
                Ok(event) => event,
                // A short Gemini cooldown before any word is waited out once, then asked again.
                Err(error) if !waited && text.is_empty() && calls.is_empty() => {
                    waited = true;
                    stream = self.wait_out(error, &request, events).await?;
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            match event {
                // Said again when a later step is answered by another model, so the footer
                // names the one that finished the reply.
                ChatEvent::Served { model, tools } => {
                    let named = Some((model.clone(), tools));
                    if generated.served != named {
                        generated.served = named;
                        emit(events, AgentEvent::Served { model, tools, build }).await?;
                    }
                }
                ChatEvent::Note { code, text } => keep_note(events, generated, code, text).await?,
                ChatEvent::Sources(sources) => {
                    generated.sources.clone_from(&sources);
                    emit(events, AgentEvent::Sources { sources }).await?;
                }
                ChatEvent::Images(urls) => pictures.extend(urls),
                ChatEvent::TextDelta(delta) => {
                    first_delta.get_or_insert_with(Instant::now);
                    text.push_str(&delta);
                    emit(events, AgentEvent::TextDelta { text: delta }).await?;
                }
                ChatEvent::TextReplace(whole) => {
                    first_delta.get_or_insert_with(Instant::now);
                    replace_text(events, &mut text, whole).await?;
                }
                ChatEvent::Progress { stage, ahead } => progress(events, stage, ahead).await?,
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
        generated.model += asked_at.elapsed();
        Ok(Response {
            text,
            calls,
            finish,
            pictures,
        })
    }
}

/// What the model is told for this step besides the log: the run's note, the mode's and the
/// Build note, the nudge after a claim, and the folder notes.
async fn step_note(
    route: &Route,
    specs: &[crate::model::ToolSpec],
    log: &[Message],
    artifact: bool,
    note: &str,
    events: &mpsc::Sender<AgentEvent>,
    generated: &mut Generated,
) -> Result<String, AgentError> {
    let mut notes: Vec<&str> = vec![note];
    if route.setup.mode == Mode::Plan {
        notes.push(PLAN_NOTE);
    }
    if artifact {
        notes.push(ARTIFACT_NOTE);
    }
    if generated.nudged {
        notes.push(claims::NUDGE);
    }
    let folder_notes = folder_notes(route, specs, log, artifact, events, generated).await?;
    notes.extend(folder_notes.iter().map(String::as_str));
    notes.retain(|note| !note.is_empty());
    Ok(notes.join("\n"))
}

/// The addresses a tool result says answered 2xx or 3xx (its `checked: <url> <status>` lines).
fn answered_urls(output: &str) -> Vec<String> {
    output
        .lines()
        .filter_map(|line| {
            let (url, status) = line.strip_prefix("checked: ")?.rsplit_once(' ')?;
            let status: u16 = status.parse().ok()?;
            (200..400).contains(&status).then(|| url.to_owned())
        })
        .collect()
}

/// A call's own time in ms: from dispatch to its result, less what it spent waiting on the gate.
fn tool_ms(elapsed: std::time::Duration, waited_ms: u64) -> u64 {
    u64::try_from(elapsed.as_millis())
        .unwrap_or(u64::MAX)
        .saturating_sub(waited_ms)
}

/// His last message in `log`.
fn last_user(log: &[Message]) -> Option<&str> {
    log.iter().rev().find_map(|message| match message {
        Message::User { content } => Some(content.as_str()),
        _ => None,
    })
}

/// What the model is told about the folder this turn, with the Pick a folder card and the Build
/// switch sent (and kept with the reply) once: the folder is gone, there is none for a request
/// that needs one, or he asked to change the project in a reply that cannot write files.
async fn folder_notes(
    route: &Route,
    specs: &[crate::model::ToolSpec],
    log: &[Message],
    artifact: bool,
    events: &mpsc::Sender<AgentEvent>,
    generated: &mut Generated,
) -> Result<Vec<String>, AgentError> {
    let mut notes = Vec::new();
    let missing = generated.workdir_missing.clone();
    if let Some(dir) = &missing {
        notes.push(claims::missing_folder_note(dir));
    }
    if missing.is_some() || (!artifact && needs_folder(route, specs, log)) {
        if missing.is_none() {
            notes.push(claims::NO_FOLDER.to_owned());
        }
        if !generated.no_folder {
            generated.no_folder = true;
            // Kept with the reply, so the card is still there once the answer is saved.
            let (code, text) = missing.as_deref().map_or_else(
                || (NO_FOLDER_CODE, claims::NO_FOLDER_SHORT.to_owned()),
                |dir| (MISSING_FOLDER_CODE, claims::missing_folder(dir)),
            );
            generated.notes.push((code.to_owned(), text));
            emit(events, AgentEvent::NoFolder { missing }).await?;
        }
    }
    let asked = last_user(log).unwrap_or_default();
    if artifact && route.setup.workdir.is_some() && claims::changes_project(asked) {
        let (code, model_note, said) = route.build_switch();
        notes.push(model_note.to_owned());
        if !generated.notes.iter().any(|(known, _)| known == code) {
            generated.notes.push((code.to_owned(), said.to_owned()));
            let (code, text) = (code.to_owned(), said.to_owned());
            emit(events, AgentEvent::Note { code, text }).await?;
        }
    }
    Ok(notes)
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

/// Gemini web's final answer in place of the step's streamed `text`, told to the page.
async fn replace_text(
    events: &mpsc::Sender<AgentEvent>,
    text: &mut String,
    whole: String,
) -> Result<(), AgentError> {
    let replaced = std::mem::replace(text, whole.clone());
    emit(events, AgentEvent::TextReplace { replaced, text: whole }).await
}

/// Where a Gemini web request is, for the page's status line.
async fn progress(
    events: &mpsc::Sender<AgentEvent>,
    stage: String,
    ahead: Option<u32>,
) -> Result<(), AgentError> {
    let until = None;
    emit(events, AgentEvent::Progress { stage, ahead, until }).await
}

/// A note from a model step, kept once per code. The timings of every step are kept, as
/// "step 1: …; step 2: …", so a slow later step explains itself.
async fn keep_note(
    events: &mpsc::Sender<AgentEvent>,
    generated: &mut Generated,
    code: String,
    text: String,
) -> Result<(), AgentError> {
    let timings = code == "timings";
    if let Some((_, known)) = generated.notes.iter_mut().find(|(known, _)| *known == code) {
        if timings {
            generated.timed_steps += 1;
            if generated.timed_steps == 2 {
                *known = format!("step 1: {known}");
            }
            let step = generated.timed_steps;
            *known = format!("{known}; step {step}: {text}");
        }
        return Ok(());
    }
    if timings {
        generated.timed_steps = 1;
    }
    generated.notes.push((code.clone(), text.clone()));
    emit(events, AgentEvent::Note { code, text }).await
}

/// The longest Gemini cooldown a chat request waits out by itself.
const COOLDOWN_MAX: std::time::Duration = std::time::Duration::from_secs(60);

/// When a refusal is a short Gemini cooldown on a request he is waiting on: until when.
fn short_cooldown(error: &ModelError, lane: Lane) -> Option<chrono::DateTime<chrono::Utc>> {
    if lane != Lane::Interactive {
        return None;
    }
    let typed = error.typed().filter(|typed| typed.code == "backoff")?;
    let until = chrono::DateTime::parse_from_rfc3339(typed.retry_at.as_deref()?).ok()?;
    let until = until.with_timezone(&chrono::Utc);
    let wait = (until - chrono::Utc::now()).to_std().unwrap_or_default();
    (wait <= COOLDOWN_MAX).then_some(until)
}

async fn emit(events: &mpsc::Sender<AgentEvent>, event: AgentEvent) -> Result<(), AgentError> {
    events
        .send(event)
        .await
        .map_err(|_| AgentError::Disconnected)
}

/// Whether the log in force ends with `shown` as his last message followed only by one failed
/// `generate_image` call and its result: what Try again on a failed drawing may draw again.
fn failed_draw_after(log: &[Message], shown: &str) -> bool {
    let Some(at) = log.iter().rposition(|message| matches!(message, Message::User { .. })) else {
        return false;
    };
    let [Message::User { content }, Message::Assistant { tool_calls, .. }, Message::Tool { tool_call_id, content: result, .. }] = &log[at..] else {
        return false;
    };
    let body = result.strip_prefix("error: ").unwrap_or(result);
    let failed = serde_json::from_str::<serde_json::Value>(body).is_ok_and(|value| value["error"].is_object());
    content == shown
        && matches!(tool_calls.as_slice(), [call] if call.name == GENERATE_IMAGE && &call.id == tool_call_id)
        && failed
}

/// Whether a Retry may run: his last message in force has no final answer after it (an answer
/// is an assistant message that calls no tool). Finished tool steps after it are kept.
#[must_use]
pub fn awaits_answer(log: &[Message]) -> bool {
    let Some(at) = log.iter().rposition(|message| matches!(message, Message::User { .. })) else {
        return false;
    };
    !log[at + 1..]
        .iter()
        .any(|message| matches!(message, Message::Assistant { tool_calls, .. } if tool_calls.is_empty()))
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
            build: Build::Auto,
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
            images: None,
            undo: std::env::temp_dir().join("asterick-agent-test-undo"),
        };
        (agent, session)
    }

    #[test]
    fn a_call_s_time_leaves_out_his_answer_and_the_reply_keeps_the_model_s_own_time() {
        // Four minutes waiting on the question, 3.4 s of command.
        let elapsed = std::time::Duration::from_millis(240_000 + 3_400);
        assert_eq!(tool_ms(elapsed, 240_000), 3_400);
        assert_eq!(tool_ms(std::time::Duration::from_millis(5), 9), 0);
        let mut generated = Generated::new();
        generated.served = Some(("relay:gemini-web:Neon".into(), true));
        generated.model = std::time::Duration::from_secs(41);
        generated.earlier_model = 2;
        let meta = generated.meta(false).unwrap();
        assert_eq!(meta.model_seconds, Some(43));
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

        let (result, mut events) = collect(&agent, session).await;
        result.unwrap();
        // The call's own time is measured; it ran, so it has one.
        for event in &mut events {
            if let AgentEvent::ToolFinished { ms, .. } = event {
                assert!(ms.take().is_some(), "a run call has its time");
            }
        }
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
                    ms: None,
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
                tools: false,
                build: None,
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
                schema: None,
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
                    tools: true,
                    build: None,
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
        assert_eq!(events.iter().filter(|event| matches!(event, AgentEvent::NoFolder { .. })).count(), 1);
        assert!(notes(&model.seen.lock().unwrap()[0]).contains(claims::NO_FOLDER));

        // A question needs no folder.
        let events = answered(&agent, session).await;
        assert!(!events.iter().any(|event| matches!(event, AgentEvent::NoFolder { .. })));
        assert!(!notes(&model.seen.lock().unwrap()[1]).contains(claims::NO_FOLDER));
    }

    #[tokio::test]
    async fn save_files_is_a_turn_of_write_file_calls_that_the_log_keeps() {
        let (agent, session) = setup(Vec::new()).await;
        let (sender, mut receiver) = mpsc::channel(64);
        let files = vec![("src/App.jsx".to_owned(), "export default 1;".to_owned())];
        agent.save_files(session, files, false, &sender).await.unwrap();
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

    /// A model that keeps the tool names and notes it was offered.
    struct Offered {
        tools: Mutex<Vec<Vec<String>>>,
        seen: Mutex<Vec<Vec<Message>>>,
    }

    #[async_trait]
    impl ModelClient for Offered {
        async fn chat(&self, request: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            self.tools
                .lock()
                .unwrap()
                .push(request.tools.iter().map(|spec| spec.name.to_owned()).collect());
            self.seen.lock().unwrap().push(request.messages.to_vec());
            let events = vec![served("relay:claude:sonnet"), ChatEvent::TextDelta("```html title=\"index.html\"\n<p>hi</p>\n```".into()), done(FinishReason::Stop)];
            Ok(Box::pin(stream::iter(events.into_iter().map(Ok))))
        }
    }

    #[tokio::test]
    async fn artifact_mode_offers_no_hands_and_asks_for_whole_files() {
        let (mut agent, session) = setup(Vec::new()).await;
        agent.tools.register(Arc::new(crate::tools::WriteFile::new(agent.undo.clone())));
        let model = Arc::new(Offered { tools: Mutex::new(Vec::new()), seen: Mutex::new(Vec::new()) });
        agent.model = model.clone();
        let mut choice = agent.store.chat_choice(session).await.unwrap();
        choice.build = Build::Artifact;
        agent.store.set_chat_choice(session, choice).await.unwrap();
        let (sender, mut receiver) = mpsc::channel(64);
        let ask = Message::User { content: "make me a landing page for a bakery".into() };
        agent.answer(session, ask, "", &sender).await.unwrap();
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        let offered = model.tools.lock().unwrap()[0].clone();
        assert!(!offered.contains(&"write_file".to_owned()), "{offered:?}");
        assert!(notes(&model.seen.lock().unwrap()[0]).contains(ARTIFACT_NOTE));
        assert!(events.iter().any(|event| matches!(event, AgentEvent::Served { build: Some(Build::Artifact), .. })));
        assert!(!events.iter().any(|event| matches!(event, AgentEvent::NoFolder { .. })));
        // The reply's footer remembers the mode after a reload.
        let timed = agent.store.session_messages_timed(session).await.unwrap();
        assert_eq!(timed.last().and_then(|last| last.reply.as_ref()).and_then(|reply| reply.build), Some(Build::Artifact));
        // Auto with a folder and a project change is Files, with the tools.
        let route = Route {
            build: Build::Auto,
            setup: ChatSetup { workdir: Some(std::env::temp_dir()), ..ChatSetup::default() },
            ..Route::of(&ChatChoice::default())
        };
        assert_eq!(route.build_for("fix the failing test in my project"), Some(Build::Files));
        // A folder means "work here": a page is written into it.
        assert_eq!(route.build_for("make me a landing page"), Some(Build::Files));
        assert_eq!(route.build_for("create a tiny vite + vanilla js page with an animated gradient title"), Some(Build::Files));
        assert_eq!(route.build_for("show me a mock-up of a pricing card"), Some(Build::Artifact));
        assert_eq!(route.build_for("what time is it?"), None);
        assert_eq!(route.build_for("explain how to create a file in Python"), None);
        // Session 26: with a folder, "improve the project" is Files even though it names a page.
        assert_eq!(route.build_for("hey can u improve the project, a three js landing page hero"), Some(Build::Files));
        assert_eq!(route.build_for("code it"), Some(Build::Files));
        // No folder: a page to look at is an artifact; one that must run needs the folder.
        let bare = Route { build: Build::Auto, ..Route::of(&ChatChoice::default()) };
        assert_eq!(bare.build_for("make me a landing page"), Some(Build::Artifact));
        assert_eq!(bare.build_for("scaffold a vite app and run it"), Some(Build::Files));
        // Neon High has no tools, folder or not.
        let neon = ChatChoice { model: "comma:gemini-web:Neon".into(), thinking: "high".into(), ..ChatChoice::default() };
        let high = Route {
            build: Build::Auto,
            setup: ChatSetup { workdir: Some(std::env::temp_dir()), ..ChatSetup::default() },
            ..Route::of(&neon)
        };
        assert!(high.neon_high());
        assert_eq!(high.build_for("create a tiny vite + vanilla js page with an animated gradient title"), Some(Build::Artifact));
        assert_eq!(high.build_switch().0, BUILD_HIGH_CODE);
    }

    fn served_said(text: &str) -> Vec<ChatEvent> {
        vec![served("relay:claude:sonnet"), ChatEvent::TextDelta(text.into()), done(FinishReason::Stop)]
    }

    async fn events_of(agent: &Agent, session: SessionId, text: &str) -> Vec<AgentEvent> {
        let (sender, mut receiver) = mpsc::channel(64);
        agent.answer(session, Message::User { content: text.into() }, "", &sender).await.unwrap();
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        events
    }

    /// Refused once with a short Gemini cooldown, then answers.
    struct Cooling(std::sync::atomic::AtomicUsize);

    #[async_trait]
    impl ModelClient for Cooling {
        async fn chat(&self, _: ChatRequest<'_>) -> Result<ChatStream, ModelError> {
            let first = self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0;
            let events = if first {
                let at = (chrono::Utc::now() + chrono::TimeDelta::seconds(30)).to_rfc3339();
                vec![Err(ModelError::Provider(Box::new(crate::model::ProviderError {
                    code: "backoff".into(),
                    message: "Gemini failed a moment ago.".into(),
                    retry_at: Some(at),
                    ..crate::model::ProviderError::default()
                })))]
            } else {
                served_said("Back.").into_iter().map(Ok).collect()
            };
            Ok(Box::pin(stream::iter(events)))
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_short_cooldown_is_waited_out_once_with_its_countdown() {
        let (mut agent, session) = setup(Vec::new()).await;
        let model = Arc::new(Cooling(std::sync::atomic::AtomicUsize::new(0)));
        agent.model = model.clone();
        let events = events_of(&agent, session, "hello").await;
        assert_eq!(model.0.load(std::sync::atomic::Ordering::SeqCst), 2);
        assert!(events.iter().any(|event| matches!(event, AgentEvent::Progress { stage, until: Some(_), .. } if stage == "cooldown")));
        assert!(events.iter().any(|event| matches!(event, AgentEvent::TextDelta { text } if text == "Back.")));
    }

    #[tokio::test]
    async fn every_step_keeps_its_timings_and_the_sources_are_kept_with_the_reply() {
        let (sender, _receiver) = mpsc::channel(64);
        let mut generated = Generated::new();
        for text in ["type 400 ms", "type 900 ms", "type 300 ms"] {
            keep_note(&sender, &mut generated, "timings".into(), text.into()).await.unwrap();
        }
        keep_note(&sender, &mut generated, "model_downgraded".into(), "Fast".into()).await.unwrap();
        keep_note(&sender, &mut generated, "model_downgraded".into(), "Fast".into()).await.unwrap();
        assert_eq!(generated.notes[0].1, "step 1: type 400 ms; step 2: type 900 ms; step 3: type 300 ms");
        assert_eq!(generated.notes.len(), 2);
        generated.served = Some(("comma:gemini-web:Neon".into(), true));
        generated.sources = vec![Source { title: "Vite".into(), url: "https://vitejs.dev".into() }];
        assert_eq!(generated.meta(false).unwrap().sources.len(), 1);
    }

    #[tokio::test]
    async fn an_answer_to_a_question_is_never_warned_about() {
        let (mut agent, session) = setup(Vec::new()).await;
        let mut first = said(CLAIM);
        first.insert(0, served_with(true));
        agent.model = asked(vec![first]);
        let events = events_of(&agent, session, "explain how a vite config works").await;
        assert_eq!(warned(&events), 0);
    }

    async fn stored_notes(agent: &Agent, session: SessionId) -> Vec<String> {
        let timed = agent.store.session_messages_timed(session).await.unwrap();
        timed.iter().rev().find_map(|message| message.reply.clone()).map(|reply| reply.notes.into_iter().map(|note| note.code).collect()).unwrap_or_default()
    }

    #[tokio::test]
    async fn the_pick_a_folder_card_is_kept_with_the_saved_reply() {
        let (mut agent, session) = setup(Vec::new()).await;
        agent.model = asked(vec![served_said("Pick a folder first.")]);
        // As in the live test: Build: Files, no folder.
        let mut choice = agent.store.chat_choice(session).await.unwrap();
        choice.build = Build::Files;
        agent.store.set_chat_choice(session, choice).await.unwrap();
        let events = events_of(&agent, session, "create notes.txt with a todo list").await;
        assert!(events.contains(&AgentEvent::NoFolder { missing: None }));
        assert_eq!(stored_notes(&agent, session).await, [NO_FOLDER_CODE]);
    }

    #[tokio::test]
    async fn a_deleted_working_folder_is_said_and_no_tool_uses_it() {
        let (mut agent, session) = setup(Vec::new()).await;
        let model = asked(vec![served_said("That folder is gone.")]);
        agent.model = model.clone();
        let gone = std::env::temp_dir().join(format!("asterick-gone-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&gone).unwrap();
        agent.store.set_chat_workdir(session, Some(gone.clone())).await.unwrap();
        std::fs::remove_dir(&gone).unwrap();
        let events = events_of(&agent, session, "what is in the folder?").await;
        let named = gone.display().to_string();
        assert!(events.contains(&AgentEvent::NoFolder { missing: Some(named.clone()) }), "{events:?}");
        let told = notes(&model.seen.lock().unwrap()[0]);
        assert!(told.contains(&format!("The working folder {named} no longer exists")), "{told}");
        assert_eq!(stored_notes(&agent, session).await, [MISSING_FOLDER_CODE]);
        let timed = agent.store.session_messages_timed(session).await.unwrap();
        let reply = timed.iter().rev().find_map(|message| message.reply.clone()).unwrap();
        assert_eq!(reply.notes[0].text, claims::missing_folder(&named));
    }

    #[tokio::test]
    async fn a_project_change_in_artifact_mode_is_never_ignored_silently() {
        let (mut agent, session) = setup(Vec::new()).await;
        let model = Arc::new(Offered { tools: Mutex::new(Vec::new()), seen: Mutex::new(Vec::new()) });
        agent.model = model.clone();
        let mut choice = agent.store.chat_choice(session).await.unwrap();
        choice.build = Build::Artifact;
        agent.store.set_chat_choice(session, choice).await.unwrap();
        agent.store.set_chat_workdir(session, Some(std::env::temp_dir())).await.unwrap();
        let events = events_of(&agent, session, "hey can u improve the project with a three js globe").await;
        assert!(events.iter().any(|event| matches!(event, AgentEvent::Note { code, .. } if code == BUILD_SWITCH_CODE)), "{events:?}");
        assert!(notes(&model.seen.lock().unwrap()[0]).contains(claims::PROJECT_IN_ARTIFACT));
        assert!(stored_notes(&agent, session).await.contains(&BUILD_SWITCH_CODE.to_owned()));
        // A self-contained page in Artifact mode is what Artifact is for: no switch offered.
        let events = events_of(&agent, session, "make me a landing page for a bakery").await;
        assert!(!events.iter().any(|event| matches!(event, AgentEvent::Note { code, .. } if code == BUILD_SWITCH_CODE)));
    }

    struct OnePicture;

    #[async_trait]
    impl crate::providers::image::ImageClient for OnePicture {
        async fn generate(
            &self,
            _ask: &crate::providers::image::ImageAsk,
        ) -> Result<crate::providers::image::Drawn, ModelError> {
            Ok(crate::providers::image::Drawn {
                urls: vec!["http://relay/files/a.png".into()],
                missing: Vec::new(),
                model: "relay:gemini-web".into(),
            })
        }

        async fn fetch(&self, _url: &str) -> Result<crate::providers::image::ImageBytes, ModelError> {
            let picture = image::DynamicImage::ImageRgb8(image::RgbImage::new(64, 36));
            let mut bytes = std::io::Cursor::new(Vec::new());
            picture.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
            crate::providers::image::checked(bytes.into_inner()).map_err(ModelError::Provider)
        }
    }

    #[tokio::test]
    async fn the_image_chip_stores_the_same_log_as_the_tool_and_no_bytes() {
        let (mut agent, session) = setup(Vec::new()).await;
        let dir = std::env::temp_dir().join(format!("asterick-chip-{}", uuid::Uuid::new_v4().simple()));
        let images = Arc::new(ChatImages::new(dir.clone(), Arc::new(OnePicture), agent.store.clone(), "relay:gemini-web"));
        agent.tools.register(Arc::new(crate::tools::GenerateImage::new(Arc::clone(&images))));
        agent.images = Some(images);
        let (sender, mut receiver) = mpsc::channel(64);
        let args = crate::images::DrawArgs { prompt: "a fox at dawn".into(), aspect_ratio: Some("16:9".into()), ..Default::default() };
        agent.draw_turn(session, args, &sender).await.unwrap();
        drop(sender);
        let mut events = Vec::new();
        while let Some(event) = receiver.recv().await {
            events.push(event);
        }
        assert!(events.iter().any(|event| matches!(event, AgentEvent::ImageDone { .. })), "{events:?}");
        let log = agent.store.session_messages(session).await.unwrap();
        assert!(matches!(&log[1], Message::User { content } if content == "a fox at dawn"));
        let Message::Assistant { tool_calls, .. } = &log[2] else { panic!("{log:?}") };
        assert_eq!(tool_calls[0].name, GENERATE_IMAGE);
        assert!(tool_calls[0].id.starts_with(CHIP_CALL));
        let Message::Tool { content, .. } = &log[3] else { panic!("{log:?}") };
        assert!(content.contains("\"images\"") && content.len() < 1_024, "{content}");
        // A locked chat draws nothing.
        let mut choice = agent.store.chat_choice(session).await.unwrap();
        choice.private = true;
        agent.store.set_chat_choice(session, choice).await.unwrap();
        let (sender, _receiver) = mpsc::channel(64);
        let locked = crate::images::DrawArgs { prompt: "x".into(), ..Default::default() };
        assert!(agent.draw_turn(session, locked, &sender).await.is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Draws nothing: Gemini answered in words.
    struct NoPicture;

    #[async_trait]
    impl crate::providers::image::ImageClient for NoPicture {
        async fn generate(
            &self,
            _: &crate::providers::image::ImageAsk,
        ) -> Result<crate::providers::image::Drawn, ModelError> {
            Err(ModelError::Provider(Box::new(crate::model::ProviderError {
                status: 502,
                code: "no_image".into(),
                message: "Gemini answered in words instead of drawing.".into(),
                action: None,
                retry_at: None,
                chat_url: None,
                detail: None,
                choices: Vec::new(),
                sent: None,
            })))
        }

        async fn fetch(&self, url: &str) -> Result<crate::providers::image::ImageBytes, ModelError> {
            OnePicture.fetch(url).await
        }
    }

    #[tokio::test]
    async fn try_again_on_a_failed_drawing_stores_his_message_once() {
        let (mut agent, session) = setup(Vec::new()).await;
        let dir = std::env::temp_dir().join(format!("asterick-again-{}", uuid::Uuid::new_v4().simple()));
        let images = Arc::new(ChatImages::new(dir.clone(), Arc::new(NoPicture), agent.store.clone(), "relay:gemini-web"));
        agent.tools.register(Arc::new(crate::tools::GenerateImage::new(Arc::clone(&images))));
        agent.images = Some(images);
        let ask = |again: bool| crate::images::DrawArgs { prompt: "a fox".into(), again, ..Default::default() };
        let (sender, _receiver) = mpsc::channel(256);
        agent.draw_turn(session, ask(false), &sender).await.unwrap();
        agent.draw_turn(session, ask(true), &sender).await.unwrap();
        let log = agent.store.session_messages(session).await.unwrap();
        let users = log.iter().filter(|message| matches!(message, Message::User { content } if content == "a fox")).count();
        let calls = log.iter().filter(|message| matches!(message, Message::Assistant { tool_calls, .. } if !tool_calls.is_empty())).count();
        assert_eq!((users, calls), (1, 1), "{log:?}");
        // Without `again` (a new message with the same words) it is a second question.
        agent.draw_turn(session, ask(false), &sender).await.unwrap();
        let log = agent.store.session_messages(session).await.unwrap();
        assert_eq!(log.iter().filter(|message| matches!(message, Message::User { content } if content == "a fox")).count(), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_retry_waits_only_while_the_last_question_has_no_final_answer() {
        let call = ToolCall { id: "c".into(), name: "read_file".into(), arguments: "{}".into() };
        let user = Message::User { content: "q".into() };
        let asked = Message::Assistant { content: String::new(), tool_calls: vec![call] };
        let result = Message::Tool { tool_call_id: "c".into(), content: "x".into(), sources: Vec::new() };
        let answer = Message::Assistant { content: "a".into(), tool_calls: Vec::new() };
        assert!(awaits_answer(std::slice::from_ref(&user)));
        assert!(awaits_answer(&[user.clone(), asked.clone(), result.clone()]));
        assert!(!awaits_answer(&[user.clone(), asked, result, answer]));
        assert!(!awaits_answer(&[]));
    }

    /// Draws like [`OnePicture`], counting each request.
    struct Counted(Arc<std::sync::atomic::AtomicUsize>);

    #[async_trait]
    impl crate::providers::image::ImageClient for Counted {
        async fn generate(
            &self,
            ask: &crate::providers::image::ImageAsk,
        ) -> Result<crate::providers::image::Drawn, ModelError> {
            self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            OnePicture.generate(ask).await
        }

        async fn fetch(&self, url: &str) -> Result<crate::providers::image::ImageBytes, ModelError> {
            OnePicture.fetch(url).await
        }
    }

    #[tokio::test]
    async fn an_answer_that_drew_is_one_draw_and_its_card_stays_where_it_was_drawn() {
        let draw = |id: &str| ToolCall {
            id: id.into(),
            name: GENERATE_IMAGE.into(),
            arguments: r#"{"prompt": "a fox"}"#.into(),
        };
        // Gemini drew in its own answer and also asked for the tool: one picture, not two.
        let (mut agent, session) = setup(vec![
            vec![
                ChatEvent::TextDelta("Here is your fox.".into()),
                ChatEvent::Images(vec!["http://relay/files/a.png".into()]),
                ChatEvent::ToolCall(draw("c1")),
                done(FinishReason::ToolCalls),
            ],
        ])
        .await;
        let requests = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let dir = std::env::temp_dir().join(format!("asterick-one-draw-{}", uuid::Uuid::new_v4().simple()));
        let images = Arc::new(ChatImages::new(dir.clone(), Arc::new(Counted(Arc::clone(&requests))), agent.store.clone(), "comma:gemini-web"));
        agent.tools.register(Arc::new(crate::tools::GenerateImage::new(Arc::clone(&images))));
        agent.images = Some(images);
        let (result, events) = collect(&agent, session).await;
        result.unwrap();
        assert_eq!(requests.load(std::sync::atomic::Ordering::SeqCst), 0, "the tool drew again");
        assert_eq!(events.iter().filter(|event| matches!(event, AgentEvent::ImageStarted { .. })).count(), 1, "{events:?}");
        let log = agent.store.session_messages_timed(session).await.unwrap();
        let last = log.last().unwrap();
        assert!(matches!(&last.message, Message::Assistant { tool_calls, .. } if tool_calls.is_empty()), "{log:?}");
        let pictures = last.pictures.as_ref().expect("the card is kept on its step");
        assert_eq!(pictures.ids.len(), 1);
        assert_eq!(agent.store.chat_images(session).await.unwrap()[0].id, pictures.ids[0]);

        // The same call twice in one step is drawn once.
        let calls = one_draw(vec![draw("c1"), draw("c2"), ToolCall { id: "c3".into(), name: "clock".into(), arguments: "{}".into() }], false);
        assert_eq!(calls.iter().map(|call| call.id.as_str()).collect::<Vec<_>>(), ["c1", "c3"]);
        let _ = std::fs::remove_dir_all(dir);
    }
}
