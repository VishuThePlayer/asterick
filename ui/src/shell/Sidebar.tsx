import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Moon, PanelLeftClose, Search, Settings, SquarePen, Sun, Trash2, Zap } from "lucide-react";
import { useTheme } from "next-themes";
import { useState, useSyncExternalStore } from "react";
import { NavLink, useMatch, useNavigate } from "react-router";

import { api } from "../api";
import { OPEN_PALETTE_EVENT } from "../components/CommandPalette";
import { useWaitingCount } from "../x/hooks";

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
  const waiting = useWaitingCount();
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.sessions });
  const recents = sessions.data?.filter((session) => (session.kind ?? "chat") === "chat") ?? [];

  // Narrow screens show the sidebar as an overlay, so picking something should close it.
  const closeOnNarrow = () => {
    if (!window.matchMedia("(min-width: 1024px)").matches) onClose();
  };

  return (
    <aside className="sidebar" data-open={open} aria-label="Sidebar" inert={!open}>
      <div className="sidebar-top">
        <span className="brand">Harness</span>
        <button type="button" className="icon-btn" aria-label="Collapse sidebar" onClick={onClose}>
          <PanelLeftClose aria-hidden="true" />
        </button>
      </div>

      <nav className="sidebar-nav" aria-label="Main" onClick={closeOnNarrow}>
        <NavLink to="/" end className="nav-item">
          <SquarePen aria-hidden="true" /> New chat
        </NavLink>
        <button type="button" className="nav-item" aria-keyshortcuts="Control+K Meta+K" onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}>
          <Search aria-hidden="true" /> Search <kbd>Ctrl K</kbd>
        </button>
        <NavLink to="/x" className="nav-item pinned">
          <Zap aria-hidden="true" /> X Manager
          {waiting > 0 && <span className="badge" aria-label={`${waiting} drafts waiting`}>{waiting}</span>}
        </NavLink>
      </nav>

      <div className="recents">
        <h2 className="section-label">Recents</h2>
        <ul onClick={closeOnNarrow}>
          {recents.map((session) => (
            <RecentItem key={session.id} id={session.id} title={session.title} />
          ))}
        </ul>
        {sessions.data && recents.length === 0 && <p className="quiet">No chats yet.</p>}
      </div>

      <div className="sidebar-bottom" onClick={closeOnNarrow}>
        <NavLink to="/settings" className="nav-item">
          <Settings aria-hidden="true" /> Settings
        </NavLink>
        <button type="button" className="icon-btn" aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"} onClick={() => setTheme(isDark ? "light" : "dark")}>
          {isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </button>
      </div>
    </aside>
  );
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
      {confirming ? (
        <button
          type="button"
          className="icon-btn recent-delete armed"
          aria-label={`Confirm deleting ${name}`}
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
          onBlur={() => setConfirming(false)}
          autoFocus
        >
          Delete?
        </button>
      ) : (
        <button type="button" className="icon-btn recent-delete" aria-label={`Delete ${name}`} onClick={() => setConfirming(true)}>
          <Trash2 aria-hidden="true" />
        </button>
      )}
    </li>
  );
}
