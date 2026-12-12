import { CheckCheck, Inbox, Play } from "lucide-react";
import { Navigate, NavLink, Outlet, Route, Routes } from "react-router";

import { useServerEvents } from "../shell/serverEvents";
import { Badge } from "../ui/Badge";
import { ContextPanelHost, ContextPanelProvider } from "../ui/ContextPanel";
import { ToastViewport } from "../ui/Toast";
import { isApproval, isLive, usePending, useRuns } from "../jobs/hooks";
import "../jobs/jobs.css";
import { QueuePage } from "../jobs/QueuePage";
import { RunsPage } from "../jobs/RunsPage";
import { useReviewCount } from "../x/hooks";
import { PilotHeader } from "../x/PilotHeader";
import { useSeenInXManager } from "../x/pilot";
import { Today } from "../x/Today";
import { useCheckOnFocus } from "../x/useCheckOnFocus";
import { usePostedToast } from "../x/usePostedToast";
import { useReplyPostedToast } from "../x/useReplyPostedToast";
import "../x/x.css";
import "./phone.css";

/** What a paired phone gets: X Manager's Today, job approvals and the runs, on the pages the laptop has. */
export function PhoneApp() {
  return (
    <Routes>
      <Route element={<PhoneShell />}>
        <Route index element={<PhoneToday />} />
        <Route path="fresh" element={<Navigate to="/" replace />} />
        <Route path="approvals" element={<QueuePage />} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

/** Today with the state pill and Stop everything above it, since the phone has no workspace header. */
function PhoneToday() {
  useSeenInXManager();
  return (
    <>
      <div className="phone-pilot">
        <PilotHeader />
      </div>
      <Today />
    </>
  );
}

function PhoneShell() {
  useServerEvents();
  useCheckOnFocus();
  usePostedToast();
  useReplyPostedToast();
  const waiting = useReviewCount() ?? 0;
  const approvals = usePending().filter(isApproval).length;
  const live = (useRuns().data ?? []).filter(isLive).length;

  const tabs = [
    { to: "/", label: "Today", icon: Inbox, count: waiting, end: true },
    { to: "/approvals", label: "Approvals", icon: CheckCheck, count: approvals, end: false },
    { to: "/runs", label: "Runs", icon: Play, count: live, end: false },
  ];

  return (
    <ContextPanelProvider>
      <div className="phone">
        <div className="phone-main">
          <Outlet />
          <ToastViewport />
        </div>
        <nav className="phone-tabs" aria-label="Phone">
          {tabs.map(({ to, label, icon: Icon, count, end }) => (
            <NavLink key={to} to={to} end={end} className="phone-tab">
              <Icon aria-hidden="true" />
              <span>{label}</span>
              {count > 0 && <Badge count={count} tone="attention" label={`${count} ${label}`} />}
            </NavLink>
          ))}
        </nav>
        <ContextPanelHost />
      </div>
    </ContextPanelProvider>
  );
}
