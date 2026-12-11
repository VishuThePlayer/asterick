import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "../api";
import { useToast } from "../ui/Toast";

/** What the user can do about a draft that was sent to X: look again, say it is posted or was not, bring back siblings. */
export function usePostActions() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["drafts"] });
  const common = { onSuccess: refresh, onError: (error: Error) => toast.show({ message: error.message, tone: "error" }) };
  return {
    check: useMutation({ mutationFn: api.verify, ...common }),
    markPosted: useMutation({ mutationFn: ({ id, link }: { id: number; link?: string }) => api.markPosted(id, link), ...common }),
    notPosted: useMutation({ mutationFn: ({ id, declined }: { id: number; declined?: string }) => api.notPosted(id, declined), ...common }),
    restore: useMutation({
      mutationFn: api.restoreSiblings,
      ...common,
      onSuccess: ({ restored }) => {
        toast.show({ message: restored === 1 ? "1 version is back in the Queue" : `${restored} versions are back in the Queue` });
        return refresh();
      },
    }),
  };
}
