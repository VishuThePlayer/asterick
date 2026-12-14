import { useState } from "react";

import { request, type PermissionChoice } from "../../api";

export type PermissionScope = "file" | "folder" | "workdir";

/**
 * Answers one permission question, from the card in the thread or the approval dock: the same POST either way.
 * The server stays the truth: the question folds only when it says it settled, so a failed answer can be sent again.
 */
export function usePermissionAnswer(session: number | null, id: string) {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function answer(choice: PermissionChoice, scope: PermissionScope = "folder") {
    if (session === null) return;
    setSent(true);
    setError(null);
    try {
      await request(`/api/sessions/${session}/permissions/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ choice, scope }) });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setSent(false);
    }
  }
  return { answer, sent, error };
}
