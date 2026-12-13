import { Link } from "react-router";

import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import { buttonClass } from "../ui/Button";
import { StatStrip, type StatItem } from "../ui/StatStrip";
import { TabPage } from "../ui/TabPage";
import type { TabItem } from "../ui/Tabs";
import { appliedThisWeek, isLive, isToDecide, isToday, useJobs, useRuns } from "./hooks";
import "./jobs.css";
import { useNeedsYou } from "./needsYou";

/** The Job Manager workspace: header with tabs, the strip, then whichever tab is open. */
export function JobsLayout() {
  const jobs = useJobs().data ?? [];
  const runs = useRuns().data ?? [];
  const waitingOnYou = useNeedsYou().length;
  const live = runs.filter(isLive).length;
  const figures = useJobsFigures();

  const tabs: TabItem[] = [
    { to: "/jobs", label: "Queue", count: waitingOnYou + jobs.filter(isToDecide).length, end: true },
    { to: "/jobs/jobs", label: "Jobs" },
    { to: "/jobs/tracker", label: "Tracker" },
    { to: "/jobs/runs", label: "Runs", count: live },
    { to: "/jobs/profile", label: "Profile" },
  ];

  return (
    <div className="workspace">
      {/* One strip, in one place on every tab, inside the header so it shares its edges (A-15). */}
      <WorkspaceHeader title="Job Manager" tabs={tabs} action={<Link to="/jobs/jobs" className={buttonClass()}>Find jobs</Link>} strip={<StatStrip label="Job Manager today" items={figures} />} />
      <TabPage />
    </div>
  );
}

/** The strip's figures, under the header on every tab. They count what the Queue's segments and the sidebar's badge
 *  count, in the same words: "need you" is the Needs you segment plus approvals, "to decide" the jobs to decide. */
export function useJobsFigures(): StatItem[] {
  const jobs = useJobs().data ?? [];
  const runs = useRuns().data ?? [];
  const waitingOnYou = useNeedsYou().length;
  const live = runs.filter(isLive).length;
  return [
    { label: "new today", value: jobs.filter((job) => isToday(job.firstSeenAt) && job.fit?.verdict !== "skip").length, to: "/jobs/jobs" },
    { label: "need you", value: waitingOnYou, to: "/jobs", tone: "attention" },
    { label: "to decide", value: jobs.filter(isToDecide).length, to: "/jobs" },
    { label: "applied this week", value: appliedThisWeek(jobs, runs).length, to: "/jobs/tracker" },
    { label: live === 1 ? "run live" : "runs live", value: live, to: "/jobs/runs", tone: "live" },
  ];
}
