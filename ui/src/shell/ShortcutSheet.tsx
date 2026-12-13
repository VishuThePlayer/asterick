import { useEffect, useState } from "react";

import { Sheet } from "../ui/Sheet";
import { OPEN_SHORTCUTS_EVENT } from "./events";

const GROUPS: { title: string; rows: { keys: string[]; label: string }[] }[] = [
  {
    title: "Anywhere",
    rows: [
      { keys: ["Ctrl", "K"], label: "Search and commands" },
      { keys: ["?"], label: "This sheet" },
      { keys: ["G", "X"], label: "Go to X Manager, Today" },
      { keys: ["G", "J"], label: "Go to Job Manager" },
      { keys: ["G", "I"], label: "Go to what needs you in the Job Manager" },
    ],
  },
  {
    title: "X Manager: the story card on Today, when it has the focus",
    rows: [
      { keys: ["←", "→"], label: "Move between versions" },
      { keys: ["1", "2", "3"], label: "Use that version" },
      { keys: ["E"], label: "Edit the focused version" },
      { keys: ["R"], label: "Write the focused version again" },
      { keys: ["T"], label: "Retry the story with a reason" },
      { keys: ["H"], label: "Hold or release the draft" },
      { keys: ["S"], label: "Approve and schedule on X" },
      { keys: ["Ctrl", "Enter"], label: "Save an edit, or send the retry reason" },
      { keys: ["Esc"], label: "Cancel an edit or a retry" },
    ],
  },
  {
    title: "X Manager: a reply draft on Today, when it has the focus",
    rows: [
      { keys: ["Ctrl", "Enter"], label: "Send the reply, also while editing it" },
      { keys: ["E"], label: "Edit" },
      { keys: ["R"], label: "Write again" },
      { keys: ["Esc"], label: "Leave the editor (what you typed stays)" },
    ],
  },
  {
    title: "X Manager: anywhere",
    rows: [
      { keys: ["Ctrl", "Z"], label: "Undo a dismissed post or a discarded draft" },
      { keys: ["←", "→"], label: "Move inside a mode control or the Setup sections" },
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
