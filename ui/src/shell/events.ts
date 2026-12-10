/** Anything can open these by dispatching the event. */
export const OPEN_PALETTE_EVENT = "command-palette:open";
export const OPEN_SHORTCUTS_EVENT = "shortcut-sheet:open";

export const emit = (name: string) => window.dispatchEvent(new Event(name));
