import { ArrowUpRight } from "lucide-react";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";

import type { DraftStage } from "../api";
import { useToast } from "../ui/Toast";
import { useDrafts } from "./hooks";

/** Says so when a post is confirmed while the user is somewhere other than the Queue, where its row would show. */
export function usePostedToast() {
  const drafts = useDrafts().data;
  const toast = useToast();
  const { pathname } = useLocation();
  const stages = useRef<Map<number, DraftStage> | null>(null);

  useEffect(() => {
    if (!drafts) return;
    const before = stages.current;
    stages.current = new Map(drafts.map((draft) => [draft.id, draft.stage]));
    if (!before || pathname === "/x/queue") return;
    for (const draft of drafts) {
      const was = before.get(draft.id);
      if (draft.stage !== "posted" || !was || was === "posted") continue;
      const url = draft.publish?.post_url;
      toast.show({
        message: `Posted: ${draft.text.split("\n")[0]}`,
        action: url ? { label: "View on X", icon: ArrowUpRight, onClick: () => void window.open(url, "_blank", "noopener") } : undefined,
      });
    }
  }, [drafts, pathname, toast]);
}
