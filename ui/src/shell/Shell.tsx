import { PanelLeftOpen } from "lucide-react";
import { useState } from "react";
import { Outlet } from "react-router";

import { CommandPalette } from "../components/CommandPalette";
import { useFeedEvents } from "../x/hooks";
import { Sidebar } from "./Sidebar";

/** Below this width the sidebar is an overlay, so it starts closed. */
const WIDE_QUERY = "(min-width: 1024px)";

export function Shell() {
  const [open, setOpen] = useState(() => window.matchMedia(WIDE_QUERY).matches);
  useFeedEvents();

  return (
    <div className="shell" data-sidebar={open}>
      <Sidebar open={open} onClose={() => setOpen(false)} />
      {open && <button type="button" className="scrim" aria-label="Close sidebar" tabIndex={-1} onClick={() => setOpen(false)} />}
      <div className="main">
        {!open && (
          <button type="button" className="icon-btn sidebar-toggle" aria-label="Open sidebar" onClick={() => setOpen(true)}>
            <PanelLeftOpen aria-hidden="true" />
          </button>
        )}
        <Outlet />
      </div>
      <CommandPalette />
    </div>
  );
}
