/**
 * Checks that a phone, which reaches the app through the Cloudflare link, sees a chat turn
 * progress live by asking once a second for new events (the tunnel holds back a real stream).
 *
 * Usage: tsx scripts/test-phone-polling.mts      (API on :8787 and web on :3100 must be running)
 * It turns phone access on if needed, pairs a throwaway session, runs one turn, then signs that
 * session out and deletes the test chat.
 */
import { request } from 'node:https';
import { Resolver } from 'node:dns/promises';

const LOCAL = 'http://127.0.0.1:8787';
const headers = { 'content-type': 'application/json', 'x-applyer': '1' };
const local = async <T,>(path: string, init: RequestInit = {}) => (await fetch(`${LOCAL}${path}`, { ...init, headers })).json() as Promise<T>;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// A brand-new tunnel name can take a while to reach the laptop's own DNS, so the tunnel is
// called through Cloudflare's resolver. `fetch` cannot be given a resolver, hence this small helper.
const resolver = new Resolver(); resolver.setServers(['1.1.1.1', '1.0.0.1']);
type Reply = { ok: boolean; status: number; headers: Record<string, string | string[] | undefined>; json: <T>() => T };
function tunnelFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const call = request(url, {
      method: init.method ?? 'GET', headers: init.headers, timeout: 20_000,
      // Node asks for either one address or a list, depending on its version.
      lookup: (host, options, callback) => {
        const done = callback as (error: Error | null, address?: unknown, family?: number) => void;
        resolver.resolve4(host).then(
          list => (options as { all?: boolean }).all ? done(null, list.map(address => ({ address, family: 4 }))) : done(null, list[0], 4),
          error => done(error as Error));
      },
    }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ ok: (response.statusCode ?? 0) < 400, status: response.statusCode ?? 0, headers: response.headers, json: <T,>() => JSON.parse(text) as T }));
    });
    call.on('timeout', () => call.destroy(new Error('timeout')));
    call.on('error', reject);
    if (init.body) call.write(init.body);
    call.end();
  });
}

type Status = { running: boolean; url: string | null; code: string };
let status = await local<Status>('/v1/remote/status');
if (!status.running) status = await local<Status>('/v1/remote/start', { method: 'POST', body: '{}' });
if (!status.url) throw new Error('Phone access did not start.');
const tunnel = status.url;
console.log(`phone link: ${tunnel}`);

let ready = false;
for (let attempt = 0; attempt < 20 && !ready; attempt++) {
  try { ready = (await tunnelFetch(`${tunnel}/v1/remote/session`)).ok; } catch (error) { if (attempt === 19) console.log(`  last error: ${error instanceof Error ? error.message : String(error)}`); }
  if (!ready) await sleep(3000);
}
if (!ready) throw new Error('The phone link did not become reachable.');

const login = await tunnelFetch(`${tunnel}/v1/remote/login`, { method: 'POST', headers, body: JSON.stringify({ code: status.code }) });
const cookie = String([login.headers['set-cookie']].flat()[0] ?? '').split(';')[0] ?? '';
if (!login.ok || !cookie) throw new Error(`Pairing failed (${login.status}).`);
const phone = async <T,>(path: string, init: { method?: string; body?: string } = {}) => (await tunnelFetch(`${tunnel}${path}`, { ...init, headers: { ...headers, cookie } })).json<T>();

const { chat } = await phone<{ chat: { id: string } }>('/v1/chats', { method: 'POST', body: '{}' });
const { run } = await phone<{ run: { id: string } }>(`/v1/chats/${chat.id}/messages`, { method: 'POST', body: JSON.stringify({ text: 'Use llm_status, then write three short sentences about it.' }) });

type Event = { seq: number; type: string; name?: string; delta?: string; full?: boolean };
let nextSeq = 0;
let finalStatus = '';
let updates = 0;
const started = Date.now();
for (let tick = 0; tick < 90 && !finalStatus; tick++) {
  const body = await phone<{ run: { status: string }; events: Event[] }>(`/v1/runs/${run.id}?from=${nextSeq}`);
  const fresh = body.events.filter(event => event.seq >= nextSeq);
  if (fresh.length) {
    updates++;
    nextSeq = fresh[fresh.length - 1]!.seq + 1;
    const summary = fresh.map(event => event.type === 'text_delta' ? `text so far: ${event.delta?.length} chars` : `${event.type}${event.name ? `:${event.name}` : ''}`).join(', ');
    console.log(`  +${((Date.now() - started) / 1000).toFixed(1)}s  ${summary.slice(0, 150)}`);
  }
  if (['done', 'failed', 'stopped'].includes(body.run.status)) finalStatus = body.run.status;
  else await sleep(1000);
}
console.log(`finished: ${finalStatus || 'timeout'} after ${updates} separate updates`);

const unauthenticated = await tunnelFetch(`${tunnel}/v1/runs/${run.id}`);
console.log(`without a session: HTTP ${unauthenticated.status}`);

await local(`/v1/chats/${chat.id}`, { method: 'DELETE' });
await local('/v1/remote/revoke', { method: 'POST', body: '{}' });
console.log('test chat deleted, test session signed out (phone access left on, new code in Settings)');
process.exit(updates >= 3 && finalStatus === 'done' && unauthenticated.status === 401 ? 0 : 1);
