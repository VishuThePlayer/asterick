import { z } from 'zod';
import { GroqClient, GroqError, QuotaExhaustedError, type GroqRequest, type GroqResponse , type ChatOptions } from './groq.js';
import { AiRoleSchema, modelFor, type AiRole } from './registry.js';
import { compactHistory } from './loop.js';
import { estimateTokens, type GroqMessage } from './groq.js';

/** Editable in the web app's Settings page; persisted in data/settings.json. */
/**
 * How Groq and the local model share work (the one setting most people need):
 *  - 'groq'   : Groq only.
 *  - 'local'  : local model only (offline / no key).
 *  - 'backup' : Groq first; local takes over on missing key or rate/daily limits. (default)
 *  - 'both'   : spread load: agent & bulk steps run locally (no rate limit), chat on Groq,
 *               each falling back to the other.
 */
export const EngineModeSchema = z.enum(['groq', 'local', 'backup', 'both']);
export type EngineMode = z.infer<typeof EngineModeSchema>;

export const LlmSettingsSchema = z.object({
  mode: EngineModeSchema.default('backup'),
  groq: z.object({
    enabled: z.boolean().default(true),
    apiKey: z.string().default(''),
  }).default({ enabled: true, apiKey: '' }),
  local: z.object({
    enabled: z.boolean().default(false),
    /** Any OpenAI-compatible server: Ollama http://localhost:11434/v1, LM Studio http://localhost:1234/v1, llama.cpp http://localhost:8080/v1 */
    baseUrl: z.string().default('http://127.0.0.1:8080/v1'),
    model: z.string().default('glm-4.7-flash'),
    /** Optional local vision model for the browser agent (e.g. a Qwen-VL build). Empty = text-only. */
    visionModel: z.string().default(''),
    apiKey: z.string().default(''),
    /** Reasoning models (GLM, Qwen3...) think before answering: slower and can return empty JSON. Off = fast. */
    thinking: z.boolean().default(false),
    /** Start a local model when Asterick starts. OFF by default: local models are heavy (a big one crashed the PC once). */
    autoStart: z.boolean().default(false),
    autoStartPreset: z.string().default('glm'),
  }).default({ enabled: false, baseUrl: 'http://127.0.0.1:8080/v1', model: 'glm-4.7-flash', visionModel: '', apiKey: '', thinking: false, autoStart: false, autoStartPreset: 'glm' }),
  /**
   * Per-role provider: 'auto' = Groq first, local on missing key / quota exhaustion.
   * 'local-first' = local first (good for bulk scoring), Groq if local is down.
   */
  routing: z.partialRecord(AiRoleSchema, z.enum(['auto', 'groq', 'local', 'local-first'])).default({}),
});
export type LlmSettings = z.infer<typeof LlmSettingsSchema>;

/** Bulk/simple roles that a local model handles fine — keep Groq's budget for chat + vision. */
export const LOCAL_FRIENDLY_ROLES: AiRole[] = ['jd_normalize', 'match_score_rubric'];

export type ProviderName = 'groq' | 'local';
export type RoleLlm = {
  role: AiRole;
  /** Whether the model that will serve this role can see images. */
  vision: boolean;
  /** Which provider served the last call. */
  lastProvider: () => ProviderName | null;
  /** `signal` aborts the in-flight HTTP call (Stop button) instead of waiting minutes for it. */
  chat(request: Omit<GroqRequest, 'model'>, options?: ChatOptions): Promise<GroqResponse>;
  json<T>(request: Omit<GroqRequest, 'model' | 'response_format' | 'tools'> & { schemaName: string; schema: Record<string, unknown> }): Promise<T>;
};

type Target = { provider: ProviderName; client: GroqClient; model: string; vision: boolean };

export class ModelRouter {
  private groq: GroqClient | null;
  private local: GroqClient | null;
  /** Groq marked exhausted until this time (daily cap / long 429). */
  private groqBlockedUntil = 0;
  /** What the local server is actually running (llama.cpp /props or /v1/models), refreshed every 30 s. */
  private localInfo: { model: string; nCtx: number; vision: boolean; ok: boolean; checkedAt: number } = { model: '', nCtx: 8192, vision: false, ok: false, checkedAt: 0 };

  /** Ask the local server which model is loaded, its context size and whether it can see images. */
  async probeLocal(force = false) {
    if (!this.settings.local.enabled) return this.localInfo;
    if (!force && Date.now() - this.localInfo.checkedAt < 30_000) return this.localInfo;
    const base = this.settings.local.baseUrl.replace(/\/v1\/?$/, '').replace(/\/$/, '');
    const info = { model: '', nCtx: 8192, vision: false, ok: false, checkedAt: Date.now() };
    try {
      const props = await fetch(`${base}/props`, { signal: AbortSignal.timeout(3000) });
      if (props.ok) {
        const body = await props.json() as { model_alias?: string; model_path?: string; default_generation_settings?: { n_ctx?: number }; modalities?: { vision?: boolean } };
        info.model = body.model_alias ?? body.model_path?.split(/[\\/]/).pop() ?? '';
        info.nCtx = body.default_generation_settings?.n_ctx ?? info.nCtx;
        info.vision = Boolean(body.modalities?.vision);
        info.ok = true;
      }
    } catch { /* not llama.cpp, or not running */ }
    if (!info.ok) {
      try {
        const models = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(3000), ...(this.settings.local.apiKey ? { headers: { Authorization: `Bearer ${this.settings.local.apiKey}` } } : {}) });
        if (models.ok) { const body = await models.json() as { data?: Array<{ id: string }> }; info.model = body.data?.[0]?.id ?? ''; info.ok = Boolean(info.model); }
      } catch { /* offline */ }
    }
    this.localInfo = info;
    return info;
  }

  /** llama.cpp knobs: no thinking (fast, never empty JSON), reuse the KV cache for the shared prompt prefix. */
  private localExtras() {
    return { reasoning_effort: undefined, cache_prompt: true, ...(this.settings.local.thinking ? {} : { chat_template_kwargs: { enable_thinking: false } }) };
  }

  /**
   * Keep a local request inside the model's context window: first shrink old tool output and
   * images, then drop the oldest steps (keeping the first user goal) so we never overflow.
   */
  private async fitLocalContext(messages: GroqMessage[], reserve: number): Promise<GroqMessage[]> {
    const info = await this.probeLocal();
    const budget = Math.floor(info.nCtx * 0.9) - reserve;
    if (estimateTokens(messages) <= budget) return messages;
    const system = messages.filter(message => message.role === 'system');
    let rest = compactHistory(messages.filter(message => message.role !== 'system'), info.vision ? 1 : 0, 300, 2);
    let trimmed = false;
    while (estimateTokens([...system, ...rest]) > budget && rest.length > 4) {
      const firstUser = rest.findIndex(message => message.role === 'user');
      const start = firstUser + 1;
      // Remove one assistant step together with its tool results (never orphan a tool message).
      let end = start + 1;
      while (end < rest.length && rest[end]?.role === 'tool') end++;
      rest = [...rest.slice(0, start), ...rest.slice(end)];
      trimmed = true;
    }
    if (trimmed) {
      const firstUser = rest.findIndex(message => message.role === 'user');
      rest.splice(firstUser + 1, 0, { role: 'user', content: '[Earlier steps were trimmed to fit the local model context. Re-check the page with read_page if unsure.]' });
    }
    return [...system, ...rest];
  }
  readonly log: (message: string) => void;

  constructor(private settings: LlmSettings, options: { log?: (message: string) => void; fetcher?: typeof fetch } = {}) {
    this.log = options.log ?? (() => {});
    const fetcher = options.fetcher ? { fetcher: options.fetcher } : {};
    this.groq = settings.groq.enabled && settings.groq.apiKey ? new GroqClient(settings.groq.apiKey, { log: this.log, ...fetcher }) : null;
    this.local = settings.local.enabled && settings.local.baseUrl
      ? new GroqClient(settings.local.apiKey, { baseUrl: settings.local.baseUrl.replace(/\/$/, ''), log: this.log, maxRetries: 1, timeoutMs: 600_000, ...fetcher })
      : null;
  }

  status() {
    const local = this.localInfo;
    return {
      mode: this.settings.mode,
      groq: this.groq ? (Date.now() < this.groqBlockedUntil ? `exhausted until ${new Date(this.groqBlockedUntil).toLocaleTimeString()}` : 'ready') : 'not configured',
      local: !this.local ? 'not configured' : local.ok ? `running ${local.model} · ${Math.round(local.nCtx / 1024)}K context · ${local.vision ? 'sees images' : 'text only'}` : 'configured but not running',
      localInfo: local,
      usage: { groq: this.groq?.usage ?? null, local: this.local?.usage ?? null },
    };
  }

  private targets(role: AiRole): Target[] {
    const config = modelFor(role);
    const groqTarget: Target | null = this.groq && Date.now() >= this.groqBlockedUntil
      ? { provider: 'groq', client: this.groq, model: config.modelId, vision: config.params.vision } : null;
    const wantsVision = config.params.vision;
    // Prefer what the server says is loaded (e.g. Gemma with vision) over the typed name.
    const detected = this.localInfo.ok ? this.localInfo : null;
    const localModel = detected?.model || (wantsVision && this.settings.local.visionModel ? this.settings.local.visionModel : this.settings.local.model);
    const localVision = wantsVision && (detected ? detected.vision : Boolean(this.settings.local.visionModel));
    const localTarget: Target | null = this.local ? { provider: 'local', client: this.local, model: localModel, vision: localVision } : null;
    const engine = this.settings.mode;
    const spreadLocal: AiRole[] = [...LOCAL_FRIENDLY_ROLES, 'browser_agent', 'adapter_recovery', 'resume_parse', 'answer_drafting'];
    const defaultMode = engine === 'groq' ? 'groq' : engine === 'local' ? 'local'
      : engine === 'both' ? (spreadLocal.includes(role) ? 'local-first' : 'auto')
        : (LOCAL_FRIENDLY_ROLES.includes(role) ? 'local-first' : 'auto');
    const mode = this.settings.routing[role] ?? defaultMode;
    const order = mode === 'groq' ? [groqTarget] : mode === 'local' ? [localTarget] : mode === 'local-first' ? [localTarget, groqTarget] : [groqTarget, localTarget];
    const list = order.filter((item): item is Target => item !== null);
    if (!list.length) throw new Error(`No LLM available for "${role}". Add a Groq API key or enable a local model in Settings.`);
    return list;
  }

  /** Should we fall through to the next provider after this error? */
  private shouldFallThrough(target: Target, error: unknown): boolean {
    if (error instanceof QuotaExhaustedError && target.provider === 'groq') {
      this.groqBlockedUntil = Date.now() + error.retryAfterMs;
      this.log(`[router] Groq quota exhausted; using local model for ~${Math.round(error.retryAfterMs / 60_000)} min`);
      return true;
    }
    if (error instanceof GroqError) return error.status === 429 || error.status >= 500 || error.status === 404;
    return true; // network failure / local server down
  }

  forRole(role: AiRole): RoleLlm {
    let last: ProviderName | null = null;
    const run = async <R>(fn: (target: Target) => Promise<R>, signal?: AbortSignal): Promise<R> => {
      let lastError: unknown;
      for (const target of this.targets(role)) {
        try { const result = await fn(target); last = target.provider; return result; }
        catch (error) {
          lastError = error;
          if (signal?.aborted) throw error; // user stopped: don't retry on the next provider
          if (!this.shouldFallThrough(target, error)) throw error;
          this.log(`[router] ${role}: ${target.provider} failed (${error instanceof Error ? error.message.slice(0, 120) : String(error)}); trying next`);
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    };
    const first = this.targets(role)[0];
    return {
      role,
      vision: first?.vision ?? false,
      lastProvider: () => last,
      chat: (request, options = {}) => run(async target => {
        // Strip images for text-only targets so a local fallback still works.
        let messages = target.vision ? request.messages : request.messages.map(message => message.role === 'user' && Array.isArray(message.content)
          ? { ...message, content: message.content.map(part => part.type === 'image_url' ? { type: 'text' as const, text: '[screenshot omitted: model is text-only]' } : part) }
          : message);
        if (target.provider === 'local') messages = await this.fitLocalContext(messages, request.max_completion_tokens ?? 1024);
        return target.client.chat({
        ...request,
        model: target.model,
        // Groq-only knobs off for local; llama.cpp extras on.
        ...(target.provider === 'local' ? this.localExtras() : {}),
        messages,
        // browser_search only exists on Groq.
        ...(request.tools ? { tools: target.provider === 'groq' ? request.tools : request.tools.filter(tool => tool.type === 'function') } : {}),
      }, options); }, options.signal),
      json: request => run(target => target.client.json({ ...request, model: target.model, ...(target.provider === 'local' ? this.localExtras() : {}) })),
    };
  }
}

/** Settings from .env when no settings file exists yet. */
export function settingsFromEnv(env: Record<string, string | undefined>): LlmSettings {
  return LlmSettingsSchema.parse({
    groq: { enabled: true, apiKey: env.GROQ_API_KEY ?? '' },
    local: { enabled: env.LOCAL_LLM_ENABLED === 'true', baseUrl: env.LOCAL_LLM_BASE_URL ?? 'http://127.0.0.1:8080/v1', model: env.LOCAL_LLM_MODEL ?? 'glm-4.7-flash', visionModel: env.LOCAL_LLM_VISION_MODEL ?? '', apiKey: env.LOCAL_LLM_API_KEY ?? '' },
    routing: {},
  });
}
