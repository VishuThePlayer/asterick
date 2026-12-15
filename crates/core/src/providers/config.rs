//! The `[providers]` and `[routing]` tables of `asterick.toml`, and the checks that keep a
//! private task off the cloud. Keys are never in the file: it names the environment variable.

use std::collections::HashMap;
use std::path::PathBuf;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::model::{Purpose, Thinking};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    /// The local model through llama.cpp: free, unlimited, and the only one that sees private work.
    Glm,
    Gemini,
    Groq,
    /// `OpenRouter`'s free models, through its OpenAI-compatible API.
    OpenRouter,
    /// Relay on this machine, which now fronts Claude only (`relay:claude:<sonnet|opus>`).
    /// Treated as cloud.
    Relay,
    /// Gemini's web chat straight through the jobs API's bridge to Comma
    /// (`comma:gemini-web:<name>`), no Relay in between, or AI Studio's chat the same way
    /// (`comma:aistudio:<api id>`). Treated as cloud.
    Comma,
}

impl Provider {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Glm => "glm",
            Self::Gemini => "gemini",
            Self::Groq => "groq",
            Self::OpenRouter => "openrouter",
            Self::Relay => "relay",
            Self::Comma => "comma",
        }
    }

    #[must_use]
    pub fn is_cloud(self) -> bool {
        self != Self::Glm
    }

    /// How the provider's client takes the chat's tools. GLM and Groq send tool definitions;
    /// Relay, `OpenRouter` and the Gemini API client refuse or drop them, so their tools are
    /// described in the prompt (`text_tools`).
    #[must_use]
    pub fn tool_use(self) -> ToolUse {
        match self {
            Self::Glm | Self::Groq => ToolUse::Native,
            Self::Gemini | Self::OpenRouter | Self::Relay | Self::Comma => ToolUse::Text,
        }
    }

    /// The provider's name as the work steps show it.
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Glm => "GLM",
            Self::Gemini => "Gemini",
            Self::Groq => "Groq",
            Self::OpenRouter => "OpenRouter",
            Self::Relay => "Claude via Relay",
            Self::Comma => "Gemini web",
        }
    }

    /// The provider stored in the ledger under `name`.
    #[must_use]
    pub fn named(name: &str) -> Option<Self> {
        [
            Self::Glm,
            Self::Gemini,
            Self::Groq,
            Self::OpenRouter,
            Self::Relay,
            Self::Comma,
        ]
        .into_iter()
        .find(|provider| provider.as_str() == name)
    }
}

/// How a model takes the chat's tools.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolUse {
    /// Tool definitions in the request.
    Native,
    /// Tools described in the prompt, read back from fenced blocks in the reply.
    Text,
    /// Answers without tools.
    None,
}

/// One step of a route: `glm`, or `gemini:<model>`, `groq:<model>`, `openrouter:<model>` or
/// `relay:claude:<sonnet|opus>`, `relay:gemini-web:<name>`, `comma:gemini-web:<name>`
/// (`comma:gemini-web` alone on the image route) or `comma:aistudio:<api id>` (the picture ids of
/// [`AISTUDIO_PICTURE_MODELS`] on the image route only). Claude Haiku is never a step: it is refused by
/// name wherever a step is read (the file, the app, the chat picker).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HopSpec {
    pub provider: Provider,
    /// Empty for the local model, whose name is in `[model]`.
    pub model: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum RoutingError {
    #[error(
        "{0:?} is not a provider step; write glm, gemini:<model>, groq:<model>, openrouter:<model>, relay:<target>, comma:gemini-web:<name> or comma:aistudio:<model id>"
    )]
    BadStep(String),
    #[error(
        "{0:?} is Claude Haiku, which Asterick never uses: write relay:claude:sonnet or relay:claude:opus"
    )]
    Haiku(String),
    #[error("{task:?} work is private, so its route may only be [\"glm\"], not {step:?}")]
    PrivateOnCloud { task: Purpose, step: String },
    #[error("{task:?} needs a model that reads pictures, not {step:?}")]
    NoVision { task: Purpose, step: String },
    #[error("the route for {0:?} is empty")]
    Empty(Purpose),
    #[error(
        "{step:?} writes {writer:?} work and is the check route's only model, so nothing would read what it wrote"
    )]
    NoChecker { writer: Purpose, step: String },
    #[error("{step:?} is on the {task:?} route twice")]
    Duplicate { task: Purpose, step: String },
    #[error(
        "{step:?} draws pictures and answers nothing else: it belongs on the image route only, not {task:?}"
    )]
    PictureOnText { task: Purpose, step: String },
    #[error(
        "{step:?} is an AI Studio chat model and draws nothing: the image route takes comma:gemini-web, comma:aistudio:gemini-nano-banana-3 or comma:aistudio:gemini-3.1-flash-image"
    )]
    TextOnImage { step: String },
}

/// The web chat a browser step drives through Comma.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Site {
    /// Gemini's web chat (`gemini.google.com`): `relay:gemini-web...` or `comma:gemini-web...`.
    GeminiWeb,
    /// Google AI Studio's chat (`aistudio.google.com`): `comma:aistudio:<api id>`.
    AiStudio,
}

/// AI Studio's models that draw, by their API id: steps of the image route only (first is
/// Nano Banana 3, which alone has a background setting and 2K).
pub const AISTUDIO_PICTURE_MODELS: [&str; 2] = ["gemini-nano-banana-3", "gemini-3.1-flash-image"];

/// Whether `id` is an AI Studio model id as its API names it: `gemini-4-neon`,
/// `gemini-3.5-flash-lite` (`^[a-z0-9][a-z0-9.-]{1,60}$`).
fn is_aistudio_id(id: &str) -> bool {
    let mut chars = id.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_lowercase() || first.is_ascii_digit())
        && (2..=61).contains(&id.len())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
}

impl HopSpec {
    /// The web chat this step drives, if it is a browser step at all.
    #[must_use]
    pub fn site(&self) -> Option<Site> {
        match self.provider {
            Provider::Relay | Provider::Comma if self.model.starts_with("gemini-web") => {
                Some(Site::GeminiWeb)
            }
            Provider::Comma if self.model.starts_with("aistudio:") => Some(Site::AiStudio),
            _ => None,
        }
    }

    /// An AI Studio step that draws pictures (`comma:aistudio:gemini-nano-banana-3`), which
    /// belongs on the image route and nowhere else.
    #[must_use]
    pub fn is_aistudio_picture(&self) -> bool {
        self.site() == Some(Site::AiStudio)
            && self
                .model
                .strip_prefix("aistudio:")
                .is_some_and(|id| AISTUDIO_PICTURE_MODELS.contains(&id))
    }

    /// Whether this step draws, so may be the image route's: Gemini web (which draws in its
    /// chat) or an AI Studio picture model.
    #[must_use]
    pub fn draws(&self) -> bool {
        match self.site() {
            Some(Site::GeminiWeb) => true,
            Some(Site::AiStudio) => self.is_aistudio_picture(),
            None => false,
        }
    }

    /// Why this step may not be on `task`'s route, by where pictures come from: an AI Studio
    /// picture model on a text route, or an AI Studio chat model on the image route.
    #[must_use]
    pub fn misplaced(&self, task: Purpose, step: &str) -> Option<RoutingError> {
        if self.site() != Some(Site::AiStudio) {
            return None;
        }
        match (task == Purpose::Image, self.is_aistudio_picture()) {
            (false, true) => Some(RoutingError::PictureOnText {
                task,
                step: step.to_owned(),
            }),
            (true, false) => Some(RoutingError::TextOnImage {
                step: step.to_owned(),
            }),
            _ => None,
        }
    }

    /// The thinking levels this step takes: all four on AI Studio; off, low and high for Relay
    /// (Gemini's web chat, and Claude, whose level Relay turns into the CLI's thinking budget) and
    /// Gemini web through Comma; off and on (high) for the local model; none elsewhere.
    #[must_use]
    pub fn thinking_levels(&self) -> &'static [Thinking] {
        if self.site() == Some(Site::AiStudio) {
            return &[Thinking::Off, Thinking::Low, Thinking::Medium, Thinking::High];
        }
        match self.provider {
            Provider::Relay | Provider::Comma => &[Thinking::Off, Thinking::Low, Thinking::High],
            Provider::Glm => &[Thinking::Off, Thinking::High],
            _ => &[],
        }
    }

    /// The level this step is sent when `asked` is picked: the level itself where the step lists
    /// it. Medium, which only AI Studio lists, is still sent as Medium to Relay and to Gemini web
    /// through Comma: Relay takes `medium` (for Gemini web, and as Claude's middle budget) and
    /// Comma's Gemini web tool takes it too. On the local model, which is off or on, it is on
    /// (High). A step that takes no level gets none.
    #[must_use]
    pub fn thinking_for(&self, asked: Thinking) -> Option<Thinking> {
        if self.thinking_levels().contains(&asked) {
            return Some(asked);
        }
        match (asked, self.provider) {
            (Thinking::Medium, Provider::Relay | Provider::Comma) => Some(Thinking::Medium),
            (Thinking::Medium, Provider::Glm) => Some(Thinking::High),
            _ => None,
        }
    }
}

impl FromStr for HopSpec {
    type Err = RoutingError;

    fn from_str(step: &str) -> Result<Self, Self::Err> {
        let bad = || RoutingError::BadStep(step.to_owned());
        if is_haiku(step) {
            return Err(RoutingError::Haiku(step.to_owned()));
        }
        match step.split_once(':') {
            None if step == "glm" => Ok(Self {
                provider: Provider::Glm,
                model: String::new(),
            }),
            Some((name, model)) if !model.is_empty() => {
                let provider = match name {
                    "gemini" => Provider::Gemini,
                    "groq" => Provider::Groq,
                    "openrouter" => Provider::OpenRouter,
                    "relay" => Provider::Relay,
                    // Comma reaches Gemini's web chat and AI Studio's, by its API model id.
                    "comma"
                        if model == "gemini-web"
                            || model.starts_with("gemini-web:")
                            || model.strip_prefix("aistudio:").is_some_and(is_aistudio_id) =>
                    {
                        Provider::Comma
                    }
                    _ => return Err(bad()),
                };
                Ok(Self {
                    provider,
                    model: model.to_owned(),
                })
            }
            _ => Err(bad()),
        }
    }
}

/// Whether a step names Claude Haiku (`relay:claude:haiku`, or a full Haiku id through Relay).
#[must_use]
pub fn is_haiku(step: &str) -> bool {
    step.strip_prefix("relay:")
        .is_some_and(|target| target.to_ascii_lowercase().contains("haiku"))
}

/// What we hold ourselves to for one model. The providers' real limits are per project and shown
/// only behind a sign-in, so these are ours: set them below what the provider allows. 0 is no limit.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Limit {
    pub rpm: u32,
    pub tpm: u32,
    pub rpd: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CloudConfig {
    /// The environment variables that hold API keys, one key each. Every key has the limits below
    /// to itself, so more keys are more quota.
    pub key_envs: Vec<String>,
    /// The old way of naming a single key; the same as a `key_envs` of one.
    pub key_env: String,
    pub base_url: String,
    /// How long a call may take before the next provider is tried.
    pub timeout_seconds: u64,
    /// Per model.
    pub limits: HashMap<String, Limit>,
}

impl CloudConfig {
    /// The variables to read keys from: `key_envs`, or the single `key_env` if that is all there is.
    #[must_use]
    pub fn envs(&self) -> Vec<String> {
        if self.key_envs.is_empty() && !self.key_env.is_empty() {
            vec![self.key_env.clone()]
        } else {
            self.key_envs.clone()
        }
    }
}

/// Relay, the local endpoint that holds the keys itself: no key here, only where it is and who
/// Asterick says it is.
#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RelayConfig {
    pub base_url: String,
    /// Sent as `x-caller`, which Relay counts its calls by.
    pub caller: String,
    /// Long enough for Claude, which Relay allows 180 seconds.
    pub timeout_seconds: u64,
    /// The thinking level sent with a Gemini web step (`relay:` or `comma:gemini-web:<name>`) when
    /// the chat picked none: Relay takes
    /// `thinking` as none, minimal, low, medium, high or xhigh, and uses its own default
    /// (medium) when none is sent. The model bake-off ran Neon at high.
    pub gemini_thinking: String,
}

impl Default for RelayConfig {
    fn default() -> Self {
        Self {
            base_url: "http://127.0.0.1:8799/v1".into(),
            caller: "asterick".into(),
            // Longer than Relay's whole Gemini budget (the deadline sent is 30 s less), so
            // Asterick never gives up while Gemini is still answering the first prompt.
            timeout_seconds: 330,
            gemini_thinking: "high".into(),
        }
    }
}

/// Which client a `comma:gemini-web` step uses.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NeonVia {
    /// Straight to the jobs API's `/v1/gemini/chat`, streamed.
    #[default]
    Comma,
    /// Through Relay, as before: the kill switch if the direct client has a bug.
    Relay,
}

/// `[neon]`: Gemini web for Asterick's own work, straight through the bridge.
#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct NeonConfig {
    /// `comma` (default) or `relay`.
    pub via: NeonVia,
    /// The jobs API root, such as `http://127.0.0.1:8787/v1`. Empty takes it from `[comma]
    /// endpoint`.
    pub bridge: String,
    /// The bridge client name: Comma gives each its own lanes and counts them as one account.
    pub client: String,
    /// The whole wait for one request. The bridge is given 10 s less as `deadline_ms`, and
    /// Comma 10 s less again, so each layer answers inside the one above.
    pub timeout_seconds: u64,
}

impl Default for NeonConfig {
    fn default() -> Self {
        Self {
            via: NeonVia::Comma,
            bridge: "http://127.0.0.1:8787/v1".into(),
            client: "asterick".into(),
            timeout_seconds: 330,
        }
    }
}

/// The `deadline_ms` sent to the bridge for a wait of `timeout_seconds`: 10 s less, and never
/// under the bridge's least (40 s).
#[must_use]
pub fn deadline_for(timeout_seconds: u64) -> u64 {
    timeout_seconds.saturating_sub(10).max(40) * 1_000
}

impl NeonConfig {
    /// The jobs API root from `[comma] endpoint` (`http://127.0.0.1:8787/v1/comma/call`).
    #[must_use]
    pub fn bridge_of(endpoint: &str) -> String {
        let trimmed = endpoint.trim_end_matches('/');
        trimmed
            .strip_suffix("/comma/call")
            .unwrap_or(trimmed)
            .to_owned()
    }

    /// The `deadline_ms` sent to the bridge: the wait less 10 s, and never under the bridge's
    /// least (40 s).
    #[must_use]
    pub fn deadline_ms(&self) -> u64 {
        deadline_for(self.timeout_seconds)
    }
}

/// Which client a `comma:aistudio:<id>` step uses. Only stored so far: every AI Studio step goes
/// to AI Studio until the cutover reads it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
pub enum AiStudioVia {
    /// Straight to the jobs API's `/v1/aistudio/chat`.
    #[default]
    #[serde(rename = "aistudio")]
    AiStudio,
    /// Gemini web's client instead: the kill switch, as `[neon] via = "relay"` is for Neon.
    #[serde(rename = "gemini-web")]
    GeminiWeb,
}

/// How an AI Studio step is given the chat's tools.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolChannel {
    /// Described in the prompt and read back from fenced blocks, as for Gemini web.
    #[default]
    Text,
    /// AI Studio's structured output: every reply is one JSON envelope (`say`, `calls`,
    /// `answer`) held to a schema built from the tool list (`text_tools::envelope_schema`).
    Schema,
}

/// `[aistudio]`: Google AI Studio through the bridge. The bridge address and the client name
/// come from `[neon]` and `[comma]`.
#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct AiStudioConfig {
    /// `aistudio` (default) or `gemini-web`.
    pub via: AiStudioVia,
    /// Where AI Studio Build projects are kept, one folder each.
    pub root: PathBuf,
    /// The Google account's index in AI Studio's address (`/u/1/`).
    pub user: u32,
    /// `text` (default) or `schema`.
    pub tool_channel: ToolChannel,
    /// The whole wait for one request; the bridge is given 10 s less, as for `[neon]`.
    pub timeout_seconds: u64,
}

impl Default for AiStudioConfig {
    fn default() -> Self {
        Self {
            via: AiStudioVia::AiStudio,
            root: PathBuf::from("C:\\coding\\aistudio"),
            user: 1,
            tool_channel: ToolChannel::Text,
            timeout_seconds: 330,
        }
    }
}

impl AiStudioConfig {
    /// The `deadline_ms` sent to the bridge for one AI Studio request.
    #[must_use]
    pub fn deadline_ms(&self) -> u64 {
        deadline_for(self.timeout_seconds)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ProvidersConfig {
    pub gemini: CloudConfig,
    pub groq: CloudConfig,
    pub openrouter: CloudConfig,
    pub relay: RelayConfig,
    /// How `comma:gemini-web` steps reach Comma. Not read from `[providers]`: the app fills it
    /// from `[neon]` and `[comma]`.
    #[serde(skip)]
    pub neon: NeonConfig,
    /// How `comma:aistudio:<id>` steps are sent. Not read from `[providers]`: the app fills it
    /// from `[aistudio]`.
    #[serde(skip)]
    pub aistudio: AiStudioConfig,
    pub privacy: PrivacyConfig,
    /// Optional limits on how often a route step may be called (`[[providers.caps]]`). A step
    /// with none is unlimited here; the provider's own refusal still moves on to the next step.
    pub caps: Vec<Cap>,
    /// How many requests one piece of work may have in flight at once when its route starts
    /// with a cloud model: the stories of a drafting run, the posts a reply pass judges, the
    /// pictures of a post, the reviewer's calls. A route that starts with the local model takes
    /// one at a time, behind the GPU gate. At least 1.
    pub parallel: usize,
    /// The output budget of a chat step on a cloud model, in tokens. A step stopped at it is
    /// asked to continue; the local model keeps `[model] output`.
    pub chat_output: u32,
}

/// A limit on one route step's calls, counted from the provider ledger. Only the kinds of work
/// in `tasks` count and are held to it (every kind when empty), so a share can be kept for the
/// rest. Once reached, the step is passed over and the next one tried.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cap {
    /// The step as routes name it, such as `relay:claude:sonnet`.
    pub step: String,
    /// Calls since the ledger's day began (the same day the usage page counts).
    #[serde(default)]
    pub per_day: Option<u32>,
    /// Calls in the last 60 minutes.
    #[serde(default)]
    pub per_hour: Option<u32>,
    #[serde(default)]
    pub tasks: Vec<Purpose>,
}

/// Work items in flight at once on a cloud-first route, unless `[providers] parallel` says.
pub const PARALLEL: usize = 3;
/// The default output budget of a cloud chat step.
pub const CHAT_OUTPUT: u32 = 8_192;

/// Named exceptions to the privacy rule. Each is off unless the file turns it on, except chat,
/// which the user opened to the cloud on 2026-12-13.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PrivacyConfig {
    /// Lets original posts (`post` work: the writer, the reviewer and the reviser, which read
    /// public news, his public posts and his voice profile) go to the cloud. The profile stays on
    /// the local model, and the never-mention list still applies.
    pub posts_to_cloud: bool,
    /// Lets `learn` work (turning his decisions on drafts into rules) go to the cloud, and with
    /// it what that work produced: the rules and examples the writer is taught. Chosen by the
    /// user on 2026-12-12. The never-mention list still keeps a request at home.
    pub learning_to_cloud: bool,
    /// Lets chat go to the cloud, so a question is answered when the local model is down. The
    /// never-mention list and the secret checks still keep a message at home. On by default.
    pub chat_to_cloud: bool,
}

impl PrivacyConfig {
    /// No exception at all: every private kind of work stays on the local model.
    pub const NONE: Self = Self {
        posts_to_cloud: false,
        learning_to_cloud: false,
        chat_to_cloud: false,
    };
}

impl Default for PrivacyConfig {
    fn default() -> Self {
        Self {
            chat_to_cloud: true,
            ..Self::NONE
        }
    }
}

fn envs(names: &[&str]) -> Vec<String> {
    names.iter().map(|&name| name.to_owned()).collect()
}

fn limits(rows: &[(&str, u32, u32, u32)]) -> HashMap<String, Limit> {
    rows.iter()
        .map(|&(model, rpm, tpm, rpd)| (model.to_owned(), Limit { rpm, tpm, rpd }))
        .collect()
}

impl Default for ProvidersConfig {
    fn default() -> Self {
        Self {
            gemini: CloudConfig {
                key_envs: envs(&["GEMINI_API_KEY"]),
                key_env: String::new(),
                base_url: "https://generativelanguage.googleapis.com/v1beta".into(),
                timeout_seconds: 60,
                limits: limits(&[
                    ("gemini-3.5-flash", 10, 200_000, 200),
                    ("gemini-3.5-flash-lite", 15, 200_000, 500),
                    ("gemini-3.1-flash-lite", 15, 200_000, 500),
                ]),
            },
            privacy: PrivacyConfig::default(),
            caps: Vec::new(),
            parallel: PARALLEL,
            chat_output: CHAT_OUTPUT,
            relay: RelayConfig::default(),
            neon: NeonConfig::default(),
            aistudio: AiStudioConfig::default(),
            groq: CloudConfig {
                key_envs: envs(&["GROQ_API_KEY"]),
                key_env: String::new(),
                base_url: "https://api.groq.com/openai/v1".into(),
                timeout_seconds: 30,
                limits: limits(&[
                    ("openai/gpt-oss-120b", 20, 6_000, 500),
                    ("qwen/qwen3.8-27b", 20, 6_000, 500),
                    ("openai/gpt-oss-20b", 20, 6_000, 500),
                ]),
            },
            openrouter: CloudConfig {
                key_envs: envs(&["OPENROUTER_API_KEY"]),
                key_env: String::new(),
                base_url: "https://openrouter.ai/api/v1".into(),
                timeout_seconds: 60,
                limits: limits(&[
                    ("nvidia/nemotron-3-ultra-550b-a55b:free", 15, 0, 45),
                    ("nvidia/nemotron-3.5-super-vl:free", 15, 0, 45),
                ]),
            },
        }
    }
}

impl Default for CloudConfig {
    fn default() -> Self {
        Self {
            key_envs: Vec::new(),
            key_env: String::new(),
            base_url: String::new(),
            timeout_seconds: 60,
            limits: HashMap::new(),
        }
    }
}

impl ProvidersConfig {
    #[must_use]
    pub fn cloud(&self, provider: Provider) -> Option<&CloudConfig> {
        match provider {
            Provider::Glm | Provider::Relay | Provider::Comma => None,
            Provider::Gemini => Some(&self.gemini),
            Provider::Groq => Some(&self.groq),
            Provider::OpenRouter => Some(&self.openrouter),
        }
    }
}

/// `[routing]`: for each kind of work, the providers to try in order. A kind left out keeps its
/// default.
#[derive(Debug, Clone, Default)]
pub struct RoutingConfig(HashMap<Purpose, Vec<String>>);

/// The reviewer route that was removed (nothing ever called it; `check` does the judging). A file
/// that still names it loads, and the key is ignored, so an old `asterick.toml` does not stop
/// the server from starting.
const RETIRED_ROUTES: [&str; 1] = ["judge"];

impl<'de> Deserialize<'de> for RoutingConfig {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let named = HashMap::<String, Vec<String>>::deserialize(deserializer)?;
        let mut routes = HashMap::new();
        for (name, steps) in named {
            if RETIRED_ROUTES.contains(&name.as_str()) {
                tracing::warn!(route = name, "asterick.toml names a route that no longer exists; it is ignored");
                continue;
            }
            let task = Purpose::deserialize(serde::de::value::StrDeserializer::<D::Error>::new(&name))?;
            routes.insert(task, steps);
        }
        Ok(Self(routes))
    }
}

const NEMOTRON: &str = "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free";
/// The bake-off's order (2026-12-13): Sonnet through Relay (6.0), Gemini web Neon (5.92, measured
/// through Relay; now sent straight to Comma), Nemotron (5.48), the Gemini API models, gpt-oss (3.35), the local model last. A
/// `[[providers.caps]]` entry can hold replies to a share of a step's calls.
const REPLY_ROUTE: [&str; 8] = [
    "relay:claude:sonnet",
    "comma:gemini-web:Neon",
    NEMOTRON,
    "gemini:gemini-3.5-flash",
    "gemini:gemini-3.1-flash-lite",
    "gemini:gemini-3.5-flash-lite",
    "groq:openai/gpt-oss-120b",
    "glm",
];
/// Public posts only, so the cloud goes first: it reads better than the local model and the work
/// is a few calls a day. Claude comes after the free models, since it shares the user's plan.
const STUDY_ROUTE: [&str; 4] = [
    "gemini:gemini-3.5-flash",
    NEMOTRON,
    "relay:claude:sonnet",
    "glm",
];

/// The second reader is never the model that wrote the text, and when it judges replies it is
/// never weaker than their writer (`strength`): with Sonnet writing it is Opus. Flash judges what
/// Neon or the Gemini API wrote when Opus cannot answer, and takes the worth step then too.
/// The local model is last for the steps that judge nothing, on a machine with no cloud at all.
const CHECK_ROUTE: [&str; 3] = ["relay:claude:opus", "gemini:gemini-3.5-flash", "glm"];

impl RoutingConfig {
    /// One kind of work with the given steps, the rest at their defaults.
    #[cfg(test)]
    pub(super) fn from_steps(task: Purpose, steps: &[&str]) -> Self {
        Self(HashMap::from([(
            task,
            steps.iter().map(|&s| s.to_owned()).collect(),
        )]))
    }

    /// The file's route for each job that names one, the rest left out.
    #[must_use]
    pub fn named(&self) -> &HashMap<Purpose, Vec<String>> {
        &self.0
    }

    /// Every job's route as text: the file's, or the code default where the file names none.
    #[must_use]
    pub fn steps(&self) -> HashMap<Purpose, Vec<String>> {
        Purpose::ALL
            .into_iter()
            .map(|task| (task, self.route(task)))
            .collect()
    }

    /// One job's route as text: the file's, or the code default.
    #[must_use]
    pub fn route(&self, task: Purpose) -> Vec<String> {
        self.0
            .get(&task)
            .cloned()
            .unwrap_or_else(|| Self::default_route(task))
    }

    /// This file with `overrides` in place of the routes it names for those jobs.
    #[must_use]
    pub fn overlaid(&self, overrides: &HashMap<Purpose, Vec<String>>) -> Self {
        let mut routes = self.0.clone();
        routes.extend(overrides.iter().map(|(task, steps)| (*task, steps.clone())));
        Self(routes)
    }

    /// Every code default route, for seeding the models the app may pick from.
    #[must_use]
    pub fn code_defaults() -> HashMap<Purpose, Vec<String>> {
        Self::default().steps()
    }

    fn default_route(task: Purpose) -> Vec<String> {
        let route: &[&str] = match task {
            Purpose::Reply | Purpose::Quote => &REPLY_ROUTE,
            Purpose::Study => &STUDY_ROUTE,
            Purpose::Check => &CHECK_ROUTE,
            Purpose::Vision => &[
                "gemini:gemini-3.5-flash-lite",
                "gemini:gemini-3.5-flash",
                "openrouter:nvidia/nemotron-3.5-super-vl:free",
            ],
            // Gemini web straight through the bridge, with the bridge's own default model.
            Purpose::Image => &["comma:gemini-web"],
            Purpose::Chat
            | Purpose::PrivateChat
            | Purpose::Post
            | Purpose::ShipLog
            | Purpose::Learn
            | Purpose::Other => {
                &["glm"]
            }
        };
        route.iter().map(|&step| step.to_owned()).collect()
    }

    /// Every task's route, checked with no privacy exception: private work stays on `glm`, a
    /// picture or a vector can only come from Gemini, and an AI Studio picture model is on the
    /// image route alone.
    pub fn resolve(&self) -> Result<HashMap<Purpose, Vec<HopSpec>>, RoutingError> {
        self.resolve_with(PrivacyConfig::NONE)
    }

    /// The same, where job-application data may (or may not) go to the cloud.
    pub fn resolve_with(
        &self,
        privacy: PrivacyConfig,
    ) -> Result<HashMap<Purpose, Vec<HopSpec>>, RoutingError> {
        let table = self.steps();
        let resolved = Purpose::ALL
            .into_iter()
            .map(|task| {
                let steps = table.get(&task).cloned().unwrap_or_default();
                if steps.is_empty() {
                    return Err(RoutingError::Empty(task));
                }
                let route = steps
                    .iter()
                    .map(|step| {
                        let hop: HopSpec = step.parse()?;
                        if hop.provider.is_cloud() && !task.may_leave(privacy) {
                            return Err(RoutingError::PrivateOnCloud {
                                task,
                                step: step.clone(),
                            });
                        }
                        let can_see = task != Purpose::Vision
                            || !matches!(hop.provider, Provider::Glm | Provider::Groq);
                        if !can_see {
                            return Err(RoutingError::NoVision {
                                task,
                                step: step.clone(),
                            });
                        }
                        if let Some(misplaced) = hop.misplaced(task, step) {
                            return Err(misplaced);
                        }
                        Ok(hop)
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                Ok((task, route))
            })
            .collect::<Result<HashMap<_, _>, RoutingError>>()?;
        super::rules::cross_checks(&table)?;
        Ok(resolved)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn one_key_env_is_the_same_as_a_list_of_one() {
        let old: CloudConfig = serde_json::from_value(json!({ "key_env": "OLD_KEY" })).unwrap();
        assert_eq!(old.envs(), ["OLD_KEY"]);
        let list: CloudConfig = serde_json::from_value(json!({ "key_envs": ["A", "B"] })).unwrap();
        assert_eq!(list.envs(), ["A", "B"]);
        assert_eq!(ProvidersConfig::default().gemini.envs(), ["GEMINI_API_KEY"]);
    }

    fn routing(toml_like: &[(Purpose, &[&str])]) -> RoutingConfig {
        RoutingConfig(
            toml_like
                .iter()
                .map(|(task, steps)| (*task, steps.iter().map(|&s| s.to_owned()).collect()))
                .collect(),
        )
    }

    #[test]
    fn steps_name_a_provider_and_a_model() {
        let hop: HopSpec = "gemini:gemini-3.5-flash".parse().unwrap();
        assert_eq!(hop.provider, Provider::Gemini);
        assert_eq!(hop.model, "gemini-3.5-flash");
        let groq: HopSpec = "groq:openai/gpt-oss-120b".parse().unwrap();
        assert_eq!(groq.model, "openai/gpt-oss-120b");
        let free: HopSpec = "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free"
            .parse()
            .unwrap();
        assert_eq!(free.provider, Provider::OpenRouter);
        assert_eq!(free.model, "nvidia/nemotron-3-ultra-550b-a55b:free");
        assert_eq!("glm".parse::<HopSpec>().unwrap().provider, Provider::Glm);
        for bad in [
            "gemini",
            "gemini:",
            "openai:gpt",
            "glm:x",
            "relay",
            "relay:",
            "",
        ] {
            assert!(bad.parse::<HopSpec>().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn haiku_is_refused_by_name_wherever_a_step_is_read() {
        for step in [
            "relay:claude:haiku",
            "relay:haiku",
            "relay:claude:claude-haiku-5-5",
            "relay:claude:Haiku",
        ] {
            let error = step.parse::<HopSpec>().unwrap_err();
            assert_eq!(error, RoutingError::Haiku(step.to_owned()), "{step}");
            let words = error.to_string();
            assert!(
                words.contains("Claude Haiku") && words.contains("relay:claude:opus"),
                "{words}"
            );
        }
        // Sonnet and Opus are steps, and no default route names Haiku.
        for step in ["relay:claude:sonnet", "relay:claude:opus"] {
            assert!(step.parse::<HopSpec>().is_ok(), "{step}");
        }
        for (task, steps) in RoutingConfig::code_defaults() {
            assert!(!steps.iter().any(|step| is_haiku(step)), "{task:?}: {steps:?}");
        }
        // A file that names it does not load, and says which step.
        for task in [Purpose::Check, Purpose::ShipLog, Purpose::Reply] {
            let config = routing(&[(task, &["relay:claude:sonnet", "relay:claude:haiku"])]);
            assert_eq!(
                config.resolve_with(PrivacyConfig {
                    posts_to_cloud: true,
                    ..PrivacyConfig::NONE
                }),
                Err(RoutingError::Haiku("relay:claude:haiku".to_owned())),
                "{task:?}"
            );
        }
    }

    #[test]
    fn the_default_judges_are_opus_first_and_never_a_light_model() {
        assert_eq!(CHECK_ROUTE[..2], ["relay:claude:opus", "gemini:gemini-3.5-flash"]);
        // Sonnet writes replies first, so the model that judges them must not be weaker.
        assert_eq!(REPLY_ROUTE[0], "relay:claude:sonnet");
        assert!(
            super::super::strength::strength(CHECK_ROUTE[0])
                >= super::super::strength::strength(REPLY_ROUTE[0])
        );
        // The reviewer route is gone; its Opus-only effect lives on `check`: of the default steps,
        // only Opus may judge Sonnet's replies (Flash, Flash-Lite and the local model may not).
        let judges: Vec<&str> = CHECK_ROUTE
            .into_iter()
            .filter(|step| super::super::strength::may_judge(Some(REPLY_ROUTE[0]), step))
            .collect();
        assert_eq!(judges, ["relay:claude:opus"]);
    }

    #[test]
    fn a_file_that_still_names_the_retired_judge_route_loads_and_ignores_it() {
        let config: RoutingConfig = serde_json::from_value(json!({
            "judge": ["relay:claude:opus"],
            "check": ["relay:claude:opus", "gemini:gemini-3.5-flash"],
        }))
        .unwrap();
        assert_eq!(config.named().len(), 1);
        assert!(serde_json::from_value::<RoutingConfig>(json!({ "nonsense": ["glm"] })).is_err());
    }

    #[test]
    fn relay_gemini_web_is_a_route_step() {
        let step: HopSpec = "relay:gemini-web:Neon".parse().unwrap();
        assert_eq!(
            (step.provider, step.model.as_str()),
            (Provider::Relay, "gemini-web:Neon")
        );
        // The default reply route is the bake-off's: Sonnet, then Neon, then Nemotron.
        assert_eq!(
            REPLY_ROUTE[..3],
            ["relay:claude:sonnet", "comma:gemini-web:Neon", NEMOTRON]
        );
        assert_eq!(CHECK_ROUTE[0], "relay:claude:opus");
        let relay = RelayConfig::default();
        assert_eq!(relay.gemini_thinking, "high");
        // No step is capped unless the file says so.
        assert!(ProvidersConfig::default().caps.is_empty());
        // A routing table naming the step parses to it, whatever the owner's own file picks today.
        let table: RoutingConfig =
            serde_json::from_str(r#"{ "reply": ["relay:gemini-web:Neon", "glm"] }"#).unwrap();
        let reply = &table.0[&Purpose::Reply];
        assert_eq!(reply[0].parse::<HopSpec>().unwrap(), step);
    }

    #[test]
    fn an_aistudio_step_is_comma_with_its_api_id() {
        for id in [
            "gemini-4-neon",
            "gemini-4-hydrogen",
            "gemini-pro-latest",
            "gemini-3.8-flash",
            "gemini-3.5-flash-lite",
        ] {
            let step: HopSpec = format!("comma:aistudio:{id}").parse().unwrap();
            assert_eq!(step.provider, Provider::Comma, "{id}");
            assert_eq!(step.model, format!("aistudio:{id}"));
            assert_eq!(step.site(), Some(Site::AiStudio));
        }
        for bad in [
            "comma:aistudio",
            "comma:aistudio:",
            "comma:aistudio:x",
            "comma:aistudio:Gemini-4-Neon",
            "comma:aistudio:-gemini",
            "comma:aistudio:gemini 4",
            "comma:aistudio:gemini_4",
            "comma:aistudio:gemini/4",
            "comma:aistudio:gemini-4-neon:high",
            "comma:other:gemini-4-neon",
            "relay:aistudio:gemini-4-neon",
        ] {
            let parsed = bad.parse::<HopSpec>();
            assert!(
                !parsed.as_ref().is_ok_and(|spec| spec.site() == Some(Site::AiStudio)),
                "{bad}: {parsed:?}"
            );
        }
        // Relay takes any target, so `relay:aistudio:` parses, but it is no AI Studio step.
        assert_eq!(
            "relay:aistudio:gemini-4-neon".parse::<HopSpec>().unwrap().site(),
            None
        );
        let longest = format!("comma:aistudio:a{}", "b".repeat(60));
        assert!(longest.parse::<HopSpec>().is_ok());
        assert!(format!("{longest}c").parse::<HopSpec>().is_err());
        // Gemini web keeps its own site, through Relay or direct.
        for step in ["comma:gemini-web:Neon", "comma:gemini-web", "relay:gemini-web:Neon"] {
            assert_eq!(step.parse::<HopSpec>().unwrap().site(), Some(Site::GeminiWeb), "{step}");
        }
        for step in ["relay:claude:sonnet", "gemini:gemini-3.5-flash-lite", "glm"] {
            assert_eq!(step.parse::<HopSpec>().unwrap().site(), None, "{step}");
        }
    }

    #[test]
    fn ai_studio_takes_four_thinking_levels_and_medium_goes_to_the_nearest_elsewhere() {
        let level = |step: &str| step.parse::<HopSpec>().unwrap();
        let aistudio = level("comma:aistudio:gemini-4-neon");
        assert_eq!(
            aistudio.thinking_levels(),
            [Thinking::Off, Thinking::Low, Thinking::Medium, Thinking::High]
        );
        for step in ["comma:gemini-web:Neon", "relay:gemini-web:Neon", "relay:claude:opus"] {
            assert_eq!(
                level(step).thinking_levels(),
                [Thinking::Off, Thinking::Low, Thinking::High],
                "{step}"
            );
            // Relay and Comma's Gemini web tool take `medium` themselves.
            assert_eq!(level(step).thinking_for(Thinking::Medium), Some(Thinking::Medium));
        }
        assert_eq!(level("glm").thinking_for(Thinking::Medium), Some(Thinking::High));
        assert_eq!(level("glm").thinking_for(Thinking::Low), None);
        assert_eq!(level("gemini:gemini-3.5-flash").thinking_for(Thinking::Medium), None);
        assert_eq!(aistudio.thinking_for(Thinking::Medium), Some(Thinking::Medium));
        assert_eq!(aistudio.thinking_for(Thinking::Off), Some(Thinking::Off));
        // The word as `sessions.thinking` stores it, both ways.
        assert_eq!(Thinking::named("medium"), Some(Thinking::Medium));
        assert_eq!(Thinking::Medium.as_str(), "medium");
        assert_eq!(serde_json::to_value(Thinking::Medium).unwrap(), json!("medium"));
        assert_eq!(
            serde_json::from_value::<Thinking>(json!("medium")).unwrap(),
            Thinking::Medium
        );
    }

    #[test]
    fn the_aistudio_section_has_its_defaults_and_refuses_unknown_words() {
        let config = AiStudioConfig::default();
        assert_eq!(config.via, AiStudioVia::AiStudio);
        assert_eq!(config.root, PathBuf::from("C:\\coding\\aistudio"));
        assert_eq!((config.user, config.tool_channel), (1, ToolChannel::Text));
        assert_eq!(config.deadline_ms(), 320_000);
        let parsed: AiStudioConfig = serde_json::from_value(json!({
            "via": "gemini-web",
            "tool_channel": "schema",
            "user": 0,
            "timeout_seconds": 120
        }))
        .unwrap();
        assert_eq!(parsed.via, AiStudioVia::GeminiWeb);
        assert_eq!(parsed.tool_channel, ToolChannel::Schema);
        assert_eq!((parsed.user, parsed.deadline_ms()), (0, 110_000));
        for bad in [
            json!({ "via": "relay" }),
            json!({ "tool_channel": "json" }),
            json!({ "user": -1 }),
            json!({ "bridge": "http://x" }),
        ] {
            assert!(serde_json::from_value::<AiStudioConfig>(bad.clone()).is_err(), "{bad}");
        }
        assert_eq!(deadline_for(20), 40_000);
    }

    #[test]
    fn a_relay_step_splits_at_the_first_colon_only() {
        let route: HopSpec = "relay:smart".parse().unwrap();
        assert_eq!(
            (route.provider, route.model.as_str()),
            (Provider::Relay, "smart")
        );
        let target: HopSpec = "relay:claude:sonnet".parse().unwrap();
        assert_eq!(
            (target.provider, target.model.as_str()),
            (Provider::Relay, "claude:sonnet")
        );
    }

    #[test]
    fn relay_counts_as_cloud_so_private_work_may_not_name_it() {
        assert!(Provider::Relay.is_cloud());
        for task in [Purpose::Chat, Purpose::Post, Purpose::Learn] {
            let config = routing(&[(task, &["glm", "relay:smart"])]);
            assert!(
                matches!(config.resolve(), Err(RoutingError::PrivateOnCloud { .. })),
                "{task:?}"
            );
        }
        let ok = routing(&[
            (Purpose::Reply, &["relay:fast", "glm"]),
            (
                Purpose::Vision,
                &["relay:vision", "gemini:gemini-3.5-flash"],
            ),
        ]);
        assert!(ok.resolve().is_ok());
        assert!(
            routing(&[(Purpose::Vision, &["relay:fast"])])
                .resolve()
                .is_ok()
        );
    }

    #[test]
    fn the_default_routes_keep_private_work_local_and_put_the_free_cloud_before_claude_and_glm() {
        let routes = RoutingConfig::default().resolve().unwrap();
        for task in [Purpose::Chat, Purpose::Post, Purpose::Learn, Purpose::Other] {
            assert!(
                routes[&task]
                    .iter()
                    .all(|hop| hop.provider == Provider::Glm)
            );
        }
        let reply: Vec<_> = routes[&Purpose::Reply]
            .iter()
            .map(|hop| hop.provider)
            .collect();
        // The bake-off's order: Sonnet through Relay, Gemini web Neon straight to Comma,
        // Nemotron, the Gemini API, gpt-oss, the local model.
        assert_eq!(
            reply,
            [
                Provider::Relay,
                Provider::Comma,
                Provider::OpenRouter,
                Provider::Gemini,
                Provider::Gemini,
                Provider::Gemini,
                Provider::Groq,
                Provider::Glm
            ]
        );
        let check: Vec<_> = routes[&Purpose::Check]
            .iter()
            .map(|hop| hop.provider)
            .collect();
        assert_eq!(
            routes[&Purpose::Check][0].model,
            "claude:opus",
            "the reader is Opus: never the writer (Sonnet first) and never weaker than it"
        );
        assert_ne!(
            routes[&Purpose::Check][0].model,
            routes[&Purpose::Reply][0].model,
            "Sonnet does not lead the check"
        );
        assert_eq!(check.last(), Some(&Provider::Glm));
        let mut study: Vec<_> = routes[&Purpose::Study]
            .iter()
            .map(|hop| hop.provider)
            .collect();
        // The free models, then Claude through Relay, then the local model.
        study.dedup();
        assert_eq!(
            study,
            [
                Provider::Gemini,
                Provider::OpenRouter,
                Provider::Relay,
                Provider::Glm
            ]
        );
        assert_eq!(routes[&Purpose::Vision].len(), 3);
    }

    #[test]
    fn a_config_that_sends_private_work_to_the_cloud_is_refused() {
        for task in [Purpose::Chat, Purpose::Post, Purpose::Learn] {
            let config = routing(&[(task, &["glm", "gemini:gemini-3.5-flash"])]);
            assert!(
                matches!(config.resolve(), Err(RoutingError::PrivateOnCloud { .. })),
                "{task:?}"
            );
        }
        let allowed = routing(&[(Purpose::Reply, &["gemini:gemini-3.5-flash", "glm"])]);
        assert!(allowed.resolve().is_ok());
        // Study reads public posts; a route of only the local model needs no key at all.
        assert!(routing(&[(Purpose::Study, &["glm"])]).resolve().is_ok());
    }

    #[test]
    fn original_posts_may_be_routed_to_the_cloud_only_with_their_exception() {
        let config = routing(&[(Purpose::Post, &["relay:smart", "glm"])]);
        assert!(matches!(
            config.resolve(),
            Err(RoutingError::PrivateOnCloud { .. })
        ));
        let posts = PrivacyConfig {
            posts_to_cloud: true,
            ..PrivacyConfig::NONE
        };
        assert!(config.resolve_with(posts).is_ok());
        // The exception is for posts only.
        for task in [Purpose::Chat, Purpose::Learn] {
            let other = routing(&[(task, &["relay:smart"])]);
            assert!(other.resolve_with(posts).is_err(), "{task:?}");
        }
    }

    #[test]
    fn chat_may_use_the_cloud_when_he_allows_it() {
        let config = routing(&[(
            Purpose::Chat,
            &["relay:claude:sonnet", "groq:openai/gpt-oss-120b", "glm"],
        )]);
        // On by default, as the file leaves it.
        assert!(PrivacyConfig::default().chat_to_cloud);
        let routes = config.resolve_with(PrivacyConfig::default()).unwrap();
        assert_eq!(routes[&Purpose::Chat][0].provider, Provider::Relay);
        // Turned off, the same route is refused at start-up.
        let closed = PrivacyConfig {
            chat_to_cloud: false,
            ..PrivacyConfig::default()
        };
        assert!(matches!(
            config.resolve_with(closed),
            Err(RoutingError::PrivateOnCloud {
                task: Purpose::Chat,
                ..
            })
        ));
        // The exception is for chat only.
        for task in [Purpose::Post, Purpose::Learn, Purpose::Other] {
            let other = routing(&[(task, &["relay:claude:sonnet"])]);
            assert!(
                other.resolve_with(PrivacyConfig::default()).is_err(),
                "{task:?}"
            );
        }
        let parsed: PrivacyConfig = serde_json::from_value(json!({})).unwrap();
        assert!(parsed.chat_to_cloud);
        let off: PrivacyConfig = serde_json::from_value(json!({ "chat_to_cloud": false })).unwrap();
        assert!(!off.chat_to_cloud);
    }

    #[test]
    fn the_file_is_held_to_the_checker_rule() {
        let config = routing(&[(Purpose::Check, &["relay:claude:sonnet"])]);
        assert!(matches!(
            config.resolve(),
            Err(RoutingError::NoChecker {
                writer: Purpose::Reply,
                ..
            })
        ));
        let twice = routing(&[(Purpose::Reply, &["glm", "glm"])]);
        assert!(matches!(
            twice.resolve(),
            Err(RoutingError::Duplicate { .. })
        ));
    }

    #[test]
    fn an_override_replaces_the_file_route_and_only_that_job() {
        let file = routing(&[
            (Purpose::Reply, &["relay:claude:sonnet", "glm"]),
            (Purpose::Quote, &["relay:claude:sonnet", "glm"]),
        ]);
        let overrides =
            HashMap::from([(Purpose::Reply, vec!["gemini:gemini-3.5-flash".to_owned()])]);
        let laid = file.overlaid(&overrides);
        assert_eq!(laid.route(Purpose::Reply), ["gemini:gemini-3.5-flash"]);
        assert_eq!(laid.route(Purpose::Quote), ["relay:claude:sonnet", "glm"]);
        assert_eq!(laid.route(Purpose::Check), CHECK_ROUTE);
        assert_eq!(file.route(Purpose::Reply), ["relay:claude:sonnet", "glm"]);
    }

    #[test]
    fn pictures_need_a_model_that_has_them() {
        assert!(
            routing(&[(
                Purpose::Vision,
                &["openrouter:nvidia/nemotron-3.5-super-vl:free"]
            )])
            .resolve()
            .is_ok()
        );
        assert!(matches!(
            routing(&[(Purpose::Vision, &["groq:openai/gpt-oss-120b"])]).resolve(),
            Err(RoutingError::NoVision { .. })
        ));
        assert!(matches!(
            routing(&[(Purpose::Reply, &[])]).resolve(),
            Err(RoutingError::Empty(Purpose::Reply))
        ));
    }

    #[test]
    fn ai_studio_picture_models_draw_on_the_image_route_alone() {
        for step in ["comma:aistudio:gemini-nano-banana-3", "comma:aistudio:gemini-3.1-flash-image"] {
            let spec: HopSpec = step.parse().unwrap();
            assert!(spec.draws() && spec.is_aistudio_picture(), "{step}");
            assert!(routing(&[(Purpose::Image, &[step])]).resolve().is_ok(), "{step}");
            let error = routing(&[(Purpose::Study, &[step])]).resolve().unwrap_err();
            assert!(matches!(&error, RoutingError::PictureOnText { task: Purpose::Study, .. }), "{error:?}");
            assert!(error.to_string().contains("image route only"), "{error}");
        }
        let error = routing(&[(Purpose::Image, &["comma:aistudio:gemini-4-neon"])]).resolve().unwrap_err();
        assert!(matches!(&error, RoutingError::TextOnImage { .. }), "{error:?}");
        assert!(error.to_string().contains("comma:aistudio:gemini-nano-banana-3"), "{error}");
        let neon: HopSpec = "comma:aistudio:gemini-4-neon".parse().unwrap();
        assert!(!neon.draws() && !neon.is_aistudio_picture());
        assert!("comma:gemini-web".parse::<HopSpec>().unwrap().draws());
        assert!(!"gemini:gemini-3.5-flash".parse::<HopSpec>().unwrap().draws());
        // The default image route is still Gemini web; AI Studio is set by hand.
        assert_eq!(RoutingConfig::default().route(Purpose::Image), ["comma:gemini-web"]);
    }
}
