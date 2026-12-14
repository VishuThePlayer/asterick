// The contract between this bridge and Comma: every gemini tool call the bridge builds (the caller's arguments plus
// what the bridge merges in, such as geminiDefaults) must pass Comma's own argument checks. The lists and checks are
// imported from Comma itself, never copied, so a change on either side that breaks the other fails here.
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KNOWN, unknownArgs } from '../../../../comma/lib/message-box';
import { geminiArgsRefusal, STATUS_PASSTHROUGH } from '../../../../comma/lib/gemini-web-rules';
import { aistudioArgsRefusal } from '../../../../comma/lib/aistudio-rules';
import { createApp } from '../src/app.js';
import type { ExtensionBridge } from '../src/bridge.js';
import { RunManager } from '../src/runs.js';
import { Services } from '../src/services.js';
import { SettingsStore } from '../src/settings.js';
import { JsonStore } from '../src/store.js';
import { CredentialVault } from '../src/vault.js';

type Call = { tool: string; args: Record<string, unknown> };

async function bridgeCalls(): Promise<Call[]> {
  const dir = await mkdtemp(join(tmpdir(), 'asterick-contract-'));
  const calls: Call[] = [];
  const bridge = { connected: true, call: async (_runId: string, tool: string, args: Record<string, unknown>) => { calls.push({ tool, args }); return { text: '{}' }; } } as unknown as ExtensionBridge;
  const app = createApp(new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined));
  const call = (tool: string, args?: Record<string, unknown>) => app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool, client: 'asterick', ...(args ? { args } : {}) }) });
  // Each gemini route, with the arguments its callers (Asterick, Relay) send, and with none.
  await call('gemini_web', { prompt: 'hi', model: 'Neon', thinking: 'low', mode: 'text', canvas: true, keep_chat: true, request_id: 'ast-1', deadline_ms: 300_000 });
  await call('gemini_web', { prompt: 'a fox', mode: 'image', aspect_ratio: '16:9', request_id: 'ast-2' });
  await call('gemini_web', { prompt: 'plain' });
  await call('gemini_models', { refresh: true, pool: 2 });
  await call('gemini_models');
  await call('gemini_health', { refresh: true, pool: 2 });
  await call('gemini_health');
  // A caller that sends more than health takes: the bridge passes on only what health takes.
  await call('gemini_health', { pool: 1, model: 'Neon' });
  await call('gemini_forget', { chat_id: 'abc_123' });
  await call('gemini_snapshot');
  await call('gemini_cancel', { request_id: 'ast-1' });
  // POST /v1/gemini/chat with what Asterick (messages, stream) and Relay (its legacy prompt shape) send.
  const chat = (body: Record<string, unknown>) => app.request('/v1/gemini/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(body) });
  await (await chat({ client: 'asterick', request_id: 'ast-3', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: [{ type: 'text', text: 'hi' }] }], model: 'Neon', thinking: 'high', canvas: true, keep_chat: false, priority: 'user', deadline_ms: 150_000, stream: true })).text();
  await chat({ client: 'asterick-auto', request_id: 'ast-4', prompt: 'a fox', mode: 'image', aspect_ratio: '16:9', priority: 'auto' });
  await chat({ client: 'relay', stream: false, canvas: false, keep_chat: false, priority: 'background', request_id: 'rly-1', prompt: 'hi', mode: 'text', model: 'Neon', thinking: 'low', aspect_ratio: '16:9', images: [], pool: 2, deadline_ms: 100_000 });
  await app.request('/v1/gemini/cancel', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ client: 'relay', request_id: 'rly-1' }) });
  await app.request('/v1/comma/gemini-status');
  await app.request('/v1/comma/gemini-reset', { method: 'POST', headers: { 'x-asterick': '1' } });
  return calls;
}

describe('the bridge sends Comma only arguments it takes', () => {
  it('every web request carries an id, and one the bridge stopped waiting for is cancelled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-contract-'));
    const calls: Call[] = [];
    const bridge = { connected: true, call: async (_runId: string, tool: string, args: Record<string, unknown>) => { calls.push({ tool, args }); return tool === 'gemini_web' ? { text: 'Browser tool "gemini_web" timed out after 250s.', isError: true } : { text: '{}' }; } } as unknown as ExtensionBridge;
    const app = createApp(new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined));
    await app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool: 'gemini_web', client: 'relay', args: { prompt: 'hi' } }) });
    await new Promise(resolve => setTimeout(resolve, 10));
    const sent = calls.find(call => call.tool === 'gemini_web');
    expect(sent?.args.request_id).toMatch(/^brg-[\w-]+$/);
    expect(calls.find(call => call.tool === 'gemini_cancel')?.args).toEqual({ request_id: sent?.args.request_id });
  });
  it('the reset route asks Comma to free its lanes, as the system', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-contract-'));
    const seen: Array<{ runId: string; tool: string }> = [];
    const bridge = { connected: true, call: async (runId: string, tool: string) => { seen.push({ runId, tool }); return { text: '{"reset":true,"freed":[]}' }; } } as unknown as ExtensionBridge;
    const app = createApp(new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined));
    const reply = await app.request('/v1/comma/gemini-reset', { method: 'POST', headers: { 'x-asterick': '1' } });
    expect(reply.status).toBe(200);
    expect(seen).toEqual([{ runId: 'system', tool: 'gemini_reset' }]);
  });

  it('the status route passes on Comma\'s lanes, lane B place and cleanup lists as they are', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-contract-'));
    const word = {
      paused: false, since: '', message: '', selector_drift: [], health: null,
      lanes: { limit: 2, lanes: [{ lane: 'A', busy: true, id: 'ast-1', kind: 'request', stage: 'cleanup' }, { lane: 'B', busy: false }], waiting: [] },
      lane_b_place: false,
      lane_a_warm: true,
      cleanup: { pending: 1, kept: [{ id: 'k1', url: 'https://gemini.google.com/u/1/app/k1', reason: 'image', since: '2026-12-14T08:00:00.000Z' }], failed: [{ id: 'f1', url: 'https://gemini.google.com/u/1/app/f1', reason: 'suspect', step: 'probe', since: '2026-12-14T08:00:00.000Z' }], drift: '' },
      split_api: true,
    };
    const bridge = { connected: true, call: async (_runId: string, tool: string) => ({ text: tool === 'gemini_status' ? JSON.stringify(word) : '{}' }) } as unknown as ExtensionBridge;
    const app = createApp(new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined));
    const status = await (await app.request('/v1/comma/gemini-status')).json() as Record<string, unknown>;
    for (const key of STATUS_PASSTHROUGH) expect(status[key], key).toEqual(word[key]);
    expect(status).toMatchObject({ paused: false, caps: expect.any(Object) });
  });

  it('every gemini call passes Comma\'s KNOWN list and the tool\'s own check', async () => {
    const calls = await bridgeCalls();
    const refused = calls.flatMap(({ tool, args }) => [unknownArgs(tool, args), geminiArgsRefusal(tool, args)].filter(Boolean).map(why => `${tool} ${JSON.stringify(args)}: ${why}`));
    expect(refused).toEqual([]);
  });

  it('the chat route sends Comma gemini_web calls (all of them pass the checks above)', async () => {
    const calls = (await bridgeCalls()).filter(call => call.tool === 'gemini_web' && /^(ast-[34]|rly-1)$/.test(String(call.args.request_id)));
    expect(calls.map(call => call.args.request_id)).toEqual(['ast-3', 'ast-4', 'rly-1']);
    expect(calls[0]!.args).toMatchObject({ prompt: 'Be brief.\n\nhi', deadline_ms: 140_000, canvas: true });
  });

  it('covers every gemini tool Comma knows, so a new one cannot slip past', async () => {
    const seen = new Set((await bridgeCalls()).map(call => call.tool));
    expect(Object.keys(KNOWN).filter(tool => tool.startsWith('gemini_') && !seen.has(tool))).toEqual([]);
  });
});

/** Every aistudio tool through /v1/comma/call, as Asterick, Relay and the phase-0 shell probes call it. */
async function aistudioApp(answer: (tool: string) => { text: string; isError?: boolean } = () => ({ text: '{"ok":true}' })) {
  const dir = await mkdtemp(join(tmpdir(), 'asterick-contract-'));
  const calls: Array<Call & { runId: string; timeoutMs: number | undefined }> = [];
  const bridge = { connected: true, call: async (runId: string, tool: string, args: Record<string, unknown>, timeoutMs?: number) => { calls.push({ runId, tool, args, timeoutMs }); return answer(tool); } } as unknown as ExtensionBridge;
  const app = createApp(new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined));
  const call = async (client: string, tool: string, args?: Record<string, unknown>) => {
    const reply = await app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool, client, ...(args ? { args } : {}) }) });
    return { status: reply.status, body: await reply.json() as Record<string, unknown> };
  };
  return { calls, call, app };
}

async function aistudioCalls() {
  const dir = await mkdtemp(join(tmpdir(), 'asterick-contract-'));
  const calls: Array<Call & { runId: string; timeoutMs: number | undefined }> = [];
  const bridge = { connected: true, call: async (runId: string, tool: string, args: Record<string, unknown>, timeoutMs?: number) => { calls.push({ runId, tool, args, timeoutMs }); return { text: '{"ok":true}' }; } } as unknown as ExtensionBridge;
  const app = createApp(new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined));
  const call = async (client: string, tool: string, args?: Record<string, unknown>) => {
    const reply = await app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool, client, ...(args ? { args } : {}) }) });
    return { status: reply.status, body: await reply.json() as Record<string, unknown> };
  };
  return { calls, call };
}

describe('the bridge passes the aistudio tools to Comma', () => {
  it('health, snapshot and models, with the arguments Asterick and the probes send and with none, pass Comma\'s checks', async () => {
    const { calls, call } = await aistudioCalls();
    for (const client of ['asterick', 'relay', 'aistudio-probe']) {
      await call(client, 'aistudio_health', { refresh: true, user: 1 });
      await call(client, 'aistudio_health');
      await call(client, 'aistudio_models', { refresh: true, user: 1 });
      await call(client, 'aistudio_models');
      await call(client, 'aistudio_snapshot', { url: 'https://aistudio.google.com/u/1/prompts/new_chat?model=gemini-4-neon', open: 'more-actions' });
      await call(client, 'aistudio_snapshot');
    }
    // A caller that sends more than a tool takes: the bridge passes on only what it takes.
    await call('asterick', 'aistudio_health', { refresh: true, model: 'gemini-4-neon', pool: 2 });
    expect(calls).toHaveLength(19);
    const refused = calls.flatMap(({ tool, args }) => [unknownArgs(tool, args), aistudioArgsRefusal(tool, args)].filter(Boolean).map(why => `${tool} ${JSON.stringify(args)}: ${why}`));
    expect(refused).toEqual([]);
    expect(calls.at(-1)!.args).toEqual({ refresh: true });
    expect(calls.find(item => item.runId === 'caller:aistudio-probe')).toBeTruthy();
    expect(new Set(calls.filter(item => item.tool === 'aistudio_models').map(item => item.timeoutMs))).toEqual(new Set([120_000]));
    expect(new Set(calls.filter(item => item.tool !== 'aistudio_models').map(item => item.timeoutMs))).toEqual(new Set([60_000]));
  });

  it('the build tools answer not_built without reaching Comma; the probe client may only read', async () => {
    const { calls, call } = await aistudioCalls();
    const unbuilt = ['aistudio_build', 'aistudio_build_status', 'aistudio_export'];
    for (const tool of unbuilt) {
      const reply = await call('asterick', tool, {});
      expect(reply.status, tool).toBe(501);
      expect(reply.body).toMatchObject({ ok: false, error: { code: 'not_built' } });
    }
    for (const tool of [...unbuilt, 'aistudio_chat', 'aistudio_cancel', 'aistudio_status', 'aistudio_forget', 'aistudio_reset']) {
      expect((await call('aistudio-probe', tool)).body, tool).toMatchObject({ ok: false, error: { code: 'forbidden_caller' } });
    }
    expect((await call('someone-else', 'aistudio_health')).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('covers every aistudio tool Comma knows, so a new one cannot slip past', async () => {
    const { calls, call } = await aistudioCalls();
    const answered = new Set<string>();
    for (const tool of Object.keys(KNOWN).filter(name => name.startsWith('aistudio_'))) {
      const reply = await call('asterick', tool);
      if (reply.status === 200 || (reply.body.error as { code?: string } | undefined)?.code === 'not_built') answered.add(tool);
    }
    expect(Object.keys(KNOWN).filter(tool => tool.startsWith('aistudio_') && !answered.has(tool))).toEqual([]);
    expect(calls.map(item => item.tool).sort()).toEqual(['aistudio_cancel', 'aistudio_chat', 'aistudio_forget', 'aistudio_health', 'aistudio_models', 'aistudio_reset', 'aistudio_snapshot', 'aistudio_status']);
  });
});

/** The bodies Asterick sends (written by the Rust side, crates/core/src/providers/comma.rs); missing until that side lands. */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'asterick-aistudio-chat.json');
const fixture = existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown> : null;
const SCHEMA_FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'asterick-aistudio-schema.json');
const schemaFixture = existsSync(SCHEMA_FIXTURE) ? JSON.parse(readFileSync(SCHEMA_FIXTURE, 'utf8')) as Record<string, unknown> : null;
const IMAGE_FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'asterick-aistudio-image.json');
const imageFixture = existsSync(IMAGE_FIXTURE) ? JSON.parse(readFileSync(IMAGE_FIXTURE, 'utf8')) as Record<string, unknown> : null;

describe('the bridge sends Comma only aistudio calls it takes (phase 1)', () => {
  /** Every aistudio call the bridge makes, from /v1/comma/call and the AI Studio routes, as Asterick and Relay send them. */
  async function phaseOneCalls() {
    const { calls, call, app } = await aistudioApp();
    const post = (path: string, payload: Record<string, unknown>) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(payload) });
    // 1. Every built tool through /v1/comma/call, with the arguments Asterick and Relay send, and with none.
    for (const client of ['asterick', 'relay']) {
      await call(client, 'aistudio_chat', { prompt: 'hi', model: 'gemini-4-neon', thinking: 'off', mode: 'text', search: false, keep_chat: false, request_id: `${client}-c1`, deadline_ms: 300_000, priority: 'user' });
      await call(client, 'aistudio_chat', { prompt: 'hi', thinking: 'medium', search: true, request_id: `${client}-c2` });
      await call(client, 'aistudio_chat', { prompt: 'plain' });
      await call(client, 'aistudio_chat', { prompt: 'judge', system: 'JSON only.', schema: { type: 'object', properties: { ok: { type: 'boolean' } } }, model: 'gemini-3.5-flash-lite', thinking: 'off', request_id: `${client}-c3` });
      await call(client, 'aistudio_cancel', { request_id: `${client}-c1` });
      await call(client, 'aistudio_status');
      await call(client, 'aistudio_forget', { chat_id: 'abcDEF123' });
      await call(client, 'aistudio_reset');
    }
    // 2. The chat route with Asterick's body (messages, stream, search, thinking off and medium), the auto client's picture
    // body, and Relay's legacy prompt body; the cancel, status and reset routes.
    await (await post('/v1/aistudio/chat', { client: 'asterick', request_id: 'ast-a1', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: [{ type: 'text', text: 'hi' }] }], mode: 'text', model: 'gemini-4-neon', thinking: 'medium', search: true, keep_chat: false, priority: 'user', deadline_ms: 150_000, stream: true })).text();
    await post('/v1/aistudio/chat', { client: 'asterick', request_id: 'ast-a2', messages: [{ role: 'user', content: 'hi' }], model: 'gemini-3.5-flash-lite', thinking: 'off', search: false, stream: false });
    await post('/v1/aistudio/chat', { client: 'asterick-auto', request_id: 'ast-a3', prompt: 'a fox', mode: 'image', priority: 'auto' });
    await post('/v1/aistudio/chat', { client: 'relay', stream: false, keep_chat: false, priority: 'background', request_id: 'rly-a1', prompt: 'hi', mode: 'text', model: 'gemini-4-hydrogen', thinking: 'low', images: [], deadline_ms: 100_000 });
    if (fixture) await (await post('/v1/aistudio/chat', fixture)).text();
    if (schemaFixture) await (await post('/v1/aistudio/chat', schemaFixture)).text();
    if (imageFixture) await (await post('/v1/aistudio/chat', imageFixture)).text();
    await post('/v1/aistudio/chat', { client: 'relay', request_id: 'rly-p1', prompt: 'a fox', mode: 'image', aspect_ratio: '4:5', resolution: '2K', background: 'opaque', stream: false });
    await post('/v1/aistudio/cancel', { client: 'relay', request_id: 'rly-a1' });
    await app.request('/v1/comma/aistudio-status');
    await app.request('/v1/comma/aistudio-reset', { method: 'POST', headers: { 'x-asterick': '1' } });
    return calls;
  }

  it('3. every call passes Comma\'s KNOWN list and aistudioArgsRefusal; every aistudio_chat carries a request_id', async () => {
    const calls = await phaseOneCalls();
    const refused = calls.flatMap(({ tool, args }) => [unknownArgs(tool, args), aistudioArgsRefusal(tool, args)].filter(Boolean).map(why => `${tool} ${JSON.stringify(args)}: ${why}`));
    expect(refused).toEqual([]);
    const chats = calls.filter(item => item.tool === 'aistudio_chat');
    expect(chats.length).toBeGreaterThanOrEqual(12);
    for (const chat of chats) expect(chat.args.request_id, JSON.stringify(chat.args)).toMatch(/^[\w.-]{1,80}$/);
    // The system message is lifted into System instructions (2.3); the prompt is the user's turn as it is.
    expect(chats.find(item => item.args.request_id === 'ast-a1')!.args).toMatchObject({ prompt: 'hi', system: 'Be brief.', search: true, thinking: 'medium', deadline_ms: 140_000, user: 1 });
    expect(chats.find(item => item.args.request_id === 'asterick-c3')!.args).toMatchObject({ system: 'JSON only.', schema: { type: 'object' } });
    expect(calls.filter(item => item.tool === 'aistudio_reset').every(item => item.runId === 'system' || item.runId.startsWith('caller:'))).toBe(true);
    expect(calls.find(item => item.tool === 'aistudio_reset' && item.runId === 'system')).toBeTruthy();
  });

  it('conversation (not built) and picture fields on a text request are refused, never silently dropped, and never reach Comma; so is a schema that is not an object', async () => {
    const { calls, app } = await aistudioApp();
    for (const extra of [{ conversation: 'c1' }, { images: ['https://example.com/a.png'] }, { aspect_ratio: '1:1' }, { schema: 'object' }, { schema: [1] }, { json: 'yes' }, { system: 5 }]) {
      const reply = await app.request('/v1/aistudio/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ client: 'asterick', request_id: 'ast-x', prompt: 'hi', ...extra }) });
      expect(reply.status, JSON.stringify(extra)).toBe(400);
      expect(await reply.json()).toMatchObject({ ok: false, error: { code: 'bad_args' } });
    }
    expect(calls).toEqual([]);
  });

  it('an aistudio_chat the bridge stopped waiting for is cancelled by its id', async () => {
    const { calls, call } = await aistudioApp(tool => (tool === 'aistudio_chat' ? { text: 'Browser tool "aistudio_chat" timed out after 250s.', isError: true } : { text: '{}' }));
    await call('relay', 'aistudio_chat', { prompt: 'hi' });
    await new Promise(resolve => setTimeout(resolve, 10));
    const sent = calls.find(item => item.tool === 'aistudio_chat');
    expect(sent?.args.request_id).toMatch(/^brg-[\w-]+$/);
    expect(calls.find(item => item.tool === 'aistudio_cancel')?.args).toEqual({ request_id: sent?.args.request_id });
  });

  it.skipIf(!fixture)('4. Asterick\'s body fixture (asterick-aistudio-chat.json) is taken whole and passes Comma\'s checks', async () => {
    const { calls, app } = await aistudioApp();
    const reply = await app.request('/v1/aistudio/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(fixture) });
    expect(reply.status).toBe(200);
    await reply.text();
    const sent = calls.find(item => item.tool === 'aistudio_chat');
    expect(sent).toBeTruthy();
    expect(unknownArgs('aistudio_chat', sent!.args)).toBeNull();
    expect(aistudioArgsRefusal('aistudio_chat', sent!.args)).toBeNull();
    expect(sent!.args.request_id).toBe(fixture!.request_id);
    for (const key of ['model', 'thinking', 'search', 'mode', 'priority']) if (fixture![key] !== undefined) expect(sent!.args[key], key).toEqual(fixture![key]);
    expect(sent!.args).toMatchObject({ system: 'Answer in one short sentence.', prompt: 'What is the capital of France?' });
  });

  it.skipIf(!imageFixture)('4. Asterick\'s picture fixture (asterick-aistudio-image.json) is taken whole: the picture settings reach Comma and pass its checks', async () => {
    const answer = { text: JSON.stringify({ text: '', picture: { via: 'fetch', width: 1376, height: 768, count: 1 }, aspect_applied: '16:9', resolution_applied: '1K', background_applied: 'transparent' }) };
    const { calls, app } = await aistudioApp(tool => (tool === 'aistudio_chat' ? answer : { text: '{}' }));
    const reply = await app.request('/v1/aistudio/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(imageFixture) });
    expect(reply.status).toBe(200);
    const text = await reply.text();
    const sent = calls.find(item => item.tool === 'aistudio_chat')!;
    expect(unknownArgs('aistudio_chat', sent.args)).toBeNull();
    expect(aistudioArgsRefusal('aistudio_chat', sent.args)).toBeNull();
    expect(sent.args.request_id).toBe(imageFixture!.request_id);
    for (const key of ['mode', 'model', 'aspect_ratio', 'resolution', 'background', 'priority']) expect(sent.args[key], key).toEqual(imageFixture![key]);
    expect(sent.args).toMatchObject({ prompt: imageFixture!.prompt, deadline_ms: (imageFixture!.deadline_ms as number) - 10_000, user: 1 });
    // No input pictures: no `images` field at all.
    expect(sent.args).not.toHaveProperty('images');
    const done = /event: done\ndata: (.*)\n/.exec(text)?.[1];
    expect(JSON.parse(done!)).toMatchObject({ picture: { via: 'fetch' }, images: [] });
  });

  it.skipIf(!schemaFixture)('4. Asterick\'s schema fixture (asterick-aistudio-schema.json): the schema reaches Comma whole, `json` does not, the system is lifted', async () => {
    const answer = { text: JSON.stringify({ text: '{"decision":"skip","angle":"","reason":"No question to answer."}', json: { decision: 'skip', angle: '', reason: 'No question to answer.' } }) };
    const { calls, app } = await aistudioApp(tool => (tool === 'aistudio_chat' ? answer : { text: '{}' }));
    const reply = await app.request('/v1/aistudio/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(schemaFixture) });
    expect(reply.status).toBe(200);
    const text = await reply.text();
    const sent = calls.find(item => item.tool === 'aistudio_chat')!;
    expect(unknownArgs('aistudio_chat', sent.args)).toBeNull();
    expect(aistudioArgsRefusal('aistudio_chat', sent.args)).toBeNull();
    expect(sent.args.schema).toEqual(schemaFixture!.schema);
    expect(sent.args).not.toHaveProperty('json');
    expect(sent.args).toMatchObject({ system: 'Decide whether the post is worth a reply. JSON only.', prompt: 'POST\nWe cut our build time from 9 minutes to 40 seconds.', model: schemaFixture!.model, thinking: 'off' });
    // The done event carries the checked JSON.
    const done = /event: done\ndata: (.*)\n/.exec(text)?.[1];
    expect(JSON.parse(done!)).toMatchObject({ json: { decision: 'skip' } });
  });
});
