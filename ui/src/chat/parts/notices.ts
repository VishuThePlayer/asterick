// The chat's small notices, kept free of views so node's test runner can load them.
import type { AgentEvent } from "../../api";
import type { Part } from "../turns";

/** The window event that opens the folder chip's picker. */
export const PICK_FOLDER = "asterick:pick-folder";
/** The window event the folder chip sends once he picked a folder (detail: `{ session }`). */
export const FOLDER_PICKED = "asterick:folder-picked";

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

/** Relay's reason codes for the web chat failing, in a few words. */
const WEB_FAILED: Record<string, string> = {
  timeout: "too slow",
  not_logged_in: "signed out",
  wrong_account: "on another Google account",
  captcha: "waiting for a CAPTCHA",
  captcha_paused: "waiting for a CAPTCHA",
  busy: "busy",
  quota: "rate limited",
  backoff: "backing off after a failure",
  no_composer: "not loading",
  failed: "failing",
};

/**
 * The footer's model. When Relay's Gemini API stood in for the web chat ("relay:gemini-web:Neon >
 * gemini-api:<model> (gemini-web failed: timeout)") it says so: "answered by Gemini API: Neon was too slow".
 */
export function servedText(model: string, tools: boolean, name: (id: string) => string): string {
  const [asked = "", by = ""] = model.split(" > ");
  if (by.startsWith("gemini-api:")) {
    const code = /gemini-web failed: (\w+)/.exec(by)?.[1] ?? (/gemini-web paused/.test(by) ? "captcha" : "failed");
    return `answered by Gemini API: ${name(asked)} was ${WEB_FAILED[code] ?? code.replaceAll("_", " ")}`;
  }
  return tools ? name(model) : `${name(model)}, without tools`;
}
