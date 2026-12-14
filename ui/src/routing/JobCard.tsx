import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FlaskConical, RotateCcw } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useState } from "react";

import { api, type JobRoute, type RoutingState, type RuleReport } from "../api";
import { modelName } from "../modelNames";
import { enter, exit } from "../ui/motion";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { diff, type Action } from "./draft";
import { ModelPicker } from "./ModelPicker";
import { StepLadder } from "./StepLadder";
import { TestRun } from "./TestRun";
import { diffSentence, JOB_WORDS, movedLine, sourceWords } from "./words";

type Props = {
  route: JobRoute;
  /** The draft's order for this job. */
  steps: string[];
  dirty: boolean;
  /** Edits are open and the routes changed elsewhere since. */
  stale: boolean;
  base: number;
  dispatch: (action: Action) => void;
  announce: (line: string) => void;
};

const CHECK_DELAY_MS = 300;

/** One job: its purpose, its ladder, and a bar with the edit in words while there is one. */
export function JobCard({ route, steps, dirty, stale, base, dispatch, announce }: Props) {
  const { job } = route;
  const words = JOB_WORDS[job];
  const queryClient = useQueryClient();
  const toast = useToast();
  const reduced = useReducedMotion() ?? false;
  const [testing, setTesting] = useState(false);
  const [report, setReport] = useState<RuleReport | null>(null);
  const server = useMemo(() => route.steps.map((step) => step.step), [route.steps]);
  const statuses = useMemo(() => new Map(route.steps.map((step) => [step.step, step])), [route.steps]);
  const servingStep = route.serving === null ? null : (route.steps[route.serving]?.step ?? null);
  const locked = route.locked !== null;

  // Each edit is checked against every rule, the cross-job ones too, before Apply is offered.
  const key = steps.join("\n");
  useEffect(() => {
    if (!dirty) {
      setReport(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      api.routing.check({ [job]: steps }).then(
        (found) => live && setReport(found),
        () => live && setReport(null),
      );
    }, CHECK_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // `key` stands for `steps`, which is a new array on every render.
  }, [dirty, job, key]);

  const settle = (state: RoutingState) => queryClient.setQueryData(["routing"], state);
  const undoable = (state: RoutingState, message: string) =>
    toast.show({
      message,
      action: {
        label: "Undo",
        onClick: () => void api.routing.undo(state.revision, state.revision).then(settle, (error: Error) => toast.show({ message: error.message, tone: "error" })),
      },
    });
  const apply = useMutation({
    mutationFn: () => api.routing.apply(base, { [job]: steps }),
    onSuccess: (state) => {
      settle(state);
      undoable(state, `${words.title}: the new order is in force.`);
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  const reset = useMutation({
    mutationFn: () => api.routing.reset(job, base),
    onSuccess: (state) => {
      settle(state);
      dispatch({ type: "discard", job });
      undoable(state, `${words.title} is back to the settings file.`);
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });

  const change = diff(server, steps);
  const violations = report?.violations ?? [];
  const warnings = report?.warnings.filter((warning) => warning.job === job || (warning.step !== null && steps.includes(warning.step))) ?? [];
  const move = (from: number, to: number) => {
    if (to < 0 || to >= steps.length) return;
    dispatch({ type: "move", job, from, to });
    const step = steps[from];
    if (step) announce(movedLine(step, to, steps.length));
  };
  const fileDiffers = route.source === "override" && route.file_steps.join() !== server.join();

  return (
    <article className="route-card" aria-labelledby={`route-${job}`} data-dirty={dirty || undefined}>
      <header className="route-head">
        <h3 id={`route-${job}`}>{words.title}</h3>
        <span className="route-source" data-source={route.source}>
          {sourceWords(route)}
        </span>
      </header>
      <p className="route-line">{words.line}</p>
      {fileDiffers && (
        <p className="route-file">
          The settings file says {route.file_steps.map(modelName).join(", then ")}. Reset returns to it.
        </p>
      )}
      {route.needs_local && <p className="route-file">Only the local model can do this work: it stops while the local model is off.</p>}
      <StepLadder
        job={job}
        steps={steps}
        statuses={statuses}
        servingStep={servingStep}
        locked={locked}
        onOrder={(order) => dispatch({ type: "order", job, steps: order })}
        onMove={move}
        onRemove={(step) => {
          dispatch({ type: "remove", job, step });
          announce(`${modelName(step)} taken off ${words.title}`);
        }}
      />
      {!locked && (
        <div className="route-actions">
          <ModelPicker route={route} onRoute={steps} onAdd={(step) => {
            dispatch({ type: "add", job, step });
            announce(`${modelName(step)} added to ${words.title}`);
          }} />
          <Button variant="ghost" size="sm" icon={FlaskConical} onClick={() => setTesting(true)} disabled={testing}>
            Test route
          </Button>
          {route.source === "override" && (
            <Button variant="ghost" size="sm" icon={RotateCcw} onClick={() => reset.mutate()} loading={reset.isPending} disabled={dirty}>
              Reset to file
            </Button>
          )}
        </div>
      )}
      <AnimatePresence initial={false}>
        {dirty && (
          <motion.div
            className="route-bar"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0, transition: enter }}
            exit={{ opacity: 0, transition: exit }}
          >
            {stale && (
              <p className="route-stale">
                Routes changed elsewhere; your edit is based on an older version.{" "}
                <button type="button" className="route-link" onClick={() => dispatch({ type: "rebase" })}>
                  Rebase
                </button>
              </p>
            )}
            {violations.map((violation) => (
              <p key={`${violation.rule}-${violation.job}-${violation.step}`} className="route-error">
                {violation.message}
              </p>
            ))}
            {warnings.map((warning) => (
              <p key={`${warning.rule}-${warning.job}-${warning.step}`} className="route-warning">
                {warning.message}
              </p>
            ))}
            <div className="route-bar-row">
              <span className="route-diff">{diffSentence(change) || "Changed"}</span>
              <Button variant="ghost" size="sm" onClick={() => dispatch({ type: "discard", job })}>
                Discard
              </Button>
              <Button variant="primary" size="sm" onClick={() => apply.mutate()} loading={apply.isPending} disabled={violations.length > 0 || stale || report === null}>
                Apply
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {testing && <TestRun job={job} steps={route.steps} draft={dirty ? steps : null} onClose={() => setTesting(false)} />}
    </article>
  );
}
