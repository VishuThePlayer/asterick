import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AtSign, Briefcase, FolderGit2, Library, PanelLeftClose, PanelLeftOpen, Search, Settings, SquarePen, Trash2 } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { useTheme } from "next-themes";
import { useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { NavLink, useMatch, useNavigate } from "react-router";

import { api, type SystemSnapshot } from "../api";
import { Kbd } from "../kit/affect/Kbd";
import { Collapsible, RailItem } from "../kit/board/SidebarRail";
import { ThemeIcon } from "../kit/kobra/ThemeIcon";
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

type Props = {
  open: boolean;
  /** Wide screens keep a rail of icons when it is closed; narrow ones hide it and show it as an overlay. */
  wide: boolean;
  onOpen: () => void;
  onClose: () => void;
};

export function Sidebar({ open, wide, onOpen, onClose }: Props) {
  const { setTheme } = useTheme();
  const isDark = useIsDark();
  const rail = wide && !open;
  const waiting = useReviewCount() ?? 0;
  const needsYou = useNeedsYouCount();
  const jobsToDecide = (useJobs().data ?? []).filter(isToDecide).length;
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.sessions });
  const recents = sessions.data?.filter((session) => (session.kind ?? "chat") === "chat") ?? [];

  // Narrow screens show the sidebar as an overlay, so picking something should close it.
  const closeOnNarrow = () => {
    if (!wide) onClose();
  };
  const jobsName = needsYou > 0 ? `${needsYou} need you` : jobsToDecide > 0 ? `${jobsToDecide} jobs to decide` : null;
  const themeLabel = isDark ? "Switch to light theme" : "Switch to dark theme";

  return (
    <aside className="sidebar" data-open={open} data-rail={rail || undefined} aria-label="Sidebar" inert={!open && !wide}>
      <LayoutGroup id="sidebar">
        <div className="sidebar-top">
          <Collapsible collapsed={rail}>
            <span className="brand"><span className="brand-mark" aria-hidden="true">*</span>Asterick</span>
          </Collapsible>
          <IconButton icon={rail ? PanelLeftOpen : PanelLeftClose} label={rail ? "Open sidebar" : "Collapse sidebar"} aria-expanded={!rail} onClick={rail ? onOpen : onClose} />
        </div>

        <nav className="sidebar-nav" aria-label="Main" onClick={closeOnNarrow}>
          <Tip label="New chat" rail={rail}>
            <RailItem to="/" end icon={SquarePen} label="New chat" collapsed={rail} />
          </Tip>
          <Tip label="Search (Ctrl K)" rail={rail}>
            <RailItem icon={Search} label="Search" collapsed={rail} keyshortcuts="Control+K Meta+K" trailing={<Kbd keys={["mod", "K"]} size="md" />} onClick={() => emit(OPEN_PALETTE_EVENT)} />
          </Tip>
          <Tip label="Skills" rail={rail}>
            <RailItem to="/skills" icon={Library} label="Skills" collapsed={rail} />
          </Tip>
          <Tip label="Projects" rail={rail}>
            <RailItem to="/projects" icon={FolderGit2} label="Projects" collapsed={rail} />
          </Tip>
        </nav>

        <nav className="sidebar-nav" aria-label="Workspaces" onClick={closeOnNarrow}>
          <h2 className="section-label">
            <Collapsible collapsed={rail}>Workspaces</Collapsible>
          </h2>
          <Tip label={waiting > 0 ? `X Manager: ${waiting} to review` : "X Manager"} rail={rail}>
            <RailItem
              to="/x"
              icon={AtSign}
              label="X Manager"
              name={waiting > 0 ? `X Manager, ${waiting} to review` : undefined}
              collapsed={rail}
              mark={waiting > 0 ? "neutral" : null}
              trailing={waiting > 0 && <Badge count={waiting} label={`${waiting} to review`} />}
            />
          </Tip>
          <Tip label={jobsName ? `Job Manager: ${jobsName}` : "Job Manager"} rail={rail}>
            <RailItem
              to="/jobs"
              icon={Briefcase}
              label="Job Manager"
              name={jobsName ? `Job Manager, ${jobsName}` : undefined}
              collapsed={rail}
              mark={needsYou > 0 ? "attention" : jobsToDecide > 0 ? "neutral" : null}
              trailing={needsYou > 0 ? <Badge count={needsYou} tone="attention" label={`${needsYou} need you`} /> : jobsToDecide > 0 && <Badge count={jobsToDecide} label={`${jobsToDecide} jobs to decide`} />}
            />
          </Tip>
        </nav>

        <div className="recents" inert={rail}>
          {/* With no chat there is nothing to list: the heading goes too. */}
          {!(sessions.data && recents.length === 0) && <h2 className="section-label">Recents</h2>}
          <motion.ul layoutScroll className="recents-list" onClick={closeOnNarrow}>
            {recents.map((session) => (
              <RecentItem key={session.id} id={session.id} title={session.title} />
            ))}
          </motion.ul>
          {sessions.isPending && (
            <div className="recents-loading" aria-busy="true" aria-label="Loading chats">
              {[62, 84, 48].map((width, row) => (
                <span key={width} className="skeleton" style={{ width: `${width}%`, height: 10, "--index": row } as CSSProperties} aria-hidden="true" />
              ))}
            </div>
          )}
        </div>

        <div className="sidebar-footer" onClick={closeOnNarrow}>
          <WorkingOn rail={rail} />
          <ServiceLine rail={rail} />
          <div className="sidebar-bottom">
            <Tip label="Settings" rail={rail}>
              <RailItem to="/settings" icon={Settings} label="Settings" collapsed={rail} />
            </Tip>
            <span className="theme-toggle">
              <Tooltip label={themeLabel} side={rail ? "right" : "top"}>
                <button type="button" className="icon-btn icon-btn-md" aria-label={themeLabel} onClick={() => setTheme(isDark ? "light" : "dark")}>
                  <ThemeIcon dark={!isDark} />
                </button>
              </Tooltip>
            </span>
          </div>
        </div>
      </LayoutGroup>
    </aside>
  );
}

/** In the rail a row has no words, so its name comes as a tooltip beside it. With the words on screen it has none. */
function Tip({ label, rail, children }: { label: string; rail: boolean; children: ReactNode }) {
  return (
    <Tooltip label={label} side="right" disabled={!rail}>
      {children}
    </Tooltip>
  );
}

/**
 * Model and Bridge come from the server and the job engine from its own health check. A service that is up is not
 * listed: one quiet line says all is well, and only what is down gets its own line. Each opens System in Settings.
 */
function ServiceLine({ rail }: { rail: boolean }) {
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
  const allUp = services.every((service) => service.status === "done");
  const summary = services.map((service) => `${service.label}: ${STATE_WORD[service.status] ?? service.status}${service.extra ? ` (${service.extra})` : ""}`).join(" · ");
  return (
    <ul className="service-lines" aria-label="Services">
      {down.map((service) => (
        <li key={service.label}>
          <Tooltip label={summary} side={rail ? "right" : "top"}>
            <NavLink to="/settings#system" className="service-line" data-down="true" aria-label={`${service.label}: not connected`}>
              <span className="service-mark"><StatusDot status="failed" /></span>
              <Collapsible collapsed={rail}><span className="truncate">{service.label} is not connected</span></Collapsible>
            </NavLink>
          </Tooltip>
        </li>
      ))}
      {down.length === 0 && (
        <li>
          <Tooltip label={summary} side={rail ? "right" : "top"}>
            <NavLink to="/settings#system" className="service-line" aria-label={summary}>
              <span className="service-mark"><StatusDot status={allUp ? "done" : "unknown"} /></span>
              <Collapsible collapsed={rail}><span className="truncate">{allUp ? "Services connected" : "Checking services…"}</span></Collapsible>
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
    <li className="recent" title={name}>
      <RailItem to={`/c/${id}`} label={name} collapsed={false} className="[.recent:focus-within_&]:pr-8 [.recent:hover_&]:pr-8" />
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
