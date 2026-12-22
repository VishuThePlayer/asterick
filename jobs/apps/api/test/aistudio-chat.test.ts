// POST /v1/aistudio/chat and /v1/aistudio/cancel (docs/design/aistudio-swap-plan.md 2.9, 6.2): AI Studio's own caps
// (counted per family), the refund of a request that never reached the page, the request id, and cancel on abort.
// Comma is a scripted fake bridge.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AistudioCaps, aistudioCapsFromEnv, isProModel } from '../src/aistudio.js';
import type { ExtensionBridge } from '../src/bridge.js';
import { ProgressBoard, RequestCaps } from '../src/gemini-web.js';
import { RunManager } from '../src/runs.js';
import { Services } from '../src/services.js';
import { SettingsStore } from '../src/settings.js';
import { JsonStore } from '../src/store.js';
import { CredentialVault } from '../src/vault.js';

type Call = { runId: string; tool: string; args: Record<string, unknown>; timeoutMs: number | undefined };
type Script = (call: Call, progress: ProgressBoard) => Promise<{ text: string; isError?: boolean }>;
const answer = (text = 'Hello there.', extra: Record<string, unknown> = {}) => ({ text: JSON.stringify({ text, model: 'gemini-4-hydrogen', thinking_asked: 'medium', thinking_applied: 'medium', timings: { answer: 900, total: 1500 }, ...extra }) });
const failure = (code: string, sent: boolean) => ({ isError: true, text: JSON.stringify({ error: code, message: code, sent }) });

async function setup(script: Script = async () => answer(), capability = false, catalog?: { models: unknown[]; locked_models?: string[] }) {
  const dir = await mkdtemp(join(tmpdir(), 'asterick-aistudio-'));
  const calls: Call[] = [];
  const progress = new ProgressBoard();
  const bridge = { connected: true, progress, call: async (runId: string, tool: string, args: Record<string, unknown>, timeoutMs?: number) => {
    const call = { runId, tool, args, timeoutMs };
    calls.push(call);
    if (tool === 'aistudio_status' && capability) return { text: JSON.stringify({
      capabilities: { native_settings_v1: true, native_text_models_v1: Boolean(catalog) }, locked_models: catalog?.locked_models,
    }) };
    if (tool === 'aistudio_models' && catalog) return { text: JSON.stringify(catalog) };
    return tool === 'aistudio_chat' ? script(call, progress) : { text: JSON.stringify({ request_id: args.request_id, known: true }) };
  } } as unknown as ExtensionBridge;
  const app = createApp(new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined));
  const chat = (body: Record<string, unknown>) => app.request('/v1/aistudio/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(body) });
  const caps = async () => ((await (await app.request('/v1/comma/aistudio-status')).json()) as { caps: Record<string, { hour: number; day: number; hourly_cap: number; daily_cap: number }> }).caps;
  return { app, calls, chat, caps, progress };
}
let ids = 0;
const base = (extra: Record<string, unknown> = {}) => ({ client: 'asterick', request_id: `ast-${(ids += 1)}`, messages: [{ role: 'user', content: 'Say hello' }], model: 'gemini-4-hydrogen', thinking: 'medium', search: false, ...extra });
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

describe('POST /v1/aistudio/chat', () => {
  it('answers in one JSON reply, with the id the caller gave and the bridge\'s time added', async () => {
    const { calls, chat } = await setup();
    const request = base();
    const reply = await (await chat(request)).json() as { ok: boolean; result: Record<string, unknown> };
    expect(reply).toMatchObject({ ok: true, result: { text: 'Hello there.', thinking_applied: 'medium', images: [] } });
    expect((reply.result.timings as Record<string, number>).bridge_ms).toBeGreaterThanOrEqual(0);
    const sent = calls.find(call => call.tool === 'aistudio_chat')!;
    expect(sent.runId).toBe('caller:asterick');
    expect(sent.args).toMatchObject({ prompt: 'Say hello', request_id: request.request_id, model: 'gemini-4-hydrogen', thinking: 'medium', search: false, user: 1, deadline_ms: 140_000 });
    expect(sent.timeoutMs).toBe(150_000);
  });
  it('refuses a stranger (403), a missing id (400), and what is not built yet (400), before anything is sent', async () => {
    const { calls, chat } = await setup();
    expect((await chat(base({ client: 'stranger' }))).status).toBe(403);
    expect((await chat(base({ request_id: undefined }))).status).toBe(400);
    expect((await chat(base({ conversation: 'c1' }))).status).toBe(400);
    expect(calls).toEqual([]);
  });
  it('lifts the system messages (and a system field) into `system`; the prompt is the rest, flattened', async () => {
    const { calls, chat } = await setup();
    await chat(base({ system: 'Be kind.', messages: [{ role: 'system', content: 'Tool protocol.' }, { role: 'developer', content: [{ type: 'text', text: 'Dev.' }] }, { role: 'user', content: 'Say hello' }, { role: 'assistant', content: 'Hi' }, { role: 'user', content: 'Again' }] }));
    await chat(base());
    const [first, second] = calls.filter(call => call.tool === 'aistudio_chat');
    expect(first!.args).toMatchObject({ system: 'Be kind.\n\nTool protocol.\n\nDev.', prompt: 'User: Say hello\n\nAssistant: Hi\n\nUser: Again' });
    expect(second!.args).not.toHaveProperty('system');
    expect(second!.args.prompt).toBe('Say hello');
  });
  it('Gemini web keeps flattening the system message into the prompt', async () => {
    const { app, calls } = await setup();
    await app.request('/v1/gemini/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ client: 'asterick', request_id: 'gem-1', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'hi' }] }) });
    const sent = calls.find(call => call.tool === 'gemini_web')!;
    expect(sent.args).toMatchObject({ prompt: 'Be brief.\n\nhi' });
    expect(sent.args).not.toHaveProperty('system');
  });
  it('an id given by nobody gets one from the bridge on /v1/comma/call', async () => {
    const { app, calls } = await setup();
    await app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool: 'aistudio_chat', client: 'relay', args: { prompt: 'hi', pool: 2 } }) });
    const sent = calls.find(call => call.tool === 'aistudio_chat')!;
    expect(sent.args.request_id).toMatch(/^brg-/);
    expect(sent.args).not.toHaveProperty('pool');
  });
});

const SCHEMA = { type: 'object', required: ['decision', 'reason'], properties: { decision: { type: 'string', enum: ['reply', 'skip'] }, reason: { type: 'string' } } };
describe('isolated native client', () => {
  const req = { client: 'vider', request_id: 'vider-an-id', mode: 'text', model: 'gemini-4-neon', thinking: 'high',
    prompt: 'Choose.', system: 'Pick one.', schema: SCHEMA, search: false, keep_chat: false, stream: false,
    require_settings: true, schema_mode: 'native', system_mode: 'native' };
  const meta = { request_id: req.request_id, settings_verified: true, model: req.model, model_label: 'Gemini 4 Neon',
    thinking_asked: 'high', thinking_applied: 'high', system_applied: 'field', schema_via: 'dialog', schema_applied: true,
    temporary: true, chat_cleanup: 'temporary', finish: 'stop', search_applied: false, tools_disabled: true };
  it('confirms the extension supports native mode and validates the response', async () => {
    const { chat, calls, app } = await setup(async () => answer('{"decision":"reply","reason":"OK"}', meta), true);
    const r = await (await chat(req)).json();
    expect(r).toMatchObject({ ok: true, result: { ...meta, json: { decision: 'reply' } } });
    expect(calls[1]).toMatchObject({ tool: 'aistudio_chat', runId: 'caller:vider', args: { system: req.system, prompt: req.prompt,
      schema: SCHEMA, priority: 'background', thinking: 'high' } });
    expect(await (await app.request('/v1/comma/aistudio-status')).json()).toMatchObject({ capabilities: { native_settings_v1: true } });
  });
  it('shares discovery and lists only verified text models and levels, without exposing page data', async () => {
    const row = (id: string, label: string, id_read = id) => ({ id, label, id_read, available: true, account: 'private',
      thinking: { kind: 'levels', closed: true, levels: ['Low', 'HIGH', 'private', 'High'] } });
    const lite = row('gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite');
    const { app, calls } = await setup(undefined, true, { locked_models: ['gemini-pro-latest'], models: [
      row('gemini-4-hydrogen', 'Gemini 4 Hydrogen'), row('gemini-4-neon', 'Gemini 4 Neon', 'gemini-4-hydrogen'),
      row('gemini-pro-latest', 'Gemini Pro Latest'), row('gemini-3.8-flash', 'unverified private'), lite, lite,
      row('gemini-3.1-flash-image', 'Gemini 3.1 Flash Image'), row('private-model', 'private'),
    ] });
    const path = '/v1/comma/aistudio-models';
    expect((await app.request(path, { headers: { origin: 'https://example.org' } })).status).toBe(403);
    expect(calls).toEqual([]);
    const [a, b] = await Promise.all([app.request(path), app.request(path)]);
    expect(a.headers.get('cache-control')).toBe('no-store');
    const result = await a.json() as { models: { available: boolean; thinking: string[] }[] };
    expect(result).toEqual(await b.json());
    expect(result.models).toHaveLength(7);
    expect(result.models.filter(row => row.available)).toEqual([
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', id_read: 'gemini-4-hydrogen', available: true, thinking: ['high', 'low'] },
    ]);
    expect(result.models.filter(row => !row.available).every(row => row.thinking.length === 0)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(calls.map(c => c.tool)).toEqual(['aistudio_status', 'aistudio_models']);
  });
  it('requires the alternate-model extension capability and rejects fallback even after an otherwise valid reply', async () => {
    const request = { ...req, model: 'gemini-4-hydrogen' };
    const old = await setup(undefined, true);
    expect(await (await old.chat(request)).json()).toMatchObject({ ok: false, error: { code: 'native_unavailable', sent: false } });
    expect(old.calls.map(c => c.tool)).toEqual(['aistudio_status']);
    const live = await setup(async () => answer('{"decision":"reply","reason":"OK"}', {
      ...meta, model: request.model, model_label: 'Gemini 4 Hydrogen',
    }), true, { models: [] });
    expect(await (await live.app.request('/v1/comma/aistudio-status')).json()).toMatchObject({ capabilities: { native_text_models_v1: true } });
    expect(await (await live.chat(request)).json()).toMatchObject({ ok: true, result: { model: request.model } });
    expect(live.calls.at(-1)).toMatchObject({ tool: 'aistudio_chat', args: { model: request.model } });
    const wrong = await setup(async () => answer('{"decision":"reply","reason":"OK"}', meta), true, { models: [] });
    for (const model of ['gemini-3.1-flash-image', 'gemini-unknown']) expect((await wrong.chat({ ...req, model })).status).toBe(400);
    expect(wrong.calls).toEqual([]);
    expect(await (await wrong.chat(request)).json()).toMatchObject({ ok: false, error: { code: 'settings_unverified' } });
  });
  it('does not send anything to a legacy extension and rejects partial opt-in or history', async () => {
    const { chat, calls, app } = await setup();
    for (const bad of [{ schema_mode: 'prompt' }, { system_mode: undefined }, { require_settings: false }, { stream: true },
      { messages: [{ role: 'user', content: 'Other' }] }, { client: 'asterick' }, { request_id: 'wrong-id' }, { search: true },
      { thinking: 'off' }, { keep_chat: true }, { mode: 'image' }, { images: ['fake'] }])
      expect((await chat({ ...req, ...bad })).status).toBe(400);
    const res = await app.request('/v1/comma/call', { method: 'POST', headers: { 'x-asterick': '1' }, body: JSON.stringify({ client: 'vider', tool: 'tabs_list' }) });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
    expect(await (await chat(req)).json()).toMatchObject({ ok: false, error: { code: 'native_unavailable', sent: false } });
    expect(calls.map(c => c.tool)).toEqual(['aistudio_status']);
  });
  it.each([undefined, 'medium', 'low'])('defaults to high and verifies an explicit level (%s)', async thinking => {
    const { chat, calls } = await setup(async () => answer('{"decision":"reply","reason":"OK"}', {
      ...meta, thinking_asked: thinking ?? 'high', thinking_applied: thinking ?? 'high',
    }), true);
    expect(await (await chat({ ...req, thinking })).json()).toMatchObject({ ok: true });
    expect(calls[1]?.args.thinking).toBe(thinking ?? 'high');
  });
  it('rejects emulation, mismatched readback and invalid JSON without leaking response snippets', async () => {
    for (const drift of [{ schema_via: 'prompt' }, { thinking_applied: 'low' }, { system_applied: 'in-prompt' }, { settings_verified: false }, { temporary: false }]) {
      const { chat } = await setup(async () => answer('{"decision":"reply","reason":"OK"}', { ...meta, ...drift }), true);
      expect(await (await chat(req)).json()).toMatchObject({ ok: false, error: { code: 'settings_unverified' } });
    }
    const { chat } = await setup(async () => answer('private test string', meta), true);
    const err = await (await chat(req)).json();
    expect(err).toMatchObject({ ok: false, error: { code: 'bad_json', sent: true } });
    expect(JSON.stringify(err)).not.toContain('private test string');
  });
});
describe('structured answers (2.5)', () => {
  it('a reply that fits the schema: done carries `json` (Comma\'s, or read from the text)', async () => {
    let reply = answer('{"decision":"reply","reason":"A question."}', { json: { decision: 'reply', reason: 'A question.' } });
    const { chat, calls } = await setup(async () => reply);
    const one = await (await chat(base({ schema: SCHEMA, json: true }))).json() as { ok: boolean; result: Record<string, unknown> };
    expect(one).toMatchObject({ ok: true, result: { json: { decision: 'reply' } } });
    expect(calls[0]!.args.schema).toEqual(SCHEMA);
    expect(calls[0]!.args).not.toHaveProperty('json');
    reply = answer('```json\n{"decision":"skip","reason":"Nothing to add."}\n```');
    const two = await (await chat(base({ schema: SCHEMA }))).json() as { ok: boolean; result: Record<string, unknown> };
    expect(two).toMatchObject({ ok: true, result: { json: { decision: 'skip', reason: 'Nothing to add.' } } });
  });
  it('a reply that does not parse or does not fit is bad_json (it ran, so it counts), as an SSE error too', async () => {
    let reply = answer('I think you should reply.');
    const { chat, caps } = await setup(async () => reply);
    expect(await (await chat(base({ schema: SCHEMA }))).json()).toMatchObject({ ok: false, error: { code: 'bad_json', sent: true } });
    reply = answer('{"decision":"maybe","reason":"?"}', { json: { decision: 'maybe', reason: '?' } });
    const misfit = await (await chat(base({ schema: SCHEMA }))).json() as { error: { code: string; message: string } };
    expect(misfit.error).toMatchObject({ code: 'bad_json' });
    expect(misfit.error.message).toMatch(/\$\.decision is not one of/);
    reply = answer('{"decision":"skip"}', { json: { decision: 'skip' } });
    const text = await (await chat(base({ schema: SCHEMA, stream: true }))).text();
    expect(text).toMatch(/event: error\ndata: .*"code":"bad_json".*\$\.reason is required/);
    expect((await caps()).all!.hour).toBe(3);
  });
  it('a bad_json carries the head of the text, the notes and the paths', async () => {
    const wrapped = `{"response": "${'x'.repeat(400)}"}`;
    const { chat } = await setup(async () => answer(wrapped, { notes: ['temp:on', 'schema:in-prompt'], paths: ['lane:A', 'json:text'] }));
    const reply = await (await chat(base({ schema: SCHEMA }))).json() as { error: { code: string; detail: string; paths: string[] } };
    expect(reply.error.code).toBe('bad_json');
    const detail = JSON.parse(reply.error.detail) as { text: string; notes: string[]; paths: string[] };
    expect(detail.text).toBe(wrapped.slice(0, 300));
    expect(detail.notes).toEqual(['temp:on', 'schema:in-prompt']);
    expect(detail.paths).toEqual(['lane:A', 'json:text']);
    expect(reply.error.paths).toEqual(['lane:A', 'json:text']);
  });
  it('without a schema nothing is checked, even with json: true (the prompt asks, Asterick reads it as today)', async () => {
    const { chat } = await setup(async () => answer('not json'));
    expect(await (await chat(base({ json: true }))).json()).toMatchObject({ ok: true, result: { text: 'not json' } });
  });
});

describe('AI Studio\'s caps', () => {
  it('are their own count (not Gemini web\'s), and a repeated id is counted once', async () => {
    const { app, chat, caps } = await setup();
    const same = base();
    await chat(same);
    await chat(same);
    expect((await caps()).all!.hour).toBe(1);
    const gemini = await (await app.request('/v1/comma/gemini-status')).json() as { caps: Record<string, { hour: number }> };
    expect(gemini.caps.asterick!.hour).toBe(0);
  });
  it('give back a request that never reached the page (sent: false, busy, a CAPTCHA pause), not one that did', async () => {
    let reply = failure('model_not_found', false);
    const { chat, caps } = await setup(async () => reply);
    await chat(base());
    expect((await caps()).all!.hour).toBe(0);
    reply = failure('busy', false);
    await chat(base());
    reply = failure('captcha_paused', false);
    await chat(base());
    expect((await caps()).all!.hour).toBe(0);
    reply = failure('timeout', true);
    await chat(base());
    expect((await caps()).all!.hour).toBe(1);
  });
  it('count Neon and Pro in their own family too, and stop at its cap with its words', async () => {
    const caps = new AistudioCaps({ all: new RequestCaps(40, 200), pro: new RequestCaps(1, 120), image: new RequestCaps(10, 40), build: new RequestCaps(4, 12) });
    const first = caps.counter({ model: 'gemini-4-neon' });
    expect(first.take()).toBeNull();
    const second = caps.counter({ model: 'gemini-pro-latest' });
    expect(second.take()).toBe('hourly_cap');
    expect(second.reply('hourly_cap')).toMatchObject({ ok: false, error: { code: 'hourly_cap', message: 'Hourly cap of 1 AI Studio Neon and Pro runs reached.' } });
    // The stopped request took nothing: `all` counts only the first.
    expect(caps.usage().all.hour).toBe(1);
    expect(caps.counter({ model: 'gemini-4-hydrogen' }).take()).toBeNull();
    expect(caps.usage()).toMatchObject({ all: { hour: 2 }, pro: { hour: 1 } });
    expect([isProModel('gemini-4-neon'), isProModel('gemini-pro-latest'), isProModel('gemini-3.8-flash'), isProModel('gemini-4-hydrogen')]).toEqual([true, true, false, false]);
  });
  it('read their numbers from the environment (ASTERICK_AISTUDIO_*; starting guesses otherwise)', () => {
    const caps = aistudioCapsFromEnv({ ASTERICK_AISTUDIO_HOURLY_CAP: '5', ASTERICK_AISTUDIO_PRO_DAILY_CAP: '7', ASTERICK_AISTUDIO_IMAGE_HOURLY_CAP: '2', ASTERICK_AISTUDIO_BUILD_DAILY_CAP: '3' });
    expect(caps.usage()).toMatchObject({
      all: { hourly_cap: 5, daily_cap: 200 }, pro: { hourly_cap: 30, daily_cap: 7 }, image: { hourly_cap: 2, daily_cap: 40 }, build: { hourly_cap: 4, daily_cap: 3 },
    });
  });
  it('a cap stop is the reply, and Comma is not called for it', async () => {
    process.env.ASTERICK_AISTUDIO_HOURLY_CAP = '1';
    try {
      const { chat, calls } = await setup();
      await chat(base());
      const reply = await (await chat(base())).json() as { ok: boolean; error: { code: string } };
      expect(reply).toMatchObject({ ok: false, error: { code: 'hourly_cap' } });
      expect(calls.filter(call => call.tool === 'aistudio_chat')).toHaveLength(1);
    } finally { delete process.env.ASTERICK_AISTUDIO_HOURLY_CAP; }
  });
});

describe('cancel', () => {
  it('closing the SSE stream before the answer cancels the request in Comma by its id', async () => {
    let finish: (value: { text: string }) => void = () => undefined;
    const { calls, chat } = await setup((call, progress) => { progress.set({ request_id: call.args.request_id as string, stage: 'typing', at: 'a' }); return new Promise(resolve => { finish = resolve; }); });
    const request = base({ stream: true });
    const response = await chat(request);
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await tick(10);
    expect(calls.find(call => call.tool === 'aistudio_cancel')?.args).toEqual({ request_id: request.request_id });
    finish(answer());
  });
  it('a finished stream does not cancel, and sends progress then done', async () => {
    const { calls, chat } = await setup(async (call, progress) => { progress.set({ request_id: call.args.request_id as string, stage: 'answering', at: 'a' }); await tick(5); return answer(); });
    const text = await (await chat(base({ stream: true }))).text();
    expect(text).toMatch(/event: progress[\s\S]*event: done/);
    await tick(10);
    expect(calls.some(call => call.tool === 'aistudio_cancel')).toBe(false);
  });
  it('POST /v1/aistudio/cancel asks Comma to stop the id, for Asterick and Relay only', async () => {
    const { app, calls } = await setup();
    const post = (body: Record<string, unknown>) => app.request('/v1/aistudio/cancel', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(body) });
    expect((await post({ client: 'relay', request_id: 'r1' })).status).toBe(200);
    expect((await post({ client: 'stranger', request_id: 'r1' })).status).toBe(403);
    expect((await post({ client: 'relay' })).status).toBe(400);
    expect(calls.filter(call => call.tool === 'aistudio_cancel').map(call => call.args)).toEqual([{ request_id: 'r1' }]);
  });
});
