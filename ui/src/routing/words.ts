// The routing page's words: purpose lines, why lines built from the server's state, diff sentences. Pure, so the tests read them.

import type { Job, JobRoute, ModelScore, RouteStep, RouteStepState } from "../api";
import { modelName } from "../modelNames.ts";

export const JOB_WORDS: Record<Job, { title: string; line: string }> = {
  chat: { title: "Chat", line: "Answers you in the chat page when the model is set to Auto." },
  post: { title: "Posts", line: "Drafts a post from a story." },
  shiplog: { title: "Project posts", line: "Writes about your own projects: ship log, episodes, the weekly post." },
  reply: { title: "Replies", line: "Writes reply options to someone else's public post." },
  quote: { title: "Quotes", line: "Writes quote posts of someone else's public post." },
  learn: { title: "Learning", line: "Reads what you approved and rejected to learn your style." },
  study: { title: "Voice study", line: "Reads your public posts to describe how you write. About once a week." },
  check: { title: "Second reader", line: "Decides if a post is worth a reply, then fact-checks the draft. Never the model that wrote it." },
  judge: { title: "Reviewer", line: "Scores a draft against posts whose outcome is known. Never the local model." },
  vision: { title: "Pictures", line: "Describes an image in a public post." },
  image: { title: "Drawing", line: "Draws the pictures you ask for in a chat (the Image chip, or a model's generate_image). Only Gemini web (direct, or through Relay) can draw." },
  private_chat: { title: "Private chat", line: "Chats you locked to this machine. Local model only." },
  other: { title: "Anything else", line: "Work that did not say what it is for. Treated as private." },
};

/** The order the cards stand in: the autopilot's work first, then the rest. The locked two fold away. */
export const JOB_ORDER: Job[] = ["reply", "quote", "check", "judge", "post", "shiplog", "chat", "study", "learn", "vision", "image"];
export const LOCKED_JOBS: Job[] = ["private_chat", "other"];

export const jobTitle = (job: Job) => JOB_WORDS[job].title;

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** "40 s" under two minutes, else "back at 05:30". */
function backAt(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000));
  return seconds < 120 ? `${seconds} s` : `back at ${clock(iso)}`;
}

/** Whether the step can be handed the next call: the router's own test. */
export const takesWork = (state: RouteStepState) => state.kind === "ready" || state.kind === "paced";

/** The sentence for a state that holds a step back; empty for one that does not. */
export function heldWords(state: RouteStepState, now = Date.now()): string {
  switch (state.kind) {
    case "no_key":
      return "no key set";
    case "key_refused":
      return "the provider refused the key; out until restart";
    case "cooling":
      return `cooling down, ${backAt(state.until, now)}`;
    case "capped":
      return state.window === "day" ? `day cap reached${state.resets_at ? `, back at ${clock(state.resets_at)}` : ""}` : "hour cap reached";
    case "quota_out":
      return `used up for today, back at ${clock(state.resets_at)}`;
    case "down":
      return state.why;
    case "off":
      return "local model is off";
    case "ready":
    case "paced":
      return "";
  }
}

const RECENT_MS = 24 * 60 * 60 * 1000;

/** Answered within the last day. */
export const provenRecently = (step: RouteStep, now = Date.now()) => step.last_ok !== null && now - new Date(step.last_ok).getTime() < RECENT_MS;

/**
 * The three marks. Filled: answered recently and takes the work. Ring: nothing holds it back, not proven lately. Slashed: will not take work.
 * The shape carries the meaning, so it reads without colour.
 */
export type Mark = "filled" | "ring" | "slashed";

export function markOf(step: RouteStep, serving: boolean, now = Date.now()): Mark {
  if (!takesWork(step.state)) return "slashed";
  return serving && provenRecently(step, now) ? "filled" : "ring";
}

/** The line beside a step. The normal state prints little. */
export function whyLine(step: RouteStep, serving: boolean, now = Date.now()): string {
  const held = heldWords(step.state, now);
  if (held) return held;
  const parts: string[] = [];
  if (serving) parts.push("taking the work");
  else parts.push(provenRecently(step, now) ? "ready" : "ready, not called today");
  if (step.state.kind === "paced") parts.push("paced by Comma");
  if (step.latency_ms !== null) parts.push(step.latency_ms < 1000 ? `${step.latency_ms} ms` : `${(step.latency_ms / 1000).toFixed(1)} s`);
  return parts.join(" · ");
}

/** "6.0", with its date in the title; "unmeasured" for a step with no measured score. Never a guess. */
export function scoreText(score: ModelScore | null): string {
  return score ? score.value.toFixed(score.value * 10 === Math.round(score.value * 10) ? 1 : 2) : "unmeasured";
}

export function scoreTitle(score: ModelScore | null): string {
  if (!score) return "No measurement of this model for this kind of work.";
  const drafts = score.drafts ? `, ${score.drafts} drafts` : "";
  return `${score.kind} score, ${score.source}, measured ${score.measured_on}${drafts}`;
}

/** "Passed over 14 times since start: day cap reached". */
export function skippedLine(step: RouteStep): string | null {
  if (!step.skipped || step.skipped.count === 0) return null;
  const times = step.skipped.count === 1 ? "once" : `${step.skipped.count} times`;
  return `Passed over ${times} since start: ${step.skipped.last_reason}`;
}

export function sourceWords(route: JobRoute): string {
  switch (route.source) {
    case "override":
      return "changed in the app";
    case "file":
      return "from the settings file";
    case "code_default":
      return "built-in default";
  }
}

/** "1 moved, 1 removed"; empty when nothing changed. */
export function diffSentence(change: { moved: number; added: string[]; removed: string[] }): string {
  const parts: string[] = [];
  if (change.moved > 0) parts.push(`${change.moved} moved`);
  if (change.added.length > 0) parts.push(`${change.added.length} added`);
  if (change.removed.length > 0) parts.push(`${change.removed.length} removed`);
  return parts.join(", ");
}

/** "Flash moved to 2 of 5", for the live region after a keyboard move. */
export const movedLine = (step: string, at: number, of: number) => `${modelName(step)} moved to ${at + 1} of ${of}`;

/** A revision's source in words. */
export function revisionWords(source: string): string {
  if (source === "manual") return "Changed by hand";
  if (source === "reset") return "Reset to the file";
  if (source === "local-off") return "Local model turned off";
  if (source === "local-on") return "Local model turned on";
  if (source === "boot-drop") return "Set aside at start";
  if (source === "migration:neon-direct") return "Neon moved to direct Gemini web";
  if (source.startsWith("undo:")) return `Undid change ${source.slice(5)}`;
  if (source.startsWith("preset:")) return `Preset: ${source.slice(7).replace(/_/g, " ")}`;
  if (source.startsWith("suggestion:")) return `Suggestion: ${source.slice(11).replace(/_/g, " ")}`;
  return source;
}

/** How many calls a route test makes: one per step that can take work now, Gemini web only when included. */
export function testCalls(steps: RouteStep[], includePaced: boolean): number {
  return steps.filter((step) => step.state.kind === "ready" || (includePaced && step.state.kind === "paced")).length;
}
