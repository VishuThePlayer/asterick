import { useEffect } from "react";

import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import { TabPage } from "../ui/TabPage";
import type { TabItem } from "../ui/Tabs";
import { pruneEdits } from "./draftEdits";
import { useDrafts, useFreshPosts, useReviewCount } from "./hooks";
import { isReady, useSeenInXManager } from "./pilot";
import { PilotHeader } from "./PilotHeader";
import { useCheckOnFocus } from "./useCheckOnFocus";
import "./x.css";

/** The X Manager workspace: the title with the state pill and Stop everything, three tabs, then whichever is open. */
export function XLayout() {
  const needsHim = useReviewCount() ?? 0;
  const ready = (useFreshPosts().data ?? []).filter(isReady).length;
  const drafts = useDrafts().data;
  useCheckOnFocus();
  useSeenInXManager();
  useEffect(() => {
    if (drafts) pruneEdits(drafts);
  }, [drafts]);

  const tabs: TabItem[] = [
    { to: "/x", label: "Today", end: true, count: needsHim + ready || undefined },
    { to: "/x/posts", label: "Posts" },
    { to: "/x/setup", label: "Setup" },
  ];

  return (
    <div className="x-layout">
      <WorkspaceHeader title="X Manager" tabs={tabs} action={<PilotHeader />} />
      <TabPage />
    </div>
  );
}
