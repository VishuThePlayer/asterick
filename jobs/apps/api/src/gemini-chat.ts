import type { BrowserToolName } from "@asterick/shared";
import type { ToolOutput } from "@asterick/ai";
import {
  bridgeRequestId, capReply, geminiDefaults, isBridgeTimeout, isNotAttempted, shapeReply,
  type GeminiProgress, type GeminiStatus, type GeminiToolReply, type RequestCaps,
} from "./gemini-web.js";

/**
 * POST /v1/gemini/chat (docs/design/neon-direct-and-fast.md 3): Gemini's web chat for Asterick and Relay, as one
 * route both are thin clients of. The bridge owns turning OpenAI-style messages into one prompt (`flattenMessages`)
 * and the deadline ladder; Comma owns everything on the page. `/v1/comma/call` with `gemini_web` keeps working, and
 * both share `runGeminiWeb` (the caps, the refund, the cancel when the bridge stops waiting, the CAPTCHA status).
 */

/** The caller's whole budget when it names none, and the range it may name. */
export const CHAT_DEFAULT_DEADLINE_MS = 150_000;
export const CHAT_MIN_DEADLINE_MS = 40_000;
export const CHAT_MAX_DEADLINE_MS = 900_000;
/** Comma finishes this long before the bridge stops waiting, so Comma always answers first. */
export const COMMA_MARGIN_MS = 10_000;
/** A comment line on a quiet stream, so proxies and clients do not drop it. */
export const PING_MS = 15_000;

export type Flattened = { text: string; images: string[] };

/**
 * System and conversation messages as one prompt (a port of Relay's `flatten`, checked against the same vectors in
 * test/flatten-vectors.json): system and developer messages first, then `User:` and `Assistant:` turns; one user
 * message with no system prompt is sent as it is; `image_url` parts become images. A string is the refusal.
 */
export function flattenMessages(messages: unknown): Flattened | string {
  if (!Array.isArray(messages)) return "messages must be a list.";
  const system: string[] = [];
  const turns: string[] = [];
  const images: string[] = [];
  for (const message of messages as Array<Record<string, unknown> | null>) {
    const content = message?.content;
    let text: string;
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) {
      const texts: string[] = [];
      for (const part of content as Array<Record<string, unknown> | null>) {
        if (part?.type === "text") texts.push(typeof part.text === "string" ? part.text : "");
        else if (part?.type === "image_url") {
          const field = part.image_url as unknown;
          const url = typeof field === "string" ? field : typeof (field as { url?: unknown } | null)?.url === "string" ? (field as { url: string }).url : null;
          if (url === null) return "image_url needs a url";
          images.push(url);
        } else return "gemini-web takes text and image_url parts only";
      }
      text = texts.join("\n");
    } else return "message content must be text or a list of parts";
    const role = message?.role;
    if (role === "system" || role === "developer") system.push(text);
    else if (role === "assistant") turns.push(`Assistant: ${text}`);
    else turns.push(`User: ${text}`);
  }
  if (!turns.length) return "no user message";
  // Like Rust's trim_start_matches: every leading "User: " goes.
  const conversation = turns.length === 1 ? turns[0]!.replace(/^(User: )+/, "") : turns.join("\n\n");
  return { text: system.length ? `${system.join("\n\n")}\n\n${conversation}` : conversation, images };
}

/**
 * The system and developer messages taken out of `messages` (AI Studio puts them in its System instructions field, 2.3):
 * their texts, and the rest, flattened as flattenMessages does. Gemini web keeps flattening them into the prompt.
 */
export function liftSystem(messages: unknown): { system: string[]; rest: unknown } {
  if (!Array.isArray(messages)) return { system: [], rest: messages };
  const system: string[] = [];
  const rest: unknown[] = [];
  for (const message of messages as Array<Record<string, unknown> | null>) {
    const role = message?.role;
    const content = message?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) && content.every((part) => (part as { type?: unknown } | null)?.type === "text")
      ? (content as Array<{ text?: unknown }>).map((part) => (typeof part.text === "string" ? part.text : "")).join("\n") : null;
    if ((role === "system" || role === "developer") && text !== null) system.push(text);
    else rest.push(message);
  }
  return { system, rest };
}

/** The ladder for one caller budget: Comma's deadline and the bridge's wait. A string is the refusal. */
export function ladder(deadlineMs: unknown): { comma: number; bridge: number } | string {
  const deadline = deadlineMs === undefined || deadlineMs === null ? CHAT_DEFAULT_DEADLINE_MS : deadlineMs;
  if (typeof deadline !== "number" || !Number.isFinite(deadline) || deadline < CHAT_MIN_DEADLINE_MS || deadline > CHAT_MAX_DEADLINE_MS)
    return `deadline_ms must be between ${CHAT_MIN_DEADLINE_MS} and ${CHAT_MAX_DEADLINE_MS} (the caller's whole budget; Comma gets ${COMMA_MARGIN_MS / 1000} s less).`;
  const bridge = Math.floor(deadline);
  return { comma: bridge - COMMA_MARGIN_MS, bridge };
}

export type ChatRequest = { client: string; requestId: string; stream: boolean; images: unknown[]; args: Record<string, unknown>; waitMs: number };
/** How a site reads a chat body: `lift` takes the system messages (and a `system` field) out of the prompt into `args.system`. */
export type ChatBodyOptions = { lift?: boolean };

/** Fields of the route passed on to Comma's gemini_web as they are (when given). */
export const GEMINI_CHAT_PASSED: readonly string[] = ["mode", "model", "thinking", "aspect_ratio", "canvas", "keep_chat", "priority", "pool"];

/**
 * The route's body as a site tool call, or the refusal (`status` 400 or 403). Images are resolved by the caller.
 * `passed` are the body fields handed on to the tool as they are (when given); `tool` names it in the refusal.
 */
export function parseChatBody(raw: unknown, clients: ReadonlySet<string>, passed: readonly string[] = GEMINI_CHAT_PASSED, tool = "gemini_web", options: ChatBodyOptions = {}): ChatRequest | { status: 400 | 403; error: { code: string; message: string } } {
  const bad = (message: string) => ({ status: 400 as const, error: { code: "bad_args", message } });
  const body = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const client = typeof body.client === "string" && /^[a-z0-9-]{1,40}$/.test(body.client) ? body.client : null;
  if (!client) return bad("client is required: a short name of 1-40 lowercase letters, digits or dashes.");
  if (!clients.has(client)) return { status: 403, error: { code: "forbidden_caller", message: `${tool} is only for Asterick and Relay.` } };
  const requestId = typeof body.request_id === "string" && /^[\w.-]{1,80}$/.test(body.request_id) ? body.request_id : null;
  if (!requestId) return bad("request_id is required: up to 80 letters, digits, dots, dashes or underscores (a repeat is answered, never typed twice).");
  if (body.stream !== undefined && typeof body.stream !== "boolean") return bad("stream must be true or false.");
  let prompt: Flattened;
  const system: string[] = [];
  if (options.lift) {
    if (body.system !== undefined && body.system !== null && typeof body.system !== "string") return bad("system must be text.");
    if (typeof body.system === "string" && body.system.trim()) system.push(body.system);
  }
  if (body.messages !== undefined) {
    const lifted = options.lift ? liftSystem(body.messages) : { system: [], rest: body.messages };
    system.push(...lifted.system);
    const flat = flattenMessages(lifted.rest);
    if (typeof flat === "string") return bad(flat);
    prompt = flat;
  } else if (typeof body.prompt === "string" && body.prompt.trim()) prompt = { text: body.prompt, images: [] };
  else return bad("messages or prompt is required.");
  if (body.images !== undefined && !Array.isArray(body.images)) return bad("images must be a list of file paths or URLs.");
  const steps = ladder(body.deadline_ms);
  if (typeof steps === "string") return bad(steps);
  const args: Record<string, unknown> = { prompt: prompt.text, request_id: requestId, deadline_ms: steps.comma };
  const systemText = system.map((text) => text.trim()).filter(Boolean).join("\n\n");
  if (systemText) args.system = systemText;
  for (const key of passed) if (body[key] !== undefined && body[key] !== null) args[key] = body[key];
  return { client, requestId, stream: body.stream === true, images: [...prompt.images, ...((body.images as unknown[] | undefined) ?? [])], args, waitMs: steps.bridge };
}

type Bridge = { call(runId: string, tool: BrowserToolName, args: Record<string, unknown>, timeoutMs?: number): Promise<ToolOutput> };
export type GeminiDeps = { bridge: Bridge; caps: RequestCaps; status: GeminiStatus };
/** What a chat site's run needs from the app: the bridge, and the CAPTCHA banner it observes. */
export type SiteDeps = { bridge: Bridge; status: Pick<GeminiStatus, "observe"> };
/** One request's place in a site's caps: taken when it starts, given back when it never reached the page. */
export type CapCounter = { take(): "hourly_cap" | "daily_cap" | null; refund(): void; reply(code: "hourly_cap" | "daily_cap"): GeminiToolReply };
/** A chat site the bridge drives through Comma (Gemini web, AI Studio): its tools, defaults, caps and refund rule. */
export type ChatSite = {
  tool: BrowserToolName; cancel: BrowserToolName;
  /** The call's arguments from what the caller gave (defaults merged in). */
  args(given: Record<string, unknown>): Record<string, unknown>;
  counter(client: string, args: Record<string, unknown>): CapCounter;
  /** Whether a reply means the request never reached the site (so it does not count against the caps). */
  notAttempted(reply: GeminiToolReply): boolean;
  /** The site's own check of a reply (AI Studio: the JSON against the schema, `bad_json`), given the call's arguments. */
  check?(args: Record<string, unknown>, reply: GeminiToolReply): GeminiToolReply;
  /** The extension's answer as one shape, its pictures saved in the site's folder (default shapeReply: Gemini web's). */
  shape?(client: string, output: ToolOutput): Promise<GeminiToolReply>;
};

/** Gemini web as a chat site: its own caps instance (one count for every client), partials as suffixes. */
export const geminiSite = (caps: RequestCaps): ChatSite => ({
  tool: "gemini_web", cancel: "gemini_cancel",
  // Partials as suffixes (and a reset after a rewrite): DeltaFeed reads both shapes, so this is safe with any Comma
  // that knows the argument (a Comma older than it refuses `partials`; reload Comma first).
  args: (given) => ({ ...geminiDefaults(), ...given, partials: "suffix" }),
  counter: (client) => ({ take: () => caps.take(client), refund: () => caps.refund(client), reply: (code) => capReply(code, caps) }),
  notAttempted: isNotAttempted,
});

/**
 * One site chat call through the bridge, shared by /v1/comma/call and the chat routes: counted against the site's caps
 * (given back when it never reached the page), with an id, cancelled in Comma when the bridge stops waiting, and
 * observed for the CAPTCHA banner. `given` already has its images resolved.
 */
export async function runSiteChat(deps: SiteDeps, site: ChatSite, client: string, given: Record<string, unknown>, waitMs: number, counted = true): Promise<GeminiToolReply> {
  const args = site.args(given);
  const counter = site.counter(client, args);
  const stopped = counted ? counter.take() : null;
  if (stopped) return counter.reply(stopped);
  if (!args.request_id) args.request_id = bridgeRequestId();
  const output = await deps.bridge.call(`caller:${client}`, site.tool, args, waitMs);
  // The bridge gave up waiting: the caller has hung up, so Comma stops the request and frees its lane at once.
  if (isBridgeTimeout(output)) void deps.bridge.call(`caller:${client}`, site.cancel, { request_id: args.request_id }, 10_000).catch(() => undefined);
  const shaped = site.shape ? await site.shape(client, output) : await shapeReply(client, output);
  const reply = site.check ? site.check(args, shaped) : shaped;
  if (counted && site.notAttempted(reply)) counter.refund();
  deps.status.observe(reply);
  return reply;
}

/** One gemini_web call (see runSiteChat), with Gemini web's caps. */
export function runGeminiWeb(deps: GeminiDeps, client: string, given: Record<string, unknown>, waitMs: number, counted = true): Promise<GeminiToolReply> {
  return runSiteChat(deps, geminiSite(deps.caps), client, given, waitMs, counted);
}

/** The reply's result with the bridge's own time added to its `timings`. */
export function withBridgeTime(reply: GeminiToolReply, startedAt: number, now = Date.now()): GeminiToolReply {
  if (!reply.ok || !reply.result) return reply;
  const timings = reply.result.timings && typeof reply.result.timings === "object" ? reply.result.timings as Record<string, unknown> : {};
  return { ...reply, result: { ...reply.result, timings: { ...timings, bridge_ms: Math.max(0, now - startedAt) } } };
}

/** Request ids the route has already counted, so a repeat (answered by Comma from its first run) is not counted twice. */
export class SeenIds {
  private ids = new Set<string>();
  constructor(private readonly keep = 500) {}
  /** True the first time an id is seen. */
  first(id: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.add(id);
    while (this.ids.size > this.keep) { const oldest = this.ids.values().next().value; if (oldest === undefined) break; this.ids.delete(oldest); }
    return true;
  }
  forget(id: string) { this.ids.delete(id); }
}

/** A delta of the SSE stream: the text to add, or with `reset` the whole text so far, which replaces what was sent. */
export type Delta = { seq: number; text: string; reset?: true };
/** What the SSE stream of one request sends, in order. */
export type ChatEvent = { event: "progress"; data: Omit<GeminiProgress, "request_id"> } | { event: "delta"; data: Delta } | { event: "done"; data: Record<string, unknown> } | { event: "error"; data: Record<string, unknown> };

/**
 * Turns Comma's partials into deltas. A whole text (older Comma): only text that extends what was already sent goes
 * out (a rewrite is skipped, so nothing is ever sent twice). A suffix: sent on when its `at` is the length already
 * sent; a gap (a lost message) makes the feed wait for a reset or the end. A reset replaces the text sent and goes out
 * whole with `reset: true`. `done.text` is authoritative either way.
 */
export class DeltaFeed {
  private sent = "";
  private seq = 0;
  private deaf = false;
  next(piece: string | { at: number; add: string; reset?: boolean }): Delta | null {
    if (typeof piece === "string") {
      if (piece.length <= this.sent.length || !piece.startsWith(this.sent)) return null;
      return this.emit(piece.slice(this.sent.length), piece);
    }
    if (piece.reset) {
      this.deaf = false;
      this.sent = piece.add;
      this.seq += 1;
      return { seq: this.seq, text: piece.add, reset: true };
    }
    if (this.deaf || piece.at !== this.sent.length) { this.deaf = true; return null; }
    if (!piece.add) return null;
    return this.emit(piece.add, this.sent + piece.add);
  }
  private emit(text: string, whole: string): Delta {
    this.sent = whole;
    this.seq += 1;
    return { seq: this.seq, text };
  }
}
