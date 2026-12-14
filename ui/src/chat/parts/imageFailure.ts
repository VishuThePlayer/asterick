// Each way a picture can fail, with its own sentence and its own buttons (design 5.8). Pure, for the tests.
import { clock, type ImageFailure } from "./imageReducer.ts";

export type ImageAction =
  | "edit_prompt"
  | "try_at"
  | "dismiss"
  | "open_tab"
  | "draw_now"
  | "try_again"
  | "open_gemini"
  | "retry"
  | "settings"
  | "draw_again";

export const ACTION_LABELS: Record<ImageAction, string> = {
  edit_prompt: "Edit prompt",
  try_at: "Try then",
  dismiss: "Dismiss",
  open_tab: "Open the tab",
  draw_now: "Draw it now",
  try_again: "Try again",
  open_gemini: "Open Gemini",
  retry: "Retry",
  settings: "Open Settings",
  draw_again: "Draw again",
};

export type FailureView = {
  title: string;
  /** A second line: a reason or what happens next. */
  body: string | null;
  /** Gemini's own words, shown quoted. */
  quote: string | null;
  actions: ImageAction[];
  /** The frame holds still and waits (a CAPTCHA): it is not a dead end. */
  paused: boolean;
};

/** "6:40 pm" in his own clock, or null when the time cannot be read. */
export function localTime(iso: string | null): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The first sentence of Gemini's words, for a refusal. */
export const firstSentence = (text: string | null) => (text ? (/^[\s\S]*?[.!?](?=\s|$)/.exec(text.trim())?.[0] ?? text.trim()).slice(0, 300) : null);

/**
 * What the frame shows for a failure. `startedAt` and the failure's own time give "Cancelled after 0:18". `cleared`:
 * a CAPTCHA pause has ended, so the card offers to draw it now.
 */
export function failureView(failure: ImageFailure, startedAt: string | null = null, cleared = false): FailureView {
  const base = { body: null, quote: null, paused: false };
  switch (failure.code) {
    case "refused":
      return { ...base, title: "Gemini would not draw this.", quote: firstSentence(failure.detail ?? failure.message), actions: ["edit_prompt"] };
    case "quota": {
      const at = localTime(failure.retryAt);
      return {
        ...base,
        title: at ? `Gemini's picture limit is reached until ${at}.` : "Gemini's picture limit is reached for now.",
        body: at ? null : "Try again later.",
        actions: at ? ["try_at", "dismiss"] : ["dismiss"],
      };
    }
    case "captcha":
    case "captcha_paused":
      return cleared
        ? { ...base, title: "The check is done. Gemini is free again.", body: "The prompt was never sent.", actions: ["draw_now"] }
        : {
            ...base,
            title: "Gemini needs you: tick the check in the Gemini tab.",
            body: "The prompt was not sent. This clears itself once the check is done.",
            actions: ["open_tab"],
            paused: true,
          };
    case "timeout":
      return { ...base, title: "Still nothing after 4 minutes.", body: "Trying again uses another request.", actions: ["try_again"] };
    case "no_image":
      return failure.detail
        ? { ...base, title: "Gemini answered in words instead of drawing:", quote: failure.detail.slice(0, 600), actions: ["try_again", "edit_prompt"] }
        : { ...base, title: "Gemini made no picture.", actions: ["try_again", "edit_prompt"] };
    case "image_unreadable":
      return { ...base, title: "Gemini drew it but the picture could not be fetched.", actions: failure.chatUrl ? ["open_gemini", "try_again"] : ["try_again"] };
    case "bad_file":
      return { ...base, title: "Gemini sent something that is not a picture.", body: "Nothing was saved.", actions: ["try_again"] };
    case "not_logged_in":
      return { ...base, title: "Gemini is signed out in Edge. Sign in, then Retry.", actions: ["open_gemini", "retry"] };
    case "comma_offline":
      return { ...base, title: "Comma is not connected. Open Edge (the Comma side panel), then Retry.", actions: ["retry"] };
    case "relay_down":
      return { ...base, title: failure.message || "Relay is not running.", body: "Start it from Settings, System.", actions: ["settings", "retry"] };
    case "wrong_account":
      return { ...base, title: failure.message || "Edge is on a different Google account.", actions: ["open_gemini", "retry"] };
    case "cancelled": {
      // Read back from the log, the server's own sentence says it all ("Cancelled after 0:18. This used one request.").
      if (failure.at === null && /^Cancelled/.test(failure.message)) {
        const [title = failure.message, ...rest] = failure.message.split(/(?<=\.)\s+/);
        return { ...base, title, body: rest.join(" ") || null, actions: ["draw_again"] };
      }
      const took = startedAt && failure.at ? ` after ${clock(failure.at - new Date(startedAt).getTime())}` : "";
      return { ...base, title: `Cancelled${took}.`, body: failure.sent ? "This used one request." : null, actions: ["draw_again"] };
    }
    default:
      return { ...base, title: failure.message || "The picture could not be made.", actions: ["try_again"] };
  }
}
