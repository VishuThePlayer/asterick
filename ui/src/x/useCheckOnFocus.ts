import { useEffect } from "react";

import { api } from "../api";
import { useDrafts, useFreshPosts } from "./hooks";

/** The user has usually just come back from the composer, so this is the check most likely to find the post or reply. */
export function useCheckOnFocus() {
  const drafts = useDrafts().data;
  const fresh = useFreshPosts().data;
  useEffect(() => {
    const posting = (drafts ?? []).filter((draft) => draft.stage === "posting");
    const replying = (fresh ?? []).flatMap((post) => (post.reply?.stage === "posting" ? [post.reply.id] : []));
    if (posting.length === 0 && replying.length === 0) return;
    const onFocus = () => {
      if (document.visibilityState === "hidden") return;
      // A check that fails is retried on the next focus; nothing to say about it.
      for (const draft of posting) api.verify(draft.id).catch(() => undefined);
      for (const attempt of replying) api.verifyReply(attempt).catch(() => undefined);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [drafts, fresh]);
}
