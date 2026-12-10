import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { api, type Draft } from "../api";
import { UndoToast } from "./UndoToast";
import { useDeferredDiscard } from "./useDeferredDiscard";

/** Shared by the stream and the queue: hides the held drafts, shows the undo toast, rejects on expiry. */
export function useDraftTriage() {
  const queryClient = useQueryClient();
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

  return {
    isHeld: (draft: Draft) => heldIds.includes(draft.id),
    discard: (...drafts: Draft[]) => discard(drafts.map((draft) => draft.id)),
    /** For bulk clean-ups that already had their own confirmation: no undo window. */
    rejectNow: (drafts: Draft[], reason: string) => drafts.forEach((draft) => commit(draft.id, reason)),
    toast: <UndoToast count={heldIds.length} onUndo={undo} onReason={flush} />,
  };
}
