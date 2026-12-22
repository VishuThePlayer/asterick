import type { GeminiToolReply } from "./gemini-web.js";
import { studioModels, studioTextModel, studioTextReadback } from "@asterick/shared";
import type { ExtensionBridge } from "./bridge.js";

// The native profile is available only via /v1/aistudio/chat. The bridge translates
// this explicit opt-in to caller:vider. Old extensions do not accept that caller.
export const VIDER = "vider";
const nativeKeys = ["schema_mode", "system_mode", "require_settings"];
const fields = new Set([...nativeKeys, "client", "request_id", "prompt", "system", "schema", "mode", "model",
  "thinking", "keep_chat", "search", "stream", "deadline_ms", "priority"]);

export function nativeRefusal(client: string, value: unknown): string | null {
  const b = value as Record<string, unknown>;
  if (client !== VIDER) return nativeKeys.some(k => k in b) ? "Native settings require the dedicated vider client." : null;
  if (b.schema_mode !== "native" || b.system_mode !== "native" || b.require_settings !== true)
    return "Vider requires schema_mode and system_mode native, and require_settings true.";
  if (Object.keys(b).some(key => !fields.has(key)) || b.mode !== "text" || (b.stream !== undefined && b.stream !== false))
    return "Vider accepts a single text prompt and non-streaming JSON only. Omit images, history and extra fields.";
  if (typeof b.request_id !== "string" || !/^vider-[\w.-]{1,74}$/.test(b.request_id))
    return "Use a new request_id starting with vider- (up to 80 characters).";
  if (!studioTextModel(b.model) || (b.thinking !== undefined && !["low", "medium", "high"].includes(b.thinking as string)) ||
      b.keep_chat !== false || b.search !== false)
    return "Vider requires a supported Gemini text model, high/medium/low thinking, keep_chat false and search false.";
  if (typeof b.system !== "string" || !b.system.trim() || typeof b.prompt !== "string" || !b.prompt.trim())
    return "Vider requires separate, nonempty system and prompt text.";
  const schema = b.schema as Record<string, unknown> | undefined;
  if (!schema || typeof schema.type !== "string" || schema.type.toLowerCase() !== "object" ||
      !schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties) || !Object.keys(schema.properties).length)
    return "Use an object schema with named properties.";
  if (JSON.stringify(schema).length > 20000 || b.system.length > 60000 || b.prompt.length > 60000)
    return "Limit schema to 20000 characters and system and prompt to 60000 characters each.";
  return null;
}

export function supportsNativeModels(status: unknown): boolean {
  const flags = (status as { capabilities?: Record<string, unknown> } | null)?.capabilities;
  return flags?.native_settings_v1 === true && flags.native_text_models_v1 === true;
}

export function supportsNative(status: unknown, model: unknown = "gemini-4-neon"): boolean {
  const flags = (status as { capabilities?: Record<string, unknown> } | null)?.capabilities;
  return flags?.native_settings_v1 === true &&
    (model === "gemini-4-neon" || (studioTextModel(model) && supportsNativeModels(status)));
}

// No account, page URL, prompt, error diagnostics or unverified model label
// crosses the read-only boundary. A fallback ID is never a selectable model.
function modelRows(status?: Record<string, unknown>, result?: unknown) {
  const rows = (result as { models?: unknown } | null)?.models;
  const locks = status?.locked_models;
  return studioModels.map(({ id, label, text }) => {
    const matches = Array.isArray(rows) ? rows.filter(row => row?.id === id) : [];
    const row = matches.length === 1 ? matches[0] : undefined;
    const id_read: string = studioModels.some(m => m.id === row?.id_read) ? row.id_read : "";
    const levels = row?.thinking?.levels;
    const thinking = row?.thinking?.kind === "levels" && row.thinking.closed === true && Array.isArray(levels)
      ? ["high", "medium", "low"].filter(level => levels.some(v => typeof v === "string" && v.trim().toLowerCase() === level))
      : [];
    const available = text && supportsNative(status, id) && row?.available === true && id_read === id &&
      studioTextReadback(id, row.label) && thinking.length > 0 && !(Array.isArray(locks) && locks.includes(id));
    return { id, label, id_read, available, thinking: available ? thinking : [] };
  });
}

// The extension owns the account-scoped six-hour cache. A cold read can
// take 100s, so concurrent and subsequent polls share it. Never queue a
// second scan or keep a result across an extension reconnect.
export function nativeCatalog(bridge: ExtensionBridge) {
  type Rows = ReturnType<typeof modelRows>;
  const scan = async (): Promise<Rows> => {
    try {
      const connection = bridge.clientInfo;
      const live = await bridge.call("caller:asterick", "aistudio_status", {}, 4_000);
      if (live.isError || !bridge.connected || bridge.clientInfo !== connection) return modelRows();
      const status = JSON.parse(live.text);
      if (!supportsNative(status) || status.paused === true) return modelRows();
      const reply = await bridge.call("caller:asterick", "aistudio_models", {}, 120_000);
      if (!reply.isError && bridge.connected && bridge.clientInfo === connection)
        return modelRows(status, JSON.parse(reply.text));
    } catch { /* unavailable until Comma can verify settings again */ }
    return modelRows();
  };
  let inFlight: Promise<Rows> | null = null;
  return async () => {
    if (!bridge.connected) return modelRows();
    inFlight ??= scan().finally(() => { inFlight = null; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([inFlight, new Promise<Rows>(resolve => {
        timer = setTimeout(() => resolve(modelRows()), 6_000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  };
}

// No page diagnostics, chat identifiers, snippets of invalid output or account details cross this boundary.
export function nativeReply(reply: GeminiToolReply, requestId: string, thinking: unknown = "high", model: unknown = "gemini-4-neon"): GeminiToolReply {
  if (!reply.ok) {
    const { code, sent, stage, retry_at, detail } = reply.error ?? { code: "failed" };
    const safeDetail = detail && /^(schema-(input|commit|save|readback|edit|box)|tool-switch|system-box)$/.test(detail) ? detail : undefined;
    const messages: Record<string, string> = {
      bad_schema: "AI Studio could not save and read back this schema. Use a supported object schema.",
      bad_json: "The answer did not match the requested schema. No output accepted.",
      temporary_required: "Temporary Chat was not confirmed. Check the AI Studio temporary chat control.",
      thinking_unverified: "The requested thinking level could not be verified. Check the model's thinking menu.",
      system_unverified: "System instructions could not be confirmed in a new, separate field.",
      tools_unverified: "Structured outputs must be on and unrelated tools off.",
      settings_unverified: "The AI Studio page changed or settings could not be verified.",
      native_unavailable: "Update the Comma extension and bridge for native settings.",
    };
    return { ok: false, error: { code, message: messages[code] ?? "Comma could not complete the native AI Studio request.",
      ...(sent === undefined ? {} : { sent }), ...(stage ? { stage } : {}), ...(safeDetail ? { detail: safeDetail } : {}),
      ...(retry_at ? { retry_at } : {}) } };
  }
  const r = reply.result;
  if (!r || r.request_id !== requestId || r.settings_verified !== true || r.model !== model ||
      !studioTextReadback(model, r.model_label) || r.thinking_asked !== thinking || r.thinking_applied !== thinking ||
      r.schema_via !== "dialog" || r.schema_applied !== true || r.system_applied !== "field" ||
      r.search_applied !== false || r.tools_disabled !== true || r.temporary !== true || r.chat_cleanup !== "temporary" ||
      r.finish !== "stop" || !r.json || typeof r.json !== "object" || Array.isArray(r.json))
    return { ok: false, error: { code: "settings_unverified", sent: true, message: "Missing verified native settings or incomplete result. No output accepted." } };
  const keys = ["request_id", "settings_verified", "model", "model_label", "thinking_asked", "thinking_applied",
    "schema_applied", "schema_via", "system_applied", "search_applied", "tools_disabled", "temporary", "chat_cleanup",
    "finish", "json", "timings", "queued_ms", "ui_seconds"];
  return { ok: true, result: { ...Object.fromEntries(keys.map(k => [k, r[k]])), text: JSON.stringify(r.json), notes: [] } };
}
