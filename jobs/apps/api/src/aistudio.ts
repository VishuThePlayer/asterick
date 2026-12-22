// The bridge's side of Comma's aistudio_* tools (docs/design/aistudio-swap-plan.md 2.9, 6.1, 6.2). Phase 0: the three
// read-only tools (health, snapshot, models). Phase 1: aistudio_chat (text), cancel, status, forget and reset, with
// AI Studio's own caps. Phase 3: pictures (their fields, the files saved and served, a download moved out of
// Downloads). The build tools answer not_built until phase 5.
import { copyFile, mkdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { BrowserToolName } from "@asterick/shared";
import { readEnv } from "./env.js";
import { DATA_DIR } from "./paths.js";
import { GEMINI_CLIENTS, isNotAttempted, MAX_IMAGE_BYTES, PICTURE_TYPES, pictureStamp, RequestCaps, shapeReply, siteDir, type GeminiToolReply } from "./gemini-web.js";
import type { CapCounter, ChatSite } from "./gemini-chat.js";
import { jsonIn, schemaMismatch } from "./schema-check.js";

/** The shell probes of phase 0: this client name may call only the read-only tools. */
export const AISTUDIO_PROBE_CLIENT = "aistudio-probe";
/** Read pages and menus only: no prompt is typed or run, so they are not counted against the caps. */
export const AISTUDIO_READ_TOOLS: ReadonlySet<string> = new Set(["aistudio_health", "aistudio_snapshot", "aistudio_models"]);
export const AISTUDIO_TOOLS: ReadonlySet<string> = new Set([
  "aistudio_chat", "aistudio_cancel", "aistudio_models", "aistudio_status", "aistudio_health", "aistudio_forget",
  "aistudio_snapshot", "aistudio_reset", "aistudio_build", "aistudio_build_status", "aistudio_export",
]);
/** Not built yet (phase 5): refused here without reaching Comma. */
export const AISTUDIO_NOT_BUILT: ReadonlySet<string> = new Set(["aistudio_build", "aistudio_build_status", "aistudio_export"]);
/** What each tool takes (Comma's KNOWN; the contract test checks every call against it). */
const TOOL_ARGS: Record<string, readonly string[]> = {
  aistudio_health: ["refresh", "user"],
  aistudio_models: ["refresh", "user"],
  aistudio_snapshot: ["url", "open"],
  aistudio_chat: ["prompt", "system", "model", "thinking", "mode", "images", "search", "schema", "keep_chat", "aspect_ratio", "resolution", "background", "user", "request_id", "deadline_ms", "priority"],
  aistudio_cancel: ["request_id"],
  aistudio_status: [],
  aistudio_forget: ["chat_id"],
  aistudio_reset: [],
};

export const isAistudioTool = (tool: string | undefined): tool is BrowserToolName => !!tool && AISTUDIO_TOOLS.has(tool);

/** Why a client may not call this aistudio tool now, as the reply to send; null when it may. */
export function aistudioRefusal(client: string, tool: string): { status: 403 | 501; body: { ok: false; error: { code: string; message: string } } } | null {
  const read = AISTUDIO_READ_TOOLS.has(tool);
  if (!GEMINI_CLIENTS.has(client) && !(read && client === AISTUDIO_PROBE_CLIENT)) {
    return { status: 403, body: { ok: false, error: { code: "forbidden_caller", message: read ? `${tool} is only for Asterick, Relay and ${AISTUDIO_PROBE_CLIENT}.` : `${tool} is only for Asterick and Relay.` } } };
  }
  if (AISTUDIO_NOT_BUILT.has(tool)) return { status: 501, body: { ok: false, error: { code: "not_built", message: `${tool} is not built yet (AI Studio Build comes in phase 5).` } } };
  return null;
}

/** Only the arguments the tool takes are passed on (a caller's extra field is dropped, never refused by Comma). */
export function aistudioArgs(tool: string, given: Record<string, unknown> | undefined): Record<string, unknown> {
  const takes = TOOL_ARGS[tool] ?? [];
  return Object.fromEntries(Object.entries(given ?? {}).filter(([key]) => takes.includes(key)));
}

/** The bridge's default wait for one call: 120 s for aistudio_models, 10 s to cancel or reset, 60 s for the rest (a chat waits for its deadline). */
export const aistudioTimeout = (tool: string) => (tool === "aistudio_models" ? 120_000 : tool === "aistudio_cancel" || tool === "aistudio_reset" || tool === "aistudio_status" ? 10_000 : 60_000);

// ---- POST /v1/aistudio/chat ----
/**
 * Body fields of the chat route handed to aistudio_chat as they are (when given). `system` is not among them: the
 * system messages (and a `system` field) are lifted out of the prompt by parseChatBody (2.3). `json` is not passed (Comma does not
 * take it): with a schema the schema says it all; with none, the prompt asks for JSON and Asterick reads it, as today.
 */
export const AISTUDIO_CHAT_PASSED: readonly string[] = ["mode", "model", "thinking", "search", "schema", "keep_chat", "aspect_ratio", "resolution", "background", "priority"];
/**
 * Body fields of 6.2 not built yet (phase 2b). They are refused (`bad_args`), not ignored: a conversation dropped
 * silently would change the answer without anyone knowing.
 */
export const AISTUDIO_CHAT_LATER: readonly string[] = ["conversation"];
/** Body fields only a picture request (`mode: "image"`, phase 3) takes; refused on a text request for the same reason. */
export const AISTUDIO_PICTURE_FIELDS: readonly string[] = ["aspect_ratio", "resolution", "background"];
/** Why a chat body asks for something not built yet, or null; also a `schema` or `json` of the wrong kind, and picture fields on a text request. */
export function aistudioLaterRefusal(body: unknown, _images: unknown[]): string | null {
  const given = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (given.schema !== undefined && given.schema !== null && (typeof given.schema !== "object" || Array.isArray(given.schema))) return "schema must be a JSON schema object.";
  if (given.json !== undefined && given.json !== null && typeof given.json !== "boolean") return "json must be true or false.";
  const later = AISTUDIO_CHAT_LATER.filter((key) => given[key] !== undefined && given[key] !== null);
  if (later.length) return `${later.join(", ")} ${later.length === 1 ? "is" : "are"} not built yet for AI Studio (phase 2b).`;
  if (given.mode === "image") return given.schema !== undefined && given.schema !== null ? "schema is for text answers, not for mode \"image\"." : null;
  // Input pictures are allowed in text mode: Comma attaches them for the model to read (vision fallback).
  const picture = AISTUDIO_PICTURE_FIELDS.filter((key) => given[key] !== undefined && given[key] !== null);
  return picture.length ? `${picture.join(", ")} ${picture.length === 1 ? "is" : "are"} for mode "image" only.` : null;
}

// ---- pictures (plan 3 items 5, 6): saved under DATA_DIR/aistudio/<client>/, served by /v1/comma/aistudio-files ----
export const AISTUDIO_FOLDER = "aistudio" as const;
export const aistudioDir = (client: string, dataDir = DATA_DIR) => siteDir(AISTUDIO_FOLDER, client, dataDir);
/** The browser's Downloads folder, where a picture's own Download lands (ASTERICK_AISTUDIO_DOWNLOADS_DIR, else ~/Downloads). */
export const aistudioDownloadsDir = (env: Record<string, string | undefined> = process.env) => resolve(readEnv("AISTUDIO_DOWNLOADS_DIR", env) ?? join(homedir(), "Downloads"));
/** `child` is a file somewhere under `parent` (case aside on Windows). */
const isInside = (parent: string, child: string) => {
  const rel = relative(process.platform === "win32" ? parent.toLowerCase() : parent, process.platform === "win32" ? child.toLowerCase() : child);
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
};
/**
 * A picture Comma took through the answer's Download (plan 3 item 5), moved out of Downloads into the client's
 * folder. Only a picture file (png, jpg, webp, gif) under the Downloads folder, 1 byte to MAX_IMAGE_BYTES, is moved;
 * anything else is refused, never touched. Returns the new path.
 */
export async function moveDownload(client: string, path: string, dataDir = DATA_DIR, downloadsDir = aistudioDownloadsDir()): Promise<string> {
  const from = resolve(path);
  const type = PICTURE_TYPES[extname(from).toLowerCase()];
  if (!isAbsolute(path) || !type) throw new Error(`"${basename(path).slice(0, 80)}" is not a picture file.`);
  if (!isInside(resolve(downloadsDir), from)) throw new Error(`"${basename(path).slice(0, 80)}" is not in the Downloads folder.`);
  const info = await stat(from).catch(() => null);
  if (!info?.isFile() || info.size === 0 || info.size > MAX_IMAGE_BYTES) throw new Error(`"${basename(path).slice(0, 80)}" is not a readable picture of at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
  const dir = aistudioDir(client, dataDir);
  await mkdir(dir, { recursive: true });
  const to = join(dir, `${pictureStamp()}-download${extname(from).toLowerCase()}`);
  await copyFile(from, to);
  await unlink(from).catch(() => undefined);
  return to;
}

/**
 * Comma's aistudio_chat reply as one shape (shapeReply): pictures read in the page saved under DATA_DIR/aistudio/<client>/,
 * and a picture that came as a download (`downloads`) moved there too; `images` lists them all. A picture request whose
 * every picture failed to move is `image_unreadable` (sent: it ran, so it counts).
 */
export async function aistudioShape(client: string, output: { text: string; isError?: boolean; ok?: boolean; images?: string[] }, dataDir = DATA_DIR, downloadsDir = aistudioDownloadsDir()): Promise<GeminiToolReply> {
  const reply = await shapeReply(client, output, dataDir, AISTUDIO_FOLDER);
  if (!reply.ok || !reply.result) return reply;
  const { downloads, ...result } = reply.result;
  const files = Array.isArray(downloads) ? downloads.filter((item): item is string => typeof item === "string" && !!item) : [];
  if (!files.length) return downloads === undefined ? reply : { ok: true, result };
  const images = Array.isArray(result.images) ? [...(result.images as string[])] : [];
  const failed: string[] = [];
  for (const file of files) {
    try { images.push(await moveDownload(client, file, dataDir, downloadsDir)); } catch (error) { failed.push(error instanceof Error ? error.message : String(error)); }
  }
  if (!images.length) return { ok: false, error: { code: "image_unreadable", message: `AI Studio drew the picture and Comma downloaded it, but the bridge could not take the file: ${failed.join("; ")}`, sent: true } };
  return { ok: true, result: { ...result, images, ...(failed.length ? { download_failures: failed } : {}) } };
}

/**
 * A structured answer checked against the schema it was asked with (2.5): the `json` Comma read from the code viewer,
 * else the first JSON in the text. One that does not parse or does not fit is `bad_json` (sent: it ran, so it counts),
 * and the route moves on. A fitting one rides in the done event as `json`.
 */
export function checkStructured(args: Record<string, unknown>, reply: GeminiToolReply): GeminiToolReply {
  const schema = args.schema;
  if (!reply.ok || !reply.result || !schema || typeof schema !== "object") return reply;
  const result = reply.result;
  const given = result.json;
  const value = given !== undefined && given !== null && typeof given === "object" ? given : typeof given === "string" ? jsonIn(given) : jsonIn(typeof result.text === "string" ? result.text : "");
  const timings = result.timings && typeof result.timings === "object" && !Array.isArray(result.timings) ? { timings: result.timings as Record<string, number | string> } : {};
  // What was read, so a bad_json can be told apart (a wrapped object, a cut text, prose) without asking Comma again.
  const strings = (list: unknown) => (Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []);
  const paths = strings(result.paths);
  const notes = strings(result.notes);
  const head = (typeof result.text === "string" ? result.text : "").slice(0, 300);
  const detail = JSON.stringify({ text: head, notes, paths: paths.slice(-40) });
  const bad = (message: string): GeminiToolReply => ({ ok: false, error: { code: "bad_json", message, sent: true, detail, ...(paths.length ? { paths } : {}), ...timings } });
  if (value === undefined) return bad("AI Studio's structured answer was not JSON.");
  const why = schemaMismatch(value, schema);
  if (why) return bad(`AI Studio's structured answer did not fit the schema: ${why}.`);
  return { ok: true, result: { ...result, json: value } };
}

/** Settings every aistudio_chat carries: the Google account index (AISTUDIO_USER, else GEMINI_WEB_USER, else 1). */
export function aistudioDefaults(env: Record<string, string | undefined> = process.env) {
  const user = Number(readEnv("AISTUDIO_USER", env) ?? readEnv("GEMINI_WEB_USER", env) ?? 1);
  return { user: Number.isInteger(user) && user >= 0 && user < 10 ? user : 1 };
}

// ---- caps (2.9): counted per family, starting guesses ----
export const AISTUDIO_CAP_DEFAULTS = { all: [40, 200], pro: [30, 120], image: [10, 40], build: [4, 12] } as const;
export type AistudioFamily = keyof typeof AISTUDIO_CAP_DEFAULTS;
const FAMILY_WORDS: Record<AistudioFamily, string> = { all: "AI Studio runs", pro: "AI Studio Neon and Pro runs", image: "AI Studio pictures", build: "AI Studio Build turns" };
/** Neon and Pro have their own, lower cap. */
export const isProModel = (model: unknown) => typeof model === "string" && /(^|-)(neon|pro)(-|$)/i.test(model);

/** AI Studio's own request caps: every run counts in `all`, and also in its family (Neon and Pro, pictures, Build turns). */
export class AistudioCaps {
  constructor(readonly families: Record<AistudioFamily, RequestCaps>) {}
  /** The families a call counts in, `all` first. */
  familiesOf(args: Record<string, unknown>): AistudioFamily[] {
    if (args.kind === "build") return ["all", "build"];
    if (args.mode === "image") return ["all", "image"];
    // A request with no model runs on Comma's default, Neon.
    return isProModel(args.model ?? "gemini-4-neon") ? ["all", "pro"] : ["all"];
  }
  /** One request's counter: taken in every family it counts in, or in none. */
  counter(args: Record<string, unknown>): CapCounter {
    const names = this.familiesOf(args);
    let stoppedBy: AistudioFamily = "all";
    return {
      take: () => {
        const taken: AistudioFamily[] = [];
        for (const name of names) {
          const code = this.families[name].take();
          if (code) { stoppedBy = name; for (const back of taken) this.families[back].refund(); return code; }
          taken.push(name);
        }
        return null;
      },
      refund: () => { for (const name of names) this.families[name].refund(); },
      reply: (code) => {
        const caps = this.families[stoppedBy];
        return { ok: false, error: { code, message: code === "hourly_cap" ? `Hourly cap of ${caps.hourly} ${FAMILY_WORDS[stoppedBy]} reached.` : `Daily cap of ${caps.daily} ${FAMILY_WORDS[stoppedBy]} reached.` } };
      },
    };
  }
  usage() { return Object.fromEntries(Object.entries(this.families).map(([name, caps]) => [name, caps.usage()])) as Record<AistudioFamily, ReturnType<RequestCaps["usage"]>>; }
}

/** The caps from the environment: AISTUDIO_HOURLY_CAP and _DAILY_CAP, and AISTUDIO_PRO_*, AISTUDIO_IMAGE_*, AISTUDIO_BUILD_*. */
export function aistudioCapsFromEnv(env: Record<string, string | undefined> = process.env, now: () => number = Date.now): AistudioCaps {
  const number = (name: string, fallback: number) => {
    const value = Number(readEnv(name, env));
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
  };
  const make = (prefix: string, [hourly, daily]: readonly [number, number]) => new RequestCaps(number(`${prefix}HOURLY_CAP`, hourly), number(`${prefix}DAILY_CAP`, daily), now);
  return new AistudioCaps({
    all: make("AISTUDIO_", AISTUDIO_CAP_DEFAULTS.all), pro: make("AISTUDIO_PRO_", AISTUDIO_CAP_DEFAULTS.pro),
    image: make("AISTUDIO_IMAGE_", AISTUDIO_CAP_DEFAULTS.image), build: make("AISTUDIO_BUILD_", AISTUDIO_CAP_DEFAULTS.build),
  });
}

/** A reply that means the request never reached AI Studio: paused, busy or backing off, or Comma's own `sent: false`. */
export const aistudioNotAttempted = (reply: GeminiToolReply) => isNotAttempted(reply) || (!reply.ok && reply.error?.sent === false);

/** AI Studio as a chat site for runSiteChat. */
export const aistudioSite = (caps: AistudioCaps): ChatSite => ({
  tool: "aistudio_chat", cancel: "aistudio_cancel",
  args: (given) => ({ ...aistudioDefaults(), ...given }),
  counter: (_client, args) => caps.counter(args),
  notAttempted: aistudioNotAttempted,
  check: checkStructured,
  shape: (client, output) => aistudioShape(client, output),
});

/** Fields of Comma's aistudio_status passed on by GET /v1/comma/aistudio-status as they are. */
export const AISTUDIO_STATUS_PASSTHROUGH: readonly string[] = ["lanes", "lane_b_place", "lane_a_warm", "cleanup", "locked_models", "selector_drift", "health"];
