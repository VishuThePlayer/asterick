import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api, type Draft, type PublishMode } from "../api";

/** Approves a proposed draft with its current text, then opens X's compose window for the chosen mode. */
export function usePublish(draft: Draft, text: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (mode: PublishMode) => {
      if (draft.status === "proposed") await api.approve(draft.id, text);
      return api.publish(draft.id, mode);
    },
    onSuccess: (published) => window.open(published.intent_url, "_blank", "noopener"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["drafts"] }),
  });
}
