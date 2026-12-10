import { LoaderCircle, Sparkles } from "lucide-react";
import { NavLink, Outlet } from "react-router";

import { api } from "../api";
import { useEngineRun, useEngineRunning, useWaitingCount } from "./hooks";
import { TodayBrief } from "./TodayBrief";

const TABS = [
  { to: "/x", label: "Stream", end: true },
  { to: "/x/queue", label: "Queue", end: false },
  { to: "/x/replies", label: "Replies", end: false },
  { to: "/x/performance", label: "Performance", end: false },
  { to: "/x/learned", label: "Learned", end: false },
];

/** The X Manager workspace: header with tabs, then whichever tab is open. */
export function XLayout() {
  const waiting = useWaitingCount();
  // Lives in the header so a run keeps its pending state while the user moves between tabs.
  const next = useEngineRun(api.draftNext);
  const running = useEngineRunning();

  return (
    <div className="x-layout">
      <header className="x-header">
        <div className="x-title">
          <h1>X Manager</h1>
          <button type="button" className="primary-btn" disabled={running} onClick={() => next.mutate()}>
            {running ? <LoaderCircle className="spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
            {running ? "Drafting, this takes a few minutes" : "Draft next story"}
          </button>
        </div>
        <nav className="tabs" aria-label="X Manager">
          {TABS.map((tab) => (
            <NavLink key={tab.to} to={tab.to} end={tab.end} className="tab">
              {tab.label}
              {tab.to === "/x/queue" && waiting > 0 && <span className="badge">{waiting}</span>}
            </NavLink>
          ))}
        </nav>
        {next.error && <p className="error">{next.error.message}</p>}
        {next.data?.skipped && <p className="quiet">{next.data.skipped}</p>}
      </header>
      <TodayBrief />
      <Outlet />
    </div>
  );
}
