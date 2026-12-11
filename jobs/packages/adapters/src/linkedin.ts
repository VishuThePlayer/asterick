import type { FillPlan, FormSchema, RawPosting, SubmissionEvidence } from '@asterick/shared';
import type { AdapterContext, AdapterHealth, HumanSubmitAdapter, SubmissionRef } from './index.js';

/**
 * LinkedIn is intentionally T3. It accepts only a user-provided/policy-permitted
 * posting record and never reads page DOM, fills fields, or submits an application.
 */
export class LinkedInPrepareOnlyAdapter implements HumanSubmitAdapter {
  readonly id = 'linkedin';
  readonly tier = 'T3_PREPARE_ONLY' as const;
  readonly capabilities = { discover: false, extractJd: false, mapForm: false, autofill: false, submit: false, verify: false } as const;
  async *discover(_query: string, ctx: AdapterContext): AsyncIterable<RawPosting> { await ctx.authorize('discover'); }
  async extractJd(_url: string, ctx: AdapterContext): Promise<RawPosting> { await ctx.authorize('extract_jd'); throw new Error('LinkedIn does not permit automated job extraction. Save a user-provided posting instead.'); }
  async describeForm(_url: string, ctx: AdapterContext): Promise<FormSchema> { await ctx.authorize('map_form'); throw new Error('LinkedIn is prepare-only: application forms are not inspected.'); }
  async fill(_plan: FillPlan, ctx: AdapterContext): Promise<{ filled: string[]; needsIntervention?: string }> { await ctx.authorize('fill'); return { filled: [], needsIntervention: 'LinkedIn is T3 prepare-only. The user completes the application manually.' }; }
  async verify(_ref: SubmissionRef, ctx: AdapterContext): Promise<SubmissionEvidence | null> { await ctx.authorize('verify'); return null; }
  async health(): Promise<AdapterHealth> { return { ok: true, fixture: 'policy-only-no-network', checkedAt: new Date().toISOString() }; }
}
