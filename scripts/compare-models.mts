/**
 * Side-by-side benchmark: same browser-agent task on each AI engine, scored on accuracy,
 * time, steps and tokens. Uses the local test form (/test/form) — never submits anywhere.
 * Safety: checks the API's memory watchdog before and during every run; aborts on pressure.
 *
 * Usage: tsx scripts/compare-models.mts [groq] [local]      (default: both)
 * Needs: API on :8787, extension connected; for "local" a model running on :8080.
 */
const API = 'http://127.0.0.1:8787';
const headers = { 'content-type': 'application/json', 'x-applyer': '1' };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const call = async <T>(path: string, init: RequestInit = {}) => (await fetch(`${API}${path}`, { ...init, headers })).json() as Promise<T>;

type Profile = { fullName: string; email: string; phone: string; links: string[]; yearsExperience: number; answers: Record<string, string> };
const profile = (await call<{ profile: Profile }>('/v1/profile')).profile;
const [first = '', ...rest] = profile.fullName.split(' ');
const digits = (value: string) => value.replace(/\D/g, '');
const expected: Record<string, (value: string) => boolean> = {
  first_name: value => value.trim() === first,
  last_name: value => value.trim() === rest.join(' '),
  email: value => value.trim().toLowerCase() === profile.email.toLowerCase(),
  phone: value => digits(value).endsWith(digits(profile.phone).slice(-10)),
  linkedin: value => /linkedin\.com\/in\//i.test(value),
  country: value => value === 'India',
  authorized: value => value === 'Yes',
  sponsorship: value => value === 'No',
  employed_before: value => value === 'No',
  notice: value => /\d/.test(value),
  expected_ctc: value => /\d/.test(value),
  years: value => /^\s*1(\.0)?\s*(years?)?\s*$/i.test(value) || value.trim() === String(profile.yearsExperience),
  why: value => value.trim().length >= 40,
  resume: value => /\.pdf$/i.test(value),
  consent: value => value === 'true',
};

async function pressure() { return (await call<{ now: { pressure: string; ramFreeGb: number; reason: string } }>('/v1/system/resources')).now; }

async function runOnce(engine: 'groq' | 'local') {
  const mem = await pressure();
  if (mem.pressure !== 'ok') return { engine, error: `skipped: memory pressure (${mem.reason})` };
  await call('/v1/settings', { method: 'PUT', body: JSON.stringify({ llm: { mode: engine } }) });
  const status = await call<{ groq: string; local: string }>('/v1/llm/status?refresh=1');
  if (engine === 'local' && !status.local.startsWith('running')) return { engine, error: `skipped: local model not running (${status.local})` };
  await fetch(`${API}/test/form-state`, { method: 'DELETE', headers });

  const goal = `Fill the job application form at ${API}/test/form using my profile. Navigate there first. Use fill_form to fill many fields at once, upload my resume to the Resume field, tick the consent checkbox, then read_page to verify every value. When everything is filled, click "Submit application" with intent "submit" (it will ask for approval).`;
  const started = Date.now();
  const { run } = await call<{ run: { id: string } }>('/v1/agent/runs', { method: 'POST', body: JSON.stringify({ goal, mode: 'SUPERVISED', maxSteps: 30 }) });
  let outcome = 'timeout';
  for (let i = 0; i < 160; i++) {  // up to ~8 min
    await sleep(3000);
    if ((await pressure()).pressure === 'danger') { outcome = 'aborted: memory'; await call(`/v1/runs/${run.id}/stop`, { method: 'POST', body: '{}' }); break; }
    const pending = (await call<{ pending: Array<{ runId: string; id: string; kind: string; prompt: string }> }>('/v1/interactions')).pending.filter(item => item.runId === run.id);
    if (pending[0]) {
      // Deny everything: submit approvals end the test; questions get "skip".
      await call(`/v1/runs/${run.id}/interactions/${pending[0].id}`, { method: 'POST', body: JSON.stringify({ ok: false, value: '' }) });
      if (/submit/i.test(pending[0].prompt)) { outcome = 'reached submit approval'; await call(`/v1/runs/${run.id}/stop`, { method: 'POST', body: '{}' }); break; }
      continue;
    }
    const state = (await call<{ run: { status: string } }>(`/v1/runs/${run.id}`)).run.status;
    if (['done', 'failed', 'stopped'].includes(state)) { outcome = state; break; }
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const events = (await call<{ events: Array<{ type: string; name?: string; ok?: boolean; promptTokens?: number; completionTokens?: number }> }>(`/v1/runs/${run.id}`)).events;
  const steps = events.filter(event => event.type === 'tool_call').length;
  const failedTools = events.filter(event => event.type === 'tool_result' && event.ok === false).length;
  const tokens = events.filter(event => event.type === 'usage').reduce((sum, event) => sum + (event.promptTokens ?? 0) + (event.completionTokens ?? 0), 0);
  await sleep(2000);
  const filled = await call<Record<string, string>>('/test/form-state');
  const results = Object.entries(expected).map(([field, check]) => ({ field, ok: check(filled[field] ?? ''), value: (filled[field] ?? '').slice(0, 40) }));
  const correct = results.filter(item => item.ok).length;
  return { engine, outcome, seconds, steps, failedTools, tokens, accuracy: `${correct}/${results.length}`, wrong: results.filter(item => !item.ok).map(item => `${item.field}="${item.value}"`) };
}

const engines = (process.argv.slice(2).filter(arg => arg === 'groq' || arg === 'local') as Array<'groq' | 'local'>);
const original = (await call<{ llm: { mode: string } }>('/v1/settings')).llm.mode;
const report = [];
for (const engine of engines.length ? engines : (['groq', 'local'] as const)) {
  console.log(`\n=== ${engine} ===`);
  const result = await runOnce(engine);
  console.log(JSON.stringify(result, null, 1));
  report.push(result);
}
await call('/v1/settings', { method: 'PUT', body: JSON.stringify({ llm: { mode: original } }) });
console.log('\nSUMMARY');
console.table(report.map(item => ({ engine: item.engine, outcome: 'outcome' in item ? item.outcome : item.error, seconds: 'seconds' in item ? item.seconds : '-', steps: 'steps' in item ? item.steps : '-', tokens: 'tokens' in item ? item.tokens : '-', accuracy: 'accuracy' in item ? item.accuracy : '-' })));
