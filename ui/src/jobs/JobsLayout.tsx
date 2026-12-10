import { Briefcase } from "lucide-react";
import { Outlet } from "react-router";

import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import type { TabItem } from "../ui/Tabs";

const TABS: TabItem[] = [
  { to: "/jobs", label: "Stream", end: true },
  { to: "/jobs/queue", label: "Queue" },
  { to: "/jobs/jobs", label: "Jobs" },
  { to: "/jobs/tracker", label: "Tracker" },
  { to: "/jobs/runs", label: "Runs" },
  { to: "/jobs/profile", label: "Profile" },
  { to: "/jobs/learned", label: "Learned" },
];

/** The Job Manager workspace. Its header is in place; the screens behind the tabs are not built yet. */
export function JobsLayout() {
  return (
    <div className="workspace">
      <WorkspaceHeader title="Job Manager" tabs={TABS} action={<Button variant="primary" disabled title="The job engine is not built yet">Find jobs</Button>} />
      <Outlet />
    </div>
  );
}

export function JobsPending() {
  return (
    <div className="scroll">
      <div className="column">
        <EmptyState icon={Briefcase} title="The Job Manager is being built.">
          Matches, applications and runs will show up here once the job engine is connected.
        </EmptyState>
      </div>
    </div>
  );
}
