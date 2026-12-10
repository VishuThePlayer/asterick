import { Link, Outlet } from "react-router";

import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import { buttonClass } from "../ui/Button";
import { StatStrip } from "../ui/StatStrip";
import type { TabItem } from "../ui/Tabs";
import { appliedThisWeek, isApproval, isLive, isToDecide, isToday, useJobs, usePending, useRuns } from "./hooks";
import "./jobs.css";
import { useNeedsYou } from "./needsYou";

/** The Job Manager workspace: header with tabs, the strip, then whichever tab is open. */
export function JobsLayout() {
  const jobs = useJobs().data ?? [];
  const runs = useRuns().data ?? [];
  const approvals = usePending().filter(isApproval).length;
  const waitingOnYou = useNeedsYou().length;
  const live = runs.filter(isLive).length;

  const tabs: TabItem[] = [
    { to: "/jobs", label: "Stream", end: true },
    { to: "/jobs/queue", label: "Queue", count: approvals + jobs.filter(isToDecide).length },
    { to: "/jobs/jobs", label: "Jobs" },
    { to: "/jobs/tracker", label: "Tracker" },
    { to: "/jobs/runs", label: "Runs", count: live },
    { to: "/jobs/profile", label: "Profile" },
    { to: "/jobs/learned", label: "Learned" },
  ];

  return (
    <div className="workspace">
      <WorkspaceHeader title="Job Manager" tabs={tabs} action={<Link to="/jobs/jobs" className={buttonClass({ variant: "primary" })}>Find jobs</Link>} />
      <StatStrip
        label="Job Manager today"
        items={[
          { label: "new today", value: jobs.filter((job) => isToday(job.firstSeenAt) && job.fit?.verdict !== "skip").length, to: "/jobs/jobs" },
          { label: "waiting on you", value: waitingOnYou, to: "/inbox" },
          { label: "applied this week", value: appliedThisWeek(jobs, runs).length, to: "/jobs/tracker" },
          { label: "runs live", value: live, to: "/jobs/runs" },
        ]}
      />
      <Outlet />
    </div>
  );
}
