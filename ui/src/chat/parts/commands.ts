import type { AgentEvent } from "../../api";
import type { CommandPart, Part, RunView, ToolPart, Turn } from "../turns";

/** The tool whose calls the terminal pane shows. */
export const RUN_COMMAND = "run_command";

/** One command in the terminal pane. */
export type CommandEntry = {
  /** The tool call's id. */
  id: string;
  command: string;
  state: "running" | "done" | "failed";
  /** What it printed: streamed while this page watched, otherwise what the model was given. */
  output: string;
  exit: number | null;
  seconds: number | null;
  /** How it ended in words: "exit 0 in 3.2 s", "stopped after 120 s (timeout)", "stopped by the user", or the refusal. */
  ended: string | null;
};

/** Appends a `command_output` chunk to its call's output, starting it on the first chunk. */
export function commandOutput(parts: Part[], event: AgentEvent): Part[] {
  if (event.type !== "command_output") return parts;
  const index = parts.findIndex((part) => part.kind === "command" && part.id === event.id);
  if (index === -1) return [...parts, { kind: "command", id: event.id, output: event.chunk }];
  return parts.map((part, at) => (at === index && part.kind === "command" ? { ...part, output: part.output + event.chunk } : part));
}

function commandOf(args: string | null): string {
  if (!args) return "";
  try {
    const parsed = JSON.parse(args) as { command?: unknown };
    return typeof parsed.command === "string" ? parsed.command : args;
  } catch {
    return args;
  }
}

/** The result's first line says how it ended; the rest is the head and tail of the output. */
export function readResult(result: string): Pick<CommandEntry, "exit" | "seconds" | "ended" | "output"> & { failed: boolean } {
  if (result.startsWith("error:")) return { exit: null, seconds: null, ended: result.slice(6).trim(), output: "", failed: true };
  const cut = result.indexOf("\n");
  const first = cut === -1 ? result : result.slice(0, cut);
  const output = cut === -1 ? "" : result.slice(cut + 1);
  const exit = /^exit (-?\d+) in ([\d.]+) s$/.exec(first);
  if (exit) return { exit: Number(exit[1]), seconds: Number(exit[2]), ended: first, output, failed: exit[1] !== "0" };
  const timeout = /^stopped after (\d+) s \(timeout\)$/.exec(first);
  if (timeout) return { exit: null, seconds: Number(timeout[1]), ended: first, output, failed: true };
  const killed = /^killed after ([\d.]+) s$/.exec(first);
  return { exit: null, seconds: killed ? Number(killed[1]) : null, ended: first, output, failed: true };
}

function entryOf(tool: ToolPart, streamed: CommandPart | undefined): CommandEntry {
  const command = commandOf(tool.arguments);
  if (tool.state === "running" || tool.output === null) {
    return { id: tool.id, command, state: tool.state === "running" ? "running" : "failed", output: streamed?.output ?? "", exit: null, seconds: null, ended: null };
  }
  const read = readResult(tool.output);
  return {
    id: tool.id,
    command,
    state: read.failed ? "failed" : "done",
    // What streamed is whole; the stored result has only its head and tail.
    output: streamed?.output ?? read.output,
    exit: read.exit,
    seconds: read.seconds,
    ended: read.ended,
  };
}

/** This chat's commands in order: the stored ones, then the run in flight. Rebuilt after a reload from the stored calls and results. */
export function commandEntries(turns: Turn[], live: Part[] = []): CommandEntry[] {
  const parts = [...turns.flatMap((turn) => (turn.role === "assistant" ? turn.parts : [])), ...live];
  const streamed = new Map<string, CommandPart>();
  for (const part of parts) if (part.kind === "command") streamed.set(part.id, part);
  const seen = new Set<string>();
  const entries: CommandEntry[] = [];
  for (const part of parts) {
    if (part.kind !== "tool" || part.name !== RUN_COMMAND || seen.has(part.id)) continue;
    seen.add(part.id);
    entries.push(entryOf(part, streamed.get(part.id)));
  }
  // The live copy of a call is newer than the stored one.
  return entries.map((entry) => {
    const fresh = live.find((part): part is ToolPart => part.kind === "tool" && part.id === entry.id);
    return fresh ? entryOf(fresh, streamed.get(entry.id)) : entry;
  });
}

/**
 * True when this chat has a command to show: one that printed or ended. A command still waiting on his answer
 * has nothing to show yet, so the pane does not open on a question.
 */
export function hasCommands(turns: Turn[], run: RunView | null): boolean {
  return commandEntries(turns, run?.parts).some((entry) => entry.state !== "running" || entry.output !== "");
}

/** The newest command's id, so a pane he closed opens again for the next one. */
export function newestCommandId(turns: Turn[], run: RunView | null): string | null {
  return commandEntries(turns, run?.parts).at(-1)?.id ?? null;
}
