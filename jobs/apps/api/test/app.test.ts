import { readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app, createApp } from '../src/app.js';
import type { ExtensionBridge } from '../src/bridge.js';
import { readOutput, saveOutputs } from '../src/gemini-web.js';
import { RunManager } from '../src/runs.js';
import { Services } from '../src/services.js';
import { SettingsStore } from '../src/settings.js';
import { JsonStore } from '../src/store.js';
import { CredentialVault } from '../src/vault.js';

describe('API surface', () => {
  it('includes a trace id on health responses without exposing credentials', async () => {
    const response = await app.request('/health');
    const body = await response.json() as { ok: boolean; traceId: string };
    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.traceId).toBeTypeOf('string');
    expect(response.headers.get('x-trace-id')).toBe(body.traceId);
  });

  it('turns resume text into review-required facts', async () => {
    const response = await app.request('/v1/profile/resume/text', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sourceName: 'resume.txt', text: 'ada@example.com\nBuilt a TypeScript platform serving twenty teams with a reliable event-driven architecture.' }),
    });
    const body = await response.json() as { knowledge: { facts: Array<{ verified: boolean }> } };
    expect(response.status).toBe(200);
    expect(body.knowledge.facts[0]?.verified).toBe(false);
  });

  it('forwards runId on GET /v1/agent/view and caches screenshots per run', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-view-'));
    const calls: Array<{ runId: string; tool: string; args: Record<string, unknown> }> = [];
    const bridge = {
      connected: true,
      call: async (runId: string, tool: string, args: Record<string, unknown>) => {
        calls.push({ runId, tool, args });
        const target = String(args.runId ?? 'default');
        return { ok: true, isError: false, text: 'ok', image: `data:image/jpeg;base64,${target}` };
      },
    } as unknown as ExtensionBridge;
    const services = new Services(
      new JsonStore(join(dir, 'store.json')),
      new SettingsStore(dir, {}),
      new CredentialVault(dir),
      bridge,
      new RunManager(),
      () => undefined,
    );
    const customApp = createApp(services);

    const resA = await customApp.request('/v1/agent/view?runId=run-a');
    expect(resA.status).toBe(200);
    expect(await resA.json()).toMatchObject({ image: 'data:image/jpeg;base64,run-a' });

    const resB = await customApp.request('/v1/agent/view?runId=run-b');
    expect(resB.status).toBe(200);
    expect(await resB.json()).toMatchObject({ image: 'data:image/jpeg;base64,run-b' });
    expect(calls.map(c => c.args)).toEqual([{ passive: true, runId: 'run-a' }, { passive: true, runId: 'run-b' }]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects queueing jobs that do not exist without starting a run', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-queue-'));
    const services = new Services(
      new JsonStore(join(dir, 'store.json')),
      new SettingsStore(dir, {}),
      new CredentialVault(dir),
      { connected: true, call: async () => ({ ok: true, isError: false, text: 'ok' }) } as unknown as ExtensionBridge,
      new RunManager(),
      () => undefined,
    );
    const start = vi.spyOn(services, 'startBrowserAgent');
    const customApp = createApp(services);
    const post = (body: unknown) => customApp.request('/v1/queue', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-asterick': '1' },
      body: JSON.stringify(body),
    });

    const unknown = await post({ jobIds: ['nope', 'also-nope'] });
    expect(unknown.status).toBe(400);
    expect(JSON.stringify(await unknown.json())).toContain('unknown job id: nope, also-nope');
    expect((await post({ jobIds: [] })).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });

  it('supports selective provider discovery (LinkedIn / Web Search) across 15m, 1h, and 10h windows + job enrich', async () => {
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const href = String(url);
      if (href.includes('duckduckgo.com')) return new Response('<div class="anomaly-modal"></div>', { status: 202 });
      return new Response(
        '<html><body><h1>Backend Engineer</h1><p>Posted 10 minutes ago</p><p>Req ID: WEB-15</p><p>Full Node.js and PostgreSQL backend role building payment workflows across India.</p></body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    });
    const dir = await mkdtemp(join(tmpdir(), 'asterick-prov-'));
    const store = new JsonStore(join(dir, 'store.json'));
    const bridgeCalls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const now = Date.now();
    const tenMinAgo = new Date(now - 10 * 60_000).toISOString();
    const fortyMinAgo = new Date(now - 40 * 60_000).toISOString();
    const eightHrsAgo = new Date(now - 8 * 3_600_000).toISOString();
    const twoDaysAgo = new Date(now - 2 * 86_400_000).toISOString();

    const bridge = {
      connected: true,
      call: async (_runId: string, tool: string, args: Record<string, unknown>) => {
        bridgeCalls.push({ tool, args });
        if (tool === 'linkedin_search') {
          return {
            ok: true, isError: false,
            text: JSON.stringify([
              { id: '4011111111', title: 'Backend Engineer', company: 'Acme', location: 'Bengaluru', postedAt: tenMinAgo, url: '', description: 'Full LinkedIn JD for Acme.', applicantCount: '8 applicants', workMode: 'Hybrid', easyApply: true },
              { id: '4022222222', title: 'Platform Engineer', company: 'Beta', location: 'Bengaluru', postedAt: fortyMinAgo, url: '', description: '40m old JD', applicantCount: '19 applicants' },
              { id: '4033333333', title: 'API Engineer', company: 'Gamma', location: 'Bengaluru', postedAt: eightHrsAgo, url: '', description: '8h old JD', applicantCount: '42 applicants' },
              { id: '4044444444', title: 'Stale Engineer', company: 'Delta', location: 'Bengaluru', postedAt: twoDaysAgo, url: '', description: '2d old JD' },
            ]),
          };
        }
        return {
          ok: true, isError: false,
          text: JSON.stringify([
            { title: 'Backend Engineer - WebCo - Bengaluru', url: 'https://www.naukri.com/job-listings-backend-engineer-webco-bengaluru-011226', snippet: 'Posted 10 minutes ago. Req ID: WEB-15. Node.js backend.' },
            { title: 'Old Role - OldCo - Bengaluru', url: 'https://www.naukri.com/job-listings-old-role-oldco-bengaluru-011225', snippet: 'Posted 3 days ago. Old role.' },
          ]),
        };
      },
    } as unknown as ExtensionBridge;

    const services = new Services(
      store,
      new SettingsStore(dir, {}),
      new CredentialVault(dir),
      bridge,
      new RunManager(),
      () => undefined,
    );
    const customApp = createApp(services);

    // 1. LinkedIn-only search for 15 minutes (hours = 0.25): skips all boards and web search, keeps only 10m posting.
    const li15 = await customApp.request('/v1/discover', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-asterick': '1' },
      body: JSON.stringify({ query: 'engineer', location: 'Bengaluru', since: new Date(now - 15 * 60_000).toISOString(), sources: ['linkedin'] }),
    });
    expect(li15.status).toBe(200);
    const body15 = await li15.json() as { stats: { boardsScanned: number }; jobs: Array<{ source: string; applicationNumber?: string; applicantCount?: string; description: string }> };
    expect(body15.stats.boardsScanned).toBe(0);
    expect(body15.jobs).toHaveLength(1);
    expect(body15.jobs[0]).toMatchObject({ source: 'linkedin', applicationNumber: '4011111111', applicantCount: '8 applicants', description: 'Full LinkedIn JD for Acme.' });
    expect(bridgeCalls[0]?.args.hours).toBeLessThan(0.3);

    // 2. LinkedIn-only search for 1 hour vs 10 hours windows.
    const li1h = await customApp.request('/v1/discover', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-asterick': '1' },
      body: JSON.stringify({ query: 'engineer', location: 'Bengaluru', since: new Date(now - 60 * 60_000).toISOString(), sources: ['linkedin'] }),
    });
    expect(((await li1h.json()) as { jobs: unknown[] }).jobs).toHaveLength(2);

    const li10h = await customApp.request('/v1/discover', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-asterick': '1' },
      body: JSON.stringify({ query: 'engineer', location: 'Bengaluru', since: new Date(now - 10 * 3_600_000).toISOString(), sources: ['linkedin'] }),
    });
    expect(((await li10h.json()) as { jobs: unknown[] }).jobs).toHaveLength(3);

    // 3. Web-search only (15 min) prunes the 3-day-old hit and keeps the 10-minute-old hit + req ID.
    const ws15 = await services.webJobSearch('backend engineer', 'Bengaluru', { freshness: 'day', since: new Date(now - 15 * 60_000).toISOString() });
    expect(ws15).toHaveLength(1);
    expect(ws15[0]).toMatchObject({ source: 'web_search', applicationNumber: 'WEB-15' });

    // 4. POST /v1/jobs/:id/enrich populates full description on stored jobs.
    const enrichRes = await customApp.request(`/v1/jobs/${ws15[0]!.id}/enrich`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-asterick': '1' },
      body: '{}',
    });
    expect(enrichRes.status).toBe(200);
  });
});

describe('Comma route', () => {
  const makeApp = (reply: Record<string, unknown>) => {
    const calls: Array<{ runId: string; tool: string; args: Record<string, unknown>; timeout: number | undefined }> = [];
    const bridge = { connected: true, call: async (runId: string, tool: string, args: Record<string, unknown>, timeout?: number) => { calls.push({ runId, tool, args, timeout }); return reply; } } as unknown as ExtensionBridge;
    return { calls, bridge };
  };
  const post = async (reply: Record<string, unknown>, body: unknown) => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-comma-'));
    const { calls, bridge } = makeApp(reply);
    const services = new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined);
    const response = await createApp(services).request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : JSON.stringify(body) });
    return { response, calls };
  };

  it('refuses a call without a valid client name', async () => {
    expect((await post({ text: 'ok' }, { tool: 'read_page' })).response.status).toBe(400);
    expect((await post({ text: 'ok' }, { tool: 'read_page', client: 'Bad Name!' })).response.status).toBe(400);
  });

  it('passes non-ASCII text through to the extension intact', async () => {
    const text = '\u00b7 \u00e9 \u2014 \u{1F642} \u0928\u092e\u0938\u094d\u0924\u0947';
    const bytes = new TextEncoder().encode(JSON.stringify({ tool: 'type', client: 'tester-utf8', args: { ref: 'e1', text } }));
    const { response, calls } = await post({ text: 'ok' }, bytes);
    expect(response.status).toBe(200);
    expect(calls[0]?.args.text).toBe(text);
  });

  it('rejects a body that is not UTF-8 instead of typing U+FFFD', async () => {
    // What Windows curl sends for a "\u00b7" on the command line: one Latin-1 byte, 0xB7.
    const bytes = Uint8Array.from(Buffer.concat([Buffer.from('{"tool":"type","client":"tester-utf8","args":{"text":"a '), Buffer.from([0xb7]), Buffer.from(' b"}}')]));
    const { response, calls } = await post({ text: 'ok' }, bytes);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/not valid UTF-8/);
    expect(calls).toHaveLength(0);
  });

  it('serves switch_tab and close_tab, and runs them as the named caller', async () => {
    const { response, calls } = await post({ text: 'ok' }, { tool: 'switch_tab', client: 'tester-tabs', args: { tab: 't1' } });
    expect(response.status).toBe(200);
    expect(calls[0]).toMatchObject({ runId: 'caller:tester-tabs', tool: 'switch_tab' });
    expect((await post({ text: 'ok' }, { tool: 'close_tab', client: 'tester-tabs' })).response.status).toBe(200);
  });

  it('saves a screenshot to a file and keeps the base64 out unless inline is asked for', async () => {
    const image = `data:image/jpeg;base64,${Buffer.from('jpeg-bytes').toString('base64')}`;
    const { response } = await post({ text: 'Screenshot', image }, { tool: 'screenshot', client: 'tester-shots' });
    const body = await response.json() as { image_path: string; image?: string };
    expect(body.image).toBeUndefined();
    expect((await readFile(body.image_path)).toString()).toBe('jpeg-bytes');
    const inline = await (await post({ text: 'Screenshot', image }, { tool: 'screenshot', client: 'tester-shots', args: { inline: true } })).response.json() as { image?: string };
    expect(inline.image).toBe(image);
    await rm(dirname(body.image_path), { recursive: true, force: true });
  });

  it('saves video frames as files with their times', async () => {
    const frame = (text: string) => `data:image/jpeg;base64,${Buffer.from(text).toString('base64')}`;
    const { response, calls } = await post({ text: JSON.stringify({ duration: 4, times: [0, 2] }), images: [frame('a'), frame('b')] }, { tool: 'video_frames', client: 'tester-video' });
    const body = await response.json() as { image_paths: Array<{ path: string; at: number }> };
    expect(body.image_paths.map(item => item.at)).toEqual([0, 2]);
    expect((await readFile(body.image_paths[1]!.path)).toString()).toBe('b');
    expect(calls[0]!.timeout).toBe(90_000);
    await rm(dirname(body.image_paths[0]!.path), { recursive: true, force: true });
  });
});

describe('Gemini web through the Comma route', () => {
  const run = async (reply: Record<string, unknown>, body: unknown) => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-gemini-'));
    const seen: Array<{ runId: string; tool: string; args: Record<string, unknown>; timeout: number | undefined }> = [];
    const bridge = { connected: true, call: async (runId: string, tool: string, args: Record<string, unknown>, timeout?: number) => { seen.push({ runId, tool, args, timeout }); return reply; } } as unknown as ExtensionBridge;
    const services = new Services(new JsonStore(join(dir, 'store.json')), new SettingsStore(dir, {}), new CredentialVault(dir), bridge, new RunManager(), () => undefined);
    const response = await createApp(services).request('/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(body) });
    return { response, seen };
  };

  it('is only for Asterick and Relay', async () => {
    expect((await run({ text: '{}' }, { tool: 'gemini_web', client: 'someone-else', args: { prompt: 'hi' } })).response.status).toBe(403);
  });

  it('calls with a long timeout, saves the pictures and returns their paths', async () => {
    const png = `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`;
    const { response, seen } = await run({ text: JSON.stringify({ text: 'done', model: 'Neon', chat_deleted: true }), images: [png] }, { tool: 'gemini_web', client: 'relay', args: { prompt: 'a fox', mode: 'image' } });
    const body = await response.json() as { ok: boolean; result: { text: string; images: string[]; chat_deleted: boolean } };
    expect(seen[0]).toMatchObject({ runId: 'caller:relay', tool: 'gemini_web', timeout: 240_000 });
    expect(seen[0]!.args).toMatchObject({ prompt: 'a fox', user: 1, pool: 2, images: [] });
    expect(body.ok).toBe(true);
    expect(body.result.images[0]).toMatch(/gemini-web[\\/]relay[\\/].*\.png$/);
    expect((await readFile(body.result.images[0]!)).toString()).toBe('png-bytes');
    await rm(body.result.images[0]!, { force: true });
  });

  it('saves data-URL input images as files for the browser and passes the error code on', async () => {
    const data = `data:image/png;base64,${Buffer.from('in').toString('base64')}`;
    const { response, seen } = await run({ text: JSON.stringify({ error: 'quota', message: 'Try again later' }), isError: true }, { tool: 'gemini_web', client: 'relay', args: { prompt: 'x', images: [data] } });
    const body = await response.json() as { ok: boolean; error: { code: string; message: string } };
    expect(body).toMatchObject({ ok: false, error: { code: 'quota', message: 'Try again later' } });
    const paths = seen[0]!.args.images as string[];
    expect(paths).toHaveLength(1);
    expect((await readFile(paths[0]!)).toString()).toBe('in');
    await rm(paths[0]!, { force: true });
  });

  it('refuses an image path that is not an image file', async () => {
    const { response } = await run({ text: '{}' }, { tool: 'gemini_web', client: 'relay', args: { prompt: 'x', images: ['C:\\Windows\\win.ini'] } });
    expect(response.status).toBe(400);
  });
});

describe('Gemini picture files', () => {
  it('serves only plain image names inside the client folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-gemini-files-'));
    const [path] = await saveOutputs('relay', [`data:image/webp;base64,${Buffer.from('w').toString('base64')}`], dir);
    const name = path!.split(/[\\/]/).pop()!;
    expect((await readOutput('relay', name, dir))?.type).toBe('image/webp');
    expect(await readOutput('relay', '..\\..\\store.json', dir)).toBeNull();
    expect(await readOutput('relay', 'x.txt', dir)).toBeNull();
    expect(await readOutput('../relay', name, dir)).toBeNull();
    await rm(dir, { recursive: true, force: true });
  });
});
