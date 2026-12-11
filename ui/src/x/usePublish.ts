import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api, type Draft, type Publication, type PublishMode } from "../api";
import { useToast } from "../ui/Toast";
import { clearEdit } from "./draftEdits";

const FALLBACK_MESSAGE = "Opened X's compose window — press Post there";

/** What the user is told after the server opened X for them. */
function openedMessage(published: Publication, draft: Draft): string {
  if (published.kind === "awaiting_user") return FALLBACK_MESSAGE;
  if (published.gif_attached) return "Opened on X with the GIF attached — press Post there";
  return draft.media_kind === "gif"
    ? `Opened on X, but the GIF is missing (${published.note}) — press Post there`
    : "Opened on X — press Post there";
}

/**
 * Approves the draft with its current text, then has X's compose window opened for the chosen mode: by Comma
 * when it is connected, else by a link opened here. A draft the user edited after approving is approved again
 * with the new text; one already sent is never opened twice.
 */
export function usePublish(draft: Draft, text: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async (mode: PublishMode) => {
      if (draft.stage === "posting") throw new Error("This draft was already sent to X.");
      if (draft.stage === "proposed" || text !== draft.text) await api.approve(draft.id, text);
      return api.publish(draft.id, mode);
    },
    onSuccess: (published) => {
      clearEdit(draft.id);
      if (published.kind === "awaiting_user") window.open(published.intent_url, "_blank", "noopener");
      toast.show({ message: openedMessage(published, draft), duration: 8000 });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["drafts"] }),
  });
}
