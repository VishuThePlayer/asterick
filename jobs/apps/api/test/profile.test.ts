import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('PUT /v1/profile', () => {
  it('merges only the fields sent and never wipes the rest', async () => {
    process.env.ASTERICK_DATA_DIR = await mkdtemp(join(tmpdir(), 'asterick-'));
    const { createApp, createServices } = await import('../src/app.js');
    const app = createApp(createServices({}));
    const put = (body: unknown) => app.request('/v1/profile', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(body) });
    await put({ fullName: 'Ada', skills: ['TypeScript'], answers: { 'Notice period': '30 days' } });
    await put({});
    await put({ headline: 'Engineer' });
    const profile = (await (await app.request('/v1/profile')).json() as { profile: { fullName: string; skills: string[]; answers: Record<string, string>; headline: string } }).profile;
    expect(profile).toMatchObject({ fullName: 'Ada', skills: ['TypeScript'], answers: { 'Notice period': '30 days' }, headline: 'Engineer' });
  });
});
