import { useEffect } from "react";
import { Outlet } from "react-router";

import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import type { TabItem } from "../ui/Tabs";
import { pruneEdits } from "./draftEdits";
import { useDrafts, useReviewCount } from "./hooks";
import { StatusLine } from "./StatusLine";
import { useCheckOnFocus } from "./useCheckOnFocus";
import "./x.css";

/** The X Manager workspace: header with tabs, the status line, then whichever tab is open. */
export function XLayout() {
  const waiting = useReviewCount();
  const drafts = useDrafts().data;
  useCheckOnFocus();
  useEffect(() => {
    if (drafts) pruneEdits(drafts);
  }, [drafts]);

  const tabs: TabItem[] = [
    { to: "/x", label: "Suggestions", end: true, count: waiting || undefined },
    { to: "/x/build-in-public", label: "Build in public" },
    { to: "/x/automation", label: "Automation" },
    { to: "/x/posts", label: "Your posts" },
    { to: "/x/setup", label: "Setup" },
  ];

  return (
    <div className="x-layout">
      <WorkspaceHeader title="X Manager" tabs={tabs} />
      <StatusLine />
      <Outlet />
    </div>
  );
}
