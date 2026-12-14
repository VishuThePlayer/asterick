import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { api, type Job, type RouteStep, type TestRun as Run } from "../api";
import { StepLog, type StepLogState } from "../kit/arc/StepLog";
import { modelName } from "../modelNames";
import { Button } from "../ui/Button";
import { testCalls } from "./words";

const STATE: Record<Run["results"][number]["outcome"], StepLogState> = { answered: "ok", failed: "fail", not_called: "note" };

/**
 * One tiny call per step, in order, with no fallback. The confirm line says how many calls it makes before anything is spent: a step
 * that is held back is not called, the local model is never started, and Gemini web only when included.
 */
export function TestRun({ job, steps, draft, onClose }: { job: Job; steps: RouteStep[]; draft: string[] | null; onClose: () => void }) {
  const [paced, setPaced] = useState(false);
  const run = useMutation({ mutationFn: () => api.routing.test(job, draft, paced) });
  const calls = testCalls(steps, paced);
  const hasPaced = steps.some((step) => step.state.kind === "paced");
  if (run.data || run.isPending) {
    const results = run.data?.results ?? [];
    return (
      <div className="route-test" aria-live="polite">
        <StepLog
          label="Route test"
          steps={
            run.isPending
              ? [{ id: "running", label: `Asking ${calls} model${calls === 1 ? "" : "s"}…`, state: "busy" }]
              : results.map((result) => ({
                  id: result.step,
                  label: `${modelName(result.step)}: ${result.outcome === "answered" ? `answered "${result.words}"` : result.words}`,
                  state: STATE[result.outcome],
                  meta: result.ms === null ? undefined : `${(result.ms / 1000).toFixed(1)} s`,
                }))
          }
        />
        <div className="settings-actions">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={run.isPending}>
            Done
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="route-test">
      <p className="route-test-line">
        {calls === 0 ? "No step can take a call now, so nothing would be asked." : `Asks ${calls} model${calls === 1 ? "" : "s"} one short question each. Each call counts against that model's quota.`}{" "}
        {draft ? "It tests your edit, not the applied route." : ""} Nothing is posted, and the local model is not started.
      </p>
      {run.error && <p className="route-error">{run.error.message}</p>}
      <div className="settings-actions">
        {hasPaced && (
          <label className="route-check">
            <input type="checkbox" checked={paced} onChange={(event) => setPaced(event.target.checked)} /> Include Gemini web (opens a real chat)
          </label>
        )}
        <Button size="sm" variant="primary" onClick={() => run.mutate()} disabled={calls === 0 && !draft}>
          Run test
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
