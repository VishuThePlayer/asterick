import { PanelLeftOpen } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Outlet } from "react-router";

import { useLearningToasts } from "../components/learning";
import { ContextPanelHost, ContextPanelProvider } from "../ui/ContextPanel";
import { IconButton } from "../ui/IconButton";
import { useMediaQuery } from "../ui/useMediaQuery";
import { ToastViewport } from "../ui/Toast";
import { usePostedToast } from "../x/usePostedToast";
import { useReplyPostedToast } from "../x/useReplyPostedToast";
import "./shell.css";
import { OPEN_PALETTE_EVENT, OPEN_SHORTCUTS_EVENT } from "./events";
import { useServerEvents } from "./serverEvents";
import { Sidebar } from "./Sidebar";
import { useNeedsYouCount } from "./useNeedsYou";
import { useShortcuts } from "./useShortcuts";

// Out of the entry: each is fetched on its first Ctrl+K or `?`.
const CommandPalette = lazy(() => import("../components/CommandPalette").then((module) => ({ default: module.CommandPalette })));
const ShortcutSheet = lazy(() => import("./ShortcutSheet").then((module) => ({ default: module.ShortcutSheet })));

/** Whether the palette and the shortcut sheet have been asked for yet. Once loaded, each listens for itself. */
function useFirstUse() {
  const [wanted, setWanted] = useState({ palette: false, sheet: false });
  useEffect(() => {
    const palette = () => setWanted((was) => (was.palette ? was : { ...was, palette: true }));
    const sheet = () => setWanted((was) => (was.sheet ? was : { ...was, sheet: true }));
    const onKeyDown = (event: KeyboardEvent) => {
      if (wanted.palette || event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      palette();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_PALETTE_EVENT, palette);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, sheet);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_PALETTE_EVENT, palette);
      window.removeEventListener(OPEN_SHORTCUTS_EVENT, sheet);
    };
  }, [wanted.palette]);
  return wanted;
}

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
  const wanted = useFirstUse();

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
        {/* Dialogs: nothing on the page to hold a place for while each loads, and one never hides the other. */}
        <Suspense fallback={null}>{wanted.palette && <CommandPalette startOpen />}</Suspense>
        <Suspense fallback={null}>{wanted.sheet && <ShortcutSheet startOpen />}</Suspense>
      </div>
    </ContextPanelProvider>
  );
}
