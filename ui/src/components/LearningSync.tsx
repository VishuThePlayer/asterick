import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { api, type SyncStatus } from "../api";
import { ago, timeLeft } from "../format";
import { useGate } from "../shell/serverEvents";
import { Button } from "../ui/Button";
import { Select } from "../ui/Field";
import { StatusDot, type Status } from "../ui/Status";
import { Switch } from "../ui/Switch";
import { useToast } from "../ui/Toast";
import { outcomeText, useLearnNow, useLearningSync, waitingText } from "./learning";
import "./learning-sync.css";

const INTERVALS = [
  { minutes: 15, label: "Every 15 min" },
  { minutes: 30, label: "Every 30 min" },
  { minutes: 60, label: "Every hour" },
  { minutes: 180, label: "Every 3 hours" },
  { minutes: 360, label: "Every 6 hours" },
];

/** Re-renders once a minute, or every second while a countdown or a clock is showing. */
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

function describe(status: SyncStatus, now: number, coolingUntil: string | null): Line {
  const { run, last } = status;
  switch (status.state) {
    case "stats":
      return { status: "running", text: "Refreshing stats lessons…" };
    case "queued":
      return { status: "queued", text: status.behind ? `Queued behind: ${status.behind}` : "Queued" };
    case "cooling": {
      const seconds = coolingUntil ? Math.max(Math.ceil((new Date(coolingUntil).getTime() - now) / 1000), 0) : 0;
      return { status: "queued", text: <>Starts in <Mono>{seconds} s</Mono> · the GPU is cooling</> };
    }
    case "reviewing": {
      const seconds = run ? Math.max(Math.round((now - new Date(run.started_at).getTime()) / 1000), 0) : 0;
      return { status: "running", text: <>Reviewing {run?.reviewing ?? "new"} decisions… <Mono>{clock(seconds)}</Mono></> };
    }
    case "idle":
      break;
  }

  const next = status.auto && status.next_run_at ? <>next in <Mono>{timeLeft(status.next_run_at, now)}</Mono></> : "automatic learning is off";
  if (!last) return { status: "queued", text: <>Not run yet · {next}</> };
  if (last.outcome === "failed") return { status: "failed", text: <>{outcomeText(last, status)} · <Mono>{ago(last.finished_at, now)}</Mono></> };
  if (last.outcome === "waiting" && status.pending < status.min_events && status.pending > 0) {
    return { status: "queued", text: <>{waitingText(status)} · stats lessons refreshed <Mono>{ago(last.finished_at, now)}</Mono></> };
  }
  const dot: Status = last.outcome === "learned" ? "done" : last.outcome === "no_changes" ? "stopped" : "queued";
  const finished = last.outcome === "waiting" ? null : <> · <Mono>{ago(last.finished_at, now)}</Mono></>;
  return { status: dot, text: <>{outcomeText(last, status)}{finished} · {next}</> };
}

/** The learning controls: what the last run did, when the next one is, and a way to start one now. */
export function LearningSync() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const sync = useLearningSync();
  const learnNow = useLearnNow();
  const gate = useGate();
  const status = sync.data;
  const busy = status === undefined || status.state !== "idle" || learnNow.isPending;
  const now = useClock(status?.state === "cooling" || status?.state === "reviewing");

  const save = useMutation({
    mutationFn: api.setLearningSchedule,
    onMutate: async (schedule) => {
      await queryClient.cancelQueries({ queryKey: ["learning-sync"] });
      const before = queryClient.getQueryData<SyncStatus>(["learning-sync"]);
      if (before) queryClient.setQueryData(["learning-sync"], { ...before, ...schedule });
      return { before };
    },
    onSuccess: (saved) => queryClient.setQueryData(["learning-sync"], saved),
    onError: (error, _schedule, context) => {
      queryClient.setQueryData(["learning-sync"], context?.before);
      toast.show({ message: error.message, tone: "error" });
    },
  });

  if (!status) return <div className="sync-bar" aria-busy="true" />;
  const line = describe(status, now, gate?.cooling_until ?? null);
  const failed = status.state === "idle" && status.last?.outcome === "failed";

  return (
    <div className="sync-bar">
      <div className="sync-status" aria-live="polite">
        <StatusDot status={line.status} />
        <span key={status.state} className="sync-line">{line.text}</span>
      </div>
      <div className="sync-controls">
        <label className="sync-auto">
          Auto
          <Switch checked={status.auto} label="Learn automatically" onChange={(auto) => save.mutate({ auto, every_minutes: status.every_minutes })} />
        </label>
        {status.auto && (
          <Select
            className="sync-interval"
            aria-label="Learn every"
            value={status.every_minutes}
            onChange={(event) => save.mutate({ auto: status.auto, every_minutes: Number(event.target.value) })}
          >
            {INTERVALS.map(({ minutes, label }) => (
              <option key={minutes} value={minutes}>{label}</option>
            ))}
          </Select>
        )}
        <Button icon={RefreshCw} loading={busy} onClick={() => learnNow.mutate()}>
          {failed ? "Try again" : "Learn now"}
        </Button>
      </div>
    </div>
  );
}
