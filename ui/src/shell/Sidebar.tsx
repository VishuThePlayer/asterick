import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AtSign, Briefcase, FolderGit2, Library, Moon, PanelLeftClose, Search, Settings, SquarePen, Sun, Trash2 } from "lucide-react";
import { useTheme } from "next-themes";
import { useState, useSyncExternalStore } from "react";
import { NavLink, useMatch, useNavigate } from "react-router";

import { api, type SystemSnapshot } from "../api";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { StatusDot, type Status } from "../ui/Status";
import { Tooltip } from "../ui/Tooltip";
import { isToDecide, useEngineHealth, useJobs } from "../jobs/hooks";
import { useReviewCount, useServiceStatus } from "../x/hooks";
import { emit, OPEN_PALETTE_EVENT } from "./events";
import { useNeedsYouCount } from "./useNeedsYou";
import { WorkingOn } from "./WorkingOn";

// The theme is only known in the browser, so the server-less first render assumes dark.
const subscribeNever = () => () => {};
function useIsDark(): boolean {
  const mounted = useSyncExternalStore(subscribeNever, () => true, () => false);
  return useTheme().resolvedTheme !== "light" || !mounted;
}

type Props = { open: boolean; onClose: () => void };

export function Sidebar({ open, onClose }: Props) {
  const { setTheme } = useTheme();
  const isDark = useIsDark();
  const waiting = useReviewCount() ?? 0;
  const needsYou = useNeedsYouCount();
  const jobsToDecide = (useJobs().data ?? []).filter(isToDecide).length;
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.sessions });
  const recents = sessions.data?.filter((session) => (session.kind ?? "chat") === "chat") ?? [];

  // Narrow screens show the sidebar as an overlay, so picking something should close it.
  const closeOnNarrow = () => {
    if (!window.matchMedia("(min-width: 1024px)").matches) onClose();
  };

  return (
    <aside className="sidebar" data-open={open} aria-label="Sidebar" inert={!open}>
      <div className="sidebar-top">
        <span className="brand"><span className="brand-mark" aria-hidden="true">*</span>Asterick</span>
        <IconButton icon={PanelLeftClose} label="Collapse sidebar" onClick={onClose} />
      </div>

      <nav className="sidebar-nav" aria-label="Main" onClick={closeOnNarrow}>
        <NavLink to="/" end className="nav-item">
          <SquarePen aria-hidden="true" /> New chat
        </NavLink>
        <button type="button" className="nav-item" aria-keyshortcuts="Control+K Meta+K" onClick={() => emit(OPEN_PALETTE_EVENT)}>
          <Search aria-hidden="true" /> Search <kbd>Ctrl K</kbd>
        </button>
        <NavLink to="/skills" className="nav-item">
          <Library aria-hidden="true" /> Skills
        </NavLink>
        <NavLink to="/projects" className="nav-item">
          <FolderGit2 aria-hidden="true" /> Projects
        </NavLink>
      </nav>

      <nav className="sidebar-nav" aria-label="Workspaces" onClick={closeOnNarrow}>
        <h2 className="section-label">Workspaces</h2>
        <NavLink to="/x" className="nav-item">
          <AtSign aria-hidden="true" /> X Manager
          {waiting > 0 && <Badge count={waiting} label={`${waiting} to review`} />}
        </NavLink>
        <NavLink to="/jobs" className="nav-item">
          <Briefcase aria-hidden="true" /> Job Manager
          {needsYou > 0 ? <Badge count={needsYou} tone="attention" label={`${needsYou} need you`} /> : jobsToDecide > 0 && <Badge count={jobsToDecide} label={`${jobsToDecide} jobs to decide`} />}
        </NavLink>
      </nav>

      <div className="recents">
        <h2 className="section-label">Recents</h2>
        <ul onClick={closeOnNarrow}>
          {recents.map((session) => (
            <RecentItem key={session.id} id={session.id} title={session.title} />
          ))}
        </ul>
        {sessions.data && recents.length === 0 && <p className="quiet recents-empty">No chats yet.</p>}
      </div>

      <div className="sidebar-footer" onClick={closeOnNarrow}>
        <WorkingOn />
        <ServiceDots />
        <div className="sidebar-bottom">
          <NavLink to="/settings" className="nav-item">
            <Settings aria-hidden="true" /> Settings
          </NavLink>
          <IconButton icon={isDark ? Sun : Moon} label={isDark ? "Switch to light theme" : "Switch to dark theme"} onClick={() => setTheme(isDark ? "light" : "dark")} />
        </div>
      </div>
    </aside>
  );
}

/**
 * Model and Bridge come from the server and the job engine from its own health check. A service that is up is not
 * listed: one quiet line says all is well, and only what is down gets its own line. Each opens System in Settings.
 */
function ServiceDots() {
  const status = useServiceStatus();
  const engine = useEngineHealth();
  const system = useQuery({ queryKey: ["system"], queryFn: api.system, refetchInterval: 10_000, retry: false });
  const known = (up: boolean | undefined): Status => (up === undefined ? "unknown" : up ? "done" : "failed");
  const services: { label: string; status: Status; extra?: string }[] = [
    { label: "Model", status: known(status.data?.model), extra: modelReadout(system.data) },
    { label: "Bridge", status: known(status.data?.bridge) },
    { label: "Job engine", status: engine.isError ? "failed" : engine.data ? "done" : "unknown" },
  ];
  const down = services.filter((service) => service.status === "failed");
  const summary = services.map((service) => `${service.label}: ${STATE_WORD[service.status] ?? service.status}${service.extra ? ` (${service.extra})` : ""}`).join(" · ");
  return (
    <ul className="service-dots" aria-label="Services">
      {down.map((service) => (
        <li key={service.label}>
          <Tooltip label={summary}>
            <NavLink to="/settings#system" className="service-dot" data-down="true" aria-label={`${service.label}: not connected`}>
              <StatusDot status="failed" />
              {service.label} is not connected
            </NavLink>
          </Tooltip>
        </li>
      ))}
      {down.length === 0 && (
        <li>
          <Tooltip label={summary}>
            <NavLink to="/settings#system" className="service-dot" aria-label={summary}>
              <StatusDot status={services.every((service) => service.status === "done") ? "done" : "unknown"} />
              {services.every((service) => service.status === "done") ? "Services connected" : "Checking services…"}
            </NavLink>
          </Tooltip>
        </li>
      )}
    </ul>
  );
}

const STATE_WORD: Partial<Record<Status, string>> = { done: "connected", failed: "not connected", unknown: "not reported yet" };

/** "58 °C · 29 tok/s", with whichever of the two is known. */
function modelReadout(system: SystemSnapshot | undefined): string | undefined {
  if (!system) return undefined;
  const speed = system.model.tok_s ?? system.model.last_tok_s;
  const parts = [system.gpu.temp_c === null ? null : `${system.gpu.temp_c} °C`, speed === null ? null : `${Math.round(speed)} tok/s`];
  return parts.filter(Boolean).join(" · ") || undefined;
}

function RecentItem({ id, title }: { id: number; title: string | null }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const active = useMatch(`/c/${id}`);
  const remove = useMutation({
    mutationFn: () => api.deleteSession(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      if (active) void navigate("/");
    },
  });
  const name = title?.trim() || `Chat ${id}`;
  // Deleting is permanent, so it takes a second, deliberate click.
  const [confirming, setConfirming] = useState(false);

  return (
    <li className="recent">
      <NavLink to={`/c/${id}`} className="nav-item" title={name}>
        <span className="truncate">{name}</span>
      </NavLink>
      <span className="recent-delete" data-armed={confirming || undefined}>
        {confirming ? (
          <Button size="sm" variant="danger" aria-label={`Confirm deleting ${name}`} loading={remove.isPending} onClick={() => remove.mutate()} onBlur={() => setConfirming(false)} autoFocus>
            Delete?
          </Button>
        ) : (
          <IconButton icon={Trash2} label={`Delete ${name}`} size="sm" onClick={() => setConfirming(true)} />
        )}
      </span>
    </li>
  );
}
