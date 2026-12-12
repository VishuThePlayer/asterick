import type { AgentEvent, Message, ToolSource } from "../api";

type ToolState = "running" | "done" | "failed";

export type ToolPart = {
  kind: "tool";
  id: string;
  name: string;
  arguments: string | null;
  state: ToolState;
  output: string | null;
  sources: ToolSource[];
  /** When a live call began; unknown for calls rebuilt from the stored log. */
  startedAt: string | null;
  /** How long the call took, in ms; known only for calls this page watched. */
  ms: number | null;
};

/** The stored log has no timings, so the durations this page measured are kept here and survive the reload that follows a run. */
const watched = new Map<string, number>();

export type Part = { kind: "text"; text: string } | ToolPart;

export type Turn = { role: "user"; text: string; at: string | null } | { role: "assistant"; parts: Part[]; at: string | null };

/** Rebuilds the conversation from the stored log, pairing each tool call with its result. */
export function toTurns(messages: Message[]): Turn[] {
  const results = new Map<string, { output: string; sources: ToolSource[] }>();
  for (const message of messages) {
    if (message.role === "tool") results.set(message.tool_call_id, { output: message.content, sources: message.sources ?? [] });
  }

  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      turns.push({ role: "user", text: message.content, at: message.created_at ?? null });
    } else if (message.role === "assistant") {
      const parts: Part[] = [];
      if (message.content) parts.push({ kind: "text", text: message.content });
      for (const call of message.tool_calls ?? []) {
        const result = results.get(call.id);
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
      }
      // One reply can span several model steps; show them as a single turn.
      const last = turns.at(-1);
      if (last?.role === "assistant") last.parts.push(...parts);
      else turns.push({ role: "assistant", parts, at: message.created_at ?? null });
    }
  }
  return turns;
}

/** Folds one streamed event into the reply so far. */
export function applyEvent(parts: Part[], event: AgentEvent): Part[] {
  switch (event.type) {
    case "text_delta": {
      const last = parts.at(-1);
      return last?.kind === "text"
        ? [...parts.slice(0, -1), { kind: "text", text: last.text + event.text }]
        : [...parts, { kind: "text", text: event.text }];
    }
    case "tool_started":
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
      if (settled?.kind !== "tool") return parts;
      const ms = settled.startedAt ? Math.max(Date.now() - new Date(settled.startedAt).getTime(), 0) : null;
      if (ms !== null && event.id) watched.set(event.id, ms);
      return parts.map((part, at) =>
        at === index && part.kind === "tool"
          ? { ...part, state: event.ok === false ? "failed" : "done", output: event.output ?? null, sources: event.sources ?? [], ms }
          : part,
      );
    }
    default:
      return parts;
  }
}
