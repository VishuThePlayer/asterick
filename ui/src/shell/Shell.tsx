import { PanelLeftOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { Outlet } from "react-router";

import { CommandPalette } from "../components/CommandPalette";
import { useLearningToasts } from "../components/learning";
import { ContextPanelHost, ContextPanelProvider } from "../ui/ContextPanel";
import { IconButton } from "../ui/IconButton";
import { ToastViewport } from "../ui/Toast";
import { usePostedToast } from "../x/usePostedToast";
import { useReplyPostedToast } from "../x/useReplyPostedToast";
import "./shell.css";
import { useServerEvents } from "./serverEvents";
import { ShortcutSheet } from "./ShortcutSheet";
import { Sidebar } from "./Sidebar";
import { useNeedsYouCount } from "./useNeedsYou";
import { useShortcuts } from "./useShortcuts";

/** Below this width the sidebar is an overlay, so it starts closed. */
const WIDE_QUERY = "(min-width: 1024px)";

/** Sidebar | main | context panel. */
export function Shell() {
  const [open, setOpen] = useState(() => window.matchMedia(WIDE_QUERY).matches);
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
      <div className="shell" data-sidebar={open}>
        <Sidebar open={open} onClose={() => setOpen(false)} />
        {open && <button type="button" className="scrim" aria-label="Close sidebar" tabIndex={-1} onClick={() => setOpen(false)} />}
        <div className="main">
          {!open && (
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
