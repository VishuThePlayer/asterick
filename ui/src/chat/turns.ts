import type { AgentEvent, BatchFile, BuildMode, Message, PermissionChoice, ReplyMeta, ToolSource } from "../api";
import { IMAGE_TOOL, imageFromStored, imagesFromAnswer, type ImagePart } from "./parts/imageReducer.ts";
import { noteParts, type NotePart } from "./parts/notes.ts";
import { PLAN_TOOL, type PlanPart } from "./parts/plan.ts";
import { PART_REDUCERS } from "./parts/reducers.ts";
import { withSources, type SourcesPart } from "./parts/sources.ts";
import { dropProgress, replaceText, withProgress, type ProgressPart } from "./parts/streaming.ts";

type ToolState = "running" | "done" | "failed";

export type ToolPart = {
  kind: "tool";
  id: string;
  name: string;
  arguments: string | null;
  state: ToolState;
  output: string | null;
  sources: ToolSource[];
  /** When a live call began; unknown for calls rebuilt from the stored log. Reset when his answer lets it run. */
  startedAt: string | null;
  /** While it waits on a question to him: since when. The wait is not the call's time. */
  waitingSince?: string | null;
  /** How long the call took, in ms; known only for calls this page watched. */
  ms: number | null;
  /** How its permission question was settled ("Edited automatically"), folded into the slip as its second caption. */
  permit?: { label: string; choice: PermissionChoice } | null;
};

/** The stored log has no timings, so the durations this page measured are kept here and survive the reload that follows a run. */
const watched = new Map<string, number>();

/** A question to him from a tool; `settled` once the server says it was answered. */
export type PermissionPart = {
  kind: "permission";
  id: string;
  tool: string;
  summary: string;
  detail: string;
  choices: PermissionChoice[];
  warning: string | null;
  /** Several files in one question (Save to folder): every path, the existing ones marked, with their diffs. */
  files?: BatchFile[] | null;
  settled: { choice: PermissionChoice; label: string } | null;
};

/** What a running command printed, for the terminal pane; `id` is the tool call's. */
export type CommandPart = { kind: "command"; id: string; output: string };

/**
 * An inline "Pick a folder" action: he asked for files or commands with no working folder set, or the folder he had
 * picked no longer exists (`missing`, the words to show). Kept with the saved reply, so it stays until he picks one.
 */
export type NoFolderPart = { kind: "no_folder"; missing?: string };

export type Part = { kind: "text"; text: string } | ToolPart | PermissionPart | CommandPart | PlanPart | NoFolderPart | ImagePart | NotePart | ProgressPart | SourcesPart;

/** The model that answered, as the server's `served` event names it, and the build mode it used. */
export type Served = { model: string; tools: boolean; build?: BuildMode };

/** How a reply went: measured by this page for a live run, or read back from the stored log. */
export type ReplyStats = { tokensPerSecond: number | null; seconds: number; served: Served | null; modelSeconds?: number | null };

export type Turn =
  /** `unanswered`: no reply was stored after it (the run was stopped or failed). */
  | { role: "user"; text: string; at: string | null; unanswered?: boolean }
  | {
      role: "assistant";
      parts: Part[];
      at: string | null;
      /** How the reply went, from the message that ended it; null for replies stored before that was kept. */
      reply: ReplyMeta | null;
      /** An earlier answer, replaced by Ask again (only while toTurns builds the versions). */
      superseded?: boolean;
      /** The earlier answers to the same question, oldest first: the pager shows them as versions 1 to n-1. */
      versions?: AssistantTurn[];
    };

export type AssistantTurn = Extract<Turn, { role: "assistant" }>;

/** A stored reply's footer, in the shape the live one has. */
export function statsOf(reply: ReplyMeta | null): ReplyStats | undefined {
  if (!reply) return undefined;
  return { tokensPerSecond: reply.tokens_per_second ?? null, seconds: reply.seconds, ...(reply.model_seconds != null ? { modelSeconds: reply.model_seconds } : {}), served: { model: reply.model, tools: reply.tools, ...(reply.build ? { build: reply.build } : {}) } };
}

/** A run in flight, as far as deciding what to show of it goes. */
export type RunView = {
  user: string | null;
  parts: Part[];
  error: string | null;
  stored: boolean;
  /** For a run this page attached to: how many stored messages came before it. */
  before?: number | null;
};

/**
 * The stored messages to draw above a run this page attached to mid-turn. The server stores each
 * step as it goes, and the run's events replay them all, so the log is cut where the run began.
 * A failed run is drawn from the whole reloaded log, as `shownRun` expects.
 */
export function settledMessages(messages: Message[], run: RunView | undefined): Message[] {
  if (!run || run.error || run.before == null) return messages;
  return messages.slice(0, run.before);
}

/**
 * Where the server will cut the log for a message sent now: the same words as an unanswered last question are
 * answered where they stand (the server does not store them again), anything else comes after the whole log.
 * A retry (`text` null) stores no message and goes on from the log as it stands, so it comes after all of it.
 */
export function expectedBefore(messages: Message[], text: string | null, attachments = false): number {
  const last = messages.at(-1);
  return text !== null && !attachments && last?.role === "user" && last.content === text ? messages.length - 1 : messages.length;
}

/** After streamed words, this long a quiet means the model is writing something it does not stream: a tool call. */
export const QUIET_MS = 3000;

/**
 * What the line under a reply in flight says: `start` before its first word, `writing` while the
 * model works on its next step, nothing while a tool runs, he is asked something, or words stream.
 */
export function waitFor(parts: Part[], quietMs: number, drawing = false): "start" | "writing" | null {
  // A Gemini web status line stands for the wait itself; it is not an answer part.
  parts = dropProgress(parts);
  if (parts.some((part) => (part.kind === "tool" && part.state === "running") || (part.kind === "permission" && part.settled === null))) return null;
  const last = parts.at(-1);
  if (last === undefined) return "start";
  // A drawing has no next step: once its picture is settled nothing more is written.
  if (drawing && last.kind === "image" && last.status !== "running") return null;
  if (last.kind === "text" && quietMs < QUIET_MS) return null;
  return "writing";
}

/**
 * What the page draws for a run under the stored transcript. Once a model took the message, the
 * server has stored it and every step done; after a failure the transcript is reloaded with them,
 * so only the error is left to show here, or the question and its steps would show twice.
 */
export function shownRun(run: RunView): { user: string | null; parts: Part[] } {
  if (run.error && run.stored) return { user: null, parts: [] };
  return { user: run.user, parts: run.parts };
}

/** Rebuilds the conversation from the stored log, pairing each tool call with its result. */
export function toTurns(messages: Message[]): Turn[] {
  const results = new Map<string, { output: string; sources: ToolSource[] }>();
  for (const message of messages) {
    if (message.role === "tool") results.set(message.tool_call_id, { output: message.content, sources: message.sources ?? [] });
  }

  const turns: Turn[] = [];
  /** Turns whose answer pictures came back on their steps; an older reply keeps them in its footer. */
  const placed = new Set<number>();
  for (const message of messages) {
    if (message.role === "tool") {
      // A turn that ended on a tool keeps its footer on that result.
      const last = turns.at(-1);
      if (message.reply && last?.role === "assistant") last.reply = message.reply;
    } else if (message.role === "user") {
      turns.push({ role: "user", text: message.content, at: message.created_at ?? null });
    } else if (message.role === "assistant") {
      const parts: Part[] = [];
      if (message.content) parts.push({ kind: "text", text: message.content });
      // Pictures drawn in this step's answer, where they were drawn: after its words, before its calls.
      if (message.pictures) {
        parts.push(imagesFromAnswer(message.pictures.ids, message.created_at ?? null, message.pictures.missing ?? [], message.pictures.ids[0] ?? `${message.created_at ?? ""}-${turns.length}`));
        placed.add(turns.length);
      }
      for (const call of message.tool_calls ?? []) {
        const result = results.get(call.id);
        // A picture is drawn as its card, not as a tool row.
        if (call.name === IMAGE_TOOL) {
          parts.push(imageFromStored(call.id, call.arguments, result?.output, message.created_at ?? null));
          continue;
        }
        parts.push({
          kind: "tool",
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          state: result === undefined ? "failed" : result.output.startsWith("error:") ? "failed" : "done",
          output: result?.output ?? null,
          sources: result?.sources ?? [],
          startedAt: null,
          ms: watched.get(call.id) ?? null,
        });
        // A plan he has not decided on is drawn from the stored call, so it survives a reload.
        if (call.name === PLAN_TOOL && result && !result.output.startsWith("error:")) parts.push({ kind: "plan", id: call.id, arguments: call.arguments });
      }
      // One reply can span several model steps; show them as a single turn. An earlier version is a turn of its own.
      const last = turns.at(-1);
      const reply = message.reply ?? null;
      const superseded = message.superseded === true;
      if (last?.role === "assistant" && Boolean(last.superseded) === superseded) {
        last.parts.push(...parts);
        if (reply) last.reply = reply;
        if (message.pictures) {
          placed.delete(turns.length);
          placed.add(turns.length - 1);
        }
      } else turns.push({ role: "assistant", parts, at: message.created_at ?? null, reply, ...(superseded ? { superseded } : {}) });
    }
  }
  // Earlier answers to one question fold into the answer that replaced them, as its versions.
  for (let index = turns.length - 1; index > 0; index -= 1) {
    const earlier = turns[index - 1];
    const turn = turns[index];
    if (earlier?.role !== "assistant" || !earlier.superseded || turn?.role !== "assistant") continue;
    const { superseded: _old, versions: older = [], ...kept } = earlier;
    turn.versions = [...older, kept, ...(turn.versions ?? [])];
    turns.splice(index - 1, 1);
  }
  // A question with no reply after it: the next turn is his too, or it is the last.
  turns.forEach((turn, index) => {
    if (turn.role === "user" && turns[index + 1]?.role !== "assistant") turn.unanswered = true;
  });
  // A reply's notes go under its words, once, from the meta that ended it.
  // Pictures drawn inside an answer come back from the reply's ids, after its words and before its notes.
  turns.forEach((turn, index) => {
    if (turn.role !== "assistant") return;
    if (turn.reply?.images?.length && !placed.has(index)) turn.parts.push(imagesFromAnswer(turn.reply.images, turn.at));
    if (turn.reply?.sources?.length) turn.parts = withSources(turn.parts, turn.reply.sources);
    if (turn.reply?.notes?.length) turn.parts.push(...noteParts(turn.reply.notes));
  });
  return turns;
}

/**
 * A question to him stops the running call's clock: it waits from the ask, and its own time starts when he
 * answers. The call is the newest one still running, as the permission card's own `callId` is.
 */
function waitingOf(parts: Part[], event: AgentEvent): Part[] {
  if (event.type !== "permission_asked" && event.type !== "permission_settled") return parts;
  let index = parts.length - 1;
  while (index >= 0 && !(parts[index]?.kind === "tool" && (parts[index] as ToolPart).state === "running")) index -= 1;
  const call = parts[index];
  if (call?.kind !== "tool") return parts;
  const now = new Date().toISOString();
  const changed: ToolPart = event.type === "permission_asked" ? { ...call, waitingSince: now } : call.waitingSince ? { ...call, waitingSince: null, startedAt: now } : call;
  return changed === call ? parts : parts.map((part, at) => (at === index ? changed : part));
}

/** Folds one streamed event into the reply so far. */
export function applyEvent(parts: Part[], event: AgentEvent): Part[] {
  switch (event.type) {
    case "text_delta": {
      parts = dropProgress(parts);
      const last = parts.at(-1);
      return last?.kind === "text"
        ? [...parts.slice(0, -1), { kind: "text", text: last.text + event.text }]
        : [...parts, { kind: "text", text: event.text }];
    }
    case "text_replace":
      return replaceText(dropProgress(parts), event.replaced, event.text);
    case "progress":
      return withProgress(parts, event.stage, event.ahead ?? null, event.until ?? null);
    case "tool_started":
      // A picture's call is drawn by its image events as a card, not as a tool row.
      if (event.name === IMAGE_TOOL) return parts;
      return [
        ...parts,
        {
          kind: "tool",
          id: event.id ?? `${event.name}-${parts.length}`,
          name: event.name,
          arguments: event.arguments ?? null,
          state: "running",
          output: null,
          sources: [],
          startedAt: new Date().toISOString(),
          ms: null,
        },
      ];
    case "tool_finished": {
      // Old servers identify the call by name only; settle the first one still running.
      const index = parts.findIndex(
        (part) => part.kind === "tool" && part.state === "running" && (event.id ? part.id === event.id : part.name === event.name),
      );
      const settled = parts[index];
      if (settled?.kind !== "tool") {
        // A picture whose events stopped short still ends with its call's result.
        const image = parts.findIndex((part) => part.kind === "image" && part.status === "running" && part.id === event.id);
        const card = parts[image];
        if (card?.kind !== "image" || !event.output) return parts;
        const stored = imageFromStored(card.id, JSON.stringify({ prompt: card.prompt, aspect: card.aspect, count: card.count }), event.output, card.startedAt);
        return parts.map((part, at) => (at === image ? { ...stored, eventId: card.eventId, fromImage: card.fromImage, versionOf: card.versionOf, source: card.source, typicalMs: card.typicalMs, images: stored.images.length ? stored.images : card.images } : part));
      }
      // The server's own measure leaves out any wait for him; an older server's is measured here.
      const ms = event.ms ?? (settled.startedAt ? Math.max(Date.now() - new Date(settled.startedAt).getTime(), 0) : null);
      if (ms !== null && event.id) watched.set(event.id, ms);
      return parts.map((part, at) =>
        at === index && part.kind === "tool"
          ? { ...part, state: event.ok === false ? "failed" : "done", output: event.output ?? null, sources: event.sources ?? [], ms, waitingSince: null }
          : part,
      );
    }
    default:
      // The kinds later levels add fold their own events.
      return PART_REDUCERS.reduce((folded, reduce) => reduce(folded, event), waitingOf(parts, event));
  }
}
