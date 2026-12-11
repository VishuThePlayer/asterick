import { useEffect, useState } from "react";

import { Sheet } from "../ui/Sheet";
import { OPEN_SHORTCUTS_EVENT } from "./events";

const GROUPS: { title: string; rows: { keys: string[]; label: string }[] }[] = [
  {
    title: "Anywhere",
    rows: [
      { keys: ["Ctrl", "K"], label: "Search and commands" },
      { keys: ["?"], label: "This sheet" },
      { keys: ["G", "X"], label: "Go to X Manager" },
      { keys: ["G", "J"], label: "Go to Job Manager" },
      { keys: ["G", "I"], label: "Go to what needs you in the Job Manager" },
    ],
  },
  {
    title: "Draft queue",
    rows: [
      { keys: ["↑", "↓"], label: "Move between versions" },
      { keys: ["→"], label: "Approve, then Post (or Enter)" },
      { keys: ["R"], label: "Reply to the source post" },
      { keys: ["Q"], label: "Quote the source post" },
      { keys: ["←"], label: "Discard" },
      { keys: ["⇧", "←"], label: "Discard all versions" },
      { keys: ["E"], label: "Edit" },
      { keys: ["N"], label: "Next story" },
      { keys: ["P"], label: "Previous story" },
      { keys: ["Ctrl", "Z"], label: "Undo a discard" },
    ],
  },
];

/** Opened by `?` or from the command palette. */
export function ShortcutSheet() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SHORTCUTS_EVENT, onOpen);
  }, []);

  return (
    <Sheet open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts">
      {GROUPS.map((group) => (
        <section key={group.title} className="shortcut-group">
          <h3 className="mono">{group.title}</h3>
          <dl>
            {group.rows.map((row) => (
              <div key={row.label} className="shortcut-row">
                <dt>{row.label}</dt>
                <dd>
                  {row.keys.map((key) => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Sheet>
  );
}
