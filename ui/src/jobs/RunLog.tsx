import { Check, ChevronRight, CircleAlert, LoaderCircle, MessageSquare, X, type LucideIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/Button";
import type { Step, StepState } from "./steps";

const SHOWN = 12;

const ICON: Record<StepState, LucideIcon> = { ok: Check, fail: X, busy: LoaderCircle, note: MessageSquare, error: CircleAlert };

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** The step log: an icon, what the agent did, and how long it took. Output is collapsed, except for errors. */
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
      <ol aria-label="Steps">
        {shown.map((step) => (
          <StepRow key={step.key} step={step} />
        ))}
      </ol>
    </div>
  );
}

function StepRow({ step }: { step: Step }) {
  const Icon = ICON[step.state];
  const failed = step.state === "fail" || step.state === "error";
  const row = (
    <>
      <Icon className={step.state === "busy" ? "step-icon spin" : "step-icon"} aria-hidden="true" />
      <span className="step-label">{step.label}</span>
      {step.durationMs !== null && <span className="mono">{seconds(step.durationMs)}</span>}
    </>
  );
  // A failure shows its output at once; a success keeps it behind a click.
  if (!step.detail) return <li className="step" data-state={step.state}><div className="step-head">{row}</div></li>;
  return (
    <li className="step" data-state={step.state}>
      <details open={failed}>
        <summary className="step-head">
          <ChevronRight className="step-chevron" aria-hidden="true" />
          {row}
        </summary>
        <p className="step-detail mono">{step.detail}</p>
      </details>
    </li>
  );
}
