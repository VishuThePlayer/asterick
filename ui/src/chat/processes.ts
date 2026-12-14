import type { AgentEvent } from "../api";

/** A process a chat started with start_process: it keeps running after the call, and after Asterick restarts. */
export type BackgroundProcess = { id: string; name: string; command: string; url: string | null; ended: boolean; started_at: number; tail: string };

export const processesKey = (session: number | null) => ["chat-processes", session] as const;

/** The tools whose end can change the list: a process started, stopped, or found ended. */
const PROCESS_TOOLS = new Set(["start_process", "stop_process", "process_status"]);

/**
 * Whether this event may have changed the chat's process list. A finished call names no tool, so its name is
 * read from the started calls by id.
 */
export function touchesProcesses(event: AgentEvent, names: ReadonlyMap<string, string> = new Map()): boolean {
  if (event.type !== "tool_finished") return false;
  return PROCESS_TOOLS.has(event.name ?? names.get(event.id ?? "") ?? "");
}

/** Every 5 s while one runs, or while this chat's run is live (a call may start one); an idle empty list waits. */
export function processPollMs(data: BackgroundProcess[] | undefined, running: boolean): number | false {
  return running || (data ?? []).some((process) => !process.ended) ? 5_000 : false;
}
