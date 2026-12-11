import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { getCookie, setCookie } from "hono/cookie";
import { isRemote, REMOTE_DENIED } from "./remote.js";
import { streamSSE } from "hono/streaming";
import { buildResumeKnowledgeBase, modelRegistry } from "@applyer/ai";
import {
  CandidateProfileSchema,
  ResumeTextImportSchema,
  StartRunSchema,
  JobStatusSchema,
} from "@applyer/shared";
import { detectBoard } from "@applyer/adapters";
import { z } from "zod";
import { join } from "node:path";
import { ExtensionBridge } from "./bridge.js";
import { DATA_DIR } from "./paths.js";
import { RunManager } from "./runs.js";
import { Services, isValidChatId } from "./services.js";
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
import { mountTestForm } from "./test-form.js";
import { mountTestEasyApply } from "./test-easy-apply.js";
import { mountTestLeverLike } from "./test-lever-like.js";
import { mountTestRealLike } from "./test-real-like.js";

type Variables = { traceId: string };

// Only the Applyer web app (port 3100, override with WEB_PORT) and Chrome/Edge extensions — not every localhost dev server.
const WEB_PORT = process.env.WEB_PORT ?? "3100";
const ALLOWED_ORIGIN = new RegExp(
  `^(https?://(localhost|127\.0\.0\.1):${WEB_PORT}|(chrome-)?extension://[a-p]{32})$`,
);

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

  app.use(
    "*",
    cors({
      origin: (origin) => (ALLOWED_ORIGIN.test(origin) ? origin : null),
      allowHeaders: ["content-type", "x-applyer"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    }),
  );
  app.use("*", async (context, next) => {
    context.set("traceId", crypto.randomUUID());
    // CSRF guard for a localhost API: state-changing calls need a custom header, which
    // forces a CORS preflight that only our own web app / extension can pass.
    if (
      !["GET", "HEAD", "OPTIONS"].includes(context.req.method) &&
      context.req.header("x-applyer") !== "1" &&
      context.req.path !== "/v1/profile/resume/text"
    ) {
      return context.json(
        { code: "MISSING_HEADER", message: "Send x-applyer: 1" },
        403,
      );
    }
    await next();
    context.header("x-trace-id", context.get("traceId"));
  });

  // Phone access: everything that did not originate on this machine needs a paired session.
  app.use("*", async (context, next) => {
    if (!isRemote(context)) return next();
    const path = context.req.path;
    if (!(await services.remote.status()).running)
      return context.json(
        {
          code: "REMOTE_OFF",
          message: "Phone access is turned off on the laptop.",
        },
        403,
      );
    if (path === "/v1/remote/login" || path === "/v1/remote/session")
      return next();
    if (
      REMOTE_DENIED.test(path) ||
      (path === "/v1/settings" && context.req.method !== "GET")
    )
      return context.json(
        { code: "LOCAL_ONLY", message: "This can only be done on the laptop." },
        403,
      );
    if (!(await services.remote.valid(getCookie(context, "applyer_session"))))
      return context.json(
        { code: "UNAUTHENTICATED", message: "Enter the pairing code." },
        401,
      );
    return next();
  });

  const bad = (message: string) => ({ code: "BAD_REQUEST", message });
  app.get("/v1/remote/session", async (context) =>
    context.json(
      isRemote(context)
        ? {
            remote: true,
            authed: await services.remote.valid(
              getCookie(context, "applyer_session"),
            ),
          }
        : { remote: false, authed: true },
    ),
  );
  app.post("/v1/remote/login", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as {
      code?: unknown;
    };
    try {
      const token = await services.remote.login(
        typeof body.code === "string" ? body.code : "",
      );
      setCookie(context, "applyer_session", token, {
        httpOnly: true,
        secure: true,
        sameSite: "Strict",
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
      });
      return context.json({ ok: true });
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
      service: "applyer-api",
      traceId: context.get("traceId"),
      extensionConnected: services.bridge.connected,
    }),
  );

  app.get("/v1/ai/registry", (context) =>
    context.json({
      traceId: context.get("traceId"),
      roles: Object.entries(modelRegistry).map(([role, config]) => ({
        role,
        provider: config.provider,
        modelId: config.modelId,
        params: config.params,
      })),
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
  // Comma for outside callers (Asterick, other AIs). Laptop only (blocked for phones in remote.ts).
  // Reading works on any page. Where clicking and typing are allowed is decided by the extension, from a
  // list only its side panel can change, so no API caller can widen it.
  app.post("/v1/comma/call", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as {
      tool?: string;
      args?: Record<string, unknown>;
      /** Caller name. Each name gets its own tab and its calls run one at a time, so two callers never move each other's page. */
      client?: string;
    };
    const client = /^[a-z0-9-]{1,40}$/.test(body.client ?? "") ? body.client : "guest";
    const readOnly = [
      "read_page",
      "read_article",
      "find",
      "get_page_text",
      "inspect_design",
      "tabs_list",
      "navigate",
      "open_tab",
      "scroll",
      "read_console",
      "screenshot",
      "wait",
      "x_read_timeline",
      "web_search",
    ];
    const acting = ["click", "type", "key", "form_input"];
    // Fills X's composer for the user and never sends; the user presses Post.
    const composing = ["x_compose"];
    if (!body.tool || ![...readOnly, ...acting, ...composing].includes(body.tool))
      return context.json({ error: "That tool is not available here." }, 400);
    return context.json(
      await services.bridge.call(
        `caller:${client}`,
        body.tool as never,
        body.args ?? {},
        // An X read may wait for its turn (one every 30 s) before it scrolls.
        body.tool === "x_read_timeline" ? 150_000 : body.tool === "x_compose" ? 60_000 : 45_000,
      ),
    );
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
  /** Import applications tracked elsewhere (e.g. an Excel tracker). Rows without a URL get a search link. */
  app.post("/v1/jobs/import", async (context) => {
    const Row = z.object({
      company: z.string().min(1),
      title: z.string().min(1),
      location: z.string().default(""),
      url: z.string().optional(),
      status: JobStatusSchema.default("APPLIED"),
      appliedAt: z.string().optional(),
      notes: z.string().default(""),
      source: z.string().default("import"),
    });
    const body = z
      .object({ jobs: z.array(Row).max(2000) })
      .safeParse(await context.req.json());
    if (!body.success) return context.json(bad(body.error.message), 400);
    const postings = body.data.jobs.map((row) => {
      const url =
        row.url && /^https?:\/\//.test(row.url)
          ? row.url
          : `https://www.google.com/search?q=${encodeURIComponent(`${row.company} ${row.title} careers`)}`;
      const at =
        row.appliedAt && !Number.isNaN(Date.parse(row.appliedAt))
          ? new Date(row.appliedAt).toISOString()
          : null;
      return {
        source: row.source,
        sourceId: `${row.company}|${row.title}`,
        canonicalUrl: url,
        companyName: row.company,
        title: row.title,
        description: "",
        location: row.location,
        postedAt: at,
        employmentType: null,
        salaryMin: null,
        salaryMax: null,
      };
    });
    const stored = await services.store.upsertJobs(postings);
    await services.store.update((state) => {
      body.data.jobs.forEach((row, index) => {
        const job = state.jobs.find((item) => item.id === stored[index]?.id);
        if (!job) return;
        job.status = row.status;
        if (row.notes) job.notes = row.notes;
        if (row.appliedAt && !Number.isNaN(Date.parse(row.appliedAt)))
          job.firstSeenAt = new Date(row.appliedAt).toISOString();
      });
    });
    return context.json({ imported: stored.length });
  });
  app.post("/v1/jobs/score", async (context) => {
    const body = z
      .object({ ids: z.array(z.string()).min(1).max(25) })
      .safeParse(await context.req.json());
    if (!body.success) return context.json(bad("Provide 1-25 job ids."), 400);
    try {
      return context.json({ scores: await services.scoreJobs(body.data.ids) });
    } catch (error) {
      return context.json(
        { code: "SCORING_FAILED", message: errorText(error) },
        502,
      );
    }
  });

  // ---- runs (browser agent + chat turns) ----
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

  // ---- chats & memory ----
  // Chat ids become directory names: reject anything but [A-Za-z0-9_-] (Hono decodes %2F/%2E
  // in params, so "..%2F..%2Fx" would otherwise escape data/memory/chats).
  const chatIdGuard: MiddlewareHandler<{ Variables: Variables }> = async (
    context,
    next,
  ) => {
    if (!isValidChatId(context.req.param("id") ?? ""))
      return context.json(bad("Invalid chat id."), 400);
    await next();
  };
  app.use("/v1/chats/:id", chatIdGuard);
  app.use("/v1/chats/:id/*", chatIdGuard);
  app.get("/v1/chats", async (context) =>
    context.json({ chats: await services.listChats() }),
  );
  app.post("/v1/chats", async (context) =>
    context.json({ chat: await services.createChat() }),
  );
  app.get("/v1/chats/:id", async (context) => {
    const id = context.req.param("id");
    // Full transcript incl. tool calls/results so the UI can render them like Claude.ai (collapsible tool blocks).
    const messages = (await services.chatView(id)).map((message) =>
      message.role === "tool"
        ? {
            ...message,
            content:
              message.content.length > 2500
                ? `${message.content.slice(0, 2500)}…`
                : message.content,
          }
        : message,
    );
    return context.json({
      messages,
      memory: await services.memory.readChat(id).catch(() => ""),
    });
  });
  app.post("/v1/chats/:id/messages", async (context) => {
    const body = z
      .object({ text: z.string().min(1).max(8000) })
      .safeParse(await context.req.json());
    if (!body.success) return context.json(bad("Message text required."), 400);
    const run = await services.chatTurn(
      context.req.param("id"),
      body.data.text,
    );
    return context.json({ run: run.summary() });
  });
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
  app.delete("/v1/chats/:id", async (context) => {
    try {
      await services.deleteChat(context.req.param("id"));
      return context.json({ ok: true });
    } catch (error) {
      return context.json(
        bad(error instanceof Error ? error.message : String(error)),
        409,
      );
    }
  });
  app.put("/v1/chats/:id/memory", async (context) => {
    const body = z
      .object({ content: z.string().max(50_000) })
      .safeParse(await context.req.json());
    if (!body.success) return context.json(bad("content required"), 400);
    await services.memory.writeChat(context.req.param("id"), body.data.content);
    return context.json({ ok: true });
  });

  // ---- job-alert mailbox (LinkedIn etc. via email alerts) ----
  app.post("/v1/alerts/credentials", async (context) => {
    const body = z
      .object({
        user: z.string().email(),
        password: z.string().min(8).max(200),
      })
      .safeParse(await context.req.json());
    if (!body.success)
      return context.json(
        bad("Provide the mailbox address and an app password."),
        400,
      );
    await services.saveMailPassword(
      body.data.user,
      body.data.password.replace(/\s+/g, ""),
    );
    return context.json({ ok: true });
  });
  app.post("/v1/alerts/sync", async (context) => {
    const body = z
      .object({ sinceDays: z.number().int().min(1).max(30).optional() })
      .safeParse(await context.req.json().catch(() => ({})));
    try {
      return context.json(
        await services.syncJobAlerts(
          body.success ? body.data.sinceDays : undefined,
        ),
      );
    } catch (error) {
      return context.json(
        { code: "ALERT_SYNC_FAILED", message: errorText(error) },
        400,
      );
    }
  });

  // ---- vault (hosts only; values never leave the server) ----
  app.get("/v1/vault", async (context) =>
    context.json({ entries: await services.vault.list() }),
  );
  app.delete("/v1/vault/:host", async (context) =>
    context.json({
      removed: await services.vault.remove(context.req.param("host")),
    }),
  );

  // ---- skills & training data ----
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
  app.get("/v1/trajectories/stats", async (context) =>
    context.json(await services.trajectories.stats()),
  );
  app.post("/v1/trajectories/:id/rating", async (context) => {
    const body = z
      .object({
        rating: z.enum(["good", "bad"]),
        note: z.string().max(500).optional(),
      })
      .safeParse(await context.req.json());
    if (!body.success)
      return context.json(bad("rating must be good or bad"), 400);
    const ok = await services.trajectories.rate(
      context.req.param("id"),
      body.data.rating,
      body.data.note,
    );
    return ok
      ? context.json({ ok })
      : context.json(
          notFound("No logged run with that id (it may still be running)."),
          404,
        );
  });
  app.get("/v1/trajectories/export", async (context) =>
    context.body(await services.trajectories.exportForTraining(), 200, {
      "content-type": "application/jsonl",
      "content-disposition": 'attachment; filename="applyer-train.jsonl"',
    }),
  );

  // Local benchmark form (served same-origin; used by scripts/compare-models.mts).
  mountTestForm(app);
  mountTestEasyApply(app);
  mountTestLeverLike(app);
  mountTestRealLike(app);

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
