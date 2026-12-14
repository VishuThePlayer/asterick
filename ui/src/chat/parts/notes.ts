// Quiet notes under an answer, typed failures as action cards, and the drift banner's sentence. Pure, for the tests.
import type { AgentEvent, FailureAction, NeonHealth, ReplyNote } from "../../api";
import type { Part } from "../turns";

export type NotePart = { kind: "note"; code: string; text: string };

/** A `note` event adds one line; the same code twice in a reply keeps the newer words. */
export function noteReducer(parts: Part[], event: AgentEvent): Part[] {
  if (event.type !== "note" || HIDDEN_CODES.has(event.code)) return parts;
  const line: NotePart = { kind: "note", code: event.code, text: event.text };
  if (parts.some((part) => part.kind === "note" && part.code === event.code)) {
    return parts.map((part) => (part.kind === "note" && part.code === event.code ? line : part));
  }
  return [...parts, line];
}

/** Notes kept with the reply for the record and never drawn: Comma's per-step times. */
const HIDDEN_CODES = new Set(["timings"]);

/** Stored notes that are the Pick a folder card, not a line. */
const FOLDER_CODES = new Set(["no_folder", "workdir_missing"]);

/** A stored reply's notes, as parts after its words; the folder notes come back as one Pick a folder card. */
export function noteParts(notes: ReplyNote[] | undefined): Part[] {
  const list = notes ?? [];
  const lines: Part[] = list.filter((note) => !FOLDER_CODES.has(note.code) && !HIDDEN_CODES.has(note.code)).map((note) => ({ kind: "note", code: note.code, text: note.text }));
  const folder = list.find((note) => note.code === "workdir_missing") ?? list.find((note) => note.code === "no_folder");
  if (!folder) return lines;
  return [folder.code === "workdir_missing" ? { kind: "no_folder", missing: folder.text } : { kind: "no_folder" }, ...lines];
}

/** The note whose line offers a one-tap switch of the Build chip to Files. */
export const BUILD_SWITCH = "build_switch";
/** The same at Neon High, which has no tools: the way out is thinking Low. */
export const BUILD_SWITCH_HIGH = "build_switch_high";

/** A failure with the server's code and what it asks him to do. */
export type TypedFailure = { message: string; code: string | null; action: FailureAction | null; retryAt: string | null; choices: string[] };

export const failureOfEvent = (event: Extract<AgentEvent, { type: "error" }>): TypedFailure => ({
  message: event.message,
  code: event.code ?? null,
  action: event.action ?? null,
  retryAt: event.retry_at ?? null,
  choices: event.choices ?? [],
});

export const GEMINI_APP = "https://gemini.google.com/u/1/app";
export const AISTUDIO_APP = "https://aistudio.google.com/";

/**
 * A picture's Open link, by the site that drew it: AI Studio for an AI Studio step (`comma:aistudio:...`, or a kept
 * chat there), to its chat or else AI Studio's home; Gemini web otherwise, as before.
 */
export function pictureLink(model: string | null | undefined, chatUrl: string | null | undefined): { label: string; href: string } {
  const studio = Boolean(model?.startsWith("comma:aistudio:")) || Boolean(chatUrl?.startsWith("https://aistudio.google.com/"));
  return studio ? { label: "Open in AI Studio", href: chatUrl || AISTUDIO_APP } : { label: "Open Gemini", href: chatUrl || GEMINI_APP };
}

export type CardButton =
  | { kind: "link"; label: string; href: string; external: boolean }
  | { kind: "retry"; label: string }
  | { kind: "model"; label: string; model: string };

/**
 * `countdown`: when it may be tried again, drawn as a live clock; with `autoRetry` the card sends the question once by
 * itself at zero, and offers no Retry before then.
 */
export type ActionCard = { title: string; body: string | null; buttons: CardButton[]; banner: boolean; countdown?: string; autoRetry?: boolean };

/** The step "Try on Sonnet" switches the chat to. */
export const SONNET = "relay:claude:sonnet";
/** A cooldown this short is waited out by the card itself; a longer one is a limit, said with its clock time. */
const SHORT_WAIT_MS = 10 * 60_000;

/** "6:40 pm" from an ISO time; null when there is none. */
function clockOf(iso: string | null): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** A model name from Gemini's picker as a route step the chat can be set to. */
export const neonStep = (name: string) => `comma:gemini-web:${name}`;

/** The card for a typed failure; null for a plain error, which stays one line. */
export function actionCard(failure: TypedFailure, now = Date.now()): ActionCard | null {
  const retry: CardButton = { kind: "retry", label: "Retry" };
  switch (failure.action) {
    case "sign_in":
      return { title: "Gemini is signed out in Edge. Sign in, then Retry.", body: null, buttons: [{ kind: "link", label: "Open Gemini", href: GEMINI_APP, external: true }, retry], banner: false };
    case "captcha":
      return { title: "Gemini needs you: tick the check in the Gemini tab.", body: "Nothing was sent. It clears itself once the check is done.", buttons: [{ kind: "link", label: "Open the tab", href: GEMINI_APP, external: true }, retry], banner: true };
    case "start_comma":
      return { title: "Comma is not connected. Open Edge (the Comma side panel), then Retry.", body: null, buttons: [retry], banner: false };
    case "start_relay":
      return { title: failure.message, body: null, buttons: [{ kind: "link", label: "Settings, System", href: "/settings#system", external: false }, retry], banner: false };
    case "pick_model": {
      const names = failure.choices;
      return {
        title: failure.message,
        body: names.length ? "Pick one:" : null,
        buttons: names.map((name) => ({ kind: "model", label: name, model: neonStep(name) })),
        banner: false,
      };
    }
    case "wait": {
      const at = clockOf(failure.retryAt);
      const left = failure.retryAt ? new Date(failure.retryAt).getTime() - now : NaN;
      // Gemini failed a moment ago: count down, try once by itself at zero, or go to Sonnet now.
      if (failure.code === "backoff" && failure.retryAt && left > 0 && left < SHORT_WAIT_MS)
        return { title: "Gemini cools down", body: "It failed a moment ago. Trying again by itself.", buttons: [{ kind: "model", label: "Try now on Sonnet", model: SONNET }], banner: false, countdown: failure.retryAt, autoRetry: true };
      // An hourly or daily limit: until when, and the other models that can answer meanwhile.
      if (at && ["hourly_cap", "daily_cap", "quota"].includes(failure.code ?? ""))
        return {
          title: `Neon is at its limit until ${at}.`,
          body: null,
          buttons: [{ kind: "model", label: "Use Hydrogen for this chat", model: neonStep("Hydrogen") }, { kind: "model", label: "Use Sonnet for this chat", model: SONNET }, retry],
          banner: false,
          countdown: failure.retryAt ?? undefined,
        };
      return { title: failure.message, body: at ? `It can try again at ${at}.` : null, buttons: [retry], banner: false };
    }
    case "wait_or_switch": {
      // Gemini stood still: nothing is lost, and another model can take the same question.
      const next = failure.choices.find((step) => step !== "") ?? SONNET;
      return { title: failure.message, body: "Nothing was lost; your message is kept.", buttons: [{ kind: "retry", label: "Try again" }, { kind: "model", label: `Try on ${next === SONNET ? "Sonnet" : next}`, model: next }], banner: false };
    }
    case "allow_site":
      return { title: failure.message, body: "Allow gemini.google.com in Comma's site list, then Retry.", buttons: [retry], banner: false };
    default:
      return null;
  }
}

/** The parts of Gemini's page Comma could not find, in his words. */
const CONTROLS: Record<string, string> = {
  composer: "the prompt box",
  send: "the send button",
  stop: "the stop button",
  response: "the answer area",
  picker: "the model picker",
  "model-item": "the model list",
  "thinking-item": "the thinking levels",
  notice: "notices",
  "canvas-chip": "Canvas chips",
  "canvas-panel": "the Canvas panel",
};

const NOTES: Record<string, string> = {
  "stream-indicator:absent": "the answer's progress indicator",
  "response:fallback-selector": "the answer area",
  "send:cdp-enter": "the send button",
  "thinking:absent": "the thinking levels",
  "canvas:unread": "Canvas content",
};

/** The banner's sentence, or null when Gemini's page looks as Neon expects. */
export function driftText(health: NeonHealth | null | undefined): string | null {
  if (!health) return null;
  const broke = [...new Set([...health.missing.map((name) => CONTROLS[name] ?? name), ...health.drift.map((item) => NOTES[item.note] ?? item.note)])];
  if (!broke.length) return null;
  return `Gemini's page changed: ${broke.join(", ")}. Neon is degraded.`;
}

/** The chats the drift banner looks at: Auto (which may use Neon) and any Gemini web model. */
export const watchesNeon = (model: string) => model === "auto" || /^(relay|comma):gemini-web(:|$)/.test(model);
