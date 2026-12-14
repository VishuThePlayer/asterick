// Gemini web's streamed answer: the status line before its text, and the swap when its final text
// differs from what was streamed. Pure, for the tests.
import type { Part } from "../turns";

/** Where a Gemini web request is before its first word. Live only: never stored, dropped once text comes. */
export type ProgressPart = { kind: "progress"; stage: string; ahead: number | null; since?: string; until?: string | null };

/** The parts without the status line. */
export const dropProgress = (parts: Part[]): Part[] => (parts.some((part) => part.kind === "progress") ? parts.filter((part) => part.kind !== "progress") : parts);

/** Stages that are Gemini answering (or thinking), after the send: their clock counts from the send. */
const AFTER_SEND = new Set(["sent", "answering", "thinking"]);

/** The newest stage replaces the last one, at the end. `since` is when that stage began (the send, after it), for its clock. */
export function withProgress(parts: Part[], stage: string, ahead: number | null, until: string | null = null, now = new Date().toISOString()): Part[] {
  const last = parts.at(-1);
  const same = last?.kind === "progress" && (last.stage === stage || (AFTER_SEND.has(last.stage) && AFTER_SEND.has(stage)));
  const since = same && last.since ? last.since : now;
  return [...dropProgress(parts), { kind: "progress", stage, ahead, since, until }];
}

/**
 * The step's streamed text (`replaced`, the end of the reply's text) becomes `text`. Words from an
 * earlier step in the same text part stay; when the streamed words cannot be found the final text is added.
 */
export function replaceText(parts: Part[], replaced: string, text: string): Part[] {
  let at = parts.length - 1;
  while (at >= 0 && parts[at]?.kind !== "text") at -= 1;
  const part = parts[at];
  if (part?.kind !== "text" || !part.text.endsWith(replaced)) return [...parts, { kind: "text", text }];
  const kept = part.text.slice(0, part.text.length - replaced.length);
  return parts.map((one, index) => (index === at ? { kind: "text", text: kept + text } : one));
}

const STAGES: Record<string, string> = {
  queued: "Waiting for a Gemini tab",
  opening: "Opening Gemini",
  typing: "Typing",
  sent: "Sent",
  answering: "Answering",
  thinking: "Thinking",
  cooldown: "Gemini cools down",
  drawing: "Drawing",
  "picture-seen": "Picture made",
  fetching: "Fetching",
};

/**
 * Streaming text cut into blocks at blank lines outside code fences, so every block but the last is finished and
 * need not be parsed again. A blank line before an indented line (a list item's next paragraph) does not cut.
 */
export function textBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fenced = false;
  let blank = false;
  for (const line of text.split("\n")) {
    if (!fenced && line.trim() === "") {
      blank = current.length > 0;
      continue;
    }
    if (blank) {
      if (/^\s/.test(line)) current.push("");
      else {
        blocks.push(current.join("\n"));
        current = [];
      }
      blank = false;
    }
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    current.push(line);
  }
  if (current.length) blocks.push(current.join("\n"));
  return blocks;
}

/** After this long with no word, the line says Gemini is slow. */
export const SLOW_MS = 30_000;

export type StageLine = { words: string; since: string | null; until: string | null; slow: boolean };

/**
 * The stage line for the request in flight, with what its clock counts: up from the stage's start, or down to a
 * cooldown's end. `slow` once Gemini has said nothing for SLOW_MS after the send. Null when there is none.
 */
export function stageLine(parts: Part[], now: number): StageLine | null {
  const last = parts.at(-1);
  if (last?.kind !== "progress") return null;
  const words = progressLine(parts) ?? last.stage;
  const since = last.since ?? null;
  const slow = AFTER_SEND.has(last.stage) && since !== null && now - new Date(since).getTime() >= SLOW_MS;
  return { words: slow ? "Gemini is slow" : words, since, until: last.stage === "cooldown" ? (last.until ?? null) : null, slow };
}

/** The status line for the request in flight, or null when there is none (or its text has begun). */
export function progressLine(parts: Part[]): string | null {
  const last = parts.at(-1);
  if (last?.kind !== "progress") return null;
  const words = STAGES[last.stage] ?? last.stage;
  return last.stage === "queued" && last.ahead ? `${words} (${last.ahead} ahead)` : words;
}
