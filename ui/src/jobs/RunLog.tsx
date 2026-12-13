import { useState } from "react";

import { StepLog } from "../kit/arc/StepLog";
import { Button } from "../ui/Button";
import type { Step } from "./steps";

const SHOWN = 12;

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** The step log: what the agent did, in order, and how long each step took. Output is folded, except for a failure. Arc's stepper, vertical. */
export function RunLog({ steps }: { steps: Step[] }) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(steps.length - SHOWN, 0);
  const shown = steps.slice(hidden);

  if (steps.length === 0) return <p className="quiet">No steps yet.</p>;
  return (
    <div className="run-log">
      {hidden > 0 && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show {hidden} earlier {hidden === 1 ? "step" : "steps"}
        </Button>
      )}
      <StepLog steps={shown.map((step) => ({ id: step.key, label: step.label, state: step.state, meta: step.durationMs === null ? undefined : seconds(step.durationMs), detail: step.detail || undefined }))} />
    </div>
  );
}
