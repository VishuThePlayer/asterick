// POST /v1/gemini/chat and /v1/gemini/cancel (docs/design/neon-direct-and-fast.md 3): flatten, the ladder, the JSON
// and SSE replies, cancel on disconnect, and the caps shared with /v1/comma/call. Comma is a scripted fake bridge.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import vectors from './flatten-vectors.json';
import { createApp } from '../src/app.js';
import type { ExtensionBridge } from '../src/bridge.js';
import { CHAT_DEFAULT_DEADLINE_MS, DeltaFeed, flattenMessages, ladder } from '../src/gemini-chat.js';
import { ProgressBoard } from '../src/gemini-web.js';
import { RunManager } from '../src/runs.js';
import { Services } from '../src/services.js';
import { SettingsStore } from '../src/settings.js';
import { JsonStore } from '../src/store.js';
import { CredentialVault } from '../src/vault.js';

type Call = { runId: string; tool: string; args: Record<string, unknown>; timeoutMs: number | undefined };
type Script = (call: Call, progress: ProgressBoard) => Promise<{ text: string; isError?: boolean }>;
const answer = (text = 'Hello there.', extra: Record<string, unknown> = {}) => ({ text: JSON.stringify({ text, model: 'Neon', timings: { answer: 900, total: 1500 }, ...extra }) });

async function setup(script: Script = async () => answer()) {
  const dir = await mkdtemp(join(tmpdir(), 'asterick-chat-'));
  const calls: Call[] = [];
  const progress = new ProgressBoard();
  const bridge = { connected: true, progress, call: async (runId: string, tool: string, args: Record<string, unknown>, timeoutMs?: number) => { const call = { runId, tool, args, timeoutMs }; calls.push(call); return tool === 'gemini_web' ? script(call, progress) : { text: JSON.stringify({ request_id: args.request_id, known: true }) }; } } as unknown as ExtensionBridge;
  const app = createApp(new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined));
  const chat = (body: Record<string, unknown>) => app.request('/v1/gemini/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(body) });
  return { app, calls, chat, progress };
}
let ids = 0;
const base = (extra: Record<string, unknown> = {}) => ({ client: 'asterick', request_id: `ast-${(ids += 1)}`, messages: [{ role: 'user', content: 'Say hello' }], model: 'Neon', thinking: 'low', ...extra });
/** The events of an SSE body, in order. */
function events(text: string) {
  return text.split('\n\n').filter(block => /^event:/m.test(block)).map(block => ({ event: /^event: ?(.*)$/m.exec(block)?.[1] ?? '', data: JSON.parse(/^data: ?(.*)$/m.exec(block)?.[1] ?? 'null') as Record<string, unknown> }));
}
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

describe('flattenMessages', () => {
  it('matches the shared vectors (the same file Relay\'s flatten is tested against)', () => {
    for (const vector of vectors as Array<{ name: string; messages: unknown; prompt?: string; images?: string[]; error?: boolean }>) {
      const got = flattenMessages(vector.messages);
      if (vector.error) expect(typeof got, vector.name).toBe('string');
      else expect(got, vector.name).toEqual({ text: vector.prompt, images: vector.images });
    }
  });
});

describe('the deadline ladder', () => {
  it('Comma gets the budget less 10 s; the bridge waits the budget; too small or too large is refused', () => {
    expect(ladder(undefined)).toEqual({ comma: CHAT_DEFAULT_DEADLINE_MS - 10_000, bridge: CHAT_DEFAULT_DEADLINE_MS });
    expect(ladder(60_000)).toEqual({ comma: 50_000, bridge: 60_000 });
    expect(typeof ladder(39_999)).toBe('string');
    expect(typeof ladder(900_001)).toBe('string');
    expect(typeof ladder('60000')).toBe('string');
  });
  it('the route sends Comma its share and waits the whole budget; a budget too small is a 400 before anything is sent', async () => {
    const { calls, chat } = await setup();
    await chat(base({ deadline_ms: 120_000 }));
    const sent = calls.find(call => call.tool === 'gemini_web')!;
    expect(sent.args.deadline_ms).toBe(110_000);
    expect(sent.timeoutMs).toBe(120_000);
    const refused = await chat(base({ deadline_ms: 5_000 }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'bad_args' } });
    expect(calls.filter(call => call.tool === 'gemini_web')).toHaveLength(1);
  });
});

describe('POST /v1/gemini/chat as one JSON reply', () => {
  it('answers like gemini_web, with the bridge\'s time added to the timings', async () => {
    const { calls, chat } = await setup();
    const reply = await (await chat(base())).json() as { ok: boolean; result: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(reply).toMatchObject({ ok: true, result: { text: 'Hello there.', model: 'Neon', images: [] } });
    expect(reply.result.timings).toMatchObject({ answer: 900, total: 1500, bridge_ms: expect.any(Number) });
    const sent = calls.find(call => call.tool === 'gemini_web')!;
    expect(sent.runId).toBe('caller:asterick');
    expect(sent.args).toMatchObject({ prompt: 'Say hello', model: 'Neon', thinking: 'low', user: 1 });
    expect(sent.args).not.toHaveProperty('stream');
    expect(sent.args).not.toHaveProperty('messages');
  });
  it('takes Relay\'s legacy shape (prompt, images, pool, priority) and never refuses pool', async () => {
    const { calls, chat } = await setup();
    const reply = await chat({ client: 'relay', stream: false, canvas: false, keep_chat: false, priority: 'background', request_id: 'rly-1', prompt: 'hi', mode: 'text', model: 'Neon', thinking: 'low', aspect_ratio: '16:9', images: [], pool: 1, deadline_ms: 100_000 });
    expect(reply.status).toBe(200);
    expect(calls.find(call => call.tool === 'gemini_web')!.args).toMatchObject({ prompt: 'hi', pool: 1, priority: 'background', canvas: false, keep_chat: false, request_id: 'rly-1', deadline_ms: 90_000 });
  });
  it('refuses a stranger (403), a missing id or prompt (400), and bad JSON (400)', async () => {
    const { app, chat } = await setup();
    expect((await chat(base({ client: 'someone' }))).status).toBe(403);
    expect((await chat(base({ request_id: undefined }))).status).toBe(400);
    expect((await chat(base({ messages: undefined }))).status).toBe(400);
    expect((await chat(base({ messages: [{ role: 'system', content: 'only' }] }))).status).toBe(400);
    expect((await chat(base({ stream: 'yes' }))).status).toBe(400);
    expect((await app.request('/v1/gemini/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: '{nope' })).status).toBe(400);
  });
  it('a failure is the same error shape as gemini_web', async () => {
    const { chat } = await setup(async () => ({ isError: true, text: JSON.stringify({ error: 'quota', message: 'Limit reached.', retry_at: '2026-12-14T18:40:00Z' }) }));
    expect(await (await chat(base())).json()).toEqual({ ok: false, error: { code: 'quota', message: 'Limit reached.', retry_at: '2026-12-14T18:40:00Z' } });
  });
  it('a failure passes on what Comma knew: sent, stage, paths, timings and the rest, at the top of the error', async () => {
    const failure = { error: 'stalled', message: 'Gemini did not start answering.', sent: true, stage: 'answering', paths: ['lane:A', 'type:cdp', 'answer:stalled'], timings: { type: 2049, send: 300, total: 152_000, type_via: 'cdp' }, since_send_ms: 150_100, streaming: true, thinking: false, prompt_chars: 20_000, type_via: 'cdp', composer_chars: 19_990 };
    const { app, chat } = await setup(async () => ({ isError: true, text: JSON.stringify({ ...failure, junk: { x: 1 }, timings: { ...failure.timings, bad: { no: 1 } } }) }));
    const { error: _code, ...rest } = failure;
    const wanted = { ok: false, error: { code: 'stalled', ...rest } };
    expect(await (await chat(base())).json()).toEqual(wanted);
    const got = events(await (await chat(base({ stream: true }))).text());
    expect(got).toEqual([{ event: 'error', data: wanted.error }]);
    const call = await app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool: 'gemini_web', client: 'relay', args: { prompt: 'hi' } }) });
    expect(await call.json()).toEqual(wanted);
  });
  it('asks Comma for partials as suffixes', async () => {
    const { calls, chat } = await setup();
    await chat(base({ stream: true }));
    expect(calls.find(call => call.tool === 'gemini_web')!.args.partials).toBe('suffix');
  });
});

describe('the caps on the new route', () => {
  it('are the same count as /v1/comma/call, given back when Gemini was never reached, and a repeated id is counted once', async () => {
    let code = 'busy';
    const { app, chat } = await setup(async () => (code ? { isError: true, text: JSON.stringify({ error: code, message: code }) } : answer()));
    const used = async () => ((await (await app.request('/v1/comma/gemini-status')).json()) as { caps: Record<string, { hour: number }> }).caps.asterick!.hour;
    await chat(base());
    expect(await used()).toBe(0);
    code = '';
    const same = base();
    await chat(same);
    await chat(same);
    expect(await used()).toBe(1);
    await app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool: 'gemini_web', client: 'relay', args: { prompt: 'hi' } }) });
    expect(await used()).toBe(2);
  });
});

describe('POST /v1/gemini/chat as SSE', () => {
  it('sends progress, then deltas of only the new text, then done; a rewritten partial is never sent twice', async () => {
    const { chat } = await setup(async (call, progress) => {
      const id = call.args.request_id as string;
      progress.set({ request_id: id, stage: 'opening', at: 'a' });
      progress.set({ request_id: id, stage: 'answering', at: 'b' });
      progress.partial(id, 1, 'Hello');
      progress.partial(id, 2, 'Hello there.');
      progress.partial(id, 3, 'Hullo');
      progress.partial(id, 4, 'Hello there.\n\nMore.');
      return answer('Hello there.\n\nMore. The end.');
    });
    const text = await (await chat(base({ stream: true }))).text();
    const got = events(text);
    expect(got.map(item => item.event)).toEqual(['progress', 'progress', 'delta', 'delta', 'delta', 'done']);
    expect(got[0]!.data).toEqual({ stage: 'opening', at: 'a' });
    expect(got.filter(item => item.event === 'delta').map(item => item.data)).toEqual([{ seq: 1, text: 'Hello' }, { seq: 2, text: ' there.' }, { seq: 3, text: '\n\nMore.' }]);
    expect(got.at(-1)!.data).toMatchObject({ text: 'Hello there.\n\nMore. The end.', timings: { bridge_ms: expect.any(Number) } });
  });
  it('suffix partials go out as deltas, and a reset goes out whole with reset: true', async () => {
    const { chat } = await setup(async (call, progress) => {
      const id = call.args.request_id as string;
      progress.suffix(id, 1, 0, '1. Hello');
      progress.suffix(id, 2, 8, ' there.');
      progress.suffix(id, 3, 0, '2. Hello there.', true);
      progress.suffix(id, 4, 15, '\n\nMore.');
      return answer('2. Hello there.\n\nMore. The end.');
    });
    const got = events(await (await chat(base({ stream: true }))).text());
    expect(got.filter(item => item.event === 'delta').map(item => item.data)).toEqual([
      { seq: 1, text: '1. Hello' }, { seq: 2, text: ' there.' }, { seq: 3, text: '2. Hello there.', reset: true }, { seq: 4, text: '\n\nMore.' },
    ]);
    expect(got.at(-1)!.event).toBe('done');
  });
  it('an error ends the stream', async () => {
    const { chat } = await setup(async () => ({ isError: true, text: JSON.stringify({ error: 'captcha', message: 'Paused.' }) }));
    const got = events(await (await chat(base({ stream: true }))).text());
    expect(got.map(item => item.event)).toEqual(['error']);
    expect(got[0]!.data).toEqual({ code: 'captcha', message: 'Paused.' });
  });
  it('a cap stop is an error event too', async () => {
    const { chat } = await setup();
    let last: Array<{ event: string; data: Record<string, unknown> }> = [];
    for (let n = 0; n < 21; n += 1) last = events(await (await chat(base({ stream: true }))).text());
    expect(last).toEqual([{ event: 'error', data: expect.objectContaining({ code: 'hourly_cap' }) }]);
  });
  it('closing the connection before the answer cancels the request in Comma', async () => {
    let finish: (value: { text: string }) => void = () => undefined;
    const { calls, chat } = await setup((call, progress) => { progress.set({ request_id: call.args.request_id as string, stage: 'typing', at: 'a' }); return new Promise(resolve => { finish = resolve; }); });
    const request = base({ stream: true });
    const response = await chat(request);
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await tick(10);
    expect(calls.find(call => call.tool === 'gemini_cancel')?.args).toEqual({ request_id: request.request_id });
    finish(answer());
  });
  it('a finished stream does not cancel', async () => {
    const { calls, chat } = await setup();
    await (await chat(base({ stream: true }))).text();
    await tick(10);
    expect(calls.some(call => call.tool === 'gemini_cancel')).toBe(false);
  });
});

describe('POST /v1/gemini/cancel', () => {
  it('asks Comma to stop the id, for Asterick and Relay only', async () => {
    const { app, calls } = await setup();
    const cancel = (body: Record<string, unknown>) => app.request('/v1/gemini/cancel', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(body) });
    const reply = await cancel({ client: 'relay', request_id: 'rly-9' });
    expect(await reply.json()).toEqual({ ok: true, result: { request_id: 'rly-9', known: true, images: [] } });
    expect(calls).toEqual([expect.objectContaining({ runId: 'caller:relay', tool: 'gemini_cancel', args: { request_id: 'rly-9' } })]);
    expect((await cancel({ client: 'nobody', request_id: 'x' })).status).toBe(403);
    expect((await cancel({ client: 'asterick' })).status).toBe(400);
  });
});

describe('DeltaFeed', () => {
  it('sends only what extends the text already sent (the legacy whole-text shape)', () => {
    const feed = new DeltaFeed();
    expect(feed.next('ab')).toEqual({ seq: 1, text: 'ab' });
    expect(feed.next('ab')).toBeNull();
    expect(feed.next('xb')).toBeNull();
    expect(feed.next('abc')).toEqual({ seq: 2, text: 'c' });
  });
  it('sends suffixes in order', () => {
    const feed = new DeltaFeed();
    expect(feed.next({ at: 0, add: 'ab' })).toEqual({ seq: 1, text: 'ab' });
    expect(feed.next({ at: 2, add: 'cd' })).toEqual({ seq: 2, text: 'cd' });
    expect(feed.next({ at: 4, add: '' })).toBeNull();
  });
  it('a gap (a lost message) sends nothing more until a reset', () => {
    const feed = new DeltaFeed();
    expect(feed.next({ at: 0, add: 'ab' })).toEqual({ seq: 1, text: 'ab' });
    expect(feed.next({ at: 5, add: 'fg' })).toBeNull();
    // Even a piece that happens to line up again is not trusted: the text between was lost.
    expect(feed.next({ at: 2, add: 'cd' })).toBeNull();
    expect(feed.next({ at: 0, add: 'abcdefg', reset: true })).toEqual({ seq: 2, text: 'abcdefg', reset: true });
    expect(feed.next({ at: 7, add: 'h' })).toEqual({ seq: 3, text: 'h' });
  });
  it('after a reset the text sent is the reset\'s, so the stream goes on from it', () => {
    const feed = new DeltaFeed();
    feed.next({ at: 0, add: '1. One' });
    expect(feed.next({ at: 0, add: '2. One', reset: true })).toEqual({ seq: 2, text: '2. One', reset: true });
    expect(feed.next({ at: 6, add: ' two' })).toEqual({ seq: 3, text: ' two' });
    // A legacy whole text after it is measured against the reset's text.
    expect(feed.next('2. One two three')).toEqual({ seq: 4, text: ' three' });
  });
});
