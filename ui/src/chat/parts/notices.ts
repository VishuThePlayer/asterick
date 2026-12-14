// The chat's small notices, kept free of views so node's test runner can load them.
import type { AgentEvent } from "../../api";
import type { Part } from "../turns";

/** The window event that opens the folder chip's picker. */
export const PICK_FOLDER = "asterick:pick-folder";

/** Adds the "Pick a folder" action once per reply. */
export function noFolder(parts: Part[], event: AgentEvent): Part[] {
  if (event.type !== "no_folder" || parts.some((part) => part.kind === "no_folder")) return parts;
  return [...parts, { kind: "no_folder" }];
}

/** Route steps that answer without tools at thinking High (Gemini web: a slow tool turn spends its hourly allowance). */
const NO_TOOLS_ON_HIGH = /^relay:gemini-web(:|$)/;

/**
 * The hint by the thinking control when the picked model answers without tools at this level:
 * "Neon on High answers without tools." with a one-click switch to Low. Null when it has tools.
 */
export function toolsHint(model: string, name: string, thinking: string, levels: readonly string[]): { text: string; action: string; to: "low" } | null {
  if (!NO_TOOLS_ON_HIGH.test(model) || thinking !== "high" || !levels.includes("low")) return null;
  return { text: `${name} on High answers without tools.`, action: "Switch to Low for tools", to: "low" };
}
