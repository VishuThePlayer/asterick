import { useEffect } from "react";
import { useNavigate } from "react-router";

import { emit, OPEN_SHORTCUTS_EVENT } from "./events";
import { JUMPS } from "./places";

/** How long G waits for the second key. */
const CHORD_MS = 1200;

export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** `?` opens the shortcut sheet; G then X, J or I jumps to a workspace or the inbox. */
export function useShortcuts() {
  const navigate = useNavigate();

  useEffect(() => {
    let armedAt = 0;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target) || document.querySelector("dialog[open], [cmdk-root]")) return;
      const key = event.key.toLowerCase();
      if (event.key === "?") {
        event.preventDefault();
        emit(OPEN_SHORTCUTS_EVENT);
      } else if (key === "g") {
        armedAt = Date.now();
      } else if (Date.now() - armedAt < CHORD_MS && JUMPS[key]) {
        armedAt = 0;
        event.preventDefault();
        void navigate(JUMPS[key]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);
}
