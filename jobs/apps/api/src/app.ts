import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { isRemote } from "./remote.js";
import { streamSSE } from "hono/streaming";
import { buildResumeKnowledgeBase } from "@asterick/ai";
import {
  CandidateProfileSchema,
  ResumeTextImportSchema,
  StartRunSchema,
  JobStatusSchema,
} from "@asterick/shared";
import { detectBoard } from "@asterick/adapters";
import { z } from "zod";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ExtensionBridge } from "./bridge.js";
import { DATA_DIR } from "./paths.js";
import { GEMINI_CLIENTS, GEMINI_STATUS_PASSTHROUGH, GeminiStatus, geminiTimeout, capsFromEnv, geminiDefaults, readOutput, resolveImages, shapeReply } from "./gemini-web.js";
import { DeltaFeed, parseChatBody, PING_MS, runGeminiWeb, runSiteChat, SeenIds, withBridgeTime, type ChatRequest, type GeminiDeps, type SiteDeps } from "./gemini-chat.js";
import {
  AISTUDIO_CHAT_PASSED, AISTUDIO_FOLDER, AISTUDIO_STATUS_PASSTHROUGH, aistudioArgs, aistudioCapsFromEnv, aistudioLaterRefusal, aistudioRefusal, aistudioSite, aistudioTimeout, isAistudioTool,
} from "./aistudio.js";
import type { GeminiToolReply } from "./gemini-web.js";
import { RunManager } from "./runs.js";
import { VIDER, nativeCatalog, nativeRefusal, nativeReply, supportsNative, supportsNativeModels } from "./aistudio-native.js";
import { Services } from "./services.js";
import { SettingsStore } from "./settings.js";
import { JsonStore } from "./store.js";
import { CredentialVault } from "./vault.js";
import {
  LOCAL_PRESETS,
  localAvailable,
  startLocal,
  stopLocal,
} from "./local-llm.js";
import { snapshot } from "./watchdog.js";
import { decodeUtf8Json } from "./utf8-json.js";
import { mountTestForm } from "./test-form.js";
import { mountTestEasyApply } from "./test-easy-apply.js";
import { mountTestLeverLike } from "./test-lever-like.js";
import { mountTestRealLike } from "./test-real-like.js";

type Variables = { traceId: string };

// Browsers only call this API from Chrome/Edge extensions. Asterick's own pages reach it through
// Asterick's server, which forwards /api/jobs/* here, so no web origin is allowed.
const ALLOWED_ORIGIN = /^(chrome-)?extension:\/\/[a-p]{32}$/;

/**
 * gemini_health and gemini_models take only refresh, user and pool: the chat defaults also carry a model, which they
 * refuse (test/comma-contract.test.ts checks every call against Comma's own lists).
 */
function accountArgs(given: Record<string, unknown> | undefined): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...geminiDefaults(), ...(given ?? {}) };
  return Object.fromEntries(Object.entries(merged).filter(([key]) => key === 'refresh' || key === 'user' || key === 'pool'));
}

export function createServices(
  env: Record<string, string | undefined> = process.env,
): Services {
  return new Services(
    new JsonStore(join(DATA_DIR, "store.json")),
    new SettingsStore(DATA_DIR, env),
    new CredentialVault(DATA_DIR, env.VAULT_KEY),
    new ExtensionBridge(),
    new RunManager(),
  );
}

export function createApp(services: Services) {
  const app = new Hono<{ Variables: Variables }>();
  // Gemini web pacing and the CAPTCHA pause the bridge last heard of (per app, so tests do not share them).
  const geminiCaps = capsFromEnv();
  const geminiStatus = new GeminiStatus();
  /** What Comma last said about the page itself: degraded notes in a row, and its last health read. */
  const geminiPage: { drift: unknown[]; health: unknown; live: Record<string, unknown> } = { drift: [], health: null, live: {} };
  const geminiDeps: GeminiDeps = { bridge: services.bridge, caps: geminiCaps, status: geminiStatus };
  const chatIds = new SeenIds();
  // AI Studio (docs/design/aistudio-swap-plan.md 2.9): its own caps, counted per family, and its own CAPTCHA banner.
  const aistudioCaps = aistudioCapsFromEnv();
  const aistudioPause = new GeminiStatus(undefined, undefined, "aistudio", "AI Studio needs you: tick the check in the AI Studio tab");
  const aistudioDeps: SiteDeps = { bridge: services.bridge, status: aistudioPause };
  const aistudio = aistudioSite(aistudioCaps);
  const aistudioPage: { live: Record<string, unknown> } = { live: {} };
  const aistudioIds = new SeenIds();
  const studioClients = new Set([...GEMINI_CLIENTS, VIDER]);
  const modelsForVider = nativeCatalog(services.bridge);
  const nativeReady = async (model: unknown) => {
    try {
      if (!services.bridge.connected) return false;
      const live = await services.bridge.call("caller:asterick", "aistudio_status", {}, 4_000);
      return !live.isError && supportsNative(JSON.parse(live.text), model);
    } catch { return false; }
  };

  app.use(
    "*",
    cors({
      origin: (origin) => (ALLOWED_ORIGIN.test(origin) ? origin : null),
      allowHeaders: ["content-type", "x-asterick"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    }),
  );
  app.use("*", async (context, next) => {
    context.set("traceId", crypto.randomUUID());
    // CSRF guard for a localhost API: state-changing calls need a custom header, which
    // forces a CORS preflight that only our own web app / extension can pass.
    if (
      !["GET", "HEAD", "OPTIONS"].includes(context.req.method) &&
      context.req.header("x-asterick") !== "1" &&
      context.req.path !== "/v1/profile/resume/text"
    ) {
      return context.json(
        { code: "MISSING_HEADER", message: "Send x-asterick: 1" },
        403,
      );
    }
    await next();
    context.header("x-trace-id", context.get("traceId"));
  });

  // Phone access is handled by Asterick, which the tunnel points at and which forwards to this
  // API from the laptop. A request that still looks like it came from outside is refused.
  app.use("*", async (context, next) => {
    if (!isRemote(context)) return next();
    return context.json(
      { code: "LOCAL_ONLY", message: "This can only be done on the laptop." },
      403,
    );
  });

  const bad = (message: string) => ({ code: "BAD_REQUEST", message });
  // Asterick (port 8790) is what the tunnel points at. It asks here to turn a pairing code into a
  // session token and to check a token, and keeps the cookie and the deny list itself.
  app.post("/v1/remote/exchange", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as {
      code?: unknown;
      ip?: unknown;
    };
    try {
      const paired = await services.remote.pair(
        typeof body.code === "string" ? body.code : "",
        typeof body.ip === "string" && body.ip ? body.ip.slice(0, 64) : "unknown",
      );
      return context.json(paired);
    } catch (error) {
      return context.json(
        {
          code: "UNAUTHENTICATED",
          message: error instanceof Error ? error.message : "Wrong code.",
        },
        401,
      );
    }
  });
  app.post("/v1/remote/verify", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as {
      token?: unknown;
      ip?: unknown;
      action?: unknown;
    };
    const token = typeof body.token === "string" ? body.token : undefined;
    const session = await services.remote.session(token);
    // Asterick names each change a show session makes, for show mode's audit trail.
    if (token && session?.kind === "show" && typeof body.action === "string")
      await services.remote.record(
        token,
        typeof body.ip === "string" ? body.ip.slice(0, 64) : "unknown",
        body.action,
      );
    return context.json({
      running: (await services.remote.status()).running,
      valid: session !== null,
      kind: session?.kind ?? null,
      endsAt: session?.endsAt ?? null,
    });
  });
  app.get("/v1/remote/status", async (context) =>
    context.json(await services.remote.status()),
  );
  app.post("/v1/remote/start", async (context) => {
    try {
      return context.json(await services.remote.start());
    } catch (error) {
      return context.json(
        bad(error instanceof Error ? error.message : String(error)),
        400,
      );
    }
  });
  app.post("/v1/remote/stop", async (context) => {
    await services.remote.stop();
    return context.json(await services.remote.status());
  });
  // Show mode: the whole desktop app for a few hours. Like every /v1/remote route, laptop only.
  app.post("/v1/remote/show/start", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as {
      hours?: unknown;
    };
    try {
      return context.json(await services.remote.startShow(body.hours));
    } catch (error) {
      return context.json(
        bad(error instanceof Error ? error.message : String(error)),
        400,
      );
    }
  });
  app.post("/v1/remote/show/stop", async (context) =>
    context.json(await services.remote.endShow()),
  );
  app.post("/v1/remote/revoke", async (context) =>
    context.json(await services.remote.revoke()),
  );
  app.get("/v1/agent/view", async (context) => {
    const runId = context.req.query("runId")?.trim();
    const view = await services.agentView(runId || undefined);
    return view
      ? context.json(view)
      : context.json(
          bad("No browser connected or no tab open for this run."),
          409,
        );
  });
  const notFound = (message: string) => ({ code: "NOT_FOUND", message });
  const errorText = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

  app.get("/health", (context) =>
    context.json({
      ok: true,
      service: "asterick-api",
      traceId: context.get("traceId"),
      extensionConnected: services.bridge.connected,
    }),
  );

  app.get("/v1/llm/status", async (context) => {
    const router = await services.router();
    await router.probeLocal(context.req.query("refresh") === "1");
    return context.json(router.status());
  });

  // ---- local models (llama.cpp on D:\AI) ----
  app.get("/v1/local/presets", (context) =>
    context.json({
      available: localAvailable(),
      presets: LOCAL_PRESETS.map(({ id, label, detail, vision, needGb }) => ({
        id,
        label,
        detail,
        vision,
        needGb,
      })),
    }),
  );
  app.post("/v1/extension/reload", async (context) =>
    context.json(
      await services.bridge.call("system", "reload_extension", {}, 5_000),
    ),
  );
  /** Writes data-URL JPEGs under DATA_DIR/comma-shots/<client>/ and returns their absolute paths. */
  const saveShots = async (client: string, images: string[]) => {
    const dir = join(DATA_DIR, "comma-shots", client);
    await mkdir(dir, { recursive: true });
    const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}`;
    return Promise.all(images.map(async (image, index) => {
      const path = join(dir, `${stamp}${images.length > 1 ? `-${index + 1}` : ""}.jpg`);
      await writeFile(path, Buffer.from(image.replace(/^data:[^,]*,/, ""), "base64"));
      return path;
    }));
  };
  // Comma for outside callers (Asterick, other AIs). Laptop only (blocked for phones in remote.ts).
  // Reading works on any page. Where clicking and typing are allowed is decided by the extension, from a
  // list only its side panel can change, so no API caller can widen it.
  app.post("/v1/comma/call", async (context) => {
    // Strict UTF-8: a sloppy decode would turn stray bytes into U+FFFD and Comma would type garbage.
    const decoded = decodeUtf8Json(await context.req.arrayBuffer());
    if ("error" in decoded) return context.json({ error: decoded.error }, 400);
    const body = (decoded.value ?? {}) as {
      tool?: string;
      args?: Record<string, unknown>;
      /** Caller name. Each name gets its own tab and its calls run one at a time, so two callers never move each other's page. */
      client?: string;
    };
    // Every caller names itself: unnamed callers used to share one tab and trip over each other.
    const client = /^[a-z0-9-]{1,40}$/.test(body.client ?? "") ? (body.client as string) : null;
    if (!client)
      return context.json({ error: 'client is required: a short name of 1-40 lowercase letters, digits or dashes.' }, 400);
    if (client === VIDER) return context.json({ error: "Vider can only use /v1/aistudio/chat." }, 403);
    // Gemini's web chat: only Asterick and Relay, and a long timeout (an answer or a picture can take minutes).
    if (body.tool === "gemini_cancel") {
      if (!GEMINI_CLIENTS.has(client)) return context.json({ error: "gemini_web is only for Asterick and Relay." }, 403);
      const output = await services.bridge.call(`caller:${client}`, "gemini_cancel", { request_id: body.args?.request_id }, 10_000);
      return context.json(await shapeReply(client, output));
    }
    // Read-only checks of the Gemini page, and taking a kept chat off the list: not counted against the caps.
    if (body.tool === "gemini_health" || body.tool === "gemini_forget" || body.tool === "gemini_snapshot") {
      if (!GEMINI_CLIENTS.has(client)) return context.json({ error: "gemini_web is only for Asterick and Relay." }, 403);
      const args = body.tool === "gemini_forget" ? { chat_id: body.args?.chat_id } : body.tool === "gemini_snapshot" ? {} : accountArgs(body.args);
      const output = await services.bridge.call(`caller:${client}`, body.tool, args, 60_000);
      return context.json(await shapeReply(client, output));
    }
    if (body.tool === "gemini_web" || body.tool === "gemini_models") {
      if (!GEMINI_CLIENTS.has(client)) return context.json({ error: "gemini_web is only for Asterick and Relay." }, 403);
      const given = { ...(body.args ?? {}) };
      try { if (body.tool === "gemini_web") given.images = await resolveImages(client, given.images); }
      catch (error) { return context.json({ ok: false, error: { code: "bad_args", message: errorText(error) } }, 400); }
      // Hourly and daily caps, the id, the cancel when the bridge stops waiting: shared with /v1/gemini/chat.
      if (body.tool === "gemini_web") return context.json(await runGeminiWeb(geminiDeps, client, given, geminiTimeout(given.deadline_ms)));
      // The models list is read from the cache and not counted.
      const output = await services.bridge.call(`caller:${client}`, body.tool, accountArgs(given), geminiTimeout(given.deadline_ms));
      const reply = await shapeReply(client, output);
      geminiStatus.observe(reply);
      return context.json(reply);
    }
    // AI Studio: the read-only tools for Asterick, Relay and the aistudio-probe shell client; aistudio_chat counted
    // against AI Studio's caps (with the id and the cancel when the bridge stops waiting, as for gemini_web); cancel,
    // status, forget and reset passed on; the build tools answer not_built.
    if (isAistudioTool(body.tool)) {
      const refused = aistudioRefusal(client, body.tool);
      if (refused) return context.json(refused.body, refused.status);
      const args = aistudioArgs(body.tool, body.args);
      // Input pictures (file paths, URLs, data URLs) become files under DATA_DIR/aistudio/<client>/in/ first.
      if (body.tool === "aistudio_chat" && args.images !== undefined) {
        try { args.images = await resolveImages(client, args.images, DATA_DIR, fetch, AISTUDIO_FOLDER); }
        catch (error) { return context.json({ ok: false, error: { code: "bad_args", message: errorText(error) } }, 400); }
      }
      if (body.tool === "aistudio_chat") return context.json(await runSiteChat(aistudioDeps, aistudio, client, args, geminiTimeout(args.deadline_ms)));
      const output = await services.bridge.call(`caller:${client}`, body.tool, args, aistudioTimeout(body.tool));
      return context.json(await shapeReply(client, output));
    }
    const readOnly = [
      "read_page",
      "read_article",
      "read_job",
      "find",
      "get_page_text",
      "inspect_design",
      "tabs_list",
      "navigate",
      "open_tab",
      "switch_tab",
      "close_tab",
      "scroll",
      "screenshot",
      "video_frames",
      "download",
      "wait",
      "x_read_timeline",
      "x_search",
      "web_search",
    ];
    // click_sequence is gated like click: site allow-list, then one user approval for the whole batch.
    const acting = ["click", "type", "key", "form_input", "click_sequence"];
    // Fills X's composer for the user and never sends; the user presses Post.
    const composing = ["x_compose"];
    if (!body.tool || ![...readOnly, ...acting, ...composing].includes(body.tool))
      return context.json({ error: "That tool is not available here." }, 400);
    const args = body.args ?? {};
    const xStatus = /^https:\/\/(www\.)?(x|twitter)\.com\/[^/?#]+\/status\//.test(String(args.url ?? ""));
    const output = await services.bridge.call(
      `caller:${client}`,
      body.tool as never,
      args,
      // An X read may wait for its turn (one every 30 s) before it scrolls.
      body.tool === "x_read_timeline" || body.tool === "x_search" || (body.tool === "read_article" && xStatus) ? 150_000
        : body.tool === "x_compose" ? 60_000
        : body.tool === "video_frames" ? 90_000
        : body.tool === "download" ? 60_000 : 45_000,
    );
    // A CLI agent cannot see base64 in JSON: images become files it can open, and base64 stays out unless asked for.
    const { image, images, ...rest } = output;
    const extra: Record<string, unknown> = {};
    if (image) {
      extra.image_path = await saveShots(client, [image]).then((paths) => paths[0]);
      if (args.inline === true) extra.image = image;
    }
    if (images?.length) {
      const paths = await saveShots(client, images);
      const times = (() => { try { return (JSON.parse(output.text) as { times?: number[] }).times ?? []; } catch { return []; } })();
      extra.image_paths = paths.map((path, index) => ({ path, at: times[index] ?? null }));
    }
    return context.json({ ...rest, ...extra });
  });
  // Laptop only ("comma" is never reachable from a phone, crates/server/src/remote.rs): frees every Gemini lane, queued
  // request and tab-budget lease in Comma, for lanes that look stuck. Logged here and in Comma's service worker.
  app.post("/v1/comma/gemini-reset", async (context) => {
    const output = await services.bridge.call("system", "gemini_reset", {}, 15_000);
    console.warn(`[gemini] lanes reset from the laptop: ${output.text.slice(0, 400)}`);
    return context.json(await shapeReply("system", output), output.isError ? 502 : 200);
  });
  // Gemini's web chat for Asterick and Relay (docs/design/neon-direct-and-fast.md 3): messages or a prompt in, the
  // answer out, as one JSON reply or as SSE (progress, delta, done, error). Closing the stream cancels the request.
  /**
   * A chat route's reply (shared by /v1/gemini/chat and /v1/aistudio/chat): one JSON body, or SSE (progress, delta,
   * done, error) with pings on a quiet stream. Closing the stream before the answer cancels the request in Comma.
   */
  const chatReply = (context: Context<{ Variables: Variables }>, parsed: ChatRequest, run: () => Promise<GeminiToolReply>, cancelTool: "gemini_cancel" | "aistudio_cancel", failedWord: string) => {
    const { client, requestId } = parsed;
    if (!parsed.stream) return run().then((reply) => context.json(reply));
    return streamSSE(context, async (stream) => {
      let finished = false;
      let chain: Promise<unknown> = Promise.resolve();
      const send = (event: string, data: unknown) => { chain = chain.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).catch(() => undefined); };
      const feed = new DeltaFeed();
      const board = services.bridge.progress;
      const unsubscribe = board?.subscribe(requestId, (event) => {
        if (event.type === "progress") { const { request_id: _id, ...stage } = event.value; send("progress", stage); return; }
        const delta = feed.next("text" in event ? event.text : event);
        if (delta) send("delta", delta);
      }) ?? (() => undefined);
      const ping = setInterval(() => { chain = chain.then(() => stream.write(": ping\n\n")).catch(() => undefined); }, PING_MS);
      // The caller hung up before the answer: Comma stops the request and frees its lane.
      stream.onAbort(() => {
        clearInterval(ping);
        unsubscribe();
        if (!finished) void services.bridge.call(`caller:${client}`, cancelTool, { request_id: requestId }, 10_000).catch(() => undefined);
      });
      try {
        const known = board?.get(requestId);
        if (known) { const { request_id: _id, ...stage } = known; send("progress", stage); }
        const reply = await run();
        finished = true;
        unsubscribe();
        if (reply.ok) send("done", reply.result ?? {});
        else send("error", reply.error ?? { code: "failed", message: `${failedWord} failed.` });
        await chain;
      } finally { finished = true; clearInterval(ping); unsubscribe(); }
    });
  };
  app.post("/v1/gemini/chat", async (context) => {
    const startedAt = Date.now();
    const decoded = decodeUtf8Json(await context.req.arrayBuffer());
    if ("error" in decoded) return context.json({ ok: false, error: { code: "bad_args", message: decoded.error } }, 400);
    const parsed = parseChatBody(decoded.value, GEMINI_CLIENTS);
    if ("status" in parsed) return context.json({ ok: false, error: parsed.error }, parsed.status);
    const { client, requestId } = parsed;
    const args = { ...parsed.args };
    try { args.images = await resolveImages(client, parsed.images); }
    catch (error) { return context.json({ ok: false, error: { code: "bad_args", message: errorText(error) } }, 400); }
    // A repeat of an id is answered by Comma from its first run, and not counted again.
    const counted = chatIds.first(requestId);
    return chatReply(context, parsed, () => runGeminiWeb(geminiDeps, client, args, parsed.waitMs, counted).then((reply) => withBridgeTime(reply, startedAt)), "gemini_cancel", "Gemini");
  });
  // AI Studio's chat for Asterick and Relay (docs/design/aistudio-swap-plan.md 6.2): the contract of /v1/gemini/chat.
  // Phase 2: the system messages go to System instructions, a schema to Structured outputs (checked here, bad_json);
  // Phase 3: mode "image" takes the picture fields and input pictures (saved under aistudio/<client>/); conversations
  // are refused as not built, and picture fields on a text request are refused (never silently dropped).
  app.post("/v1/aistudio/chat", async (context) => {
    const startedAt = Date.now();
    const decoded = decodeUtf8Json(await context.req.arrayBuffer());
    if ("error" in decoded) return context.json({ ok: false, error: { code: "bad_args", message: decoded.error } }, 400);
    const parsed = parseChatBody(decoded.value, studioClients, AISTUDIO_CHAT_PASSED, "aistudio_chat", { lift: true });
    if ("status" in parsed) return context.json({ ok: false, error: parsed.error }, parsed.status);
    const refused = nativeRefusal(parsed.client, decoded.value);
    if (refused) return context.json({ ok: false, error: { code: "bad_args", sent: false, message: refused } }, 400);
    const later = aistudioLaterRefusal(decoded.value, parsed.images);
    if (later) return context.json({ ok: false, error: { code: "bad_args", message: later } }, 400);
    // A picture's inputs (plan 3 item 3) as files Comma attaches; none is sent as no field at all.
    const args = { ...parsed.args };
    if (parsed.client === VIDER) {
      if (!await nativeReady(args.model)) return context.json(nativeReply({ ok: false, error: {
        code: services.bridge.connected ? "native_unavailable" : "comma_offline", sent: false, message: "",
      } }, parsed.requestId), 503);
      args.priority = "background";
      args.thinking ??= "high";
      const counted = aistudioIds.first("@vider/" + parsed.requestId);
      const reply = await runSiteChat(aistudioDeps, aistudio, VIDER, args, parsed.waitMs, counted);
      return context.json(nativeReply(withBridgeTime(reply, startedAt), parsed.requestId, args.thinking, args.model));
    }
    if (parsed.images.length) {
      try { args.images = await resolveImages(parsed.client, parsed.images, DATA_DIR, fetch, AISTUDIO_FOLDER); }
      catch (error) { return context.json({ ok: false, error: { code: "bad_args", message: errorText(error) } }, 400); }
    }
    const counted = aistudioIds.first(parsed.requestId);
    return chatReply(context, parsed, () => runSiteChat(aistudioDeps, aistudio, parsed.client, args, parsed.waitMs, counted).then((reply) => withBridgeTime(reply, startedAt)), "aistudio_cancel", "AI Studio");
  });
  // Stops a running /v1/aistudio/chat (or aistudio_chat) request by its id.
  app.post("/v1/aistudio/cancel", async (context) => {
    const decoded = decodeUtf8Json(await context.req.arrayBuffer());
    if ("error" in decoded) return context.json({ ok: false, error: { code: "bad_args", message: decoded.error } }, 400);
    const body = (decoded.value ?? {}) as { client?: unknown; request_id?: unknown };
    const client = typeof body.client === "string" ? body.client : "";
    if (!studioClients.has(client)) return context.json({ ok: false, error: { code: "forbidden_caller", message: "Unsupported AI Studio caller." } }, 403);
    if (client === VIDER && (typeof body.request_id !== "string" || !/^vider-[\w.-]{1,74}$/.test(body.request_id)))
      return context.json({ ok: false, error: { code: "bad_args", message: "A Vider request_id is required." } }, 400);
    if (typeof body.request_id !== "string" || !body.request_id) return context.json({ ok: false, error: { code: "bad_args", message: "request_id is required." } }, 400);
    const output = await services.bridge.call(`caller:${client}`, "aistudio_cancel", { request_id: body.request_id }, 10_000);
    return context.json(await shapeReply(client, output));
  });
  // This route never accepts prompt, account, navigation or tool arguments.
  app.get("/v1/comma/aistudio-models", async context => {
    const origin = context.req.header("origin");
    if ((origin && !ALLOWED_ORIGIN.test(origin)) || context.req.header("sec-fetch-site") === "cross-site")
      return context.json({ models: [] }, 403);
    context.header("Cache-Control", "no-store");
    return context.json({ models: await modelsForVider() });
  });
  // Lanes, the CAPTCHA pause, drift, the last health read, cleanup and AI Studio's caps (reads no page).
  app.get("/v1/comma/aistudio-status", async (context) => {
    // Never advertise native support from a cached result after a disconnect or downgrade.
    let native = false, nativeModels = false;
    try {
      const live = await services.bridge.call("caller:asterick", "aistudio_status", {}, 4_000);
      if (!live.isError) {
        const word = JSON.parse(live.text) as Record<string, unknown> & { paused?: boolean; since?: string; message?: string };
        aistudioPause.adopt(word);
        native = services.bridge.connected && supportsNative(word);
        nativeModels = native && supportsNativeModels(word);
        aistudioPage.live = Object.fromEntries(AISTUDIO_STATUS_PASSTHROUGH.filter((key) => word[key] !== undefined).map((key) => [key, word[key]]));
      }
    } catch { /* the extension is not connected: the last known state stands */ }
    // Learned limits (2.9) are not built yet: the caps are the configured guesses.
    return context.json({ ...aistudioPage.live, ...aistudioPause.snapshot(), caps: aistudioCaps.usage(), learned_limits: {}, capabilities: { native_settings_v1: native, native_text_models_v1: nativeModels } });
  });
  // Laptop only, as /v1/comma/gemini-reset: frees every AI Studio lane, queued request and tab-budget lease in Comma.
  app.post("/v1/comma/aistudio-reset", async (context) => {
    const output = await services.bridge.call("system", "aistudio_reset", {}, 15_000);
    console.warn(`[aistudio] lanes reset from the laptop: ${output.text.slice(0, 400)}`);
    return context.json(await shapeReply("system", output), output.isError ? 502 : 200);
  });
  // Stops a running /v1/gemini/chat (or gemini_web) request by its id: a queued one leaves the queue, a running one stops.
  app.post("/v1/gemini/cancel", async (context) => {
    const decoded = decodeUtf8Json(await context.req.arrayBuffer());
    if ("error" in decoded) return context.json({ ok: false, error: { code: "bad_args", message: decoded.error } }, 400);
    const body = (decoded.value ?? {}) as { client?: unknown; request_id?: unknown };
    const client = typeof body.client === "string" ? body.client : "";
    if (!GEMINI_CLIENTS.has(client)) return context.json({ ok: false, error: { code: "forbidden_caller", message: "gemini_web is only for Asterick and Relay." } }, 403);
    if (typeof body.request_id !== "string" || !body.request_id) return context.json({ ok: false, error: { code: "bad_args", message: "request_id is required." } }, 400);
    const output = await services.bridge.call(`caller:${client}`, "gemini_cancel", { request_id: body.request_id }, 10_000);
    return context.json(await shapeReply(client, output));
  });
  // Is Gemini web paused for a CAPTCHA the user must tick? Asterick's UI can show a banner from this.
  app.get("/v1/comma/gemini-status", async (context) => {
    try {
      const live = await services.bridge.call("caller:asterick", "gemini_status", {}, 4_000);
      if (!live.isError) {
        const word = JSON.parse(live.text) as { paused?: boolean; since?: string; message?: string; selector_drift?: unknown; health?: unknown };
        geminiStatus.adopt(word);
        // Notes seen in three requests in a row (the page changed), and the last read of which selectors match.
        if (Array.isArray(word.selector_drift)) geminiPage.drift = word.selector_drift;
        if (word.health && typeof word.health === "object") geminiPage.health = word.health;
        // Who holds each lane and who waits, whether lane B has its place, and the kept and failed chats: as Comma says.
        const record = word as Record<string, unknown>;
        geminiPage.live = Object.fromEntries(GEMINI_STATUS_PASSTHROUGH.filter((key) => record[key] !== undefined).map((key) => [key, record[key]]));
      }
    } catch { /* the extension is not connected: the last known state stands */ }
    return context.json({ ...geminiPage.live, ...geminiStatus.snapshot(), selector_drift: geminiPage.drift, health: geminiPage.health, caps: Object.fromEntries([...GEMINI_CLIENTS].map((client) => [client, geminiCaps.usage(client)])) });
  });
  // The latest stage of a running gemini_web request (queued, opening, typing, sent, drawing, picture-seen, fetching).
  app.get("/v1/comma/gemini-progress/:id", (context) => {
    const progress = services.bridge.progress?.get(context.req.param("id")) ?? null;
    return progress ? context.json(progress) : context.json({ error: "No progress is known for that request." }, 404);
  });
  // Pictures AI Studio made (plan 3 item 6), as the gemini-files route: only plain names inside the client's folder.
  app.get("/v1/comma/aistudio-files/:client/:name", async (context) => {
    const file = await readOutput(context.req.param("client"), context.req.param("name"), DATA_DIR, AISTUDIO_FOLDER);
    if (!file) return context.json({ error: "No such file." }, 404);
    return new Response(new Uint8Array(file.bytes), { headers: { "content-type": file.type } });
  });
  // Pictures Gemini made, for Relay (and anyone else who may call gemini_web).
  app.get("/v1/comma/gemini-files/:client/:name", async (context) => {
    const file = await readOutput(context.req.param("client"), context.req.param("name"));
    if (!file) return context.json({ error: "No such file." }, 404);
    return new Response(new Uint8Array(file.bytes), { headers: { "content-type": file.type } });
  });
  app.post("/v1/local/start", async (context) => {
    const body = z
      .object({ preset: z.string() })
      .safeParse(await context.req.json());
    if (!body.success) return context.json(bad("preset required"), 400);
    try {
      const result = await startLocal(body.data.preset, DATA_DIR, (need) =>
        services.watchdog.canStart(need),
      );
      // Make sure the router will actually use it.
      const settings = await services.settings.get();
      if (!settings.llm.local.enabled)
        await services.settings.update({
          llm: {
            local: { enabled: true, baseUrl: "http://127.0.0.1:8080/v1" },
          },
        });
      return context.json(result);
    } catch (error) {
      return context.json(
        { code: "LOCAL_START_FAILED", message: errorText(error) },
        400,
      );
    }
  });
  app.post("/v1/local/stop", async (context) => {
    await stopLocal();
    return context.json({ ok: true });
  });

  // ---- resource watchdog (protects the PC from running out of memory) ----
  app.get("/v1/system/resources", async (context) =>
    context.json({ now: await snapshot(), events: services.watchdog.events }),
  );

  // ---- settings ----
  app.get("/v1/settings", async (context) =>
    context.json(await services.settings.publicView()),
  );
  app.put("/v1/settings", async (context) => {
    await services.settings.update(await context.req.json());
    return context.json(await services.settings.publicView());
  });

  // ---- profile & resume ----
  app.post("/v1/profile/resume/text", async (context) => {
    const parsed = ResumeTextImportSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success)
      return context.json(
        {
          traceId: context.get("traceId"),
          code: "INVALID_RESUME_TEXT",
          message: "Provide at least 80 characters of resume text.",
        },
        400,
      );
    return context.json({
      traceId: context.get("traceId"),
      knowledge: buildResumeKnowledgeBase(
        parsed.data.text,
        parsed.data.sourceName,
      ),
    });
  });
  app.post("/v1/profile/resume", async (context) => {
    const form = await context.req.formData();
    const file = form.get("resume");
    if (!(file instanceof File))
      return context.json(bad('Attach a file in the "resume" field.'), 400);
    if (file.size > 8 * 1024 * 1024)
      return context.json(bad("Resume must be under 8 MB."), 400);
    try {
      return context.json({
        profile: await services.uploadResume(
          new Uint8Array(await file.arrayBuffer()),
          file.name,
          file.type,
        ),
      });
    } catch (error) {
      return context.json(
        { code: "RESUME_FAILED", message: errorText(error) },
        422,
      );
    }
  });
  app.get("/v1/profile/resume/file", async (context) => {
    const file = await services.resumeFile();
    if (!file) return context.json(notFound("Upload a resume first."), 404);
    return context.body(new Uint8Array(file.bytes), 200, {
      "content-type": file.mime || "application/pdf",
      "content-disposition": `inline; filename="${file.fileName}"`,
      "x-file-name": file.fileName,
    });
  });
  app.get("/v1/profile", async (context) => {
    const data = await services.store.load();
    return context.json({
      profile: data.profile,
      resume: data.resume
        ? { fileName: data.resume.fileName, uploadedAt: data.resume.uploadedAt }
        : null,
    });
  });
  app.put("/v1/profile", async (context) => {
    const raw = (await context.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return context.json(bad("Send a JSON object of profile fields."), 400);
    // Only merge keys the client actually sent: zod's .partial() still fills defaults, which
    // would silently wipe unspecified fields.
    const allowed = Object.keys(CandidateProfileSchema.shape);
    const patch = Object.fromEntries(
      Object.entries(raw).filter(([key]) => allowed.includes(key)),
    );
    let invalid = "";
    const data = await services.store.update((state) => {
      const next = CandidateProfileSchema.safeParse({
        ...state.profile,
        ...patch,
      });
      if (next.success) state.profile = next.data;
      else invalid = next.error.message;
    });
    if (invalid) return context.json(bad(invalid), 400);
    await services.rescoreRules();
    return context.json({ profile: data.profile });
  });

  // ---- companies & discovery ----
  app.get("/v1/companies", async (context) =>
    context.json({ companies: (await services.store.load()).companies }),
  );
  app.post("/v1/companies", async (context) => {
    const body = z
      .object({ url: z.string().url(), name: z.string().optional() })
      .safeParse(await context.req.json());
    if (!body.success)
      return context.json(bad("Provide a careers or job URL."), 400);
    const found = await detectBoard(body.data.url).catch(() => null);
    if (!found)
      return context.json(bad("No supported ATS detected on that page."), 400);
    const added = await services.store.addCompanies([
      { name: body.data.name ?? found.token, tags: ["manual"], ...found },
    ]);
    return context.json({ board: found, added });
  });
  app.post("/v1/discover", async (context) => {
    try {
      return context.json(await services.discover(await context.req.json()));
    } catch (error) {
      return context.json(
        { code: "DISCOVERY_FAILED", message: errorText(error) },
        400,
      );
    }
  });
  app.get("/v1/jobs", async (context) => {
    const status = context.req.query("status");
    const ids = context.req.query("ids")?.split(",").filter(Boolean);
    const jobs = (await services.store.load()).jobs
      .filter(
        (job) =>
          (!status || job.status === status) && (!ids || ids.includes(job.id)),
      )
      .sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));
    return context.json({
      jobs: jobs.map((job) => ({
        ...job,
        description: job.description.slice(0, 600),
      })),
    });
  });
  app.get("/v1/jobs/:id", async (context) => {
    const job = (await services.store.load()).jobs.find(
      (item) => item.id === context.req.param("id"),
    );
    return job
      ? context.json({ job })
      : context.json(notFound("No such job."), 404);
  });
  app.post("/v1/jobs/:id/enrich", async (context) => {
    const job = await services.enrichJob(context.req.param("id"));
    return job
      ? context.json({ job })
      : context.json(notFound("No such job."), 404);
  });
  app.patch("/v1/jobs/:id", async (context) => {
    const body = z
      .object({
        status: JobStatusSchema.optional(),
        notes: z.string().optional(),
      })
      .safeParse(await context.req.json());
    if (!body.success) return context.json(bad(body.error.message), 400);
    const job = await services.updateJob(context.req.param("id"), {
      ...(body.data.status ? { status: body.data.status } : {}),
      ...(body.data.notes !== undefined ? { notes: body.data.notes } : {}),
    });
    return job
      ? context.json({ job })
      : context.json(notFound("No such job."), 404);
  });
  // ---- runs (browser agent) ----
  app.post("/v1/agent/runs", async (context) => {
    const body = StartRunSchema.safeParse(await context.req.json());
    if (!body.success) return context.json(bad(body.error.message), 400);
    const run = await services.startBrowserAgent(body.data.goal, {
      mode: body.data.mode,
      maxSteps: body.data.maxSteps,
      ...(body.data.jobId ? { jobId: body.data.jobId } : {}),
    });
    return context.json({ run: run.summary() });
  });
  app.get("/v1/runs", (context) =>
    context.json({ runs: services.runs.list() }),
  );
  app.get("/v1/interactions", (context) =>
    context.json({ pending: services.runs.pending() }),
  );
  app.get("/v1/runs/:id", (context) => {
    const run = services.runs.get(context.req.param("id"));
    if (!run) return context.json(notFound("No such run."), 404);
    // `?from=N` returns only events from N on (the phone asks this once a second instead of streaming).
    const from = Number(context.req.query("from") ?? 0) || 0;
    return context.json({
      run: run.summary(),
      events:
        from > 0 ? run.events.filter((event) => event.seq >= from) : run.events,
    });
  });
  app.get("/v1/runs/:id/events", (context) => {
    const run = services.runs.get(context.req.param("id"));
    if (!run) return context.json(notFound("No such run."), 404);
    const from = Number(context.req.query("from") ?? 0) || 0;
    const response = streamSSE(context, async (stream) => {
      // Send something at once and every 15 s: proxies and phone networks hold back or drop a
      // stream that stays silent while a slow tool or a local model is working.
      await stream.write(": open\n\n");
      const keepalive = setInterval(() => {
        void stream.write(": keepalive\n\n").catch(() => undefined);
      }, 15_000);
      stream.onAbort(() => clearInterval(keepalive));
      try {
        // Replay until caught up: events emitted while we await a write must not be skipped
        // (the old one-shot snapshot dropped them, including a final 'status' event).
        let next = from;
        for (;;) {
          const batch = run.events.filter((item) => item.seq >= next);
          if (!batch.length) break;
          for (const event of batch) {
            await stream.writeSSE({ data: JSON.stringify(event) });
            next = event.seq + 1;
          }
          if (stream.aborted) return;
        }
        // No await between the last replay check and subscribe(), so nothing can slip through.
        if (run.finished || stream.aborted) return;
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            unsubscribe();
            resolve();
          };
          const unsubscribe = run.subscribe((event) => {
            void stream.writeSSE({ data: JSON.stringify(event) }).catch(finish);
            if (event.type === "status" && run.finished) finish();
          });
          stream.onAbort(finish);
        });
      } finally {
        clearInterval(keepalive);
      }
    });
    // Tell every proxy on the way (Next, Cloudflare, nginx) not to buffer or re-encode the stream.
    response.headers.set("Cache-Control", "no-cache, no-transform");
    response.headers.set("X-Accel-Buffering", "no");
    return response;
  });
  app.post("/v1/runs/:id/interactions/:iid", async (context) => {
    const run = services.runs.get(context.req.param("id"));
    const body = z
      .object({ ok: z.boolean(), value: z.string().max(4000).default("") })
      .safeParse(await context.req.json());
    if (!run) return context.json(notFound("No such run."), 404);
    if (!body.success) return context.json(bad(body.error.message), 400);
    return context.json({
      resolved: run.resolve(
        context.req.param("iid"),
        body.data.ok,
        body.data.value,
      ),
    });
  });
  app.get("/v1/queue", (context) => context.json(services.queueState()));
  app.post("/v1/queue", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as {
      jobIds?: unknown;
      mode?: unknown;
    };
    const jobIds = Array.isArray(body.jobIds)
      ? body.jobIds.filter((id): id is string => typeof id === "string")
      : [];
    if (!jobIds.length) return context.json(bad("jobIds required."), 400);
    const unknown = await services.unknownJobIds(jobIds);
    if (unknown.length) {
      return context.json(bad(`unknown job id: ${unknown.join(", ")}`), 400);
    }
    const mode =
      body.mode === "ASSISTED" ||
      body.mode === "SUPERVISED" ||
      body.mode === "AUTONOMOUS"
        ? body.mode
        : undefined;
    return context.json({ runs: await services.enqueueJobs(jobIds, mode) });
  });
  app.delete("/v1/runs/:id", (context) => {
    const run = services.runs.get(context.req.param("id"));
    if (!run) return context.json(bad("No such run."), 404);
    if (!run.finished) run.stop();
    services.runs.remove(run.id);
    return context.json({ ok: true });
  });
  app.delete("/v1/jobs/:id", async (context) =>
    context.json({ ok: await services.deleteJob(context.req.param("id")) }),
  );
  app.post("/v1/runs/:id/stop", (context) => {
    const run = services.runs.get(context.req.param("id"));
    run?.stop();
    return context.json({ stopped: Boolean(run) });
  });

  // ---- global memory ----
  app.get("/v1/memory/global", async (context) =>
    context.json({ content: await services.memory.readGlobal() }),
  );
  app.put("/v1/memory/global", async (context) => {
    const body = z
      .object({ content: z.string().max(50_000) })
      .safeParse(await context.req.json());
    if (!body.success) return context.json(bad("content required"), 400);
    await services.memory.writeGlobal(body.data.content);
    return context.json({ ok: true });
  });
  // ---- skills ----
  app.get("/v1/skills", async (context) =>
    context.json({
      skills: (await services.skills.all()).map(
        ({ name, description, appliesTo }) => ({
          name,
          description,
          appliesTo,
        }),
      ),
    }),
  );
  // Practice application forms for trying the browser agent without touching a real one. They are
  // only mounted when ASTERICK_TEST_PAGES=1, so the running engine serves none of them.
  if (process.env.ASTERICK_TEST_PAGES === "1") {
    mountTestForm(app);
    mountTestEasyApply(app);
    mountTestLeverLike(app);
    mountTestRealLike(app);
  }

  app.notFound((context) =>
    context.json(
      {
        traceId: context.get("traceId"),
        code: "NOT_FOUND",
        message: "Route not found.",
      },
      404,
    ),
  );
  return app;
}

/** Default instance (used by tests and server.ts). Constructing it does no I/O. */
export const services = createServices();
export const app = createApp(services);
