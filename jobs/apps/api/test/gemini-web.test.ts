import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { Services } from '../src/services.js';
import type { ExtensionBridge } from '../src/bridge.js';
import { bridgeFailure, capsFromEnv, COMMA_OFFLINE, GeminiStatus, geminiDefaults, isNotAttempted, ProgressBoard, RequestCaps, shapeReply } from '../src/gemini-web.js';
import { ExtensionBridge as Bridge } from '../src/bridge.js';
import { CredentialVault } from '../src/vault.js';
import { JsonStore } from '../src/store.js';
import { SettingsStore } from '../src/settings.js';
import { RunManager } from '../src/runs.js';

describe('gemini web pacing', () => {
  it('defaults to a pool of 2 and never goes above 2', () => {
    expect(geminiDefaults({}).pool).toBe(2);
    expect(geminiDefaults({ ASTERICK_GEMINI_WEB_POOL: '8' }).pool).toBe(2);
    expect(geminiDefaults({ ASTERICK_GEMINI_WEB_POOL: '50' }).pool).toBe(2);
  });

  it('holds an hourly cap of 20 and a daily cap of 40 per client', () => {
    let now = Date.UTC(2026, 11, 12, 10, 0, 0);
    const caps = new RequestCaps(20, 40, () => now);
    for (let i = 0; i < 20; i++) expect(caps.take('relay')).toBeNull();
    expect(caps.take('relay')).toBe('hourly_cap');
    now += 3_600_000;
    for (let i = 0; i < 20; i++) expect(caps.take('relay')).toBeNull();
    expect(caps.take('relay')).toBe('daily_cap');
    now += 86_400_000;
    expect(caps.take('relay')).toBeNull();
  });

  it('shares one count between clients, so two clients cannot reach 80 a day', () => {
    const caps = new RequestCaps(100, 40, () => 0);
    for (let i = 0; i < 20; i++) expect(caps.take('asterick')).toBeNull();
    for (let i = 0; i < 20; i++) expect(caps.take('relay')).toBeNull();
    expect(caps.take('asterick')).toBe('daily_cap');
    expect(caps.take('relay')).toBe('daily_cap');
    expect(caps.usage('relay')).toEqual(caps.usage('asterick'));
    expect(caps.usage('relay').day).toBe(40);
  });

  it('names a default model for every request', () => {
    expect(geminiDefaults({}).model).toBe('Auto');
    expect(geminiDefaults({ ASTERICK_GEMINI_WEB_MODEL: 'Neon' }).model).toBe('Neon');
  });

  it('counts busy replies as not attempted', () => {
    expect(isNotAttempted({ ok: false, error: { code: 'busy', message: '' } })).toBe(true);
    expect(isNotAttempted({ ok: false, error: { code: 'timeout', message: '' } })).toBe(false);
  });

  it('gives back a request that never reached Gemini', () => {
    const caps = new RequestCaps(1, 5, () => 0);
    expect(caps.take('relay')).toBeNull();
    caps.refund('relay');
    expect(caps.take('relay')).toBeNull();
    expect(caps.usage('relay')).toMatchObject({ hour: 1, day: 1, hourly_cap: 1, daily_cap: 5 });
  });

  it('reads the caps from the environment', () => {
    expect(capsFromEnv({}).hourly).toBe(20);
    expect(capsFromEnv({}).daily).toBe(40);
    const caps = capsFromEnv({ ASTERICK_GEMINI_WEB_HOURLY_CAP: '3', ASTERICK_GEMINI_WEB_DAILY_CAP: '9' });
    expect([caps.hourly, caps.daily]).toEqual([3, 9]);
  });
});

describe('gemini status for the UI', () => {
  it('shows paused after a captcha reply, logs it once, and clears on the next success', () => {
    const lines: string[] = [];
    const status = new GeminiStatus((line) => lines.push(line), () => '2026-12-12T10:00:00.000Z');
    status.observe({ ok: false, error: { code: 'captcha', message: 'x' } });
    status.observe({ ok: false, error: { code: 'captcha_paused', message: 'x' } });
    expect(status.snapshot()).toEqual({ paused: true, since: '2026-12-12T10:00:00.000Z', message: 'Gemini needs you: tick the check in the Gemini tab' });
    expect(lines.filter((line) => line.includes('PAUSED'))).toHaveLength(1);
    status.observe({ ok: true, result: {} });
    expect(status.snapshot().paused).toBe(false);
  });

  it('takes the extension\'s own word', () => {
    const status = new GeminiStatus(() => undefined);
    status.adopt({ paused: true, since: 's', message: 'm' });
    expect(status.paused).toBe(true);
    status.adopt({ paused: false });
    expect(status.paused).toBe(false);
  });
});

describe('gemini routes', () => {
  const request = async (replies: Array<Record<string, unknown>>, calls: Array<{ tool: string }>, env = {}) => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-gemini-'));
    const bridge = { connected: true, call: async (_run: string, tool: string) => { calls.push({ tool }); return replies.shift() ?? { text: '{"paused":false}' }; } } as unknown as ExtensionBridge;
    const services = new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined);
    Object.assign(process.env, env);
    const app = createApp(services);
    const ask = async () => (await app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool: 'gemini_web', client: 'relay', args: { prompt: 'hi' } }) })).json() as Promise<{ ok: boolean; error?: { code: string } }>;
    return { app, ask };
  };

  it('stops at the hourly cap before touching the browser, and does not count a paused request', async () => {
    const calls: Array<{ tool: string }> = [];
    const paused = { ok: false, text: JSON.stringify({ error: 'captcha_paused', message: 'paused' }) };
    const fine = { ok: true, text: JSON.stringify({ text: 'a' }) };
    const { ask, app } = await request([paused, paused, fine, fine], calls, { ASTERICK_GEMINI_WEB_HOURLY_CAP: '2' });
    expect((await ask()).error?.code).toBe('captcha_paused');
    expect((await ask()).error?.code).toBe('captcha_paused');
    expect((await ask()).ok).toBe(true);
    expect((await ask()).ok).toBe(true);
    const callsBefore = calls.length;
    expect((await ask()).error?.code).toBe('hourly_cap');
    expect(calls.length).toBe(callsBefore);
    delete process.env.ASTERICK_GEMINI_WEB_HOURLY_CAP;
    const status = await (await app.request('/v1/comma/gemini-status')).json() as { paused: boolean; caps: Record<string, { hour: number }> };
    expect(status.caps.relay?.hour).toBe(2);
  });

  it('reports the pause through the status route', async () => {
    const calls: Array<{ tool: string }> = [];
    const paused = { ok: false, text: JSON.stringify({ error: 'captcha', message: 'paused' }) };
    const { ask, app } = await request([paused, { ok: false, text: 'no extension', isError: true }], calls);
    await ask();
    const status = await (await app.request('/v1/comma/gemini-status')).json() as { paused: boolean; message: string };
    expect(status.paused).toBe(true);
    expect(status.message).toContain('tick the check');
  });
});

describe('gemini failures and progress', () => {
  it('passes retry_at, chat_url and detail through, and nothing else', async () => {
    const text = JSON.stringify({ error: 'quota', message: 'Limit reached', retry_at: '2026-12-14T13:10:00.000Z', chat_url: 'https://gemini.google.com/u/1/app/a', detail: 'You reached your limit.', other: 'x' });
    expect(await shapeReply('relay', { text, isError: true })).toEqual({ ok: false, error: { code: 'quota', message: 'Limit reached', retry_at: '2026-12-14T13:10:00.000Z', chat_url: 'https://gemini.google.com/u/1/app/a', detail: 'You reached your limit.' } });
  });
  it('names a missing or dropped Comma, and the bridge timeout, by code', async () => {
    const offline = await new Bridge().call('caller:relay', 'gemini_web', {});
    expect(await shapeReply('relay', offline)).toEqual({ ok: false, error: { code: 'comma_offline', message: COMMA_OFFLINE } });
    expect(COMMA_OFFLINE).toContain('Edge');
    expect(bridgeFailure('Extension disconnected.').code).toBe('comma_offline');
    expect(bridgeFailure('Browser tool "gemini_web" timed out after 250s.').code).toBe('timeout');
    expect(bridgeFailure('something else')).toEqual({ code: 'failed', message: 'something else' });
  });
  it('keeps the latest stage per request, bounded and expiring', () => {
    let now = 0;
    const board = new ProgressBoard(2, 1_000, () => now);
    board.set({ request_id: 'a', stage: 'queued', at: 't0', ahead: 1 });
    board.set({ request_id: 'a', stage: 'sent', at: 't1' });
    expect(board.get('a')).toEqual({ request_id: 'a', stage: 'sent', at: 't1' });
    board.set({ request_id: 'b', stage: 'opening', at: 't' });
    board.set({ request_id: 'c', stage: 'opening', at: 't' });
    expect(board.get('a')).toBeNull();
    now = 2_000;
    expect(board.get('c')).toBeNull();
  });
  it('takes progress messages from the extension, and serves them by id', async () => {
    const bridge = new Bridge();
    bridge.handleMessage(JSON.stringify({ kind: 'progress', request_id: 'ast-1', stage: 'drawing', at: '2026-12-14T12:00:00.000Z' }));
    bridge.handleMessage(JSON.stringify({ kind: 'progress', request_id: '', stage: 'x', at: 'y' }));
    expect(bridge.progress.get('ast-1')).toMatchObject({ stage: 'drawing' });
    const dir = await mkdtemp(join(tmpdir(), 'asterick-gemini-'));
    const services = new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined);
    const app = createApp(services);
    const found = await app.request('/v1/comma/gemini-progress/ast-1');
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ request_id: 'ast-1', stage: 'drawing', at: '2026-12-14T12:00:00.000Z' });
    expect((await app.request('/v1/comma/gemini-progress/unknown')).status).toBe(404);
  });
  it('takes both partial shapes from the extension and tells listeners which one came', () => {
    const bridge = new Bridge();
    const seen: unknown[] = [];
    bridge.progress.subscribe('ast-2', event => seen.push(event));
    bridge.handleMessage(JSON.stringify({ kind: 'partial', request_id: 'ast-2', seq: 1, text: 'Hello' }));
    bridge.handleMessage(JSON.stringify({ kind: 'partial', request_id: 'ast-2', seq: 2, at: 5, add: ' there.' }));
    bridge.handleMessage(JSON.stringify({ kind: 'partial', request_id: 'ast-2', seq: 3, at: 0, add: 'Hullo there.', reset: true }));
    expect(seen).toEqual([
      { type: 'partial', seq: 1, text: 'Hello' },
      { type: 'partial', seq: 2, at: 5, add: ' there.' },
      { type: 'partial', seq: 3, at: 0, add: 'Hullo there.', reset: true },
    ]);
  });
  it('routes gemini_health and gemini_forget for Asterick and Relay only, uncounted, and shows drift in the status', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-gemini-'));
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const status = { paused: false, selector_drift: [{ note: 'stream-indicator:absent', count: 3 }], health: { missing: ['send'] } };
    const bridge = { connected: true, call: async (_run: string, tool: string, args: Record<string, unknown>) => { calls.push({ tool, args }); return { text: JSON.stringify(tool === 'gemini_status' ? status : { ok: true }) }; } } as unknown as ExtensionBridge;
    const services = new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined);
    const app = createApp(services);
    const call = (tool: string, client: string, args: Record<string, unknown> = {}) => app.request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool, client, args }) });
    expect((await call('gemini_health', 'someone')).status).toBe(403);
    expect(((await (await call('gemini_health', 'asterick', { refresh: true })).json()) as { ok: boolean }).ok).toBe(true);
    expect(((await (await call('gemini_forget', 'relay', { chat_id: 'abc', extra: 1 })).json()) as { ok: boolean }).ok).toBe(true);
    expect(calls.map(item => item.tool)).toEqual(['gemini_health', 'gemini_forget']);
    expect(calls[0]!.args).toMatchObject({ refresh: true, user: 1 });
    expect(calls[1]!.args).toEqual({ chat_id: 'abc' });
    const shown = await (await app.request('/v1/comma/gemini-status')).json() as { selector_drift: unknown; health: unknown };
    expect(shown).toMatchObject({ selector_drift: status.selector_drift, health: status.health });
  });
});
