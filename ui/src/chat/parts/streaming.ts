// Gemini web's streamed answer: the status line before its text, and the swap when its final text
// differs from what was streamed. Pure, for the tests.
import type { Part } from "../turns";

/** Where a Gemini web request is before its first word. Live only: never stored, dropped once text comes. */
export type ProgressPart = { kind: "progress"; stage: string; ahead: number | null };

/** The parts without the status line. */
export const dropProgress = (parts: Part[]): Part[] => (parts.some((part) => part.kind === "progress") ? parts.filter((part) => part.kind !== "progress") : parts);

/** The newest stage replaces the last one, at the end. */
export function withProgress(parts: Part[], stage: string, ahead: number | null): Part[] {
  return [...dropProgress(parts), { kind: "progress", stage, ahead }];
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
  drawing: "Drawing",
  "picture-seen": "Picture made",
  fetching: "Fetching",
};

/** The status line for the request in flight, or null when there is none (or its text has begun). */
export function progressLine(parts: Part[]): string | null {
  const last = parts.at(-1);
  if (last?.kind !== "progress") return null;
  const words = STAGES[last.stage] ?? last.stage;
  return last.stage === "queued" && last.ahead ? `${words} (${last.ahead} ahead)` : words;
}
