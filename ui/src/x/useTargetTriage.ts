import { useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";

import { api, type FreshPost } from "../api";
import { useToast } from "../ui/Toast";
import { UNDO_WINDOW_MS, useDeferredDiscard } from "./useDeferredDiscard";
import { noteDismissed } from "./useReplyPostedToast";

export const DISMISS_REASONS = ["not my topic", "nothing to add", "bad options", "too late", "sensitive"];

/**
 * Dismissing a reply target: hidden at once and committed after the undo window. A reason can come with the
 * dismissal (the approval card asks first) or from the toast's one-tap reasons. Ctrl/Cmd+Z brings it back.
 */
export function useTargetTriage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const given = useRef<string | undefined>(undefined);
  const commit = useCallback(
    (id: string, reason?: string) => {
      noteDismissed(id);
      void api.dismissFresh(id, reason ?? given.current).finally(() => queryClient.invalidateQueries({ queryKey: ["fresh-posts"] }));
    },
    [queryClient],
  );
  const { heldIds, discard, undo, flush } = useDeferredDiscard<string>(commit);
  useEffect(() => {
    if (heldIds.length === 0) return;
    const reason = given.current;
    const id = toast.show({
      message: reason ? `Post dismissed: ${reason}` : "Post dismissed",
      action: { label: "Undo", icon: Undo2, onClick: undo },
      choices: reason ? undefined : DISMISS_REASONS.map((one) => ({ label: one, onClick: () => flush(one) })),
      duration: UNDO_WINDOW_MS,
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
    isHeld: (post: FreshPost) => heldIds.includes(post.id),
    dismiss: (post: FreshPost, reason?: string) => {
      // Commit whatever was held under its own reason before this one replaces it.
      flush();
      given.current = reason;
      discard([post.id]);
    },
  };
}
