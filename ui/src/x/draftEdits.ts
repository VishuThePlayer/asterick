import { useState } from "react";

import type { Draft } from "../api";

const PREFIX = "asterick.draft-edit.";

/** Unsaved changes live here, by draft id, so pressing N or reloading does not lose them. */
export function storedEdit(id: number): string | null {
  return localStorage.getItem(PREFIX + id);
}

export function saveEdit(id: number, original: string, text: string) {
  if (text === original) localStorage.removeItem(PREFIX + id);
  else localStorage.setItem(PREFIX + id, text);
}

export function clearEdit(id: number) {
  localStorage.removeItem(PREFIX + id);
}

/** Forgets edits of drafts that are no longer waiting: approved and sent, discarded, or gone. */
export function pruneEdits(drafts: Draft[]) {
  const waiting = new Set(drafts.filter((draft) => draft.stage === "proposed" || draft.stage === "approved").map((draft) => String(draft.id)));
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(PREFIX) && !waiting.has(key.slice(PREFIX.length))) localStorage.removeItem(key);
  }
}

/** The draft's text with the user's unsaved edit applied, and a setter that keeps it stored. */
export function useDraftText(draft: Draft): [string, (text: string) => void] {
  const [text, setText] = useState(() => storedEdit(draft.id) ?? draft.text);
  return [
    text,
    (next) => {
      saveEdit(draft.id, draft.text, next);
      setText(next);
    },
  ];
}
