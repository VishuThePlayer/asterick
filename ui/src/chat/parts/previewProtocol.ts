// What the preview frame may say to the card. Only a message from that frame's own window is read, and every field is
// treated as untrusted text: clipped, typed, and drawn as text, never as markup.

export type FrameMessage =
  | { type: "shell"; net: boolean }
  | { type: "ready" }
  | { type: "heartbeat" }
  | { type: "error"; message: string; line: number | null }
  | { type: "console"; level: "log" | "info" | "warn" | "error" | "debug"; text: string };

const LEVELS = new Set(["log", "info", "warn", "error", "debug"]);
const MAX_TEXT = 2000;

const clip = (value: unknown): string => {
  const text = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
};

/** The message, when it came from `frame` and has a known shape; null for anything else. */
export function frameMessage(event: { source: unknown; data: unknown }, frame: unknown): FrameMessage | null {
  if (!frame || event.source !== frame) return null;
  const data = event.data;
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  switch (record.type) {
    case "shell":
      return { type: "shell", net: record.net === true };
    case "ready":
    case "heartbeat":
      return { type: record.type };
    case "error": {
      const line = typeof record.line === "number" && Number.isFinite(record.line) && record.line > 0 ? Math.floor(record.line) : null;
      return { type: "error", message: clip(record.message) || "The preview failed.", line };
    }
    case "console": {
      const level = typeof record.level === "string" && LEVELS.has(record.level) ? (record.level as "log") : "log";
      return { type: "console", level, text: clip(record.text) };
    }
    default:
      return null;
  }
}

/** With no heartbeat for this long, the card says the preview is not responding. */
export const STALL_MS = 10_000;

/** Whether a preview that last beat at `lastBeat` has stalled by `now`. */
export const stalled = (lastBeat: number, now: number) => now - lastBeat >= STALL_MS;

/** The frame's address: its policy allows the network hosts only with `net=1`. */
export const frameSrc = (net: boolean) => (net ? "/artifact-frame?net=1" : "/artifact-frame");

/** The most console lines a preview keeps. */
export const MAX_LINES = 200;
