import { useEffect } from "react";

import { api } from "../api";
import { useDrafts } from "./hooks";

/** The user has usually just come back from the composer, so this is the check most likely to find the post. */
export function useCheckOnFocus() {
  const drafts = useDrafts().data;
  useEffect(() => {
    const posting = (drafts ?? []).filter((draft) => draft.stage === "posting");
    if (posting.length === 0) return;
    const onFocus = () => {
      if (document.visibilityState === "hidden") return;
      for (const draft of posting) void api.verify(draft.id);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [drafts]);
}
