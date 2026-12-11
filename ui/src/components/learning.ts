import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { api, type SyncRun, type SyncStatus } from "../api";
import { useToast } from "../ui/Toast";

export function useLearningSync() {
  return useQuery({ queryKey: ["learning-sync"], queryFn: api.learningSync });
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** What a finished run did, as one sentence without the time. */
export function outcomeText(run: SyncRun, status: SyncStatus): string {
  switch (run.outcome) {
    case "learned": {
      const learned = run.rules_added > 0 ? `Learned ${plural(run.rules_added, "rule")}` : "Updated your rules";
      const live = run.rules_promoted > 0 ? `, ${run.rules_promoted} now live` : "";
      const retired = run.rules_retired > 0 ? `, retired ${run.rules_retired}` : "";
      return learned + live + retired;
    }
    case "no_changes":
      return `Reviewed ${plural(run.reviewed, "decision")}, no changes`;
    case "waiting":
      return waitingText(status);
    case "failed":
      return `Failed: ${run.error ?? "unknown error"}`;
  }
}

/** Why nothing was reviewed. */
export function waitingText(status: SyncStatus): string {
  const needed = status.min_events - status.pending;
  if (status.pending === 0) return "Nothing new since the last review; reviews after 10 approvals, edits, discards or posts";
  return needed > 0
    ? `${status.pending} of ${status.min_events} draft choices since the last review; it reviews at ${status.min_events}`
    : `${plural(status.pending, "draft choice")} ready to review`;
}

// When the user last pressed "Learn now", so the toast fires for their run and not for automatic ones.
let manualSince: number | null = null;

/** Starts a run by hand. Below the minimum number of decisions it only refreshes the stats lessons. */
export function useLearnNow() {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: () => {
      manualSince = Date.now();
      return api.learnNow();
    },
    onSuccess: (status) => {
      if (status.already_running) manualSince = null;
      queryClient.setQueryData(["learning-sync"], status);
    },
    onError: (error) => {
      manualSince = null;
      toast.show({ message: error.message, tone: "error" });
    },
  });
}

/** One toast when a run the user started ends. Automatic runs never toast: they post a row to the stream. */
export function useLearningToasts() {
  const status = useLearningSync().data;
  const toast = useToast();
  const announced = useRef<string | null>(null);

  useEffect(() => {
    const last = status?.last;
    if (!status || status.run || !last || manualSince === null) return;
    if (new Date(last.finished_at).getTime() < manualSince || announced.current === last.finished_at) return;
    announced.current = last.finished_at;
    manualSince = null;
    const message = last.outcome === "waiting" ? `${waitingText(status)}. Stats lessons refreshed.` : outcomeText(last, status);
    toast.show({ message, tone: last.outcome === "failed" ? "error" : "default" });
  }, [status, toast]);
}
