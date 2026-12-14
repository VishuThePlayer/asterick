import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { DATA_DIR } from "./paths.js";
import { readEnv } from "./env.js";

/**
 * Bridge side of the gemini_web tool: turns the caller's images (file paths, http(s) URLs, data URLs) into files
 * the browser can attach, and saves the pictures Gemini made under DATA_DIR/gemini-web/<client>/.
 */
export const GEMINI_CLIENTS: ReadonlySet<string> = new Set(["asterick", "asterick-auto", "relay"]);
export const GEMINI_TIMEOUT_MS = 240_000;
/** Fields of Comma's gemini_status passed on by GET /v1/comma/gemini-status as they are (Comma's STATUS_PASSTHROUGH; the contract test checks both match). */
export const GEMINI_STATUS_PASSTHROUGH: readonly string[] = ["lanes", "lane_b_place", "lane_a_warm", "cleanup", "split_api"];
/** The bridge's wait for one call: 10 s past the deadline the caller gave Comma, so Comma always answers first. */
export function geminiTimeout(deadlineMs: unknown): number {
  return typeof deadlineMs === "number" && Number.isFinite(deadlineMs) && deadlineMs > 0 ? Math.min(deadlineMs, 900_000) + 10_000 : GEMINI_TIMEOUT_MS;
}
/** An id for a gemini_web call that came without one, so the bridge can cancel it when it stops waiting. */
export const bridgeRequestId = () => `brg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
/** The bridge's own "timed out" (ExtensionBridge.call): Comma never answered in time. */
export const isBridgeTimeout = (output: { text: string; isError?: boolean }) => output.isError === true && /^Browser tool "[\w]+" timed out after/.test(output.text);
export const GEMINI_DEFAULT_POOL = 2;
export const GEMINI_DEFAULT_MODEL = "Auto";
export const GEMINI_HOURLY_CAP = 20;
export const GEMINI_DAILY_CAP = 40;
/** The largest picture the bridge takes in (an input) or hands on: Rust's own limit (providers/image.rs), so a 2K transparent PNG is not refused half way. Shared by Gemini web and AI Studio. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const EXTENSIONS: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" };

/** Where a site's pictures live: DATA_DIR/<folder>/<client>/ (Gemini web's `gemini-web`, AI Studio's `aistudio`). */
export type PictureFolder = "gemini-web" | "aistudio";
export const siteDir = (folder: PictureFolder, client: string, dataDir = DATA_DIR) => join(dataDir, folder, client);
export const geminiDir = (client: string, dataDir = DATA_DIR) => siteDir("gemini-web", client, dataDir);
export const PICTURE_TYPES: Readonly<Record<string, string>> = TYPES;
export const pictureStamp = () => stamp();

const stamp = () => `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}`;

/** Settings the extension needs on every call: the Google account index and the pool size (see README). */
export function geminiDefaults(env: Record<string, string | undefined> = process.env) {
  const user = Number(readEnv("GEMINI_WEB_USER", env) ?? 1);
  const pool = Number(readEnv("GEMINI_WEB_POOL", env) ?? GEMINI_DEFAULT_POOL);
  const model = (readEnv("GEMINI_WEB_MODEL", env) ?? "").trim();
  return {
    // The model every request runs on when the caller names none (never "whatever the tab had last").
    model: model || GEMINI_DEFAULT_MODEL,
    user: Number.isInteger(user) && user >= 0 && user < 10 ? user : 1,
    pool: Number.isFinite(pool) ? Math.min(2, Math.max(1, Math.floor(pool))) : GEMINI_DEFAULT_POOL,
  };
}

/**
 * Web requests per UTC hour and day, ONE count for every client (Asterick and Relay share the same Google
 * account, so Google sees one pace). A request is counted when it starts (`take`) and given back (`refund`) when
 * it never reached Gemini (paused for a CAPTCHA, busy, or backing off). The `client` argument is kept for the
 * callers' sake and ignored.
 */
export class RequestCaps {
  private seen: number[] = [];
  constructor(
    readonly hourly = GEMINI_HOURLY_CAP,
    readonly daily = GEMINI_DAILY_CAP,
    private readonly now: () => number = Date.now,
  ) {}
  private today(): number[] {
    const day = Math.floor(this.now() / 86_400_000);
    this.seen = this.seen.filter((at) => Math.floor(at / 86_400_000) === day);
    return this.seen;
  }
  take(_client?: string): "hourly_cap" | "daily_cap" | null {
    const list = this.today();
    if (list.length >= this.daily) return "daily_cap";
    const hour = Math.floor(this.now() / 3_600_000);
    if (list.filter((at) => Math.floor(at / 3_600_000) === hour).length >= this.hourly) return "hourly_cap";
    list.push(this.now());
    return null;
  }
  refund(_client?: string) { this.today().pop(); }
  usage(_client?: string) {
    const list = this.today();
    const hour = Math.floor(this.now() / 3_600_000);
    return { hour: list.filter((at) => Math.floor(at / 3_600_000) === hour).length, day: list.length, hourly_cap: this.hourly, daily_cap: this.daily };
  }
}

export function capsFromEnv(env: Record<string, string | undefined> = process.env, now: () => number = Date.now): RequestCaps {
  const number = (name: string, fallback: number) => {
    const value = Number(readEnv(name, env));
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
  };
  return new RequestCaps(number("GEMINI_WEB_HOURLY_CAP", GEMINI_HOURLY_CAP), number("GEMINI_WEB_DAILY_CAP", GEMINI_DAILY_CAP), now);
}

/** The reply to a call that was stopped by a cap before it reached the browser. */
export const capReply = (code: "hourly_cap" | "daily_cap", caps: RequestCaps): GeminiToolReply => ({
  ok: false,
  error: { code, message: code === "hourly_cap" ? `Hourly cap of ${caps.hourly} Gemini web requests reached.` : `Daily cap of ${caps.daily} Gemini web requests reached.` },
});

const PAUSE_CODES = new Set(["captcha", "captcha_paused"]);
/** Whether a reply means the request never really reached Gemini (so it does not count against the caps). */
export const isNotAttempted = (reply: GeminiToolReply) => !reply.ok && (PAUSE_CODES.has(reply.error?.code ?? "") || reply.error?.code === "backoff" || reply.error?.code === "busy");

/** What the bridge last learned about a CAPTCHA pause: shown by GET /v1/comma/gemini-status so Asterick can put up a banner. */
export class GeminiStatus {
  paused = false;
  since = "";
  message = "";
  /** `tag` and `needsYou` name the site in the log and the banner (AI Studio has its own instance). */
  constructor(private readonly log: (line: string) => void = (line) => console.warn(line), private readonly clock: () => string = () => new Date().toISOString(), private readonly tag = "gemini", private readonly needsYou = "Gemini needs you: tick the check in the Gemini tab") {}
  /** Learns from one tool reply. */
  observe(reply: GeminiToolReply) {
    if (!reply.ok && PAUSE_CODES.has(reply.error?.code ?? "")) {
      if (!this.paused) {
        this.paused = true;
        this.since = this.clock();
        this.message = this.needsYou;
        this.log(`[${this.tag}] PAUSED for a CAPTCHA. ${this.message}.`);
      }
    } else if (this.paused && reply.ok) {
      this.set(false);
    }
  }
  /** Takes the extension's own word (from the gemini_status tool). */
  adopt(live: { paused?: boolean; since?: string; message?: string }) {
    if (live.paused && !this.paused) { this.paused = true; this.since = live.since ?? this.clock(); this.message = live.message ?? ""; this.log(`[${this.tag}] PAUSED for a CAPTCHA. ${this.message}.`); }
    if (!live.paused && this.paused) this.set(false);
  }
  private set(paused: boolean) {
    this.paused = paused;
    this.since = "";
    this.message = "";
    this.log(`[${this.tag}] resumed: the CAPTCHA is done.`);
  }
  snapshot() { return { paused: this.paused, since: this.since, message: this.message }; }
}

/** Writes the bytes of one input image under <client>/in/ and returns the absolute path. */
async function saveInput(client: string, bytes: Buffer, mime: string, dataDir: string, folder: PictureFolder): Promise<string> {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new Error(`An image must be 1 byte to ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
  const dir = join(siteDir(folder, client, dataDir), "in");
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${stamp()}${EXTENSIONS[mime] ?? ".png"}`);
  await writeFile(path, bytes);
  return path;
}

/** Every image as an absolute file path: a local image file is used where it is, anything else is saved first. */
export async function resolveImages(client: string, images: unknown, dataDir = DATA_DIR, fetcher: typeof fetch = fetch, folder: PictureFolder = "gemini-web"): Promise<string[]> {
  if (images === undefined) return [];
  if (!Array.isArray(images) || images.some((item) => typeof item !== "string" || !item)) throw new Error("images must be a list of file paths or URLs.");
  const paths: string[] = [];
  for (const item of images as string[]) {
    const data = /^data:(image\/[a-z+.-]+);base64,(.*)$/is.exec(item);
    if (data) { paths.push(await saveInput(client, Buffer.from(data[2]!, "base64"), data[1]!.toLowerCase(), dataDir, folder)); continue; }
    if (/^https?:\/\//i.test(item)) {
      const response = await fetcher(item);
      const mime = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!response.ok || !EXTENSIONS[mime]) throw new Error(`Could not fetch an image from ${item.slice(0, 80)}.`);
      paths.push(await saveInput(client, Buffer.from(await response.arrayBuffer()), mime, dataDir, folder));
      continue;
    }
    if (!isAbsolute(item) || !TYPES[extname(item).toLowerCase()]) throw new Error(`"${item.slice(0, 80)}" is not an absolute path to a png, jpg, webp or gif.`);
    const info = await stat(item).catch(() => null);
    if (!info?.isFile() || info.size === 0 || info.size > MAX_IMAGE_BYTES) throw new Error(`"${item.slice(0, 80)}" is not a readable image of at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
    paths.push(resolve(item));
  }
  return paths;
}

/** Saves the data-URL pictures the site made and returns their paths. */
export async function saveOutputs(client: string, images: string[], dataDir = DATA_DIR, folder: PictureFolder = "gemini-web"): Promise<string[]> {
  const dir = siteDir(folder, client, dataDir);
  await mkdir(dir, { recursive: true });
  const base = stamp();
  return Promise.all(images.map(async (image, index) => {
    const mime = /^data:([^;,]+)/.exec(image)?.[1]?.toLowerCase() ?? "image/png";
    const path = join(dir, `${base}-${index + 1}${EXTENSIONS[mime] ?? ".png"}`);
    await writeFile(path, Buffer.from(image.replace(/^data:[^,]*,/, ""), "base64"));
    return path;
  }));
}

/** The file for GET /v1/comma/gemini-files/<client>/<name> (and aistudio-files), or null. Only plain names inside the client's folder. */
export async function readOutput(client: string, name: string, dataDir = DATA_DIR, folder: PictureFolder = "gemini-web"): Promise<{ bytes: Buffer; type: string } | null> {
  if (!/^[a-z0-9-]{1,40}$/.test(client) || name !== basename(name) || !/^[\w.-]+$/.test(name)) return null;
  const type = TYPES[extname(name).toLowerCase()];
  if (!type) return null;
  try { return { bytes: await readFile(join(siteDir(folder, client, dataDir), name)), type }; } catch { return null; }
}

/**
 * A failure carries its code and words, and when known: when to try again, the kept chat's link, and Gemini's own words.
 * From Comma's gemini_web also what the request knew when it failed: whether the prompt was sent, the stage, the path
 * log and the step times, the time since the send, the page's indicators, and the prompt and prompt-box lengths.
 */
export type GeminiToolError = {
  code: string; message: string; retry_at?: string; chat_url?: string; detail?: string;
  sent?: boolean; stage?: string; paths?: string[]; timings?: Record<string, number | string>; since_send_ms?: number;
  streaming?: boolean; thinking?: boolean; prompt_chars?: number; type_via?: string; composer_chars?: number;
};
/** The failure fields Comma adds that pass through as they are, by type. */
const FAILURE_STRINGS = ["retry_at", "chat_url", "detail", "stage", "type_via"] as const;
const FAILURE_NUMBERS = ["since_send_ms", "prompt_chars", "composer_chars"] as const;
const FAILURE_FLAGS = ["sent", "streaming", "thinking"] as const;
export type GeminiToolReply = { ok: boolean; result?: Record<string, unknown>; error?: GeminiToolError };

export const COMMA_OFFLINE = "Comma is not connected. Open Edge (the Comma side panel), then Retry.";

/** A bridge failure that is not the extension's JSON (no socket, a socket that dropped, the bridge's own timeout) as a code. */
export function bridgeFailure(text: string): GeminiToolError {
  if (/comma_offline|not connected/i.test(text)) return { code: "comma_offline", message: COMMA_OFFLINE };
  if (/extension disconnected|connection was replaced/i.test(text)) return { code: "comma_offline", message: "Comma disconnected during the request (Edge closed, or the extension restarted). Retry to ask again." };
  if (/timed out after/i.test(text)) return { code: "timeout", message: text };
  return { code: "failed", message: text };
}

/** The extension's answer as one shape: `result` (with `images` as saved paths) or `error {code, message}`. */
export async function shapeReply(client: string, output: { text: string; isError?: boolean; ok?: boolean; images?: string[] }, dataDir = DATA_DIR, folder: PictureFolder = "gemini-web"): Promise<GeminiToolReply> {
  const failed = output.isError === true || output.ok === false;
  let parsed: Record<string, unknown> | null = null;
  try { parsed = JSON.parse(output.text) as Record<string, unknown>; } catch { parsed = null; }
  if (failed) {
    if (typeof parsed?.error !== "string") return { ok: false, error: bridgeFailure(output.text) };
    const error: GeminiToolError = { code: parsed.error, message: typeof parsed.message === "string" ? parsed.message : output.text };
    // The extras pass through unchanged, so Relay and Asterick can offer "Try at 6:40", "Open in Gemini" or quote Gemini,
    // and can tell a request that never reached Gemini (`sent: false`) from one that did, with its timings.
    for (const key of FAILURE_STRINGS) if (typeof parsed[key] === "string" && parsed[key]) error[key] = parsed[key] as string;
    for (const key of FAILURE_NUMBERS) if (typeof parsed[key] === "number" && Number.isFinite(parsed[key])) error[key] = parsed[key] as number;
    for (const key of FAILURE_FLAGS) if (typeof parsed[key] === "boolean") error[key] = parsed[key] as boolean;
    if (Array.isArray(parsed.paths)) error.paths = parsed.paths.filter((item): item is string => typeof item === "string");
    if (parsed.timings && typeof parsed.timings === "object" && !Array.isArray(parsed.timings)) {
      error.timings = Object.fromEntries(Object.entries(parsed.timings as Record<string, unknown>).filter((entry): entry is [string, number | string] => typeof entry[1] === "string" || (typeof entry[1] === "number" && Number.isFinite(entry[1]))));
    }
    return { ok: false, error };
  }
  if (!parsed) return { ok: false, error: { code: "failed", message: "The browser sent an answer that is not JSON." } };
  const images = output.images?.length ? await saveOutputs(client, output.images, dataDir, folder) : [];
  return { ok: true, result: { ...parsed, images } };
}

/** The latest stage of each running gemini_web request, by the caller's request_id, for GET /v1/comma/gemini-progress/:id. */
export type GeminiProgress = { request_id: string; stage: string; at: string; ahead?: number | undefined; running?: number | undefined };
/** One piece of a streaming answer, as Comma sent it: the whole text so far (older Comma), or what was added (`at`, `add`, maybe `reset`). */
export type PartialPiece = { seq: number; text: string } | { seq: number; at: number; add: string; reset?: boolean };
export type BoardEvent = { type: "progress"; value: GeminiProgress } | ({ type: "partial" } & PartialPiece);
export class ProgressBoard {
  private entries = new Map<string, { value: GeminiProgress; seen: number }>();
  /** Listeners per request id (the SSE stream of /v1/gemini/chat), pushed to instead of polled. */
  private listeners = new Map<string, Set<(event: BoardEvent) => void>>();
  constructor(private readonly keep = 200, private readonly ttlMs = 30 * 60_000, private readonly now: () => number = Date.now) {}
  set(value: GeminiProgress) {
    this.entries.delete(value.request_id);
    this.entries.set(value.request_id, { value, seen: this.now() });
    while (this.entries.size > this.keep) { const oldest = this.entries.keys().next().value; if (oldest === undefined) break; this.entries.delete(oldest); }
    this.emit(value.request_id, { type: "progress", value });
  }
  /** The answer so far of a streaming request (the whole text so far): only told to listeners, never stored. */
  partial(id: string, seq: number, text: string) { this.emit(id, { type: "partial", seq, text }); }
  /** What was added to a streaming answer (or, with `reset`, the whole text again): only told to listeners. */
  suffix(id: string, seq: number, at: number, add: string, reset = false) { this.emit(id, { type: "partial", seq, at, add, ...(reset ? { reset: true } : {}) }); }
  /** Listens to one request's stages and partial texts; returns the way to stop. */
  subscribe(id: string, listener: (event: BoardEvent) => void): () => void {
    const set = this.listeners.get(id) ?? new Set();
    set.add(listener);
    this.listeners.set(id, set);
    return () => { set.delete(listener); if (!set.size) this.listeners.delete(id); };
  }
  private emit(id: string, event: BoardEvent) {
    for (const listener of [...(this.listeners.get(id) ?? [])]) { try { listener(event); } catch { /* one listener's failure is not the board's */ } }
  }
  get(id: string): GeminiProgress | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (this.now() - entry.seen > this.ttlMs) { this.entries.delete(id); return null; }
    return entry.value;
  }
}
