import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AtSign, Briefcase, FolderGit2, Library, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Search, Settings, SquarePen, Trash2 } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { useTheme } from "next-themes";
import { useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { NavLink, useMatch, useNavigate } from "react-router";

import { api, ApiError, type SessionSummary, type SystemSnapshot, type TrashedChat } from "../api";
import { busyText, trashedText } from "../chat/chatGone";
import { useRunState } from "../chat/runs";
import { Popover } from "../kit/arc/Popover";
import { undoOrSay } from "../kit/arc/toastKeys";
import { useToast } from "../ui/Toast";
import { useMediaQuery } from "../ui/useMediaQuery";
import { runEnded, useRunningChats } from "./serverEvents";
import { Kbd } from "../kit/affect/Kbd";
import { Collapsible, RailItem } from "../kit/board/SidebarRail";
import { ThemeIcon } from "../kit/ThemeIcon";
import { Badge } from "../ui/Badge";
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
          <TrashLink />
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
  // The local model off is not a failure while a cloud model can answer: a quiet line, not red.
  const localOff = status.data?.model === false && status.data.chat === true;
  const down = services.filter((service) => service.status === "failed" && !(localOff && service.label === "Model"));
  const allUp = services.every((service) => service.status === "done" || (localOff && service.label === "Model"));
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
              <Collapsible collapsed={rail}><span className="truncate">{localOff && allUp ? "Local model is off" : allUp ? "Services connected" : "Checking services…"}</span></Collapsible>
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

/** The Trash, at the foot of the recent chats, only when something is in it. */
function TrashLink() {
  const trash = useQuery({ queryKey: ["trash"], queryFn: api.trash, retry: false, staleTime: 30_000 });
  const count = trash.data?.length ?? 0;
  if (!count) return null;
  return (
    <NavLink to="/trash" className="recents-trash">
      <Trash2 aria-hidden size={14} />
      <span>Trash ({count})</span>
    </NavLink>
  );
}

/**
 * One recent chat. Delete is one click: the chat goes to the Trash and a toast offers Undo for 10 s. There is no
 * second "Delete?" button where the trash icon was, which a double tap used to hit. On touch the delete sits behind
 * the row's menu, never at its bare edge. A chat with a run going is not deleted: it says why and offers Stop and delete.
 */
function RecentItem({ id, title }: { id: number; title: string | null }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const active = useMatch(`/c/${id}`);
  const here = useRunState(id);
  const runningAnywhere = useRunningChats().has(id);
  const touch = useMediaQuery("(hover: none)");
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const name = title?.trim() || `Chat ${id}`;
  const running = runningAnywhere || here.running;
  const drawing = here.drawing;
  const reason = running ? busyText(drawing ? "drawing" : "answering") : null;

  const refresh = () => Promise.all([["sessions"], ["trash"], ["messages", id]].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  // The toast is gone by the time the restore answers, so a failure raises its own, with Try again.
  const undo = (wasOpen: boolean) =>
    undoOrSay(
      async () => {
        await api.restoreSession(id);
        await refresh();
        if (wasOpen) void navigate(`/c/${id}`);
      },
      toast.show,
      "restore the chat",
    );
  const trash = async () => {
    const wasOpen = Boolean(active);
    // The list and the Trash count change at once; the request follows, and a failure puts them back.
    const sessions = queryClient.getQueryData<SessionSummary[]>(["sessions"]);
    const trashed = queryClient.getQueryData<TrashedChat[]>(["trash"]);
    const now = new Date().toISOString();
    queryClient.setQueryData<SessionSummary[]>(["sessions"], (list) => list?.filter((row) => row.id !== id));
    queryClient.setQueryData<TrashedChat[]>(["trash"], (list) => (list ? [{ id, title, created_at: now, deleted_at: now, deleted_by: "local", purge_at: now }, ...list] : list));
    try {
      await api.deleteSession(id);
    } catch (error) {
      queryClient.setQueryData(["sessions"], sessions);
      queryClient.setQueryData(["trash"], trashed);
      // Another device started a run: the same sentence, with the same way out.
      if (error instanceof ApiError && error.code === "busy") return offerStop(busyText(error.body?.what as string | undefined));
      toast.show({ message: `Could not move it to Trash: ${error instanceof Error ? error.message : String(error)}`, tone: "error" });
      return;
    }
    await refresh();
    if (wasOpen) void navigate("/");
    toast.show({ message: trashedText(title, id), action: { label: "Undo", onClick: () => void undo(wasOpen), shortcut: "undo" }, duration: 10_000 });
  };
  const stopAndTrash = async () => {
    const ended = runEnded(id, 15_000);
    await api.stopRun(id).catch(() => undefined);
    await ended;
    await trash();
  };
  const offerStop = (words: string) => toast.show({ message: words, action: { label: "Stop and delete", onClick: () => void stopAndTrash() }, duration: 10_000 });
  const onDelete = () => {
    setMenu(false);
    if (reason) offerStop(reason);
    else void trash();
  };

  return (
    <li className="recent" title={name}>
      <RailItem to={`/c/${id}`} label={name} collapsed={false} className="[.recent:focus-within_&]:pr-8 [.recent:hover_&]:pr-8" />
      <span className="recent-delete" data-touch={touch || undefined}>
        {touch ? (
          <>
            <IconButton ref={more} icon={MoreHorizontal} label={`More for ${name}`} size="sm" onClick={() => setMenu((was) => !was)} />
            <Popover open={menu} onClose={() => setMenu(false)} anchor={more} label={`${name}: actions`} className="choice-panel">
              <button type="button" className="recent-menu-row" onClick={onDelete}>
                <Trash2 aria-hidden size={14} /> {reason ? "Stop and delete…" : "Move to Trash"}
              </button>
            </Popover>
          </>
        ) : (
          <IconButton icon={Trash2} label={reason ?? `Move ${name} to Trash`} size="sm" aria-disabled={running || undefined} onClick={onDelete} />
        )}
      </span>
    </li>
  );
}
