import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { api, type SyncStatus } from "../api";
import { ago, timeLeft } from "../format";
import { Button } from "../ui/Button";
import { Select } from "../ui/Field";
import { StatusDot, type Status } from "../ui/Status";
import { Switch } from "../ui/Switch";
import { useToast } from "../ui/Toast";
import { outcomeText, useLearnNow, useLearningSync } from "./learning";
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

function describe(status: SyncStatus, now: number): Line {
  const { run, last } = status;
  if (run) {
    const seconds = Math.max(Math.round((now - new Date(run.started_at).getTime()) / 1000), 0);
    return { status: "running", text: <>{run.step}… <Mono>{clock(seconds)}</Mono></> };
  }
  const next = status.auto && status.next_run_at ? <>next in <Mono>{timeLeft(status.next_run_at, now)}</Mono></> : "automatic learning is off";
  if (!last) return { status: "queued", text: <>Not run yet · {next}</> };
  const dot: Status = last.outcome === "failed" ? "failed" : last.outcome === "learned" ? "done" : "stopped";
  return { status: dot, text: <>{outcomeText(last)} · <Mono>{ago(last.finished_at, now)}</Mono> · {next}</> };
}

/** The learning controls: what the last run did, when the next one is, and a way to start one now. */
export function LearningSync() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const sync = useLearningSync();
  const learnNow = useLearnNow();
  const status = sync.data;
  const busy = status === undefined || status.state !== "idle" || learnNow.isPending;
  const now = useClock(status?.state === "running");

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
  const line = describe(status, now);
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
