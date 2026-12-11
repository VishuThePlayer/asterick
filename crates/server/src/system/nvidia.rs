//! GPU totals from one long-lived `nvidia-smi -l`: a single idle process, with nothing spawned
//! per sample. The temperature also feeds the model gate's pause.

use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;
use tokio::time::Instant;

const INTERVAL_SECONDS: &str = "5";
const FIRST_RETRY: Duration = Duration::from_secs(5);
const LONGEST_RETRY: Duration = Duration::from_mins(5);

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GpuTotals {
    pub name: String,
    pub percent: u32,
    pub vram_used_mb: u64,
    pub vram_total_mb: u64,
    pub temp_c: u32,
    pub power_w: Option<f64>,
}

/// Publishes the latest reading until the process ends; both channels read `None` while
/// `nvidia-smi` is missing or stopped.
pub async fn watch_gpu(
    totals: watch::Sender<Option<GpuTotals>>,
    temperature: watch::Sender<Option<u32>>,
) {
    let mut retry = FIRST_RETRY;
    loop {
        let started = Instant::now();
        if let Err(error) = read_lines(&totals, &temperature, &mut retry).await {
            tracing::warn!(%error, "nvidia-smi is not answering");
        }
        totals.send_replace(None);
        temperature.send_replace(None);
        // A child that ran for a while was healthy; only quick failures back off further.
        if started.elapsed() > LONGEST_RETRY {
            retry = FIRST_RETRY;
        }
        tokio::time::sleep(retry).await;
        retry = (retry * 2).min(LONGEST_RETRY);
    }
}

async fn read_lines(
    totals: &watch::Sender<Option<GpuTotals>>,
    temperature: &watch::Sender<Option<u32>>,
    retry: &mut Duration,
) -> std::io::Result<()> {
    let mut command = Command::new("nvidia-smi");
    command
        .args([
            "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw",
            "--format=csv,noheader,nounits",
            "-l",
            INTERVAL_SECONDS,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let mut child = command.spawn()?;
    let Some(stdout) = child.stdout.take() else {
        return Err(std::io::Error::other("no stdout"));
    };
    let mut lines = BufReader::new(stdout).lines();
    while let Some(line) = lines.next_line().await? {
        if let Some(reading) = parse(&line) {
            *retry = FIRST_RETRY;
            temperature.send_replace(Some(reading.temp_c));
            totals.send_replace(Some(reading));
        }
    }
    Ok(())
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Newer drivers report the temperature with decimals; the gate and the screen use whole degrees.
fn whole_degrees(degrees: f64) -> u32 {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let whole = degrees.round().max(0.0) as u32;
    whole
}

/// `NVIDIA GeForce RTX 5070 Ti Laptop GPU, 96, 10850, 12227, 81, 92.40`
fn parse(line: &str) -> Option<GpuTotals> {
    let mut fields = line.split(',').map(str::trim);
    Some(GpuTotals {
        name: fields.next()?.to_owned(),
        percent: fields.next()?.parse().ok()?,
        vram_used_mb: fields.next()?.parse().ok()?,
        vram_total_mb: fields.next()?.parse().ok()?,
        temp_c: whole_degrees(fields.next()?.parse().ok()?),
        power_w: fields.next().and_then(|power| power.parse().ok()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_csv_line_and_tolerates_missing_power() {
        let line = "NVIDIA GeForce RTX 5070 Ti Laptop GPU, 96, 10850, 12227, 81, 92.40";
        let reading = parse(line).unwrap();
        assert_eq!((reading.percent, reading.temp_c), (96, 81));
        assert_eq!(parse("GPU, 0, 1, 2, 86.06, 50").unwrap().temp_c, 86);
        assert_eq!(reading.power_w, Some(92.4));

        let reading = parse("GPU, 0, 1, 2, 40, [N/A]").unwrap();
        assert_eq!(reading.power_w, None);
        assert!(parse("Failed to initialize NVML").is_none());
    }
}
