//! Running programs grouped by name, with the pinned ones Asterick cares about first.

use std::collections::HashMap;
use std::time::Duration;

use serde::Serialize;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tokio::time::Instant;

use super::counters::GpuUsage;

/// Others are ranked again this often, so rows do not jump between samples.
const RERANK_EVERY: Duration = Duration::from_secs(10);
const OTHERS_SHOWN: usize = 5;
const BYTES_PER_MB: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pinned {
    Model,
    Browser,
    Asterick,
    JobEngine,
}

impl Pinned {
    const ALL: [Self; 4] = [Self::Model, Self::Browser, Self::Asterick, Self::JobEngine];

    fn key(self) -> &'static str {
        match self {
            Self::Model => "model",
            Self::Browser => "browser",
            Self::Asterick => "asterick",
            Self::JobEngine => "jobs",
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Model => "Model (llama-server)",
            Self::Browser => "Browser (Comma runs here)",
            Self::Asterick => "Asterick",
            Self::JobEngine => "Job engine (node)",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AppRow {
    pub key: String,
    pub name: String,
    pub pinned: bool,
    pub processes: usize,
    /// Share of the whole CPU, as Task Manager shows it; `None` until a second sample exists.
    pub cpu_percent: Option<f64>,
    pub ram_mb: u64,
    pub gpu_percent: Option<f64>,
    pub vram_mb: Option<u64>,
}

#[derive(Debug, Clone, Default)]
struct Totals {
    processes: usize,
    cpu: f64,
    ram: u64,
    gpu: f64,
    vram: u64,
}

impl Totals {
    fn add(&mut self, cpu: f64, ram: u64, gpu: Option<(f64, u64)>) {
        self.processes += 1;
        self.cpu += cpu;
        self.ram += ram;
        if let Some((percent, vram)) = gpu {
            self.gpu += percent;
            self.vram += vram;
        }
    }

    fn row(&self, key: &str, name: &str, pinned: bool, measured: Measured) -> AppRow {
        AppRow {
            key: key.to_owned(),
            name: name.to_owned(),
            pinned,
            processes: self.processes,
            cpu_percent: measured.cpu.then_some(self.cpu),
            ram_mb: self.ram / BYTES_PER_MB,
            gpu_percent: measured.gpu.then_some(self.gpu.min(100.0)),
            vram_mb: measured.gpu.then_some(self.vram),
        }
    }
}

/// Which numbers exist: CPU needs two samples, GPU needs the counters.
#[derive(Clone, Copy)]
struct Measured {
    cpu: bool,
    gpu: bool,
}

pub struct Sample {
    pub cpu_percent: Option<f64>,
    pub cores: u32,
    pub ram_used_mb: u64,
    pub ram_total_mb: u64,
    pub apps: Vec<AppRow>,
    pub rest: AppRow,
}

pub struct Processes {
    system: System,
    cores: u32,
    own_pid: u32,
    warm: bool,
    shown: Vec<String>,
    ranked_at: Option<Instant>,
}

impl Processes {
    pub fn new() -> Result<Self, sysinfo::Error> {
        Ok(Self {
            system: System::new()?,
            cores: 1,
            own_pid: std::process::id(),
            warm: false,
            shown: Vec::new(),
            ranked_at: None,
        })
    }

    pub fn sample(&mut self, gpu: Option<&GpuUsage>) -> Sample {
        self.system.refresh_cpu_usage();
        self.system.refresh_memory();
        self.system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_cpu()
                .with_memory()
                .with_cmd(UpdateKind::OnlyIfNotSet),
        );
        self.cores = u32::try_from(self.system.cpus().len()).unwrap_or(1).max(1);
        let measured = Measured {
            cpu: self.warm,
            gpu: gpu.is_some(),
        };
        self.warm = true;

        let mut pinned: HashMap<&'static str, Totals> = HashMap::new();
        let mut others: HashMap<String, Totals> = HashMap::new();
        for (pid, process) in self.system.processes() {
            let id = pid.as_u32();
            let name = process.name().to_string_lossy().to_lowercase();
            let cmd = process
                .cmd()
                .iter()
                .map(|part| part.to_string_lossy().to_lowercase())
                .collect::<Vec<_>>()
                .join(" ");
            let cpu = f64::from(process.cpu_usage()) / f64::from(self.cores);
            let own_gpu = gpu
                .and_then(|usage| usage.processes.get(&id))
                .map(|used| (used.percent, used.vram_mb));
            let totals = match self.pinned(id, &name, &cmd) {
                Some(pin) => pinned.entry(pin.key()).or_default(),
                None => others.entry(name).or_default(),
            };
            totals.add(cpu, process.memory(), own_gpu);
        }

        let ram_total = self.system.total_memory();
        self.rerank(&others, ram_total);
        let mut apps: Vec<AppRow> = Pinned::ALL
            .iter()
            .map(|pin| {
                let totals = pinned.get(pin.key()).cloned().unwrap_or_default();
                totals.row(pin.key(), pin.name(), true, measured)
            })
            .collect();
        for key in &self.shown {
            if let Some(totals) = others.remove(key) {
                apps.push(totals.row(key, key, false, measured));
            }
        }
        let mut rest = Totals::default();
        for totals in others.values() {
            rest.processes += totals.processes;
            rest.cpu += totals.cpu;
            rest.ram += totals.ram;
            rest.gpu += totals.gpu;
            rest.vram += totals.vram;
        }
        Sample {
            cpu_percent: measured
                .cpu
                .then(|| f64::from(self.system.global_cpu_usage())),
            cores: self.cores,
            ram_used_mb: self.system.used_memory() / BYTES_PER_MB,
            ram_total_mb: ram_total / BYTES_PER_MB,
            apps,
            rest: rest.row("rest", "Everything else", false, measured),
        }
    }

    fn pinned(&self, pid: u32, name: &str, cmd: &str) -> Option<Pinned> {
        if pid == self.own_pid {
            return Some(Pinned::Asterick);
        }
        match name {
            "llama-server.exe" => Some(Pinned::Model),
            "chrome.exe" | "msedge.exe" => Some(Pinned::Browser),
            "node.exe" if cmd.contains("\\jobs\\") || cmd.contains("/jobs/") => {
                Some(Pinned::JobEngine)
            }
            _ => None,
        }
    }

    /// Picks the busiest of the others by CPU, GPU or memory share, whichever is highest.
    fn rerank(&mut self, others: &HashMap<String, Totals>, ram_total: u64) {
        if self.ranked_at.is_some_and(|at| at.elapsed() < RERANK_EVERY) {
            return;
        }
        self.ranked_at = Some(Instant::now());
        #[allow(clippy::cast_precision_loss)]
        let share = |totals: &Totals| {
            let memory = totals.ram as f64 / ram_total.max(1) as f64 * 100.0;
            totals.cpu.max(totals.gpu).max(memory)
        };
        let mut ranked: Vec<(&String, f64)> = others
            .iter()
            .map(|(key, totals)| (key, share(totals)))
            .collect();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(b.0)));
        self.shown = ranked
            .into_iter()
            .take(OTHERS_SHOWN)
            .map(|(key, _)| key.clone())
            .collect();
    }
}
