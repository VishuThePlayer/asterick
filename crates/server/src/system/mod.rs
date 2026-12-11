//! What the machine is doing: GPU, memory, programs and the model. Two tiers keep the cost low.
//! The GPU totals come from one long-lived `nvidia-smi` that always runs, because the model gate
//! needs the temperature. Everything else is sampled every two seconds, and only while a screen
//! is watching.

mod apps;
mod counters;
mod llama;
mod nvidia;

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use asterick_core::model::{GateSnapshot, GatedModel, Speed, SpeedState};
use chrono::{DateTime, Utc};
use serde::Serialize;
use tokio::sync::watch;
use tokio::time::Instant;

pub use apps::AppRow;
pub use nvidia::{GpuTotals, watch_gpu};

use apps::{Processes, Sample};
use counters::{Counters, GpuUsage};
use llama::Metrics;

const SAMPLE_EVERY: Duration = Duration::from_secs(2);
/// Sampling stops this long after the last screen leaves.
const LINGER: Duration = Duration::from_secs(10);
/// A source that failed is asked again after this, not on every sample.
const RETRY_AFTER: Duration = Duration::from_secs(60);
/// The job engine's watchdog stops the model at these temperatures; the screen marks them.
const TEMP_WARN_C: u32 = 93;
const TEMP_LIMIT_C: u32 = 98;

#[derive(Debug, Clone, Serialize)]
pub struct Source {
    pub ok: bool,
    pub reason: Option<String>,
}

impl Source {
    fn ok() -> Self {
        Self {
            ok: true,
            reason: None,
        }
    }

    fn failed(reason: impl Into<String>) -> Self {
        Self {
            ok: false,
            reason: Some(reason.into()),
        }
    }

    fn of<T>(result: &Result<T, String>) -> Self {
        result
            .as_ref()
            .map_or_else(|reason| Self::failed(reason.clone()), |_| Self::ok())
    }
}

#[derive(Debug, Serialize)]
pub struct Sources {
    processes: Source,
    gpu_per_app: Source,
    gpu_totals: Source,
    model: Source,
}

#[derive(Debug, Serialize)]
struct Cpu {
    percent: Option<f64>,
    cores: u32,
}

#[derive(Debug, Serialize)]
struct Ram {
    used_mb: u64,
    total_mb: u64,
}

#[derive(Debug, Serialize)]
struct Gpu {
    name: Option<String>,
    percent: Option<u32>,
    vram_used_mb: Option<u64>,
    vram_total_mb: Option<u64>,
    /// True when nvidia-smi is missing and the number is the sum of the per-app counters.
    vram_from_counters: bool,
    temp_c: Option<u32>,
    temp_warn_c: u32,
    temp_limit_c: u32,
    power_w: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum ModelState {
    Generating,
    /// Processing the prompt, before the first word.
    Reading,
    Idle,
    Stopped,
}

#[derive(Debug, Serialize)]
struct ModelInfo {
    state: ModelState,
    /// What Asterick asked for; absent when the work came from elsewhere.
    label: Option<String>,
    tok_s: Option<f64>,
    prompt_tok_s: Option<f64>,
    last_tok_s: Option<f64>,
    other_clients_waiting: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct SystemSnapshot {
    at: DateTime<Utc>,
    sources: Sources,
    cpu: Option<Cpu>,
    ram: Option<Ram>,
    gpu: Gpu,
    model: ModelInfo,
    gate: GateSnapshot,
    apps: Option<Vec<AppRow>>,
    rest: Option<AppRow>,
}

/// The last on-demand sample.
struct Sampled {
    processes: Sample,
    gpu_per_app: Result<GpuUsage, String>,
    metrics: Result<Metrics, String>,
    /// `None` when llama-server did not answer, so it is not running.
    slot_busy: Option<bool>,
}

struct Inner {
    gate: Arc<GatedModel>,
    changes: watch::Receiver<GateSnapshot>,
    totals: watch::Receiver<Option<GpuTotals>>,
    http: reqwest::Client,
    model_origin: String,
    watchers: watch::Sender<usize>,
    sampled: Mutex<Option<Sampled>>,
}

#[derive(Clone)]
pub struct SystemMonitor(Arc<Inner>);

/// Keeps the on-demand tier running while it is alive.
pub struct Watching(Arc<Inner>);

impl Drop for Watching {
    fn drop(&mut self) {
        self.0.watchers.send_modify(|count| *count -= 1);
    }
}

impl SystemMonitor {
    /// `model_origin` is the model server's address without a path, such as `http://127.0.0.1:8080`.
    pub fn start(
        gate: Arc<GatedModel>,
        totals: watch::Receiver<Option<GpuTotals>>,
        http: reqwest::Client,
        model_origin: String,
    ) -> Self {
        let monitor = Self(Arc::new(Inner {
            changes: gate.watch(),
            gate,
            totals,
            http,
            model_origin,
            watchers: watch::channel(0).0,
            sampled: Mutex::new(None),
        }));
        tokio::spawn(monitor.clone().sample_while_watched());
        monitor
    }

    #[must_use]
    pub fn watch(&self) -> Watching {
        self.0.watchers.send_modify(|count| *count += 1);
        Watching(Arc::clone(&self.0))
    }

    fn sampled(&self) -> std::sync::MutexGuard<'_, Option<Sampled>> {
        self.0
            .sampled
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    async fn sample_while_watched(self) {
        let mut watchers = self.0.watchers.subscribe();
        loop {
            if watchers.wait_for(|count| *count > 0).await.is_err() {
                return;
            }
            self.sample_session(&mut watchers).await;
            *self.sampled() = None;
        }
    }

    /// Samples until nobody has been watching for `LINGER`.
    async fn sample_session(&self, watchers: &mut watch::Receiver<usize>) {
        let processes = match Processes::new() {
            Ok(processes) => Arc::new(Mutex::new(processes)),
            Err(error) => {
                tracing::warn!(%error, "cannot read the process list");
                tokio::time::sleep(RETRY_AFTER).await;
                return;
            }
        };
        let counters = Counters::start();
        let mut counters_down = Down::default();
        let mut metrics_down = Down::default();
        let mut unwatched_since: Option<Instant> = None;
        loop {
            let gpu_per_app = counters_down.call(counters.sample()).await;
            let metrics = metrics_down
                .call(llama::metrics(&self.0.http, &self.0.model_origin))
                .await;
            let slot_busy = llama::slot_busy(&self.0.http, &self.0.model_origin).await;
            let sample = {
                let processes = Arc::clone(&processes);
                let usage = gpu_per_app.as_ref().ok().cloned();
                tokio::task::spawn_blocking(move || {
                    processes
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .sample(usage.as_ref())
                })
                .await
            };
            let Ok(processes_sample) = sample else {
                return;
            };
            *self.sampled() = Some(Sampled {
                processes: processes_sample,
                gpu_per_app,
                metrics,
                slot_busy,
            });

            if *watchers.borrow() == 0 {
                let since = *unwatched_since.get_or_insert_with(Instant::now);
                if since.elapsed() >= LINGER {
                    return;
                }
            } else {
                unwatched_since = None;
            }
            tokio::time::sleep(SAMPLE_EVERY).await;
        }
    }

    /// The latest numbers. Fields that need the on-demand tier are empty while no screen watches.
    #[must_use]
    pub fn snapshot(&self) -> SystemSnapshot {
        let gate = self.0.changes.borrow().clone();
        let totals = self.0.totals.borrow().clone();
        let sampled = self.sampled();
        let sampled = sampled.as_ref();
        let speed = self.0.gate.speed();

        let counters_vram = sampled
            .and_then(|sampled| sampled.gpu_per_app.as_ref().ok())
            .map(|usage| usage.vram_used_mb);
        let gpu = Gpu {
            name: totals.as_ref().map(|totals| totals.name.clone()),
            percent: totals.as_ref().map(|totals| totals.percent),
            vram_used_mb: totals
                .as_ref()
                .map(|totals| totals.vram_used_mb)
                .or(counters_vram),
            vram_total_mb: totals.as_ref().map(|totals| totals.vram_total_mb),
            vram_from_counters: totals.is_none() && counters_vram.is_some(),
            temp_c: totals.as_ref().map(|totals| totals.temp_c),
            temp_warn_c: TEMP_WARN_C,
            temp_limit_c: TEMP_LIMIT_C,
            power_w: totals.as_ref().and_then(|totals| totals.power_w),
        };
        let not_sampling = || Source::failed("Not sampling");
        let sources = Sources {
            processes: sampled.map_or_else(not_sampling, |_| Source::ok()),
            gpu_per_app: sampled
                .map_or_else(not_sampling, |sampled| Source::of(&sampled.gpu_per_app)),
            gpu_totals: if totals.is_some() {
                Source::ok()
            } else {
                Source::failed("nvidia-smi did not answer")
            },
            model: sampled.map_or_else(not_sampling, |sampled| Source::of(&sampled.metrics)),
        };
        SystemSnapshot {
            at: Utc::now(),
            sources,
            cpu: sampled.map(|sampled| Cpu {
                percent: sampled.processes.cpu_percent,
                cores: sampled.processes.cores,
            }),
            ram: sampled.map(|sampled| Ram {
                used_mb: sampled.processes.ram_used_mb,
                total_mb: sampled.processes.ram_total_mb,
            }),
            gpu,
            model: model_info(&gate, speed, sampled),
            gate,
            apps: sampled.map(|sampled| sampled.processes.apps.clone()),
            rest: sampled.map(|sampled| sampled.processes.rest.clone()),
        }
    }
}

fn model_info(gate: &GateSnapshot, speed: Speed, sampled: Option<&Sampled>) -> ModelInfo {
    let metrics = sampled.and_then(|sampled| sampled.metrics.as_ref().ok());
    let busy_elsewhere = metrics.is_some_and(|metrics| metrics.processing > 0)
        || sampled.is_some_and(|sampled| sampled.slot_busy == Some(true));
    let stopped = sampled.is_some_and(|sampled| sampled.slot_busy.is_none());
    let label = gate.running.as_ref().map(|running| running.label.clone());
    let (state, tok_s) = match speed.state {
        SpeedState::Generating => (ModelState::Generating, speed.live_tok_s),
        SpeedState::Reading => (ModelState::Reading, None),
        SpeedState::Idle if busy_elsewhere => (
            ModelState::Generating,
            metrics.and_then(|m| m.predicted_tok_s),
        ),
        SpeedState::Idle if stopped => (ModelState::Stopped, None),
        SpeedState::Idle => (ModelState::Idle, None),
    };
    ModelInfo {
        state,
        label,
        tok_s,
        prompt_tok_s: metrics.and_then(|metrics| metrics.prompt_tok_s),
        last_tok_s: speed.last_tok_s,
        other_clients_waiting: metrics.map(|metrics| metrics.deferred),
    }
}

/// Remembers that a source failed, so it is asked again after a minute, not on every sample.
#[derive(Default)]
struct Down(Option<(Instant, String)>);

impl Down {
    async fn call<T>(
        &mut self,
        attempt: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        if let Some((until, reason)) = &self.0
            && Instant::now() < *until
        {
            return Err(reason.clone());
        }
        let result = attempt.await;
        self.0 = result
            .as_ref()
            .err()
            .map(|reason| (Instant::now() + RETRY_AFTER, reason.clone()));
        result
    }
}
