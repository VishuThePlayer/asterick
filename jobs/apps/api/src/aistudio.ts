// The bridge's side of Comma's aistudio_* tools (docs/design/aistudio-swap-plan.md 6.1, 6.2). Phase 0 passes the three
// read-only tools on (health, snapshot, models); the other eight are refused as not_built until their phase.
import type { BrowserToolName } from "@asterick/shared";
import { GEMINI_CLIENTS } from "./gemini-web.js";

/** The shell probes of phase 0: this client name may call only the read-only tools. */
export const AISTUDIO_PROBE_CLIENT = "aistudio-probe";
/** Read pages and menus only: no prompt is typed or run, so they are not counted against the caps. */
export const AISTUDIO_READ_TOOLS: ReadonlySet<string> = new Set(["aistudio_health", "aistudio_snapshot", "aistudio_models"]);
export const AISTUDIO_TOOLS: ReadonlySet<string> = new Set([
  "aistudio_chat", "aistudio_cancel", "aistudio_models", "aistudio_status", "aistudio_health", "aistudio_forget",
  "aistudio_snapshot", "aistudio_reset", "aistudio_build", "aistudio_build_status", "aistudio_export",
]);
/** What each read-only tool takes (Comma's KNOWN; the contract test checks every call against it). */
const READ_ARGS: Record<string, readonly string[]> = {
  aistudio_health: ["refresh", "user"],
  aistudio_models: ["refresh", "user"],
  aistudio_snapshot: ["url", "open"],
};

export const isAistudioTool = (tool: string | undefined): tool is BrowserToolName => !!tool && AISTUDIO_TOOLS.has(tool);

/** Why a client may not call this aistudio tool now, as the reply to send; null when it may. */
export function aistudioRefusal(client: string, tool: string): { status: 403 | 501; body: { ok: false; error: { code: string; message: string } } } | null {
  const read = AISTUDIO_READ_TOOLS.has(tool);
  if (!GEMINI_CLIENTS.has(client) && !(read && client === AISTUDIO_PROBE_CLIENT)) {
    return { status: 403, body: { ok: false, error: { code: "forbidden_caller", message: read ? `${tool} is only for Asterick, Relay and ${AISTUDIO_PROBE_CLIENT}.` : `${tool} is only for Asterick and Relay.` } } };
  }
  if (!read) return { status: 501, body: { ok: false, error: { code: "not_built", message: `${tool} is not built yet (AI Studio phase 0 has only aistudio_health, aistudio_snapshot and aistudio_models).` } } };
  return null;
}

/** Only the arguments the tool takes are passed on (a caller's extra field is dropped, never refused by Comma). */
export function aistudioArgs(tool: string, given: Record<string, unknown> | undefined): Record<string, unknown> {
  const takes = READ_ARGS[tool] ?? [];
  return Object.fromEntries(Object.entries(given ?? {}).filter(([key]) => takes.includes(key)));
}

/** The bridge's wait: 60 s, and 120 s for aistudio_models (it opens one new chat per known model). */
export const aistudioTimeout = (tool: string) => (tool === "aistudio_models" ? 120_000 : 60_000);
