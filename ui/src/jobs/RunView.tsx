import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Square } from "lucide-react";
import { useMemo } from "react";

import { ActionButton } from "../kit/arc/ActionButton";
import { StatusChip } from "../ui/Status";
import { useToast } from "../ui/Toast";
import { jobsApi, type Run } from "./api";
import { Elapsed } from "./Elapsed";
import { HandoffAction } from "./HandoffAction";
import { isFinished, isLive, statusOfRun } from "./hooks";
import { needsPhrase } from "./pending";
import { RunLog } from "./RunLog";
import { Screenshot } from "./Screenshot";
import { buildSteps } from "./steps";
import { useRunEvents } from "./useRunEvents";

/** One run for the context panel: state and elapsed time, anything waiting on you, the live tab, and the step log. */
export function RunView({ run }: { run: Run }) {
  const live = isLive(run);
  const events = useRunEvents(run.id, live);
  const steps = useMemo(() => buildSteps(events), [events]);
  const queryClient = useQueryClient();
  const toast = useToast();
  const stop = useMutation({
    mutationFn: () => jobsApi.stopRun(run.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["job-engine", "runs"] }),
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  const lastEvent = events.at(-1)?.at;

  return (
    <div className="run-view">
      <div className="run-view-head">
        <StatusChip status={statusOfRun(run)} />
        <Elapsed from={run.createdAt} {...(isFinished(run) && lastEvent ? { until: lastEvent } : {})} />
        {!isFinished(run) && (
          <ActionButton size="sm" variant="danger" icon={Square} label="Stop" pendingLabel="Stopping" successLabel="Stopped" onAction={() => stop.mutateAsync()} onActionError={() => undefined} />
        )}
      </div>
      {run.pending.map((interaction) => (
        <div key={interaction.id} className="run-pinned">
          <span>
            <i aria-hidden="true" />
            This run {needsPhrase({ run, interaction })}
          </span>
          <HandoffAction item={{ run, interaction }} variant="primary" />
        </div>
      ))}
      {live && <Screenshot runId={run.id} live />}
      <RunLog steps={steps} />
      {run.result.trim() && <p className="run-result">{run.result.trim()}</p>}
    </div>
  );
}
