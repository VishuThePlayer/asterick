import { RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import type { SyncStatus } from "../api";
import { ago } from "../format";
import { Button } from "../ui/Button";
import { StatusDot, type Status } from "../ui/Status";
import { outcomeText, useLearnNow, useLearningSync } from "./learning";
import "./learning-sync.css";

/** Re-renders once a minute, or every second while a run's clock is showing. */
function useClock(everySecond: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), everySecond ? 1000 : 60_000);
    return () => window.clearInterval(timer);
  }, [everySecond]);
  return now;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const Mono = ({ children }: { children: ReactNode }) => <span className="mono">{children}</span>;

type Line = { status: Status; text: ReactNode };

function describe(status: SyncStatus, now: number): Line {
  const { run, last } = status;
  if (run) {
    const seconds = Math.max(Math.round((now - new Date(run.started_at).getTime()) / 1000), 0);
    return { status: "running", text: <>{run.step}… <Mono>{clock(seconds)}</Mono></> };
  }
  if (!last) return { status: "queued", text: "Not synced yet. It runs only when you press the button." };
  const dot: Status = last.outcome === "failed" ? "failed" : last.outcome === "learned" ? "done" : "stopped";
  return { status: dot, text: <>{outcomeText(last)} · <Mono>{ago(last.finished_at, now)}</Mono></> };
}

/** Sync now: rebuilds his style defaults and voice profile from his own posts. What the last run did stands beside it. */
export function LearningSync() {
  const sync = useLearningSync();
  const learnNow = useLearnNow();
  const status = sync.data;
  const busy = status === undefined || status.state !== "idle" || learnNow.isPending;
  const now = useClock(status?.state === "running");

  if (sync.error && !status) return <p className="error">Sync state could not load: {sync.error.message}</p>;
  if (!status) return <div className="sync-bar" aria-busy="true" />;
  const line = describe(status, now);
  const failed = status.state === "idle" && status.last?.outcome === "failed";

  return (
    <div className="sync-bar">
      <div className="sync-status" aria-live="polite">
        <StatusDot status={line.status} />
        <span key={status.state} className="sync-line">{line.text}</span>
      </div>
      <div className="sync-controls">
        <Button icon={RefreshCw} loading={busy} onClick={() => learnNow.mutate()}>
          {failed ? "Try again" : "Sync now"}
        </Button>
      </div>
    </div>
  );
}
