import type { RunEvent } from "./api";
import { describeTool } from "./describeTool";

export type StepState = "ok" | "fail" | "busy" | "note" | "error";

export type Step = {
  key: string;
  state: StepState;
  label: string;
  /** The tool's output, shown collapsed; empty for notes. */
  detail: string;
  /** How long a finished tool call took. */
  durationMs: number | null;
};

type Tool = { id: string; name: string; args: unknown; startedAt: number; result?: { ok: boolean; text: string; at: number } };

/** Tools that handle what the user typed or a saved secret: their output is never shown. */
const HIDDEN_OUTPUT = ["form_input", "fill_form", "type", "key", "select_option"];

const clip = (text: string, max: number) => text.replace(/\s*\n\s*/g, " ").slice(0, max);

/** Turns a run's events into steps: one row per tool call from "Preparing" to its label, plus the agent's notes and errors. */
export function buildSteps(events: RunEvent[]): Step[] {
  const rows: (Tool | Step)[] = [];
  const tools = new Map<string, Tool>();

  for (const event of events) {
    const key = `${event.seq}`;
    const at = new Date(event.at).getTime();
    if (event.type === "tool_call_start" || event.type === "tool_call") {
      const existing = tools.get(event.id);
      if (existing) {
        if (event.type === "tool_call") existing.args = event.args;
        continue;
      }
      const tool: Tool = { id: event.id, name: event.name, args: event.type === "tool_call" ? event.args : null, startedAt: at };
      tools.set(event.id, tool);
      rows.push(tool);
    } else if (event.type === "tool_result") {
      const tool = tools.get(event.id);
      if (tool) tool.result = { ok: event.ok, text: event.text, at };
    } else if (event.type === "text" && event.text.trim()) {
      rows.push({ key, state: "note", label: clip(event.text.trim(), 200), detail: "", durationMs: null });
    } else if (event.type === "error") {
      rows.push({ key, state: "error", label: event.message, detail: "", durationMs: null });
    }
  }

  return rows.map((row): Step => {
    if ("state" in row) return row;
    const { result } = row;
    return {
      key: row.id,
      state: result ? (result.ok ? "ok" : "fail") : "busy",
      label: describeTool(row.name, row.args, result ? !result.ok : false),
      detail: result && !HIDDEN_OUTPUT.includes(row.name) ? clip(result.text, 600) : "",
      durationMs: result ? Math.max(result.at - row.startedAt, 0) : null,
    };
  });
}
