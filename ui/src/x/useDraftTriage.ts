import { useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useCallback, useEffect } from "react";

import { api, type Draft } from "../api";
import { useToast } from "../ui/Toast";
import { UNDO_WINDOW_MS, useDeferredDiscard } from "./useDeferredDiscard";

const REJECT_REASONS = ["generic", "wrong fact", "not my voice", "no context", "boring", "stale"];

/**
 * Shared by the stream and the queue: hides the held drafts, offers Undo (also Ctrl/Cmd+Z) and one-tap reasons
 * in a toast, and rejects when the window closes.
 */
export function useDraftTriage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const commit = useCallback(
    (id: number, reason?: string) => {
      // Mark it rejected now so it doesn't flash back while the server catches up.
      queryClient.setQueryData<Draft[]>(["drafts"], (drafts) => drafts?.map((draft) => (draft.id === id ? { ...draft, status: "rejected" } : draft)));
      void api.reject(id, reason).finally(() => {
        void queryClient.invalidateQueries({ queryKey: ["drafts"] });
        void queryClient.invalidateQueries({ queryKey: ["x-feed"] });
      });
    },
    [queryClient],
  );
  const { heldIds, discard, undo, flush } = useDeferredDiscard(commit);

  useEffect(() => {
    if (heldIds.length === 0) return;
    const id = toast.show({
      message: heldIds.length > 1 ? `${heldIds.length} drafts discarded` : "Draft discarded",
      action: { label: "Undo", icon: Undo2, onClick: undo },
      choices: REJECT_REASONS.map((reason) => ({ label: reason, onClick: () => flush(reason) })),
      duration: UNDO_WINDOW_MS,
      // The discard commits on its own clock, so the toast must not outlive it.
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
      toast.dismiss(id);
    };
  }, [heldIds, toast, undo, flush]);

  return {
    isHeld: (draft: Draft) => heldIds.includes(draft.id),
    discard: (...drafts: Draft[]) => discard(drafts.map((draft) => draft.id)),
    /** For bulk clean-ups that already had their own confirmation: no undo window. */
    rejectNow: (drafts: Draft[], reason: string) => drafts.forEach((draft) => commit(draft.id, reason)),
  };
}
