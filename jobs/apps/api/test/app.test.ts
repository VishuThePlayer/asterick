import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app, createApp } from '../src/app.js';
import type { ExtensionBridge } from '../src/bridge.js';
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

  it('exposes registered model roles from the single registry', async () => {
    const response = await app.request('/v1/ai/registry');
    const body = await response.json() as { roles: unknown[] };
    expect(response.status).toBe(200);
    expect(body.roles).toHaveLength(10);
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

  it('tracks queued chat turns with unique runIds in chatView and clears waiting messages on deleteChat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-chat-q-'));
    const services = new Services(
      new JsonStore(join(dir, 'store.json')),
      new SettingsStore(dir, {}),
      new CredentialVault(dir),
      { connected: false } as unknown as ExtensionBridge,
      new RunManager(),
      () => undefined,
    );
    const meta = await services.createChat('Queue Test');
    // Seed an active waiting item for this chat and confirm chatView preserves exact runId metadata.
    (services as unknown as { waitingMessages: Map<string, Array<{ runId: string; text: string }>> }).waitingMessages.set(meta.id, [
      { runId: 'run-1', text: 'same text' },
      { runId: 'run-2', text: 'same text' },
    ]);
    const view = await services.chatView(meta.id);
    expect(view).toEqual([
      { role: 'user', content: 'same text', queued: true, runId: 'run-1' },
      { role: 'user', content: 'same text', queued: true, runId: 'run-2' },
    ]);
    await services.deleteChat(meta.id);
    expect((services as unknown as { waitingMessages: Map<string, unknown> }).waitingMessages.has(meta.id)).toBe(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
