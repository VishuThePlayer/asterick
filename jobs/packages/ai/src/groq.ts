/**
 * Small Groq client (OpenAI-compatible Chat Completions) built for tight free/dev-tier
 * limits: it reads x-ratelimit-* headers, waits before a request that would blow the
 * per-minute token budget, and retries 429/5xx with the server's retry-after.
 */
import { readChatStream, StreamError, type StreamHandlers } from './stream.js';

export type GroqTextPart = { type: 'text'; text: string };
export type GroqImagePart = { type: 'image_url'; image_url: { url: string } };
export type GroqToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type GroqMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | Array<GroqTextPart | GroqImagePart> }
  | { role: 'assistant'; content: string | null; tool_calls?: GroqToolCall[]; reasoning?: string }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

export type GroqFunctionTool = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } };
export type GroqBuiltinTool = { type: 'browser_search' } | { type: 'code_interpreter' };
export type GroqTool = GroqFunctionTool | GroqBuiltinTool;

export type GroqRequest = {
  model: string;
  messages: GroqMessage[];
  tools?: GroqTool[] | undefined;
  tool_choice?: 'auto' | 'none' | 'required' | undefined;
  response_format?: { type: 'json_object' } | { type: 'json_schema'; json_schema: { name: string; strict?: boolean; schema: Record<string, unknown> } };
  max_completion_tokens?: number | undefined;
  temperature?: number | undefined;
  reasoning_effort?: 'low' | 'medium' | 'high' | undefined;
  parallel_tool_calls?: boolean | undefined;
  /** llama.cpp extras (ignored by Groq): disable thinking, reuse the KV cache for a shared prefix. */
  chat_template_kwargs?: Record<string, unknown> | undefined;
  cache_prompt?: boolean | undefined;
};

export type GroqUsage = { prompt_tokens: number; completion_tokens: number; total_tokens: number };
export type GroqChoice = { finish_reason: string; message: { role: 'assistant'; content: string | null; tool_calls?: GroqToolCall[]; reasoning?: string; executed_tools?: unknown[] } };
export type GroqResponse = { id: string; model: string; choices: GroqChoice[]; usage: GroqUsage };

export class GroqError extends Error {
  constructor(message: string, readonly status: number, readonly body: string) { super(message); }
}

/** Thrown instead of sleeping when a provider says "come back in minutes/hours" (daily cap hit). */
export class QuotaExhaustedError extends GroqError {
  constructor(message: string, status: number, body: string, readonly retryAfterMs: number) { super(message, status, body); }
}

type Budget = { remainingTokens: number; resetAt: number };
/** Per-call options. `stream` turns on streaming and reports progress; the returned value is the same either way. */
export type ChatOptions = { signal?: AbortSignal | undefined; stream?: StreamHandlers | undefined };
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const parseDuration = (value: string | null): number => {
  // "2.57s", "1m26.4s", "450ms"
  if (!value) return 0;
  let ms = 0;
  for (const [, num, unit] of value.matchAll(/([\d.]+)(ms|s|m|h)/g)) {
    const n = Number(num);
    ms += unit === 'ms' ? n : unit === 's' ? n * 1000 : unit === 'm' ? n * 60_000 : n * 3_600_000;
  }
  return ms;
};

export const estimateTokens = (messages: GroqMessage[], tools?: GroqTool[]): number => {
  let chars = JSON.stringify(tools ?? []).length;
  let images = 0;
  for (const message of messages) {
    if (typeof message.content === 'string') chars += message.content.length;
    else if (Array.isArray(message.content)) for (const part of message.content) { if (part.type === 'text') chars += part.text.length; else images++; }
    if ('tool_calls' in message && message.tool_calls) chars += JSON.stringify(message.tool_calls).length;
  }
  return Math.ceil(chars / 3.6) + images * 1600;
};

export class GroqClient {
  private budgets = new Map<string, Budget>();
  readonly usage = { promptTokens: 0, completionTokens: 0, requests: 0 };

  /**
   * Works with any OpenAI-compatible server: Groq (default baseUrl), or a local
   * Ollama / LM Studio / llama.cpp server (pass baseUrl; apiKey may be empty).
   */
  constructor(
    private readonly apiKey: string,
    private readonly options: { baseUrl?: string; fetcher?: Fetcher; maxRetries?: number; sleep?: (ms: number) => Promise<void>; log?: (msg: string) => void; maxWaitMs?: number; timeoutMs?: number } = {},
  ) {
    if (!apiKey && !options.baseUrl) throw new Error('GROQ_API_KEY is not set. Add it in Settings or the project .env file.');
  }

  private sleep(ms: number) { return (this.options.sleep ?? (t => new Promise(r => setTimeout(r, t))))(ms); }

  /** Wait if this model's per-minute token budget can't fit the request. */
  private async throttle(model: string, needed: number) {
    const budget = this.budgets.get(model);
    if (!budget) return;
    const now = Date.now();
    if (now >= budget.resetAt) return;
    if (budget.remainingTokens >= needed) return;
    const wait = Math.min(budget.resetAt - now + 250, 65_000);
    this.options.log?.(`[groq] ${model}: waiting ${Math.round(wait / 1000)}s for token budget (${budget.remainingTokens} left, need ~${needed})`);
    await this.sleep(wait);
  }

  private record(model: string, headers: Headers) {
    const remaining = Number(headers.get('x-ratelimit-remaining-tokens'));
    if (Number.isFinite(remaining)) this.budgets.set(model, { remainingTokens: remaining, resetAt: Date.now() + parseDuration(headers.get('x-ratelimit-reset-tokens')) });
  }

  async chat(request: GroqRequest, options: ChatOptions = {}): Promise<GroqResponse> {
    const fetcher = this.options.fetcher ?? fetch;
    const url = `${this.options.baseUrl ?? 'https://api.groq.com/openai/v1'}/chat/completions`;
    // How much of the per-minute budget this call needs. Replies are usually far shorter than the
    // allowed maximum, so reserving the whole maximum made the client wait ~30 s for budget it never
    // used. Reserve a typical reply instead; a rare long reply that overshoots gets the normal 429 retry.
    const needed = estimateTokens(request.messages, request.tools) + Math.min(request.max_completion_tokens ?? 1024, 400);
    const maxRetries = this.options.maxRetries ?? 4;
    for (let attempt = 0; ; attempt++) {
      await this.throttle(request.model, needed);
      options.signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 180_000);
      const response = await fetcher(url, {
        method: 'POST',
        headers: { ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}), 'Content-Type': 'application/json' },
        body: JSON.stringify(options.stream ? { ...request, stream: true, stream_options: { include_usage: true } } : request),
        signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
      });
      this.record(request.model, response.headers);
      if (response.ok) {
        let body: GroqResponse;
        if (options.stream && response.body) {
          // Anything already shown is taken back if the stream breaks, so a retry never doubles the text.
          let shown = false;
          const handlers: StreamHandlers = {
            ...options.stream,
            onTextDelta: delta => { shown = true; options.stream?.onTextDelta?.(delta); },
            onToolCallStart: call => { shown = true; options.stream?.onToolCallStart?.(call); },
          };
          try { body = await readChatStream(response.body, handlers); }
          catch (error) {
            if (shown) options.stream.onReset?.();
            if (error instanceof StreamError) throw new GroqError(`Groq ${error.status}: ${error.message.slice(0, 400)}`, error.status, error.body);
            throw error;
          }
          if (!body.usage.total_tokens) {
            const prompt = estimateTokens(request.messages, request.tools);
            const completion = Math.ceil(JSON.stringify(body.choices[0]?.message ?? '').length / 3.6);
            body.usage = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
          }
        } else body = await response.json() as GroqResponse;
        this.usage.requests++;
        this.usage.promptTokens += body.usage?.prompt_tokens ?? 0;
        this.usage.completionTokens += body.usage?.completion_tokens ?? 0;
        return body;
      }
      const text = await response.text();
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= maxRetries) {
        throw new GroqError(`Groq ${response.status}: ${text.slice(0, 400)}`, response.status, text);
      }
      const retryAfter = Number(response.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(2 ** attempt * 1500, 30_000);
      // A long wait means a daily/hard cap: give up now so the router can switch to the local model.
      if (response.status === 429 && wait > (this.options.maxWaitMs ?? 70_000)) {
        throw new QuotaExhaustedError(`Quota exhausted on ${request.model}; retry in ${Math.round(wait / 60_000)} min`, 429, text, wait);
      }
      this.options.log?.(`[groq] ${response.status} on ${request.model}; retrying in ${Math.round(wait / 1000)}s`);
      await this.sleep(wait);
    }
  }

  /** Strict JSON-schema output (gpt-oss / qwen). Throws if the model's JSON doesn't parse. */
  async json<T>(request: Omit<GroqRequest, 'response_format' | 'tools'> & { schemaName: string; schema: Record<string, unknown> }): Promise<T> {
    const { schemaName, schema, ...rest } = request;
    let response: GroqResponse;
    try {
      response = await this.chat({ ...rest, response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } } });
    } catch (error) {
      // Some local servers don't support json_schema: fall back to json_object + schema in the prompt.
      if (!(error instanceof GroqError) || error.status !== 400 || !this.options.baseUrl) throw error;
      const hint = { role: 'system' as const, content: `Reply with ONLY a JSON object matching this JSON Schema:
${JSON.stringify(schema)}` };
      response = await this.chat({ ...rest, messages: [...rest.messages, hint], response_format: { type: 'json_object' } });
    }
    const content = (response.choices[0]?.message.content ?? '').replace(/^```(?:json)?\s*|\s*```$/g, '');
    try { return JSON.parse(content) as T; } catch { throw new Error(`Model returned invalid JSON for ${schemaName}: ${content.slice(0, 200)}`); }
  }
}

export function groqFromEnv(env: Record<string, string | undefined> = process.env, log?: (msg: string) => void): GroqClient {
  return new GroqClient(env.GROQ_API_KEY ?? '', log ? { log } : {});
}
