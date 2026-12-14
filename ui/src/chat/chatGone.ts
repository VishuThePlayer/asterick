// What a chat page shows when its chat cannot be read: in the trash (Restore), purged, never there,
// or a real failure. Kept free of views so node's test runner can load it.

/** A failed read, as `ApiError` carries it. */
type Failure = { status?: number; code?: string; message?: string; body?: Record<string, unknown> };

export type ChatState =
  | { kind: "deleted"; title: string | null; deletedAt: string | null; purgeAt: string | null }
  | { kind: "purged"; deletedAt: string | null }
  | { kind: "missing" }
  | { kind: "failed"; message: string };

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** The server answers 410 `deleted` or `purged` for a chat that is gone, 404 for an id never issued. */
export function chatStateOf(error: unknown): ChatState {
  const failure = (error && typeof error === "object" ? error : {}) as Failure;
  if (failure.status === 410) {
    const body = failure.body ?? {};
    const deletedAt = text(body.deleted_at);
    if (failure.code === "purged" || body.code === "purged") return { kind: "purged", deletedAt };
    return { kind: "deleted", title: text(body.title), deletedAt, purgeAt: text(body.purge_at) };
  }
  if (failure.status === 404) return { kind: "missing" };
  return { kind: "failed", message: failure.message ?? String(error) };
}

/** The words for a gone chat; `day` formats a date ("14 Dec"). */
export function goneText(state: ChatState, day: (iso: string) => string): string {
  switch (state.kind) {
    case "deleted": {
      const moved = state.deletedAt ? ` on ${day(state.deletedAt)}` : "";
      const kept = state.purgeAt ? ` It is kept until ${day(state.purgeAt)}.` : "";
      return `This chat was moved to Trash${moved}.${kept}`;
    }
    case "purged":
      return "This chat was deleted and can no longer be restored.";
    case "missing":
      return "There is no conversation at this address.";
    case "failed":
      return `Could not read this conversation: ${state.message}`;
  }
}

/** Days left before a trashed chat is purged, never below 0. */
export function daysLeft(purgeAt: string, now: number): number {
  return Math.max(0, Math.ceil((new Date(purgeAt).getTime() - now) / 86_400_000));
}

/** Who moved it to the trash, as the Trash page says it. */
export function deletedByText(by: string): string {
  if (by === "show") return "show mode";
  if (by === "phone") return "the phone";
  if (by === "internal") return "Asterick";
  return "this laptop";
}

/** What a refused delete says: the server's 409 `busy`, or the row's own reason while a run is live. */
export function busyText(what: string | null | undefined): string {
  return what === "drawing" ? "Drawing a picture. Stop it to delete this chat." : "Still answering. Stop it to delete this chat.";
}

/** The toast after a chat is moved to the trash; a long title is cut. */
export function trashedText(title: string | null, id: number): string {
  const name = title?.trim() || `Chat ${id}`;
  const short = name.length > 40 ? `${name.slice(0, 39)}…` : name;
  return `Chat "${short}" moved to Trash.`;
}
