//! Per-process GPU use from the Windows GPU performance counters, read through WMI on one
//! dedicated thread: no process is spawned per sample, and the counters list new processes
//! as they appear.

use std::collections::HashMap;

const BYTES_PER_MB: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ProcessGpu {
    pub percent: f64,
    pub vram_mb: u64,
}

/// What each process uses on the discrete GPU.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct GpuUsage {
    pub processes: HashMap<u32, ProcessGpu>,
    pub vram_used_mb: u64,
}

/// `pid_29372_luid_0x00000000_0x00013149_phys_0_eng_3_engtype_Copy`: the pid, the adapter and,
/// for engine instances, the engine type.
fn parse_instance(name: &str) -> Option<(u32, &str, Option<&str>)> {
    let (pid, rest) = name.strip_prefix("pid_")?.split_once("_luid_")?;
    let (luid, rest) = rest.split_once("_phys_")?;
    let engine = rest.split_once("_engtype_").map(|(_, engine)| engine);
    Some((pid.parse().ok()?, luid, engine))
}

/// Combines the two counter sets. A laptop has two adapters; the discrete one is the one
/// holding the most dedicated memory. A process's GPU share is its busiest engine type, which is
/// how Task Manager reads it.
fn summarise(engines: &[(String, u64)], memory: &[(String, u64)]) -> GpuUsage {
    let mut per_adapter: HashMap<&str, u64> = HashMap::new();
    for (name, bytes) in memory {
        if let Some((_, luid, _)) = parse_instance(name) {
            *per_adapter.entry(luid).or_default() += bytes;
        }
    }
    let Some((&adapter, _)) = per_adapter.iter().max_by_key(|(_, bytes)| **bytes) else {
        return GpuUsage::default();
    };

    let mut usage = GpuUsage::default();
    for (name, bytes) in memory {
        if let Some((pid, _, _)) = parse_instance(name).filter(|(_, luid, _)| *luid == adapter) {
            let vram_mb = bytes / BYTES_PER_MB;
            usage.vram_used_mb += vram_mb;
            usage.processes.entry(pid).or_default().vram_mb += vram_mb;
        }
    }
    let mut by_engine: HashMap<(u32, &str), u64> = HashMap::new();
    for (name, percent) in engines {
        if let Some((pid, luid, Some(engine))) = parse_instance(name)
            && luid == adapter
        {
            *by_engine.entry((pid, engine)).or_default() += percent;
        }
    }
    for ((pid, _), percent) in by_engine {
        #[allow(clippy::cast_precision_loss)]
        let percent = percent as f64;
        let process = usage.processes.entry(pid).or_default();
        process.percent = process.percent.max(percent);
    }
    usage
}

#[cfg(windows)]
pub use windows::Counters;

#[cfg(not(windows))]
pub use other::Counters;

#[cfg(windows)]
mod windows {
    use serde::Deserialize;
    use tokio::sync::oneshot;
    use wmi::WMIConnection;

    use super::{GpuUsage, summarise};

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct Engine {
        name: String,
        utilization_percentage: u64,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct Memory {
        name: String,
        dedicated_usage: u64,
    }

    type Reply = oneshot::Sender<Result<GpuUsage, String>>;

    pub struct Counters {
        requests: std::sync::mpsc::Sender<Reply>,
    }

    impl Counters {
        /// Starts the thread that owns the WMI connection; COM objects cannot change threads.
        #[must_use]
        pub fn start() -> Self {
            let (requests, queue) = std::sync::mpsc::channel::<Reply>();
            std::thread::spawn(move || {
                let connection = WMIConnection::new().map_err(|error| error.to_string());
                for reply in queue {
                    let usage = connection
                        .as_ref()
                        .map_err(Clone::clone)
                        .and_then(|connection| read(connection).map_err(|error| error.to_string()));
                    // The caller gave up waiting; nothing to tell it.
                    let _ = reply.send(usage);
                }
            });
            Self { requests }
        }

        pub async fn sample(&self) -> Result<GpuUsage, String> {
            let (reply, answer) = oneshot::channel();
            self.requests
                .send(reply)
                .map_err(|_| "the GPU counter thread stopped".to_owned())?;
            answer
                .await
                .map_err(|_| "the GPU counter thread stopped".to_owned())?
        }
    }

    fn read(connection: &WMIConnection) -> wmi::WMIResult<GpuUsage> {
        let engines: Vec<Engine> = connection.raw_query(
            "SELECT Name, UtilizationPercentage \
             FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine \
             WHERE UtilizationPercentage > 0",
        )?;
        let memory: Vec<Memory> = connection.raw_query(
            "SELECT Name, DedicatedUsage \
             FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory",
        )?;
        let engines: Vec<_> = engines
            .into_iter()
            .map(|row| (row.name, row.utilization_percentage))
            .collect();
        let memory: Vec<_> = memory
            .into_iter()
            .map(|row| (row.name, row.dedicated_usage))
            .collect();
        Ok(summarise(&engines, &memory))
    }
}

#[cfg(not(windows))]
mod other {
    use super::GpuUsage;

    pub struct Counters;

    impl Counters {
        #[must_use]
        pub fn start() -> Self {
            Self
        }

        #[allow(clippy::unused_async)]
        pub async fn sample(&self) -> Result<GpuUsage, String> {
            Err("GPU counters exist only on Windows".to_owned())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(items: &[(&str, u64)]) -> Vec<(String, u64)> {
        items
            .iter()
            .map(|(name, value)| ((*name).to_owned(), *value))
            .collect()
    }

    #[test]
    fn the_discrete_adapter_and_each_process_busiest_engine_are_used() {
        let discrete = "luid_0x00000000_0x00013149_phys_0";
        let integrated = "luid_0x00000000_0x0000a000_phys_0";
        let memory = rows(&[
            (&format!("pid_10_{discrete}"), 3 * 1024 * 1024 * 1024),
            (&format!("pid_11_{discrete}"), 1024 * 1024 * 1024),
            (&format!("pid_10_{integrated}"), 100 * 1024 * 1024),
        ]);
        let engines = rows(&[
            (&format!("pid_10_{discrete}_eng_0_engtype_3D"), 40),
            (&format!("pid_10_{discrete}_eng_1_engtype_3D"), 30),
            (&format!("pid_10_{discrete}_eng_2_engtype_Copy"), 10),
            (&format!("pid_11_{discrete}_eng_0_engtype_Compute"), 5),
            (&format!("pid_10_{integrated}_eng_0_engtype_3D"), 99),
        ]);

        let usage = summarise(&engines, &memory);
        assert_eq!(usage.vram_used_mb, 4096);
        assert_eq!(
            usage.processes[&10],
            ProcessGpu {
                percent: 70.0,
                vram_mb: 3072
            }
        );
        assert_eq!(usage.processes[&11].percent, 5.0);
    }

    #[test]
    fn no_memory_rows_mean_no_usage() {
        assert_eq!(summarise(&[], &[]), GpuUsage::default());
    }
}
