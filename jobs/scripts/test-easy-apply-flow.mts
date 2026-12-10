/**
 * Runs the browser agent on the local Easy Apply practice page and prints what it did.
 * Safe: the page is local and sends nothing. The Submit approval is always denied.
 * Usage: tsx scripts/test-easy-apply-flow.mts      (API on :8787 and the extension must be running)
 */
const API = 'http://127.0.0.1:8787';
const headers = { 'content-type': 'application/json', 'x-applyer': '1' };
const call = async <T,>(path: string, init: RequestInit = {}) => (await fetch(`${API}${path}`, { ...init, headers })).json() as Promise<T>;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

await fetch(`${API}/test/easy-apply-state`, { method: 'DELETE', headers });
const goal = `Apply to the job at ${API}/test/easy-apply using my profile. Navigate there first. This practice page works like LinkedIn Easy Apply: call load_skill linkedin-easy-apply before you start.`;
const started = Date.now();
const { run } = await call<{ run: { id: string } }>('/v1/agent/runs', { method: 'POST', body: JSON.stringify({ goal, mode: 'SUPERVISED', maxSteps: 30 }) });

let outcome = 'timeout';
for (let tick = 0; tick < 200; tick++) {
  await sleep(3000);
  const pending = (await call<{ pending: Array<{ runId: string; id: string; kind: string; prompt: string }> }>('/v1/interactions')).pending.filter(item => item.runId === run.id);
  const first = pending[0];
  if (first) {
    const isSubmit = first.kind === 'approval' && /submit/i.test(first.prompt);
    console.log(`  [asked] ${first.kind}: ${first.prompt.replace(/\s+/g, ' ').slice(0, 160)}`);
    // Submit is always denied. Questions get the first offered option (or "8" for a number such as expected pay).
    const value = isSubmit ? '' : /\b1[).]/.test(first.prompt) ? '1' : '8';
    await call(`/v1/runs/${run.id}/interactions/${first.id}`, { method: 'POST', body: JSON.stringify({ ok: !isSubmit, value }) });
    if (isSubmit) { outcome = 'reached the Submit approval (denied)'; await call(`/v1/runs/${run.id}/stop`, { method: 'POST', body: '{}' }); break; }
    continue;
  }
  const status = (await call<{ run: { status: string } }>(`/v1/runs/${run.id}`)).run.status;
  if (['done', 'failed', 'stopped'].includes(status)) { outcome = status; break; }
}

type Event = { type: string; name?: string; args?: unknown; ok?: boolean; text?: string; promptTokens?: number; completionTokens?: number; message?: string };
const { events } = await call<{ events: Event[] }>(`/v1/runs/${run.id}`);
for (const event of events) {
  if (event.type === 'tool_call') console.log(`→ ${event.name} ${JSON.stringify(event.args).slice(0, 110)}`);
  if (event.type === 'tool_result') console.log(`   ${event.ok ? 'ok ' : 'ERR'} ${String(event.text).replace(/\s+/g, ' ').slice(0, 210)}`);
  if (event.type === 'error') console.log(`   ERROR ${String(event.message).slice(0, 200)}`);
}
const calls = events.filter(event => event.type === 'tool_call');
const tokens = events.filter(event => event.type === 'usage').reduce((sum, event) => sum + (event.promptTokens ?? 0) + (event.completionTokens ?? 0), 0);
const state = await call<Record<string, string>>('/test/easy-apply-state');
console.log('\nRESULT', JSON.stringify({
  outcome, seconds: Math.round((Date.now() - started) / 1000), steps: calls.length, tokens,
  waits: calls.filter(event => event.name === 'wait').length, dismissed: calls.filter(event => /dismiss/i.test(JSON.stringify(event.args))).length,
  failed: events.filter(event => event.type === 'tool_result' && event.ok === false).length,
}));
console.log('FORM', JSON.stringify(state));
