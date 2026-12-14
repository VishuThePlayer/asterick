import type { ToastOptions } from "./ToastStack";

/** A toast that waited while the window was away has at least this long left when he comes back. */
export const RETURN_MIN_MS = 4_000;

/** The time a toast has left when the window has focus again. */
export const resumeWith = (remaining: number) => Math.max(remaining, RETURN_MIN_MS);

export type KeyLike = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean };
/** Where the focus is: nothing (the page itself), or a field and whether it holds text. */
export type FocusLike = { field: boolean; hasText: boolean };

/**
 * Whether a key press is the toast's Undo: Ctrl+Z (Cmd+Z) unless the focus is in a field with text, whose own undo it
 * would steal; a plain Z only when nothing is focused.
 */
export function isUndoKey(event: KeyLike, focus: FocusLike): boolean {
  if (event.key.toLowerCase() !== "z" || event.altKey || event.shiftKey) return false;
  const mod = event.ctrlKey || event.metaKey;
  if (mod) return !(focus.field && focus.hasText);
  return !focus.field;
}

/**
 * An Undo whose work can fail after its toast is gone (a trashed chat restored): a failure says so, with Try again
 * (Ctrl+Z too), instead of nothing. Resolves to whether it worked.
 */
export async function undoOrSay(work: () => Promise<void>, show: (options: ToastOptions) => unknown, what: string): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    show({ message: `Could not ${what}${reason ? `: ${reason}` : ""}`, tone: "error", action: { label: "Try again", onClick: () => void undoOrSay(work, show, what), shortcut: "undo" } });
    return false;
  }
}

/** The focus as `isUndoKey` reads it. */
export function focusNow(): FocusLike {
  const active = document.activeElement;
  if (!active || active === document.body) return { field: false, hasText: false };
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return { field: true, hasText: active.value !== "" };
  if (active instanceof HTMLElement && active.isContentEditable) return { field: true, hasText: (active.textContent ?? "") !== "" };
  // A button or link has focus: a plain key is not his typing, but it is not "nothing focused" either.
  return { field: true, hasText: false };
}
