import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { api, type SyncRun } from "../api";
import { useToast } from "../ui/Toast";

export function useLearningSync() {
  return useQuery({ queryKey: ["learning-sync"], queryFn: api.learningSync });
}

/** What a finished run did, as the server said it. Runs from before learner v3 have no sentence. */
export function outcomeText(run: SyncRun): string {
  if (run.summary) return run.summary;
  if (run.outcome === "failed") return `Failed: ${run.error ?? "unknown error"}`;
  return run.outcome === "learned" ? "Updated your rules" : "No changes";
}

// When the user last pressed "Learn now", so the toast fires for their run and not for automatic ones.
let manualSince: number | null = null;

/** Starts a run by hand. */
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
    toast.show({ message: outcomeText(last), tone: last.outcome === "failed" ? "error" : "default" });
  }, [status, toast]);
}
