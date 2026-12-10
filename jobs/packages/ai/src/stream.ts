import type { GroqResponse, GroqToolCall, GroqUsage } from './groq.js';

/**
 * Callbacks for a streamed chat completion. The caller still receives the complete response at
 * the end; these only let the screen show progress while the model is writing.
 */
export type StreamHandlers = {
  /** A few more characters of the assistant's reply. */
  onTextDelta?: (delta: string) => void;
  /** The model has started a tool call (its arguments are still being written). */
  onToolCallStart?: (call: { id: string; name: string }) => void;
  /** Everything streamed so far for this reply is void (the request failed and will be retried). */
  onReset?: () => void;
};

/** An error the server reported in the middle of a stream. */
export class StreamError extends Error {
  constructor(message: string, readonly status: number, readonly body: string) { super(message); }
}

type Delta = {
  content?: string | null;
  reasoning?: string | null;
  reasoning_content?: string | null;
  tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
};
type Chunk = {
  id?: string; model?: string;
  choices?: Array<{ delta?: Delta; finish_reason?: string | null }>;
  usage?: GroqUsage | null;
  x_groq?: { usage?: GroqUsage };
  error?: { message?: string; code?: string; status_code?: number; failed_generation?: string };
};

/**
 * Read an OpenAI-style `text/event-stream` body and rebuild the same object a non-streamed
 * call returns. Works for Groq and for llama.cpp's server.
 */
export async function readChatStream(body: ReadableStream<Uint8Array>, handlers: StreamHandlers = {}): Promise<GroqResponse> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let pending = '';
  let id = '';
  let model = '';
  let content = '';
  let reasoning = '';
  let finishReason = 'stop';
  let usage: GroqUsage | undefined;
  const calls: GroqToolCall[] = [];
  const announced = new Set<number>();

  const handle = (line: string) => {
    if (!line.startsWith('data:')) return; // comments (": keepalive") and blank separators
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let chunk: Chunk;
    try { chunk = JSON.parse(data) as Chunk; } catch { return; } // a broken line must not kill the reply
    if (chunk.error) {
      const detail = `${chunk.error.code ?? 'stream_error'}: ${chunk.error.message ?? 'The model stopped mid-reply.'}${chunk.error.failed_generation ? ` failed_generation": "${chunk.error.failed_generation}` : ''}`;
      throw new StreamError(detail, chunk.error.status_code ?? (chunk.error.code === 'tool_use_failed' ? 400 : 502), data);
    }
    if (chunk.id) id = chunk.id;
    if (chunk.model) model = chunk.model;
    const reported = chunk.usage ?? chunk.x_groq?.usage;
    if (reported) usage = reported;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (!delta) return;
    if (delta.content) { content += delta.content; handlers.onTextDelta?.(delta.content); }
    const thought = delta.reasoning ?? delta.reasoning_content;
    if (thought) reasoning += thought;
    for (const part of delta.tool_calls ?? []) {
      const index = part.index ?? calls.length - 1;
      const call = calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (part.id) call.id = part.id;
      if (part.function?.name) call.function.name += part.function.name;
      if (part.function?.arguments) call.function.arguments += part.function.arguments;
      if (!announced.has(index) && call.function.name) {
        if (!call.id) call.id = `call_${index}_${Date.now().toString(36)}`;
        announced.add(index);
        handlers.onToolCallStart?.({ id: call.id, name: call.function.name });
      }
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0) {
        handle(pending.slice(0, newline).replace(/\r$/, ''));
        pending = pending.slice(newline + 1);
      }
    }
    if (pending.trim()) handle(pending.trim());
  } finally { reader.releaseLock(); }

  const toolCalls = calls.filter(call => call.function.name);
  return {
    id, model,
    choices: [{
      finish_reason: toolCalls.length ? 'tool_calls' : finishReason,
      message: { role: 'assistant', content: content || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}), ...(reasoning ? { reasoning } : {}) },
    }],
    // Some servers leave usage out of a stream; the caller estimates it in that case.
    usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}
