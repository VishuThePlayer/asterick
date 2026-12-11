import { useQuery } from "@tanstack/react-query";

import type { AppRow, Gate, GateEntry, SystemSnapshot } from "../api";
import { ago } from "../format";
import { Elapsed } from "../jobs/Elapsed";
import { useNow } from "../jobs/hooks";
import { jobsApi } from "../jobs/api";
import { DataTable, type Column } from "../ui/DataTable";
import { Chip } from "../ui/Chip";
import { Gauge } from "../ui/Gauge";
import { Skeleton } from "../ui/Skeleton";
import { StatusDot, type Status } from "../ui/Status";
import { useSystemStream } from "./useSystemStream";

/** No snapshot for this long means the stream has stopped, even if the browser has not noticed. */
const STALE_AFTER_MS = 6000;

const gb = (megabytes: number) => (megabytes / 1024).toFixed(1);
const memory = (megabytes: number) => (megabytes >= 1024 ? `${gb(megabytes)} GB` : `${megabytes} MB`);

/** The live view: GPU and memory gauges, what the model is doing, the busiest programs and the watchdog. */
export function System() {
  const { snapshot, receivedAt, connected } = useSystemStream();
  const now = useNow();
  const stale = snapshot !== null && (!connected || receivedAt === null || now - receivedAt > STALE_AFTER_MS);

  return (
    <div className="system" data-stale={stale || undefined}>
      {stale && receivedAt !== null && (
        <p className="system-stale" role="status">
          Updated {ago(new Date(receivedAt).toISOString(), now)} · Reconnecting…
        </p>
      )}
      <Gauges snapshot={snapshot} />
      <ModelBlock snapshot={snapshot} />
      <Apps snapshot={snapshot} />
      <WatchdogBlock snapshot={snapshot} />
    </div>
  );
}

function Gauges({ snapshot }: { snapshot: SystemSnapshot | null }) {
  if (!snapshot) {
    return (
      <div className="gauges" aria-busy="true" aria-label="Loading">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} height={84} />
        ))}
      </div>
    );
  }
  const { gpu, ram, sources } = snapshot;
  const smi = sources.gpu_totals.ok;
  const down = sources.gpu_totals.reason ?? "nvidia-smi did not answer";
  const hot = gpu.temp_c !== null && gpu.temp_c >= gpu.temp_warn_c;
  const atLimit = gpu.temp_c !== null && gpu.temp_c >= gpu.temp_limit_c;
  const temperatureWord = gpu.temp_c === null ? undefined : atLimit ? "At the limit" : hot ? "Hot" : "Normal";
  const vramKnown = gpu.vram_used_mb !== null;

  return (
    <div className="gauges">
      <Gauge
        label="GPU temperature"
        value={gpu.temp_c === null ? null : String(gpu.temp_c)}
        unit="°C"
        fraction={gpu.temp_c === null ? null : gpu.temp_c / 100}
        ticks={[gpu.temp_warn_c / 100, gpu.temp_limit_c / 100]}
        tone={atLimit ? "danger" : hot ? "attention" : "normal"}
        word={temperatureWord}
        caption={smi ? `Model stops at ${gpu.temp_limit_c} °C` : down}
      />
      <Gauge
        label="GPU use"
        value={gpu.percent === null ? null : String(gpu.percent)}
        unit="%"
        fraction={gpu.percent === null ? null : gpu.percent / 100}
        caption={smi ? (gpu.name ?? "") : down}
      />
      <Gauge
        label="VRAM"
        value={vramKnown ? gb(gpu.vram_used_mb ?? 0) : null}
        unit="GB"
        fraction={vramKnown && gpu.vram_total_mb ? (gpu.vram_used_mb ?? 0) / gpu.vram_total_mb : null}
        caption={
          vramKnown
            ? `${gb(gpu.vram_used_mb ?? 0)}${gpu.vram_total_mb ? ` of ${gb(gpu.vram_total_mb)} GB` : " GB"}${gpu.vram_from_counters ? " · from Windows counters" : ""}`
            : down
        }
      />
      <Gauge
        label="Memory"
        value={ram ? gb(ram.used_mb) : null}
        unit="GB"
        fraction={ram ? ram.used_mb / ram.total_mb : null}
        caption={ram ? `${gb(ram.used_mb)} of ${gb(ram.total_mb)} GB` : "Reading…"}
      />
    </div>
  );
}

const LANE_WORD: Record<GateEntry["lane"], string> = { interactive: "Chat", user: "You", background: "Background" };

function modelLine(model: SystemSnapshot["model"]): { status: Status; text: string } {
  const speed = (value: number | null) => (value === null ? "" : ` · ${value.toFixed(1)} tok/s`);
  switch (model.state) {
    case "generating":
      return { status: "running", text: `Generating${model.label ? ` · ${model.label}` : ""}${speed(model.tok_s)}` };
    case "reading":
      return { status: "running", text: `Reading the prompt${model.prompt_tok_s === null ? "" : ` · ${Math.round(model.prompt_tok_s)} tok/s`}` };
    case "idle":
      return { status: "queued", text: `Idle${model.last_tok_s === null ? "" : ` · last reply ${model.last_tok_s.toFixed(1)} tok/s`}` };
    case "stopped":
      return { status: "stopped", text: "Stopped" };
  }
}

function ModelBlock({ snapshot }: { snapshot: SystemSnapshot | null }) {
  const now = useNow();
  if (!snapshot) return <Skeleton height={96} />;
  const { model, gate, sources } = snapshot;
  const line = modelLine(model);
  const empty = !gate.running && gate.waiting.length === 0;
  return (
    <section className="system-block" aria-label="Model">
      <h3 className="section-title">Model</h3>
      <div className="model-line">
        <StatusDot status={line.status} />
        <span>{line.text}</span>
      </div>
      <ul className="queue">
        {gate.running && (
          <li>
            <StatusDot status="running" />
            <span className="truncate">{gate.running.label}</span>
            <Chip tone="neutral">{LANE_WORD[gate.running.lane]}</Chip>
            <Elapsed from={gate.running.since} />
          </li>
        )}
        <Cooling gate={gate} now={now} />
        {gate.waiting.map((entry) => (
          <li key={entry.id}>
            <StatusDot status="queued" />
            <span className="truncate">{entry.label}</span>
            <Chip tone="neutral">{LANE_WORD[entry.lane]}</Chip>
            <Elapsed from={entry.since} />
          </li>
        ))}
      </ul>
      {empty && <p className="quiet">Nothing is waiting.</p>}
      {model.other_clients_waiting !== null && model.other_clients_waiting > 0 && (
        <p className="quiet">
          The job engine has {model.other_clients_waiting} {model.other_clients_waiting === 1 ? "request" : "requests"} waiting at the model.
        </p>
      )}
      {!sources.model.ok && sources.model.reason !== "Not sampling" && (
        <p className="system-note">Job engine traffic is not counted. Start the model with --metrics.</p>
      )}
    </section>
  );
}

function Cooling({ gate, now }: { gate: Gate; now: number }) {
  if (!gate.cooling_until) return null;
  const seconds = Math.ceil((new Date(gate.cooling_until).getTime() - now) / 1000);
  if (seconds <= 0) return null;
  return (
    <li>
      <StatusDot status="queued" />
      <span>Cooling · {seconds} s</span>
    </li>
  );
}

const percent = (value: number | null) => (value === null ? "–" : `${value.toFixed(1)}`);

function Meter({ value, highest }: { value: number | null; highest: boolean }) {
  return (
    <span className="meter">
      <span>{percent(value)}</span>
      <span className="meter-bar" data-highest={highest || undefined}>
        <span style={{ width: `${Math.min(value ?? 0, 100)}%` }} />
      </span>
    </span>
  );
}

function Apps({ snapshot }: { snapshot: SystemSnapshot | null }) {
  const rows: AppRow[] | undefined = snapshot?.apps && snapshot.rest ? [...snapshot.apps, snapshot.rest] : undefined;
  const top = (pick: (row: AppRow) => number | null) => Math.max(...(rows ?? []).map((row) => pick(row) ?? 0), 0);
  const highestCpu = top((row) => row.cpu_percent);
  const highestGpu = top((row) => row.gpu_percent);
  const gpuMissing = snapshot !== null && !snapshot.sources.gpu_per_app.ok && snapshot.sources.gpu_per_app.reason !== "Not sampling";

  const columns: Column<AppRow>[] = [
    { key: "app", header: "App", grow: true, cell: (row) => <>{row.name}{row.processes > 1 && <span className="mono"> ×{row.processes}</span>}</> },
    { key: "cpu", header: "CPU %", numeric: true, cell: (row) => <Meter value={row.cpu_percent} highest={row.cpu_percent !== null && row.cpu_percent === highestCpu && highestCpu > 0} /> },
    { key: "ram", header: "RAM", numeric: true, cell: (row) => memory(row.ram_mb) },
    { key: "gpu", header: "GPU %", numeric: true, cell: (row) => <Meter value={row.gpu_percent} highest={row.gpu_percent !== null && row.gpu_percent === highestGpu && highestGpu > 0} /> },
    { key: "vram", header: "VRAM", numeric: true, cell: (row) => (row.vram_mb === null ? "–" : memory(row.vram_mb)) },
  ];

  // A hairline sets the pinned rows apart from the busiest others, and those from the remainder.
  const firstOther = rows?.findIndex((row) => !row.pinned);
  const rowClassName = (row: AppRow) => (row.key === "rest" || (rows && firstOther !== undefined && rows[firstOther] === row) ? "row-split" : undefined);

  return (
    <section className="system-block" aria-label="Apps">
      <h3 className="section-title">Apps</h3>
      <DataTable
        label="Apps"
        columns={columns}
        rows={rows}
        rowKey={(row) => row.key}
        loading={rows === undefined}
        empty="No programs reported."
        compact
        rowClassName={rowClassName}
        toolbar={<span className="quiet">Updated every 2 s while this page is open.</span>}
      />
      {gpuMissing && <p className="system-note">Per-app GPU numbers are unavailable on this system. Totals come from nvidia-smi.</p>}
    </section>
  );
}

function WatchdogBlock({ snapshot }: { snapshot: SystemSnapshot | null }) {
  const watchdog = useQuery({ queryKey: ["watchdog"], queryFn: jobsApi.watchdog, refetchInterval: 15_000, retry: false });
  const trip = watchdog.data?.events[0];
  const state = watchdog.data?.now;
  return (
    <section className="system-block" aria-label="Watchdog">
      <h3 className="section-title">Watchdog</h3>
      <p className="quiet">
        The job engine stops the model at {snapshot?.gpu.temp_limit_c ?? 98} °C and warns at {snapshot?.gpu.temp_warn_c ?? 93} °C. Its other limits are set in the engine's environment.
      </p>
      {watchdog.isError && <p className="quiet">The job engine is not running, so the watchdog is off.</p>}
      {state && (
        <p className="model-line">
          <StatusDot status={state.pressure === "ok" ? "done" : state.pressure === "warn" ? "needs-you" : "failed"} />
          <span>{state.pressure === "ok" ? "Normal" : state.pressure === "warn" ? "Warning" : "Danger"} · {state.reason}</span>
        </p>
      )}
      {watchdog.data && (
        <p className="quiet">{trip ? `Last trip: ${trip.action} · ${trip.reason} · ${ago(trip.at)}` : "It has not stopped anything since the engine started."}</p>
      )}
    </section>
  );
}
