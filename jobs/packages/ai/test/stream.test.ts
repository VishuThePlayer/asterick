import { describe, expect, it } from 'vitest';
import { GroqClient, GroqError, readChatStream } from '../src/index.js';

const encoder = new TextEncoder();
/** A stream body delivered in the given pieces (pieces may split a line anywhere). */
const bodyOf = (pieces: string[]) => new ReadableStream<Uint8Array>({ start(controller) { for (const piece of pieces) controller.enqueue(encoder.encode(piece)); controller.close(); } });
const line = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

describe('readChatStream', () => {
  it('rebuilds text from deltas, even when a chunk is split mid-line', async () => {
    const whole = line({ id: 'x', model: 'm', choices: [{ delta: { content: 'Hel' } }] }) + ': keepalive\n\n' + line({ choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] })
      + line({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }) + 'data: [DONE]\n\n';
    const seen: string[] = [];
    const response = await readChatStream(bodyOf([whole.slice(0, 31), whole.slice(31, 90), whole.slice(90)]), { onTextDelta: delta => seen.push(delta) });
    expect(seen.join('')).toBe('Hello');
    expect(response.choices[0]?.message.content).toBe('Hello');
    expect(response.usage.total_tokens).toBe(7);
    expect(response.id).toBe('x');
  });

  it('assembles tool calls from fragments and announces each one once', async () => {
    const started: string[] = [];
    const response = await readChatStream(bodyOf([
      line({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'search_jobs', arguments: '{"que' } }] } }] }),
      line({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"backend"}' } }, { index: 1, id: 'call_2', function: { name: 'list_jobs', arguments: '{}' } }] } }] }),
      line({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
    ]), { onToolCallStart: call => started.push(`${call.id}:${call.name}`) });
    expect(started).toEqual(['call_1:search_jobs', 'call_2:list_jobs']);
    const calls = response.choices[0]?.message.tool_calls ?? [];
    expect(calls.map(call => call.function.arguments)).toEqual(['{"query":"backend"}', '{}']);
    expect(response.choices[0]?.finish_reason).toBe('tool_calls');
    expect(response.choices[0]?.message.content).toBeNull();
  });
});

describe('GroqClient streaming', () => {
  const streamResponse = (text: string) => new Response(bodyOf([text]), { status: 200, headers: { 'content-type': 'text/event-stream' } });

  it('asks the server to stream and estimates usage when the server omits it', async () => {
    let sent: Record<string, unknown> = {};
    const client = new GroqClient('key', { fetcher: async (_url, init) => { sent = JSON.parse(String(init.body)) as Record<string, unknown>; return streamResponse(line({ choices: [{ delta: { content: 'Hi there' } }] })); } });
    const response = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'hello' }] }, { stream: {} });
    expect(sent.stream).toBe(true);
    expect(response.choices[0]?.message.content).toBe('Hi there');
    expect(response.usage.total_tokens).toBeGreaterThan(0);
  });

  it('does not stream unless asked', async () => {
    let sent: Record<string, unknown> = {};
    const client = new GroqClient('key', { fetcher: async (_url, init) => { sent = JSON.parse(String(init.body)) as Record<string, unknown>; return new Response(JSON.stringify({ id: 'x', model: 'm', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })); } });
    await client.chat({ model: 'm', messages: [{ role: 'user', content: 'hello' }] });
    expect(sent.stream).toBeUndefined();
  });

  it('takes back shown text and reports a malformed tool call as a 400', async () => {
    let resets = 0;
    const client = new GroqClient('key', { maxRetries: 0, fetcher: async () => streamResponse(line({ choices: [{ delta: { content: 'I will ' } }] }) + line({ error: { code: 'tool_use_failed', message: 'Failed to call a function.' } })) });
    const failure = await client.chat({ model: 'm', messages: [{ role: 'user', content: 'go' }] }, { stream: { onReset: () => { resets++; } } }).catch(error => error as unknown);
    expect(failure).toBeInstanceOf(GroqError);
    expect((failure as GroqError).status).toBe(400);
    expect((failure as GroqError).message).toMatch(/tool_use_failed/);
    expect(resets).toBe(1);
  });

  it('stops reading when the user presses Stop', async () => {
    const controller = new AbortController();
    const client = new GroqClient('key', { fetcher: async (_url, init) => { controller.abort(); init.signal?.throwIfAborted(); return streamResponse(''); } });
    await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'go' }] }, { signal: controller.signal, stream: {} })).rejects.toThrow();
  });
});
