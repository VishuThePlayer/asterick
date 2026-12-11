import { mkdtemp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { Run, RunManager } from '../src/runs.js';
import { JsonStore } from '../src/store.js';
import { CredentialVault } from '../src/vault.js';

describe('Run', () => {
  it('stays waiting until every overlapping interaction is answered', async () => {
    const run = new Run('browser_agent', 't');
    const first = run.interact('question', 'a');
    const second = run.interact('question', 'b');
    const [a, b] = run.pendingInteractions();
    run.resolve(b!.id, true, 'x');
    await second;
    expect(run.status).toBe('waiting');
    run.resolve(a!.id, true, 'y');
    await first;
    expect(run.status).toBe('running');
  });

  it('keeps seq monotonic after the event buffer is trimmed', () => {
    const run = new Run('chat', 't');
    for (let i = 0; i < 2100; i++) run.emit({ type: 'log', message: String(i) });
    const seqs = run.events.map(event => event.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs.at(-1)).toBe(2099);
  });

  it('a late done/failed does not overwrite stopped, and stop does not flicker to running', async () => {
    const run = new Run('chat', 't');
    const pending = run.interact('approval', 'ok?');
    const statuses: string[] = [];
    run.subscribe(event => { if (event.type === 'status') statuses.push(event.status); });
    run.stop();
    expect((await pending).ok).toBe(false);
    run.setStatus('done');
    run.setStatus('failed');
    expect(run.status).toBe('stopped');
    expect(statuses).toEqual(['stopped']);
  });

  it('never evicts a live run', () => {
    const manager = new RunManager();
    const live = manager.create('browser_agent', 'live');
    for (let i = 0; i < 205; i++) manager.create('chat', String(i)).setStatus('done');
    expect(manager.get(live.id)).toBe(live);
  });
});

describe('JsonStore', () => {
  it('concurrent first loads share one object (no lost update)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-store-'));
    const store = new JsonStore(join(dir, 'store.json'));
    const [a, b] = await Promise.all([store.load(), store.load()]);
    expect(a).toBe(b);
  });

  it('a failed write does not poison later writes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-store-'));
    const file = join(dir, 'store.json');
    await mkdir(`${file}.tmp`); // writeFile(tmp) fails with EISDIR
    const store = new JsonStore(file);
    await expect(store.update(data => { data.profile.fullName = 'A'; })).rejects.toThrow();
    await (await import('node:fs/promises')).rm(`${file}.tmp`, { recursive: true });
    await store.update(data => { data.profile.fullName = 'B'; });
    expect(JSON.parse(await readFile(file, 'utf8')).profile.fullName).toBe('B');
  });

  it('backs up an unreadable store instead of silently overwriting it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-store-'));
    const file = join(dir, 'store.json');
    await writeFile(file, '{ not json');
    const store = new JsonStore(file);
    await store.update(() => undefined);
    const backups = (await readdir(dir)).filter(name => name.includes('.corrupt-'));
    expect(backups).toHaveLength(1);
    expect(await readFile(join(dir, backups[0]!), 'utf8')).toBe('{ not json');
  });
});

describe('CredentialVault', () => {
  it('does not hand a subdomain login to a parent-domain request', async () => {
    const vault = new CredentialVault(await mkdtemp(join(tmpdir(), 'asterick-vault-')));
    await vault.save('acme.wd5.myworkdayjobs.com', 'u', 'p');
    expect(await vault.get('myworkdayjobs.com')).toBeNull();
    expect(await vault.get('evil.wd5.myworkdayjobs.com')).toBeNull();
    expect(await vault.get('ACME.wd5.myworkdayjobs.com')).toEqual({ username: 'u', password: 'p' });
  });

  it('concurrent first use generates a single key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-vault-'));
    const vault = new CredentialVault(dir);
    await Promise.all([vault.save('a.com', 'u1', 'p1'), vault.save('a.com', 'u1', 'p1')]);
    const fresh = new CredentialVault(dir);
    expect(await fresh.get('a.com')).toEqual({ username: 'u1', password: 'p1' });
  });
});

describe('chat id guard', () => {
  it('rejects path-traversal chat ids', async () => {
    const response = await app.request('/v1/chats/..%2F..%2Fsecret');
    expect(response.status).toBe(400);
    const post = await app.request('/v1/chats/..%5Cx/messages', { method: 'POST', headers: { 'x-asterick': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }) });
    expect(post.status).toBe(400);
  });
});
