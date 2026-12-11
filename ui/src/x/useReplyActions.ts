import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "../api";
import { useToast } from "../ui/Toast";

/** What the user can do about a reply sent from a suggestion: look again, say it is on X, or that it is not. */
export function useReplyActions(postId: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const common = {
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["fresh-posts"] }),
    onError: (error: Error) => toast.show({ message: error.message, tone: "error" }),
  };
  return {
    /** Looks for a reply that may already be there, including one sent before Asterick was watching. */
    check: useMutation({ mutationFn: () => api.checkReply(postId), ...common }),
    verify: useMutation({ mutationFn: api.verifyReply, ...common }),
    posted: useMutation({ mutationFn: ({ attempt, link }: { attempt: number; link?: string }) => api.replyPosted(attempt, link), ...common }),
    notPosted: useMutation({ mutationFn: ({ attempt, declined }: { attempt: number; declined?: string }) => api.replyNotPosted(attempt, declined), ...common }),
  };
}
