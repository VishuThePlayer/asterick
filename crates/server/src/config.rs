//! `asterick.toml`. Secrets never live in the file: it names the environment variable instead.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, bail};
use asterick_core::engine::authors::Schedule;
use asterick_core::engine::backlog::Plan;
use asterick_core::engine::news::{Source, SourceKind};
use asterick_core::providers::{Keys, ProvidersConfig, RoutingConfig};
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
    pub engine: EngineConfig,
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
    #[serde(default)]
    pub build_in_public: BuildInPublicConfig,
    /// Posts from his own work, the playbook and the remix beta.
    #[serde(default)]
    pub ship_log: ShipLogConfig,
    /// Scheduling posts and replying on its own; both channels are on unless switched off.
    #[serde(default)]
    pub autopilot: asterick_core::autopilot::Settings,
    /// Saved searches run on a schedule, their fresh posts fed to the reply loop.
    #[serde(default)]
    pub x_search: asterick_core::engine::search::Settings,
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
    /// Repos added as projects at start-up when they are not one yet, readable and postable.
    pub repos: Vec<RepoConfig>,
}

impl Default for ProjectsConfig {
    fn default() -> Self {
        Self {
            read_every_minutes: 30,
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
    /// The viral remix beta: outliers broken down and rebuilt for Suggestions.
    pub remix: bool,
    pub remix_every_hours: i64,
    /// Read his home timeline for the format library.
    pub home_feed: bool,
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
            remix: true,
            remix_every_hours: 6,
            home_feed: true,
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
}

/// The build-in-public series: episodes drafted a few a day, in order, into the Queue.
#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct BuildInPublicConfig {
    /// The episodes file.
    pub backlog: PathBuf,
    /// Drafts started a day; 0 switches the series off.
    pub per_day: usize,
    /// The least time between two drafts. The gap is stretched to spread the day's drafts over
    /// the window.
    pub min_gap_hours: i64,
    /// The hours drafts may start, `HH:MM` in the zone below.
    pub window_start: String,
    pub window_end: String,
    /// The window's zone as minutes east of UTC; 330 is IST.
    pub utc_offset_minutes: i32,
}

impl Default for BuildInPublicConfig {
    fn default() -> Self {
        Self {
            backlog: "content/build-in-public/backlog.json".into(),
            per_day: 3,
            min_gap_hours: 3,
            window_start: "10:00".into(),
            window_end: "22:00".into(),
            utc_offset_minutes: 330,
        }
    }
}

/// The series as the server runs it: when to draft and where the episodes are.
#[derive(Debug, Clone)]
pub struct Series {
    pub plan: Plan,
    pub file: PathBuf,
}

impl BuildInPublicConfig {
    /// `None` when `per_day` is 0.
    pub fn series(&self) -> anyhow::Result<Option<Series>> {
        if self.per_day == 0 {
            return Ok(None);
        }
        let time = |text: &str| {
            NaiveTime::parse_from_str(text, "%H:%M")
                .with_context(|| format!("[build_in_public] {text:?} is not an HH:MM time"))
        };
        let (opens, closes) = (time(&self.window_start)?, time(&self.window_end)?);
        if opens >= closes {
            bail!("[build_in_public] the window must open before it closes");
        }
        if self.min_gap_hours <= 0 {
            bail!(
                "[build_in_public] min_gap_hours must be above 0; set per_day to 0 to switch it off"
            );
        }
        let zone = FixedOffset::east_opt(self.utc_offset_minutes.saturating_mul(60))
            .context("[build_in_public] utc_offset_minutes is out of range")?;
        let plan = Plan::new(
            self.per_day,
            TimeDelta::hours(self.min_gap_hours),
            opens,
            closes,
            zone,
        );
        let last_start = plan.gap() * i32::try_from(self.per_day - 1).unwrap_or(i32::MAX);
        if last_start >= closes - opens {
            bail!(
                "[build_in_public] {} drafts a day do not fit the window",
                self.per_day
            );
        }
        Ok(Some(Series {
            plan,
            file: self.backlog.clone(),
        }))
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

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EngineConfig {
    /// Minutes between automatic drafting runs; 0 drafts only on request.
    pub draft_every_minutes: u64,
    sources: Vec<SourceConfig>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum SourceConfig {
    Feed {
        url: String,
        every_minutes: u64,
    },
    HackerNews {
        every_minutes: u64,
    },
    /// An X profile or list URL, read through the browser extension.
    X {
        url: String,
        every_minutes: u64,
    },
}

impl EngineConfig {
    pub fn draft_every(&self) -> Option<Duration> {
        (self.draft_every_minutes > 0).then(|| minutes(self.draft_every_minutes))
    }

    pub fn sources(&self) -> Vec<Source> {
        self.sources
            .iter()
            .map(|source| match source {
                SourceConfig::Feed { url, every_minutes } => Source {
                    kind: SourceKind::Feed,
                    url: url.clone(),
                    every: minutes(*every_minutes),
                },
                SourceConfig::X { url, every_minutes } => Source {
                    kind: SourceKind::X,
                    url: url.clone(),
                    every: minutes(*every_minutes),
                },
                SourceConfig::HackerNews { every_minutes } => Source {
                    kind: SourceKind::HackerNews,
                    url: String::new(),
                    every: minutes(*every_minutes),
                },
            })
            .collect()
    }
}

fn minutes(count: u64) -> Duration {
    Duration::from_secs(count.saturating_mul(60))
}

impl Config {
    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("reading config {}", path.display()))?;
        toml::from_str(&text).with_context(|| format!("parsing config {}", path.display()))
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
