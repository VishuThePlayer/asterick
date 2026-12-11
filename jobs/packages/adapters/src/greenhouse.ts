import type { FillPlan, FormSchema, RawPosting, SubmissionEvidence } from '@asterick/shared';
import type { AdapterContext, AdapterHealth, MachineSubmitAdapter, SubmissionRef } from './index.js';
import { discoverBoard } from './public-feeds.js';

type Fetcher = typeof fetch;
export type GreenhouseCredentials = { apiKey: string };

/** T0 adapter. Credentials belong in the server-side vault, never in a browser client. */
export class GreenhouseAdapter implements MachineSubmitAdapter {
  readonly id = 'greenhouse';
  readonly tier = 'T0_PARTNER_API' as const;
  readonly capabilities = { discover: true, extractJd: true, mapForm: true, autofill: false, submit: true, verify: true } as const;
  constructor(private readonly boardToken: string, private readonly jobId: string, private readonly credentials: GreenhouseCredentials, private readonly request: Fetcher = fetch) {}
  private jobsUrl() { return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(this.boardToken)}/jobs`; }
  private applicationUrl() { return `${this.jobsUrl()}/${encodeURIComponent(this.jobId)}`; }
  private headers() { return { Authorization: `Basic ${Buffer.from(`${this.credentials.apiKey}:`).toString('base64')}` }; }

  async *discover(query: string, ctx: AdapterContext): AsyncIterable<RawPosting> {
    await ctx.authorize('discover');
    for (const posting of await discoverBoard({ source: 'greenhouse', token: this.boardToken }, this.request)) if (!query || `${posting.title} ${posting.description}`.toLowerCase().includes(query.toLowerCase())) yield posting;
  }
  async extractJd(url: string, ctx: AdapterContext): Promise<RawPosting> {
    await ctx.authorize('extract_jd');
    const posting = (await discoverBoard({ source: 'greenhouse', token: this.boardToken }, this.request)).find(item => item.canonicalUrl === url || item.sourceId === this.jobId);
    if (!posting) throw new Error('Greenhouse job was not found on this board.');
    return posting;
  }
  async describeForm(_url: string, ctx: AdapterContext): Promise<FormSchema> {
    await ctx.authorize('map_form');
    const response = await this.request(this.applicationUrl(), { headers: this.headers() });
    if (!response.ok) throw new Error(`Greenhouse form request failed (${response.status}).`);
    const job = await response.json() as { questions?: Array<{ id?: number | string; label?: string; required?: boolean; fields?: Array<{ name?: string; type?: string; values?: Array<{ label?: string }> }> }> };
    return { platform: this.id, capturedAt: new Date().toISOString(), fields: (job.questions ?? []).flatMap(question => (question.fields ?? []).map(field => ({ id: field.name || String(question.id || ''), label: question.label || field.name || 'Application field', kind: (field.type === 'textarea' ? 'textarea' : field.type === 'email' ? 'email' : field.type === 'file' ? 'file' : 'text') as FormSchema['fields'][number]['kind'], options: (field.values ?? []).map(value => value.label || '').filter(Boolean), required: Boolean(question.required), acceptedFileTypes: field.type === 'file' ? ['.pdf', '.doc', '.docx'] : [], semanticRole: null }))).filter(field => field.id) };
  }
  async fill(plan: FillPlan, ctx: AdapterContext) { await ctx.authorize('fill'); return { filled: Object.keys(plan.answers) }; }
  async submit(plan: FillPlan, ctx: AdapterContext): Promise<SubmissionEvidence> {
    await ctx.authorize('submit');
    const form = new FormData();
    for (const [field, answer] of Object.entries(plan.answers)) form.append(field, answer.value);
    const response = await this.request(this.applicationUrl(), { method: 'POST', headers: { ...this.headers(), 'Idempotency-Key': plan.applicationId }, body: form });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    // A 2xx alone is explicitly not enough: Greenhouse must return a success-shaped receipt.
    const accepted = response.ok && Boolean(body && (body.id || body.application_id || body.candidate_id || body.status === 'success'));
    if (!accepted) throw new Error(`Greenhouse did not confirm submission (${response.status}).`);
    return { kind: 'api_receipt', status: response.status, body, at: new Date().toISOString() };
  }
  async verify(_ref: SubmissionRef, ctx: AdapterContext): Promise<SubmissionEvidence | null> { await ctx.authorize('verify'); return null; }
  async health(): Promise<AdapterHealth> { try { const response = await this.request(`${this.jobsUrl()}?content=false`); return response.ok ? { ok: true, fixture: 'greenhouse-public-board', checkedAt: new Date().toISOString() } : { ok: false, fixture: 'greenhouse-public-board', checkedAt: new Date().toISOString(), error: `HTTP ${response.status}` }; } catch (error) { return { ok: false, fixture: 'greenhouse-public-board', checkedAt: new Date().toISOString(), error: error instanceof Error ? error.message : 'Unknown error' }; } }
}
