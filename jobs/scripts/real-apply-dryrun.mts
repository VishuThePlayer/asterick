/** Real ATS dry run: agent fills the form, every Submit approval is denied. Memory-guarded. */
const API = 'http://127.0.0.1:8787';
const headers = { 'content-type': 'application/json', 'x-applyer': '1' };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const call = async <T,>(path: string, init: RequestInit = {}) => (await fetch(`${API}${path}`, { ...init, headers })).json() as Promise<T>;
const url = process.argv[2]!;
const goal = `Apply to ${url} using my profile and resume. Use greenhouse_autofill if it is a Greenhouse form, then read_page to verify every required field and fix gaps. When everything is filled, click Submit with intent "submit" (it asks for approval).`;
const started = Date.now();
const { run } = await call<{ run: { id: string } }>('/v1/agent/runs', { method: 'POST', body: JSON.stringify({ goal, mode: 'SUPERVISED', maxSteps: 30 }) });
let outcome = 'timeout';
for (let i = 0; i < 160; i++) {
  await sleep(3000);
  const mem = (await call<{ now: { pressure: string } }>('/v1/system/resources')).now;
  if (mem.pressure === 'danger') { outcome = 'aborted: memory'; await call(`/v1/runs/${run.id}/stop`, { method: 'POST', body: '{}' }); break; }
  const pending = (await call<{ pending: Array<{ runId: string; id: string; prompt: string }> }>('/v1/interactions')).pending.filter(p => p.runId === run.id);
  if (pending[0]) {
    console.log('INTERACTION:', pending[0].prompt.slice(0, 200));
    const isSubmit = /submit/i.test(pending[0].prompt) && !/asks:/.test(pending[0].prompt);
    // Questions: pick the honest draft ("1") so the test fills real answers. Submit: always deny.
    await call(`/v1/runs/${run.id}/interactions/${pending[0].id}`, { method: 'POST', body: JSON.stringify(isSubmit ? { ok: false, value: '' } : { ok: true, value: /1\) Honest/.test(pending[0].prompt) ? '1' : '' }) });
    if (isSubmit) { outcome = 'reached submit approval (denied)'; await call(`/v1/runs/${run.id}/stop`, { method: 'POST', body: '{}' }); break; }
    continue;
  }
  const state = (await call<{ run: { status: string } }>(`/v1/runs/${run.id}`)).run.status;
  if (['done', 'failed', 'stopped'].includes(state)) { outcome = state; break; }
}
const events = (await call<{ events: Array<any> }>(`/v1/runs/${run.id}`)).events;
for (const e of events) {
  if (e.type === 'tool_call') console.log('→', e.name, JSON.stringify(e.args).slice(0, 140));
  if (e.type === 'tool_result') console.log('  ', e.ok ? 'ok' : 'ERR', String(e.text).replace(/\s+/g, ' ').slice(0, 220));
  if (e.type === 'text') console.log('💬', String(e.text).slice(0, 300));
}
const tokens = events.filter(e => e.type === 'usage').reduce((s, e) => s + (e.promptTokens ?? 0) + (e.completionTokens ?? 0), 0);
console.log(JSON.stringify({ runId: run.id, outcome, seconds: Math.round((Date.now() - started) / 1000), steps: events.filter(e => e.type === 'tool_call').length, failed: events.filter(e => e.type === 'tool_result' && !e.ok).length, tokens }));
