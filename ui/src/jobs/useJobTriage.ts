import { useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";

import { UNDO_WINDOW_MS, useDeferredDiscard } from "../x/useDeferredDiscard";
import { useToast } from "../ui/Toast";
import { jobsApi, type Job } from "./api";
import { JOB_QUERY_KEYS } from "./hooks";

export type Decision = "apply" | "skip";

const SKIP_REASONS = ["location", "seniority", "stack", "company", "pay", "stale"];

/**
 * Decisions on queue cards. A decision is held for five seconds with an Undo (also Ctrl/Cmd+Z), and only then
 * sent to the engine: an application run is started, or the job is marked skipped with the chosen reason.
 */
export function useJobTriage(jobs: Job[]) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const decisions = useRef(new Map<string, Decision>());
  const known = useRef(jobs);
  known.current = jobs;

  const commit = useCallback(
    (id: string, reason?: string) => {
      const decision = decisions.current.get(id);
      decisions.current.delete(id);
      if (!decision) return;
      // Mark it now so it does not flash back while the engine catches up.
      queryClient.setQueryData<Job[]>(["job-engine", "jobs"], (list) => list?.map((job) => (job.id === id ? { ...job, status: decision === "apply" ? "APPLYING" : "SKIPPED" } : job)));
      const job = known.current.find((item) => item.id === id);
      const notes = reason ? [job?.notes, `Skipped: ${reason}`].filter(Boolean).join("\n") : undefined;
      const sent = decision === "apply" ? jobsApi.queueApplications([id]) : jobsApi.updateJob(id, { status: "SKIPPED", ...(notes ? { notes } : {}) });
      sent
        .catch((error: Error) => toast.show({ message: error.message, tone: "error" }))
        .finally(() => Promise.all(JOB_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey }))));
    },
    [queryClient, toast],
  );
  const { heldIds, discard, undo, flush } = useDeferredDiscard<string>(commit);

  useEffect(() => {
    const id = heldIds[0];
    if (!id) return;
    const decision = decisions.current.get(id);
    const title = known.current.find((job) => job.id === id)?.title ?? "job";
    const toastId = toast.show({
      message: decision === "apply" ? `Application queued: ${title}` : `Skipped: ${title}`,
      action: { label: "Undo", icon: Undo2, onClick: undo },
      choices: decision === "skip" ? SKIP_REASONS.map((reason) => ({ label: reason, onClick: () => flush(reason) })) : undefined,
      duration: UNDO_WINDOW_MS,
      // The decision is sent on its own clock, so the toast must not outlive it.
      pauseOnHover: false,
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "z" && (event.ctrlKey || event.metaKey) && !event.shiftKey) {
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      toast.dismiss(toastId);
    };
  }, [heldIds, toast, undo, flush]);

  return {
    isHeld: (job: Job) => heldIds.includes(job.id),
    decide: (job: Job, decision: Decision) => {
      decisions.current.set(job.id, decision);
      discard([job.id]);
    },
  };
}
