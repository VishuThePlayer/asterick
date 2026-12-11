import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api, type Draft, type PublishMode } from "../api";
import { clearEdit } from "./draftEdits";

/**
 * Approves the draft with its current text, then opens X's compose window for the chosen mode. A draft the
 * user edited after approving is approved again with the new text; one already sent is never opened twice.
 */
export function usePublish(draft: Draft, text: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (mode: PublishMode) => {
      if (draft.stage === "posting") throw new Error("This draft was already sent to X.");
      if (draft.stage === "proposed" || text !== draft.text) await api.approve(draft.id, text);
      return api.publish(draft.id, mode);
    },
    onSuccess: (published) => {
      clearEdit(draft.id);
      window.open(published.intent_url, "_blank", "noopener");
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["drafts"] }),
  });
}
