import { PanelLeftOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { Outlet } from "react-router";

import { CommandPalette } from "../components/CommandPalette";
import { useLearningToasts } from "../components/learning";
import { ContextPanelHost, ContextPanelProvider } from "../ui/ContextPanel";
import { IconButton } from "../ui/IconButton";
import { useMediaQuery } from "../ui/useMediaQuery";
import { ToastViewport } from "../ui/Toast";
import { usePostedToast } from "../x/usePostedToast";
import { useReplyPostedToast } from "../x/useReplyPostedToast";
import "./shell.css";
import { useServerEvents } from "./serverEvents";
import { ShortcutSheet } from "./ShortcutSheet";
import { Sidebar } from "./Sidebar";
import { useNeedsYouCount } from "./useNeedsYou";
import { useShortcuts } from "./useShortcuts";

/** Below this width the sidebar is an overlay, so it starts closed. From this width up, closed means a rail of icons. */
const WIDE_QUERY = "(min-width: 1024px)";
/** Whether he left the sidebar as a rail, kept across reloads. */
const RAIL_KEY = "asterick.sidebar";
const remembered = () => {
  try {
    return localStorage.getItem(RAIL_KEY) !== "rail";
  } catch {
    return true;
  }
};

/** Sidebar | main | context panel. */
export function Shell() {
  const wide = useMediaQuery(WIDE_QUERY);
  const [open, setOpenState] = useState(() => window.matchMedia(WIDE_QUERY).matches && remembered());
  const setOpen = (next: boolean) => {
    setOpenState(next);
    if (!wide) return;
    try {
      localStorage.setItem(RAIL_KEY, next ? "open" : "rail");
    } catch {
      // Private mode: the choice lasts for this visit.
    }
  };
  const needsYou = useNeedsYouCount();
  useServerEvents();
  useLearningToasts();
  usePostedToast();
  useReplyPostedToast();
  useShortcuts();

  useEffect(() => {
    document.title = needsYou > 0 ? `(${needsYou}) Asterick` : "Asterick";
  }, [needsYou]);

  return (
    <ContextPanelProvider>
      <div className="shell" data-sidebar={open} data-rail={(wide && !open) || undefined}>
        <Sidebar open={open} wide={wide} onOpen={() => setOpen(true)} onClose={() => setOpen(false)} />
        {open && !wide && <button type="button" className="scrim" aria-label="Close sidebar" tabIndex={-1} onClick={() => setOpen(false)} />}
        <div className="main">
          {!open && !wide && (
            <div className="sidebar-toggle">
              <IconButton icon={PanelLeftOpen} label="Open sidebar" onClick={() => setOpen(true)} />
            </div>
          )}
          <Outlet />
          <ToastViewport />
        </div>
        <ContextPanelHost />
        <CommandPalette />
        <ShortcutSheet />
      </div>
    </ContextPanelProvider>
  );
}
