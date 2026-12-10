import { Outlet } from "react-router";

import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import type { TabItem } from "../ui/Tabs";
import { DraftNextButton } from "./DraftNextButton";
import { useMyPosts, useRules, useWaitingCount } from "./hooks";
import { TodayBrief } from "./TodayBrief";
import "./x.css";

/** The X Manager workspace: header with tabs, the strip, then whichever tab is open. */
export function XLayout() {
  const waiting = useWaitingCount();
  const posts = useMyPosts();
  const noticed = (useRules().data ?? []).filter((rule) => rule.status === "candidate").length;

  const tabs: TabItem[] = [
    { to: "/x", label: "Stream", end: true },
    { to: "/x/queue", label: "Queue", count: waiting },
    { to: "/x/replies", label: "Replies" },
    { to: "/x/performance", label: "Performance", count: posts.data?.length },
    { to: "/x/learned", label: "Learned", count: noticed },
  ];

  return (
    <div className="x-layout">
      <WorkspaceHeader title="X Manager" tabs={tabs} action={<DraftNextButton />} />
      <TodayBrief />
      <Outlet />
    </div>
  );
}
