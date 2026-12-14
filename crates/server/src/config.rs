//! `asterick.toml`. Secrets never live in the file: it names the environment variable instead.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, bail};
use asterick_core::engine::authors::Schedule;
use asterick_core::providers::{
    AiStudioConfig, Keys, NeonConfig, ProvidersConfig, RoutingConfig,
};
use chrono::{FixedOffset, NaiveTime, TimeDelta};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub bind: SocketAddr,
    pub database: PathBuf,
    /// Where exports are dropped for the voice corpus: `WhatsApp` chats, the X archive and
    /// `LinkedIn`'s data copy. Defaults to `voice-imports` beside the database.
    #[serde(default)]
    pub voice_imports: Option<PathBuf>,
    pub web_dir: PathBuf,
    pub system_prompt: String,
    pub model: ModelConfig,
    /// Gemini and Groq, which take over from the local model; see `[routing]`.
    #[serde(default)]
    pub providers: ProvidersConfig,
    /// For each kind of work, the providers to try in order.
    #[serde(default)]
    pub routing: RoutingConfig,
    pub comma: CommaConfig,
    /// Gemini web for Asterick's own work: straight to Comma through the bridge (`via =
    /// "comma"`, the default) or through Relay (`via = "relay"`, the fallback).
    #[serde(default)]
    pub neon: NeonConfig,
    /// Google AI Studio through the same bridge (`comma:aistudio:<id>`): its kill switch, Build
    /// folder, Google account, tool channel and wait.
    #[serde(default)]
    pub aistudio: AiStudioConfig,
    pub x: XConfig,
    pub jobs: JobsConfig,
    #[serde(default)]
    pub reply_first: ReplyFirstConfig,
    #[serde(default)]
    pub abilities: AbilitiesConfig,
    #[serde(default)]
    pub skills: SkillsConfig,
    #[serde(default)]
    pub projects: ProjectsConfig,
    /// Posts from his own work, and the playbook.
    #[serde(default)]
    pub ship_log: ShipLogConfig,
    /// Scheduling posts and replying on its own; both channels are on unless switched off.
    #[serde(default)]
    pub autopilot: asterick_core::autopilot::Settings,
    /// Saved searches run on a schedule, their fresh posts fed to the reply loop.
    #[serde(default)]
    pub x_search: asterick_core::engine::search::Settings,
    /// The chat page's model picker.
    #[serde(default)]
    pub chat: ChatConfig,
}

/// `[chat]`: the models he may pick for a chat. Every other model on a route is offered too.
#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ChatConfig {
    /// Route steps, such as `relay:claude:sonnet` or `comma:gemini-web:Neon` (any name in
    /// Gemini's picker), in the picker's order.
    pub models: Vec<String>,
    /// The bash `run_command` runs each command line with: Git for Windows' by default.
    pub shell: PathBuf,
    /// How many days a deleted chat stays in the trash before it is purged.
    pub trash_days: u32,
}

impl Default for ChatConfig {
    fn default() -> Self {
        Self {
            models: [
                "relay:claude:sonnet",
                "relay:claude:opus",
                "comma:gemini-web:Neon",
                "comma:gemini-web:Hydrogen",
                "gemini:gemini-3.5-flash",
                "gemini:gemini-3.1-flash-lite",
                "groq:openai/gpt-oss-120b",
                "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
                "glm",
            ]
            .map(str::to_owned)
            .to_vec(),
            shell: asterick_core::tools::GIT_BASH.into(),
            trash_days: 30,
        }
    }
}

impl ChatConfig {
    /// Each model must be a route step.
    pub fn check(&self) -> anyhow::Result<()> {
        for step in &self.models {
            step.parse::<asterick_core::providers::HopSpec>()
                .with_context(|| format!("[chat] models: {step:?}"))?;
        }
        Ok(())
    }
}

impl Config {
    /// The folder the voice corpus imports from.
    #[must_use]
    pub fn voice_imports_dir(&self) -> PathBuf {
        self.voice_imports.clone().unwrap_or_else(|| {
            self.database
                .parent()
                .unwrap_or_else(|| Path::new("."))
                .join("voice-imports")
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct AbilitiesConfig {
    /// The abilities to mount: `x` and `jobs`.
    pub enabled: Vec<String>,
}

impl Default for AbilitiesConfig {
    fn default() -> Self {
        Self {
            enabled: vec!["x".into(), "jobs".into()],
        }
    }
}

impl AbilitiesConfig {
    pub fn includes(&self, id: &str) -> bool {
        self.enabled.iter().any(|enabled| enabled == id)
    }
}

#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SkillsConfig {
    /// Where the repository's own skills live.
    pub dir: PathBuf,
}

impl Default for SkillsConfig {
    fn default() -> Self {
        Self {
            dir: "skills".into(),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ProjectsConfig {
    /// Minutes between reads of each project's git log; 0 reads only on Refresh.
    pub read_every_minutes: u64,
    /// Hours between syncs with GitHub (`gh repo list`, then the commits of active repos that
    /// have no local clone); 0 switches the sync off.
    pub github_every_hours: u64,
    /// Where local clones live: a repo found here as `<folder>/<name>` is read with git instead of
    /// through GitHub.
    pub clone_root: PathBuf,
    /// Repos added as projects at start-up when they are not one yet, readable and postable.
    pub repos: Vec<RepoConfig>,
}

impl Default for ProjectsConfig {
    fn default() -> Self {
        Self {
            read_every_minutes: 30,
            github_every_hours: 3,
            clone_root: PathBuf::from("C:\\coding"),
            repos: Vec::new(),
        }
    }
}

/// One `[[projects.repos]]`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RepoConfig {
    pub name: String,
    pub path: String,
    /// One line, his words: what the project is, for strangers.
    #[serde(default)]
    pub summary: String,
}

/// `[ship_log]`: posts from his own work (`docs/design/todo-x-growth-voice.md`).
#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
#[allow(
    clippy::struct_excessive_bools,
    reason = "a flat file section of on/off switches"
)]
pub struct ShipLogConfig {
    pub enabled: bool,
    /// From this local time the day's own ship log is made; before it, yesterday's.
    pub evening: String,
    pub utc_offset_minutes: i32,
    /// Chrome, for screenshots of the app; empty takes none.
    pub chrome: String,
    /// The app the screenshots are taken of.
    pub app_url: String,
    pub shots_dir: PathBuf,
    /// The Monday post about last week. Off while the safety layer settles.
    pub weekly_post: bool,
    /// The Sunday week plan of up to seven angles. Off, as above.
    pub week_plan: bool,
    /// The monthly encore of his best posts of 30 to 90 days ago. Off, as above.
    pub encore: bool,
}

impl Default for ShipLogConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            evening: "18:00".into(),
            utc_offset_minutes: 330,
            chrome: String::new(),
            app_url: "http://127.0.0.1:8790".into(),
            shots_dir: "data/shots".into(),
            weekly_post: false,
            week_plan: false,
            encore: false,
        }
    }
}

impl ShipLogConfig {
    /// The hour of `evening`.
    pub fn evening_hour(&self) -> anyhow::Result<u32> {
        let time = NaiveTime::parse_from_str(&self.evening, "%H:%M").with_context(|| {
            format!("[ship_log] evening {:?} is not an HH:MM time", self.evening)
        })?;
        Ok(chrono::Timelike::hour(&time))
    }
}

impl ProjectsConfig {
    pub fn read_every(&self) -> Option<Duration> {
        (self.read_every_minutes > 0).then(|| minutes(self.read_every_minutes))
    }

    pub fn github_every(&self) -> Option<Duration> {
        (self.github_every_hours > 0).then(|| minutes(self.github_every_hours.saturating_mul(60)))
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct XConfig {
    /// The user's own handle, without `@`.
    pub handle: String,
    /// Minutes between reads of the user's own profile; 0 reads only on request.
    pub refresh_every_minutes: u64,
}

impl XConfig {
    pub fn refresh_every(&self) -> Option<Duration> {
        (self.refresh_every_minutes > 0).then(|| minutes(self.refresh_every_minutes))
    }
}

/// The reply loop: pinned accounts read for fresh posts to reply to.
#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ReplyFirstConfig {
    /// Minutes between reads of one account.
    pub cadence_minutes: i64,
    /// The hours the user is around to reply, `HH:MM` in the zone below.
    pub window_start: String,
    pub window_end: String,
    /// The window's zone as minutes east of UTC; 330 is IST.
    pub utc_offset_minutes: i32,
}

impl Default for ReplyFirstConfig {
    fn default() -> Self {
        Self {
            cadence_minutes: 90,
            window_start: "11:00".into(),
            window_end: "21:00".into(),
            utc_offset_minutes: 330,
        }
    }
}

impl ReplyFirstConfig {
    pub fn schedule(&self) -> anyhow::Result<Schedule> {
        let time = |text: &str| {
            NaiveTime::parse_from_str(text, "%H:%M")
                .with_context(|| format!("[reply_first] {text:?} is not an HH:MM time"))
        };
        let (opens, closes) = (time(&self.window_start)?, time(&self.window_end)?);
        if opens >= closes {
            bail!("[reply_first] the window must open before it closes");
        }
        if self.cadence_minutes <= 0 {
            bail!("[reply_first] cadence_minutes must be above 0; switch the loop off in the app");
        }
        Ok(Schedule {
            cadence: TimeDelta::minutes(self.cadence_minutes),
            opens,
            closes,
            zone: FixedOffset::east_opt(self.utc_offset_minutes.saturating_mul(60))
                .context("[reply_first] utc_offset_minutes is out of range")?,
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelConfig {
    pub base_url: String,
    pub name: String,
    /// Name of the environment variable holding the API key; omit for local servers.
    pub api_key_env: Option<String>,
    pub window: u32,
    pub output: u32,
    pub max_steps: u32,
    /// Set to false for local reasoning models (GLM, Qwen) to skip their hidden reasoning.
    pub thinking: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CommaConfig {
    /// Where the job engine relays calls to Comma, the browser extension.
    pub endpoint: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JobsConfig {
    /// API root of the job engine sidecar, e.g. `http://127.0.0.1:8787/v1`.
    pub endpoint: String,
    /// The job engine's skills folder, which it reads too.
    #[serde(default = "default_job_skills")]
    pub skills_dir: PathBuf,
}

fn default_job_skills() -> PathBuf {
    "jobs/skills".into()
}

fn minutes(count: u64) -> Duration {
    Duration::from_secs(count.saturating_mul(60))
}

impl Config {
    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("reading config {}", path.display()))?;
        let mut config: Self =
            toml::from_str(&text).with_context(|| format!("parsing config {}", path.display()))?;
        config.settle_neon();
        Ok(config)
    }

    /// `[neon]` and `[aistudio]` as the router reads them: the bridge from `[comma] endpoint`
    /// when not named.
    pub fn settle_neon(&mut self) {
        if self.neon.bridge.trim().is_empty() || self.neon.bridge == NeonConfig::default().bridge {
            self.neon.bridge = NeonConfig::bridge_of(&self.comma.endpoint);
        }
        self.providers.neon = self.neon.clone();
        self.providers.aistudio = self.aistudio.clone();
    }
}

impl Config {
    /// The keys for the cloud providers, from the environment variables `[providers]` names (or
    /// the saved user environment). A provider with none set is left out of every route.
    pub fn provider_keys(&self) -> Keys {
        Keys::read(&self.providers)
    }
}

impl ModelConfig {
    pub fn api_key(&self) -> anyhow::Result<Option<String>> {
        self.api_key_env
            .as_deref()
            .map(|name| {
                std::env::var(name)
                    .with_context(|| format!("environment variable {name} is not set"))
            })
            .transpose()
    }
}
