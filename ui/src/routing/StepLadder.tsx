import { ArrowDown, ArrowUp, GripVertical, X } from "lucide-react";
import { motion, Reorder, useDragControls, useReducedMotion } from "motion/react";
import type { KeyboardEvent } from "react";

import type { Job, RouteStep, RouteStepState } from "../api";
import { motionTokens } from "../kit/arc/motion-tokens";
import { routeStepName } from "../modelNames";
import { markOf, scoreText, scoreTitle, skippedLine, whyLine, type Mark } from "./words";

/** Red for what will not come back by itself, amber for what rests and returns. */
function toneOf(state: RouteStepState | undefined): "danger" | "attention" | undefined {
  if (!state) return undefined;
  if (state.kind === "no_key" || state.kind === "key_refused" || state.kind === "down") return "danger";
  if (state.kind === "cooling" || state.kind === "capped" || state.kind === "quota_out" || state.kind === "off") return "attention";
  return undefined;
}

/** Filled dot, ring, or ring with a slash: the shape says it, the colour only agrees. */
export function StepMark({ mark, tone }: { mark: Mark | "new"; tone?: "danger" | "attention" }) {
  return (
    <svg className="rung-mark" data-mark={mark} data-tone={tone} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      {mark === "filled" ? (
        <circle cx="6" cy="6" r="4.5" />
      ) : (
        <>
          <circle cx="6" cy="6" r="4" strokeDasharray={mark === "new" ? "2 2" : undefined} />
          {mark === "slashed" && <line x1="2.6" y1="9.4" x2="9.4" y2="2.6" />}
        </>
      )}
    </svg>
  );
}

type RowProps = {
  job: Job;
  step: string;
  at: number;
  count: number;
  status: RouteStep | undefined;
  serving: boolean;
  above: boolean;
  locked: boolean;
  onMove: (from: number, to: number) => void;
  onRemove: () => void;
};

function StepRow({ job, step, at, count, status, serving, above, locked, onMove, onRemove }: RowProps) {
  const controls = useDragControls();
  const reduced = useReducedMotion() ?? false;
  const mark = status ? markOf(status, serving) : "new";
  const why = status ? whyLine(status, serving) : "added, not applied yet";
  const skipped = status ? skippedLine(status) : null;
  const name = routeStepName(step);
  const keys = (event: KeyboardEvent<HTMLLIElement>) => {
    if (!event.altKey || locked) return;
    if (event.key === "ArrowUp" && at > 0) {
      event.preventDefault();
      onMove(at, at - 1);
    } else if (event.key === "ArrowDown" && at < count - 1) {
      event.preventDefault();
      onMove(at, at + 1);
    }
  };
  return (
    <Reorder.Item
      as="li"
      value={step}
      className="rung"
      data-above={above || undefined}
      data-serving={serving || undefined}
      dragListener={false}
      dragControls={controls}
      tabIndex={locked ? undefined : 0}
      aria-label={`${at + 1} of ${count}: ${name}, ${why}`}
      aria-keyshortcuts={locked ? undefined : "Alt+ArrowUp Alt+ArrowDown"}
      onKeyDown={keys}
      layout="position"
      transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
      whileDrag={{ scale: 1.01, boxShadow: "var(--shadow-popover)" }}
    >
      <span className="rung-rail">
        <span className="rung-number">{at + 1}</span>
        <span className="rung-dot">
          {serving && <motion.span layoutId={`serving-${job}`} className="rung-serving" transition={reduced ? { duration: 0 } : motionTokens.spring.morph} />}
          <StepMark mark={mark} tone={toneOf(status?.state)} />
        </span>
      </span>
      <span className="rung-body">
        <span className="rung-name">
          {name}
          <code className="rung-id">{step}</code>
        </span>
        <span className="rung-why" data-tone={toneOf(status?.state)} title={status?.last_error ? `Last failure: ${status.last_error.words}` : undefined}>
          {why}
          {skipped && <span className="rung-skipped">{skipped}</span>}
        </span>
      </span>
      <span className="rung-score" data-unmeasured={!status?.score || undefined} title={scoreTitle(status?.score ?? null)}>
        {scoreText(status?.score ?? null)}
      </span>
      {!locked && (
        <span className="rung-tools">
          <button type="button" className="rung-tool rung-step" aria-label={`Move ${name} up`} disabled={at === 0} onClick={() => onMove(at, at - 1)}>
            <ArrowUp aria-hidden="true" />
          </button>
          <button type="button" className="rung-tool rung-step" aria-label={`Move ${name} down`} disabled={at === count - 1} onClick={() => onMove(at, at + 1)}>
            <ArrowDown aria-hidden="true" />
          </button>
          <button type="button" className="rung-tool rung-handle" aria-label={`Drag ${name}`} onPointerDown={(event) => controls.start(event)}>
            <GripVertical aria-hidden="true" />
          </button>
          <button type="button" className="rung-tool" aria-label={`Take ${name} off this route`} onClick={onRemove}>
            <X aria-hidden="true" />
          </button>
        </span>
      )}
    </Reorder.Item>
  );
}

type LadderProps = {
  job: Job;
  /** The draft's order. */
  steps: string[];
  /** The server's state per step, by step id. */
  statuses: Map<string, RouteStep>;
  /** The step that would take the next call, as the server said. */
  servingStep: string | null;
  locked: boolean;
  onOrder: (steps: string[]) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (step: string) => void;
};

/**
 * The route as a ladder: a rail down the left with the position on it, and one filled marker where the work lands now. The rail above
 * it is faint, so "where the next call goes" reads at a glance.
 */
export function StepLadder({ job, steps, statuses, servingStep, locked, onOrder, onMove, onRemove }: LadderProps) {
  const servingAt = servingStep === null ? -1 : steps.indexOf(servingStep);
  return (
    <Reorder.Group as="ol" axis="y" values={steps} onReorder={onOrder} className="ladder" aria-label="Models, in the order they are tried">
      {steps.map((step, at) => (
        <StepRow
          key={step}
          job={job}
          step={step}
          at={at}
          count={steps.length}
          status={statuses.get(step)}
          serving={at === servingAt}
          above={servingAt > 0 && at < servingAt}
          locked={locked}
          onMove={onMove}
          onRemove={() => onRemove(step)}
        />
      ))}
    </Reorder.Group>
  );
}
