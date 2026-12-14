import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useState } from "react";

import { api, type Job, type PresetId, type PresetPreview, type RoutingState } from "../api";
import { modelName } from "../modelNames";
import { Button } from "../ui/Button";
import { enter, exit } from "../ui/motion";
import { useToast } from "../ui/Toast";
import { diff } from "./draft";
import { diffSentence, JOB_ORDER, jobTitle } from "./words";

type Shown = { id: PresetId; title: string; preview: PresetPreview };

/** Presets only reorder or remove models already on a route. Each is previewed per job, with the reason for any job it leaves alone. */
export function PresetBar({ state }: { state: RoutingState }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const reduced = useReducedMotion() ?? false;
  const presets = useQuery({ queryKey: ["routing-presets"], queryFn: api.routing.presets, staleTime: Infinity });
  const [scope, setScope] = useState<Job | "all">("all");
  const [shown, setShown] = useState<Shown | null>(null);
  const preview = useMutation({
    mutationFn: async ({ id, title }: { id: PresetId; title: string }) => ({ id, title, preview: await api.routing.preview(id, scope === "all" ? "all" : [scope]) }),
    onSuccess: setShown,
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  const apply = useMutation({
    mutationFn: (chosen: Shown) =>
      chosen.preview.local_off ? api.routing.setLocal(true, state.revision) : api.routing.apply(state.revision, chosen.preview.changes, `preset:${chosen.id}`),
    onSuccess: (next) => {
      queryClient.setQueryData(["routing"], next);
      setShown(null);
      toast.show({ message: "Preset applied. Undo it from History." });
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  const current = (job: Job) => state.jobs.find((route) => route.job === job)?.steps.map((step) => step.step) ?? [];
  const changed = shown ? (Object.entries(shown.preview.changes) as [Job, string[]][]) : [];
  return (
    <section className="route-presets" aria-label="Presets">
      <div className="route-presets-row">
        <span className="route-presets-label">Presets</span>
        {(presets.data ?? []).map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="route-preset"
            title={preset.line}
            aria-pressed={shown?.id === preset.id}
            onClick={() => preview.mutate({ id: preset.id, title: preset.title })}
          >
            {preset.title}
          </button>
        ))}
        <label className="route-scope">
          apply to
          <select value={scope} onChange={(event) => { setScope(event.target.value as Job | "all"); setShown(null); }}>
            <option value="all">every job</option>
            {JOB_ORDER.map((job) => (
              <option key={job} value={job}>
                {jobTitle(job)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <AnimatePresence initial={false}>
        {shown && (
          <motion.div
            className="route-preview"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0, transition: enter }}
            exit={{ opacity: 0, transition: exit }}
          >
            <p className="route-preview-title">{shown.title}</p>
            {shown.preview.local_off ? (
              <p className="quiet">
                Turns the local-model switch off instead of editing every route.
                {shown.preview.stops.length > 0 && ` These stop until it is back on: ${shown.preview.stops.map(jobTitle).join(", ")}.`}
              </p>
            ) : (
              <ul className="route-preview-list">
                {changed.map(([job, steps]) => (
                  <li key={job}>
                    <strong>{jobTitle(job)}</strong> <span className="route-diff">{diffSentence(diff(current(job), steps))}</span>
                    <span className="route-preview-steps">{steps.map(modelName).join(" → ")}</span>
                  </li>
                ))}
                {shown.preview.unchanged.map((left) => (
                  <li key={left.job} className="route-preview-left">
                    <strong>{jobTitle(left.job)}</strong> unchanged: {left.why}
                  </li>
                ))}
              </ul>
            )}
            {shown.preview.violations.map((violation) => (
              <p key={`${violation.rule}-${violation.job}-${violation.step}`} className="route-error">
                {violation.message}
              </p>
            ))}
            <div className="settings-actions">
              <Button
                size="sm"
                variant="primary"
                onClick={() => apply.mutate(shown)}
                loading={apply.isPending}
                disabled={shown.preview.violations.length > 0 || (!shown.preview.local_off && changed.length === 0)}
              >
                {changed.length === 0 && !shown.preview.local_off ? "Nothing to change" : "Apply"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShown(null)}>
                Cancel
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
