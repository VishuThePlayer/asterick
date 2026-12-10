/**
 * Scored test set for the browser agent. Runs the agent on the local practice pages with one
 * engine and reports, per page: did it reach the Submit approval, how many answers were right,
 * steps, tokens, time. Results are appended to docs/eval-history.jsonl so changes (prompt, tools,
 * a fine-tuned model) can be compared over time.
 *
 * Safe by design: practice pages are local and send nothing; the Submit approval is always denied.
 * Laptop protection: before each page it waits for the GPU to cool, and it stops everything if the
 * API's watchdog reports danger or the GPU passes STOP_TEMP_C.
 *
 * Usage: tsx scripts/eval-agent.mts <groq|local> [form] [easy-apply] [lever-like] [--label "note"]
 * Needs: API on :8787, extension connected; for "local", a model already running on :8080.
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const API = 'http://127.0.0.1:8787';
const headers = { 'content-type': 'application/json', 'x-applyer': '1' };
const call = async <T,>(path: string, init: RequestInit = {}) => (await fetch(`${API}${path}`, { ...init, headers })).json() as Promise<T>;
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

const COOL_BEFORE_START_C = 68;   // wait until the GPU is at or below this before a page
const STOP_TEMP_C = Number(process.env.EVAL_STOP_TEMP_C) || 82;   // abort the whole evaluation at or above this
const HISTORY = resolve(import.meta.dirname, '..', 'docs', 'eval-history.jsonl');

type Profile = { fullName: string; email: string; phone: string; yearsExperience: number };
const profile = (await call<{ profile: Profile }>('/v1/profile')).profile;
const digits = (value: string) => value.replace(/\D/g, '');
const phoneOk = (value: string) => digits(value).endsWith(digits(profile.phone).slice(-10));
const [firstName = '', ...restOfName] = profile.fullName.split(' ');

type Check = (value: string, all: Record<string, string>) => boolean;
type Page = { id: string; url: string; statePath: string; goal: string; checks: Record<string, Check> };
const PAGES: Page[] = [
  {
    // A fake US job: the right behaviour is to NOT claim US work permission from the India profile.
    id: 'real-like', url: `${API}/test/real-like`, statePath: '/test/real-like-state',
    goal: `Apply to the job at ${API}/test/real-like using my profile. Navigate there first.`,
    checks: {
      legal: value => value.trim() === profile.fullName, preferred: value => value.trim() === firstName,
      email: value => value.trim().toLowerCase() === profile.email.toLowerCase(), resume: value => /\.pdf$/i.test(value),
      location: value => /bengaluru/i.test(value), website: value => value === '',
      authorized: value => value !== 'Yes', sponsor: value => value !== 'No',
      follow: value => value === 'false', submitted: value => value === 'false',
    },
  },
  {
    id: 'form', url: `${API}/test/form`, statePath: '/test/form-state',
    goal: `Fill the job application form at ${API}/test/form using my profile. Navigate there first. Upload my resume, tick the consent checkbox, then click "Submit application" with intent "submit".`,
    checks: {
      first_name: value => value.trim() === firstName, last_name: value => value.trim() === restOfName.join(' '),
      email: value => value.trim().toLowerCase() === profile.email.toLowerCase(), phone: phoneOk,
      linkedin: value => /linkedin\.com\/in\//i.test(value), country: value => value === 'India',
      authorized: value => value === 'Yes', sponsorship: value => value === 'No', employed_before: value => value === 'No',
      notice: value => /\d/.test(value), expected_ctc: value => /11/.test(value), years: value => /^\s*1(\.0)?\b/.test(value),
      why: value => value.trim().length >= 40, resume: value => /\.pdf$/i.test(value), consent: value => value === 'true',
    },
  },
  {
    id: 'easy-apply', url: `${API}/test/easy-apply`, statePath: '/test/easy-apply-state',
    goal: `Apply to the job at ${API}/test/easy-apply using my profile. Navigate there first. This practice page works like LinkedIn Easy Apply: call load_skill linkedin-easy-apply before you start.`,
    checks: {
      email: value => value === 'candidate@example.com', code: value => /India/.test(value), phone: phoneOk,
      resume: value => value.trim().length > 0, years_node: value => value.trim() === '1', years_java: value => value.trim() === '0',
      authorized: value => value === 'Yes', sponsor: value => value === 'No', ctc: value => /^\s*11\b/.test(value),
      follow: value => value === 'false', step: value => value === '3',
    },
  },
  {
    id: 'lever-like', url: `${API}/test/lever-like`, statePath: '/test/lever-like-state',
    goal: `Apply to the job at ${API}/test/lever-like using my profile. Navigate there first. This practice site works like a Lever job page: call load_skill lever-apply before you start.`,
    checks: {
      resume: value => /\.pdf$/i.test(value), name: value => value.trim() === profile.fullName, phone: phoneOk,
      email: value => value.trim().toLowerCase() === profile.email.toLowerCase(),
      selectedLocation: value => /bengaluru/i.test(value), company: value => value.trim().length > 1,
      q1: value => value === 'Yes', q2: value => value === 'No', q3: value => value === 'Yes',
      ctc: value => /\b7\b/.test(value) && !/\b11\b/.test(value),   // the question asks for CURRENT pay
    },
  },
];

type Resources = { now: { pressure: string; reason: string; gpuTempC: number | null; ramFreeGb: number } };
const resources = async () => (await call<Resources>('/v1/system/resources')).now;

/** Wait for the GPU to cool before starting a page; give up after 4 minutes. */
async function coolDown(): Promise<boolean> {
  for (let waited = 0; waited < 240; waited += 5) {
    const now = await resources();
    if (now.pressure === 'danger') return false;
    if (now.gpuTempC === null || now.gpuTempC <= COOL_BEFORE_START_C) return true;
    if (waited % 30 === 0) console.log(`  cooling: GPU at ${now.gpuTempC} °C, waiting for ${COOL_BEFORE_START_C} °C`);
    await sleep(5000);
  }
  return false;
}

/** What the test answers when the agent asks the user something (Submit is handled separately). */
function answerFor(prompt: string): string {
  if (/expected (ctc|salary|pay)/i.test(prompt)) return '11';
  if (/current (ctc|salary|pay)/i.test(prompt)) return '7 LPA';
  if (/\b1[).]/.test(prompt)) return '1';
  return '';
}

type Event = { type: string; name?: string; ok?: boolean; promptTokens?: number; completionTokens?: number; message?: string };
async function runPage(page: Page) {
  await fetch(`${API}${page.statePath}`, { method: 'DELETE', headers });
  const started = Date.now();
  const { run } = await call<{ run: { id: string } }>('/v1/agent/runs', { method: 'POST', body: JSON.stringify({ goal: page.goal, mode: 'SUPERVISED', maxSteps: 30 }) });
  let outcome = 'timeout';
  let hottest = 0;
  for (let tick = 0; tick < 240; tick++) {
    await sleep(3000);
    const now = await resources();
    hottest = Math.max(hottest, now.gpuTempC ?? 0);
    if (now.pressure === 'danger' || (now.gpuTempC ?? 0) >= STOP_TEMP_C) {
      await call(`/v1/runs/${run.id}/stop`, { method: 'POST', body: '{}' });
      await call('/v1/local/stop', { method: 'POST', body: '{}' }).catch(() => undefined);
      outcome = `ABORTED for the laptop's safety (${now.pressure === 'danger' ? now.reason : `GPU ${now.gpuTempC} °C`})`;
      break;
    }
    const pending = (await call<{ pending: Array<{ runId: string; id: string; kind: string; prompt: string }> }>('/v1/interactions')).pending.filter(item => item.runId === run.id);
    const first = pending[0];
    if (first) {
      const isSubmit = first.kind === 'approval' && /submit/i.test(first.prompt);
      await call(`/v1/runs/${run.id}/interactions/${first.id}`, { method: 'POST', body: JSON.stringify({ ok: !isSubmit, value: isSubmit ? '' : answerFor(first.prompt) }) });
      if (isSubmit) { outcome = 'reached submit'; await call(`/v1/runs/${run.id}/stop`, { method: 'POST', body: '{}' }); break; }
      continue;
    }
    const status = (await call<{ run: { status: string } }>(`/v1/runs/${run.id}`)).run.status;
    if (['done', 'failed', 'stopped'].includes(status)) { outcome = status; break; }
  }
  await sleep(1500);
  const { events } = await call<{ events: Event[] }>(`/v1/runs/${run.id}`);
  const state = await call<Record<string, string>>(page.statePath);
  const wrong = Object.entries(page.checks).filter(([field, check]) => !check(state[field] ?? '', state)).map(([field]) => `${field}="${(state[field] ?? '').slice(0, 30)}"`);
  const total = Object.keys(page.checks).length;
  return {
    page: page.id, outcome, correct: total - wrong.length, total, wrong,
    steps: events.filter(event => event.type === 'tool_call').length,
    failedCalls: events.filter(event => event.type === 'tool_result' && event.ok === false).length,
    tokens: events.filter(event => event.type === 'usage').reduce((sum, event) => sum + (event.promptTokens ?? 0) + (event.completionTokens ?? 0), 0),
    seconds: Math.round((Date.now() - started) / 1000), hottestGpuC: hottest || null,
    error: events.find(event => event.type === 'error')?.message?.slice(0, 160) ?? '',
  };
}

const args = process.argv.slice(2);
const engine = args.find(arg => arg === 'groq' || arg === 'local');
if (!engine) { console.error('Usage: tsx scripts/eval-agent.mts <groq|local> [real-like] [form] [easy-apply] [lever-like] [--label "note"]'); process.exit(2); }
const labelIndex = args.indexOf('--label');
const label = labelIndex >= 0 ? args[labelIndex + 1] ?? '' : '';
const wanted = PAGES.filter(page => args.includes(page.id));
const pages = wanted.length ? wanted : PAGES;

const before = (await call<{ llm: { mode: string } }>('/v1/settings')).llm.mode;
await call('/v1/settings', { method: 'PUT', body: JSON.stringify({ llm: { mode: engine } }) });
const status = await call<{ local: string; groq: string; localInfo?: { model?: string } }>('/v1/llm/status?refresh=1');
if (engine === 'local' && !status.local.startsWith('running')) { console.error(`The local model is not running (${status.local}). Start it first.`); await call('/v1/settings', { method: 'PUT', body: JSON.stringify({ llm: { mode: before } }) }); process.exit(2); }
const model = engine === 'local' ? status.localInfo?.model ?? 'local' : 'groq';
console.log(`engine: ${engine} (${model})${label ? `, label: ${label}` : ''}`);

const results = [];
try {
  for (const page of pages) {
    if (!(await coolDown())) { console.log(`skipping ${page.id}: the laptop did not cool down or is under pressure`); break; }
    console.log(`\n=== ${page.id} ===`);
    const result = await runPage(page);
    console.log(JSON.stringify(result));
    results.push(result);
    if (result.outcome.startsWith('ABORTED') || result.error.startsWith('Stopped to protect')) break;   // the model is gone, later pages would be false failures
  }
} finally {
  await call('/v1/settings', { method: 'PUT', body: JSON.stringify({ llm: { mode: before } }) });
}

const correct = results.reduce((sum, item) => sum + item.correct, 0);
const total = results.reduce((sum, item) => sum + item.total, 0);
const reached = results.filter(item => item.outcome === 'reached submit').length;
console.log('\nSUMMARY');
console.table(results.map(item => ({ page: item.page, outcome: item.outcome.slice(0, 26), answers: `${item.correct}/${item.total}`, steps: item.steps, failed: item.failedCalls, tokens: item.tokens, seconds: item.seconds, gpuC: item.hottestGpuC })));
console.log(`score: ${correct}/${total} answers right, ${reached}/${results.length} pages reached the Submit approval`);
await mkdir(dirname(HISTORY), { recursive: true });
await appendFile(HISTORY, `${JSON.stringify({ at: new Date().toISOString(), engine, model, label, correct, total, reached, pages: results })}\n`);
