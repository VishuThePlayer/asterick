import { z } from 'zod';

/**
 * Browser tools the agent can call. They are executed by the Chrome extension in
 * the user's real browser (like Claude in Chrome), never by the server.
 */
export const BrowserToolNameSchema = z.enum([
  'tabs_list', 'open_tab', 'switch_tab', 'navigate', 'read_page', 'find', 'get_page_text', 'screenshot',
  /** Read-only design audit: fonts, typography, CSS variables, palette, stack hints. */
  'inspect_design',
  'click', 'select_option', 'fill_form', 'type', 'key', 'scroll', 'form_input', 'upload_resume', 'wait',
  /** Free web search in a background tab of the user's own browser (not exposed to the browser agent). */
  'web_search',
  /** Bring the run's own tab to the front; used only when a human is needed (CAPTCHA, approval, login). */
  'focus_tab',
  /** Server-triggered self-reload after a rebuild (dev convenience). */
  'reload_extension',
  /** Read one LinkedIn job-search page in the user's own signed-in browser (rate-limited, read-only). */
  'linkedin_search',
  /** Read X (Twitter) posts with exact metrics from a profile/search/timeline page (rate-limited, read-only). */
  'x_read_timeline',
  /** Search X through the endpoint the x.com web app uses, in the user's own session, without a tab (rate-limited, read-only). */
  'x_search',
  /** Open X's composer with a post written in it and a GIF attached, then stop: the user presses Post. */
  'x_compose',
  /** The readable text of an article (title, byline, body) without menus or ads, capped by max_chars. */
  'read_article',
  /** A job posting as short structured text (title, company, location, pay, description by section, Apply ref): replaces read_page + get_page_text on a posting. */
  'read_job',
  /** Outside callers only: click a short sequence of labelled controls, repeatedly (one approval for the batch). */
  'click_sequence',
  /** Close one of the caller's own tabs by its key. */
  'close_tab',
  /** Download an http(s) URL into Downloads/comma/<client>/ and report the saved path. */
  'download',
  /** Capture up to 12 frames of the page's video (muted, seeked), returned as images. */
  'video_frames',
  /** Ask Gemini's web chat (the user's own signed-in tab) and return the answer and any pictures. Asterick and Relay only. */
  'gemini_web',
  /** The model names in Gemini's picker (read once, cached). */
  'gemini_models',
  /** Whether Gemini web is paused for a CAPTCHA (reads storage only; touches no page). */
  'gemini_status',
  /** Cancel a running gemini_web request by its request_id (its watch stops; nothing new is typed). */
  'gemini_cancel',
  /** Which selector of each Gemini control matches on an idle tab (reads only; types and sends nothing). */
  'gemini_health',
  /** Take a chat kept for "Open in Gemini" off the kept list and delete it. */
  'gemini_forget',
  /** The Gemini tab as a fixture, personal parts blanked (a dev tool for selector drift). */
  'gemini_snapshot',
  /** Free every Gemini lane, queue entry and tab-budget lease (laptop-only admin reset; logged). */
  'gemini_reset',
  // Google AI Studio, driven the same way (docs/design/aistudio-swap-plan.md 6.1). Phase 0 builds health, snapshot
  // and models; the others answer not_built until their phase.
  /** Ask an AI Studio model in the user's own signed-in tab (text or a picture). Asterick and Relay only. */
  'aistudio_chat',
  /** Cancel a running aistudio_chat request by its request_id. */
  'aistudio_cancel',
  /** Per known model id: its label, the id read back and its thinking control (cached; no prompt spent). */
  'aistudio_models',
  /** AI Studio's lanes, pause and cleanup (reads storage only). */
  'aistudio_status',
  /** Which selector of each AI Studio control matches on a new chat (reads only; types and runs nothing). */
  'aistudio_health',
  /** Take a kept AI Studio chat off the kept list and delete it. */
  'aistudio_forget',
  /** The AI Studio tab as a fixture, personal parts blanked; may open one allow-listed menu first (a dev tool). */
  'aistudio_snapshot',
  /** Free every AI Studio lane (laptop-only admin reset). */
  'aistudio_reset',
  /** Start or continue a Build app (detached: it runs server-side). */
  'aistudio_build',
  /** The state of a Build app, read by its URL. */
  'aistudio_build_status',
  /** Export a Build app as a zip. */
  'aistudio_export',
]);
export type BrowserToolName = z.infer<typeof BrowserToolNameSchema>;

/** Server -> extension. */
export const BridgeRequestSchema = z.object({
  kind: z.literal('tool'),
  id: z.string(),
  runId: z.string(),
  /** Human-readable title of the run, so the extension can label its tab. Optional: older servers omit it. */
  runTitle: z.string().optional(),
  tool: BrowserToolNameSchema,
  args: z.record(z.string(), z.unknown()).default({}),
});
export type BridgeRequest = z.infer<typeof BridgeRequestSchema>;

/** Extension -> server. `image` is a base64 JPEG data URL when the tool produced a screenshot. */
export const BridgeResponseSchema = z.object({
  kind: z.literal('result'),
  id: z.string(),
  ok: z.boolean(),
  text: z.string().default(''),
  image: z.string().optional(),
  /** Several images (video_frames), base64 JPEG data URLs in time order. */
  images: z.array(z.string()).optional(),
});
export type BridgeResponse = z.infer<typeof BridgeResponseSchema>;

/** Extension -> server, while a gemini_web request runs: its current stage, keyed by the caller's request_id. */
export const BridgeProgressSchema = z.object({
  kind: z.literal('progress'),
  request_id: z.string().min(1).max(80),
  stage: z.string().min(1).max(40),
  at: z.string(),
  ahead: z.number().int().min(0).optional(),
  running: z.number().int().min(0).optional(),
});
export type BridgeProgress = z.infer<typeof BridgeProgressSchema>;

/**
 * Extension -> server, while a gemini_web text answer streams: the answer so far, cut to its last finished block (the
 * stable prefix). `seq` rises per request. Two shapes, both accepted for a release: the whole text so far (`text`, an
 * older Comma, or a call without `partials: "suffix"`), or what was added (`at`: the length already sent, `add`: the new
 * end), with `reset: true` and `at: 0` when the page rewrote what was sent and `add` is the whole text again. The
 * bridge sends only the newly appended part on (`delta`), and a reset as a delta with `reset: true`.
 */
export const BridgePartialTextSchema = z.object({
  kind: z.literal('partial'),
  request_id: z.string().min(1).max(80),
  seq: z.number().int().min(0),
  text: z.string().max(2_000_000),
});
export const BridgePartialSuffixSchema = z.object({
  kind: z.literal('partial'),
  request_id: z.string().min(1).max(80),
  seq: z.number().int().min(0),
  at: z.number().int().min(0),
  add: z.string().max(2_000_000),
  reset: z.literal(true).optional(),
});
export const BridgePartialSchema = z.union([BridgePartialTextSchema, BridgePartialSuffixSchema]);
export type BridgePartial = z.infer<typeof BridgePartialSchema>;

export const BridgeHelloSchema = z.object({ kind: z.literal('hello'), client: z.string(), version: z.string() });

export const AgentRunStatusSchema = z.enum(['running', 'awaiting_approval', 'done', 'failed', 'stopped']);
export type AgentRunStatus = z.infer<typeof AgentRunStatusSchema>;

export const AgentEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('status'), status: AgentRunStatusSchema, at: z.string() }),
  z.object({ type: z.literal('text'), text: z.string(), at: z.string() }),
  z.object({ type: z.literal('tool_call'), id: z.string(), name: z.string(), args: z.unknown(), at: z.string() }),
  z.object({ type: z.literal('tool_result'), id: z.string(), ok: z.boolean(), text: z.string(), hasImage: z.boolean(), at: z.string() }),
  z.object({ type: z.literal('approval_request'), id: z.string(), action: z.string(), detail: z.string(), at: z.string() }),
  z.object({ type: z.literal('usage'), promptTokens: z.number(), completionTokens: z.number(), at: z.string() }),
  z.object({ type: z.literal('error'), message: z.string(), at: z.string() }),
]);
export type AgentEvent = z.infer<typeof AgentEventSchema>;

export const AgentModeSchema = z.enum(['ASSISTED', 'SUPERVISED', 'AUTONOMOUS']);

export const StartRunSchema = z.object({
  goal: z.string().min(3),
  jobId: z.string().optional(),
  mode: AgentModeSchema.default('SUPERVISED'),
  maxSteps: z.number().int().min(1).max(80).default(40),
});
export type StartRun = z.infer<typeof StartRunSchema>;
