import { execFile } from 'node:child_process';
import { freemem, totalmem } from 'node:os';

/**
 * Resource watchdog: keeps the PC from running out of memory.
 * Polls free RAM, Windows commit charge and GPU memory every few seconds.
 *  - WARN: pause heavy background work, refuse to start local models.
 *  - DANGER: kill the local model server (llama-server) and stop running agent runs.
 * Thresholds are conservative for a 32 GB / 12 GB-VRAM laptop and can be tuned via env.
 */
export type Pressure = 'ok' | 'warn' | 'danger';
export type ResourceSnapshot = {
  at: string;
  ramFreeGb: number; ramTotalGb: number;
  commitFreeGb: number | null;
  vramUsedMb: number | null; vramTotalMb: number | null;
  /** GPU temperature in °C and power draw in watts (null when nvidia-smi is not available). */
  gpuTempC: number | null; gpuPowerW: number | null;
  pressure: Pressure;
  reason: string;
};

const GB = 1024 ** 3;
const num = (value: string | undefined, fallback: number) => (value && Number.isFinite(Number(value)) ? Number(value) : fallback);
export const LIMITS = {
  ramWarnGb: num(process.env.WATCHDOG_RAM_WARN_GB, 5),
  ramDangerGb: num(process.env.WATCHDOG_RAM_DANGER_GB, 2.5),
  commitDangerGb: num(process.env.WATCHDOG_COMMIT_DANGER_GB, 3),
  vramDangerPct: num(process.env.WATCHDOG_VRAM_DANGER_PCT, 98),
  // This laptop has cut its own power under sustained CPU+GPU load (heat or power protection, not
  // memory). Memory checks cannot see that coming, but the GPU temperature can: stop the model
  // well before the hardware's own limit.
  gpuTempWarnC: num(process.env.WATCHDOG_GPU_TEMP_WARN_C, 93),
  gpuTempDangerC: num(process.env.WATCHDOG_GPU_TEMP_DANGER_C, 98),
  intervalMs: num(process.env.WATCHDOG_INTERVAL_MS, 3000),
};

const exec = (file: string, args: string[], timeout = 4000) => new Promise<string>(resolve => {
  execFile(file, args, { windowsHide: true, timeout }, (error, stdout) => resolve(error ? '' : String(stdout)));
});

async function gpu(): Promise<{ used: number; total: number; tempC: number | null; powerW: number | null } | null> {
  const out = (await exec('nvidia-smi', ['--query-gpu=memory.used,memory.total,temperature.gpu,power.draw', '--format=csv,noheader,nounits'])).trim();
  const [used, total, tempC, powerW] = out.split('\n')[0]?.split(',').map(value => Number(value.trim())) ?? [];
  if (used === undefined || !total) return null;
  return { used, total, tempC: Number.isFinite(tempC) ? tempC as number : null, powerW: Number.isFinite(powerW) ? powerW as number : null };
}

/** Windows "committed" memory headroom (RAM + pagefile). Running out of this is what crashes/freezes Windows. */
async function commitFreeGb(): Promise<number | null> {
  if (process.platform !== 'win32') return null;
  const out = await exec('powershell', ['-NoProfile', '-Command', '$o=Get-CimInstance Win32_OperatingSystem; "{0} {1}" -f $o.TotalVirtualMemorySize,$o.FreeVirtualMemory'], 6000);
  const [, free] = out.trim().split(/\s+/).map(Number);
  return free ? free / (1024 * 1024) : null; // KB -> GB
}

export async function snapshot(): Promise<ResourceSnapshot> {
  const [vram, commit] = await Promise.all([gpu(), commitFreeGb()]);
  const ramFreeGb = freemem() / GB;
  let pressure: Pressure = 'ok';
  const reasons: string[] = [];
  if (ramFreeGb < LIMITS.ramDangerGb) { pressure = 'danger'; reasons.push(`only ${ramFreeGb.toFixed(1)} GB RAM free`); }
  else if (ramFreeGb < LIMITS.ramWarnGb) { pressure = 'warn'; reasons.push(`${ramFreeGb.toFixed(1)} GB RAM free`); }
  if (commit !== null && commit < LIMITS.commitDangerGb) { pressure = 'danger'; reasons.push(`commit headroom ${commit.toFixed(1)} GB`); }
  if (vram && (vram.used / vram.total) * 100 > LIMITS.vramDangerPct && pressure === 'ok') { pressure = 'warn'; reasons.push(`GPU memory ${Math.round((vram.used / vram.total) * 100)}% used`); }
  const tempC = vram?.tempC ?? null;
  if (tempC !== null && tempC >= LIMITS.gpuTempDangerC) { pressure = 'danger'; reasons.push(`GPU at ${tempC} °C`); }
  else if (tempC !== null && tempC >= LIMITS.gpuTempWarnC && pressure === 'ok') { pressure = 'warn'; reasons.push(`GPU at ${tempC} °C`); }
  return {
    at: new Date().toISOString(), ramFreeGb: +ramFreeGb.toFixed(2), ramTotalGb: +(totalmem() / GB).toFixed(1),
    commitFreeGb: commit === null ? null : +commit.toFixed(2), vramUsedMb: vram?.used ?? null, vramTotalMb: vram?.total ?? null,
    gpuTempC: tempC, gpuPowerW: vram?.powerW ?? null,
    pressure, reason: reasons.join('; ') || 'normal',
  };
}

export type WatchdogActions = {
  killLocalModel: () => Promise<void>;
  stopAgentRuns: (reason: string) => void;
  log: (message: string) => void;
};

export class ResourceWatchdog {
  last: ResourceSnapshot | null = null;
  events: Array<{ at: string; action: string; reason: string }> = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private acting = false;

  constructor(private readonly actions: WatchdogActions) {}

  start() {
    if (this.timer) return;
    const tick = async () => {
      try {
        const snap = await snapshot();
        this.last = snap;
        if (snap.pressure === 'danger' && !this.acting) {
          this.acting = true;
          this.record('killed local model + stopped agent runs', snap.reason);
          this.actions.log(`[watchdog] DANGER (${snap.reason}) — stopping local model and agent runs to protect the PC`);
          await this.actions.killLocalModel();
          this.actions.stopAgentRuns(`Stopped to protect your PC: ${snap.reason}.`);
          setTimeout(() => { this.acting = false; }, 15_000);
        }
      } catch { /* never let monitoring crash the server */ }
    };
    void tick();
    this.timer = setInterval(() => void tick(), LIMITS.intervalMs);
    this.timer.unref();
  }

  private record(action: string, reason: string) {
    this.events.unshift({ at: new Date().toISOString(), action, reason });
    this.events = this.events.slice(0, 20);
  }

  /** Is it safe to start something needing `needGb` of free RAM? */
  async canStart(needGb: number): Promise<{ ok: boolean; reason: string; snap: ResourceSnapshot }> {
    const snap = await snapshot();
    this.last = snap;
    if (snap.pressure !== 'ok') return { ok: false, reason: `Memory is already tight (${snap.reason}). Close some apps first.`, snap };
    const headroom = Math.min(snap.ramFreeGb, snap.commitFreeGb ?? Infinity) - LIMITS.ramWarnGb;
    if (headroom < needGb) return { ok: false, reason: `This needs about ${needGb} GB free RAM; only ${Math.max(0, headroom).toFixed(1)} GB is safely available. Close Chrome tabs/other apps or pick the smaller model.`, snap };
    return { ok: true, reason: 'ok', snap };
  }

  /** Background jobs (board refresh, imports) should skip their turn under pressure. */
  get busy() { return this.last?.pressure !== undefined && this.last.pressure !== 'ok'; }
}
