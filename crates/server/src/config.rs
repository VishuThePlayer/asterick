//! `asterick.toml`. Secrets never live in the file: it names the environment variable instead.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, bail};
use asterick_core::engine::authors::Schedule;
use asterick_core::engine::news::{Source, SourceKind};
use chrono::{FixedOffset, NaiveTime, TimeDelta};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub bind: SocketAddr,
    pub database: PathBuf,
    pub web_dir: PathBuf,
    pub system_prompt: String,
    pub model: ModelConfig,
    pub comma: CommaConfig,
    pub engine: EngineConfig,
    pub x: XConfig,
    pub jobs: JobsConfig,
    #[serde(default)]
    pub reply_first: ReplyFirstConfig,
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
