import type { ComplianceTier, FillPlan, FormSchema, RawPosting, SubmissionEvidence } from '@asterick/shared';

export interface AdapterContext {
  userId: string;
  campaignId: string;
  authorize(action: 'discover' | 'extract_jd' | 'map_form' | 'fill' | 'submit' | 'verify'): Promise<void>;
}
export interface AdapterHealth { ok: boolean; fixture: string; checkedAt: string; error?: string }
export interface SubmissionRef { applicationId: string; externalCandidateId?: string; idempotencyKey: string }

export interface PlatformAdapter {
  readonly id: string;
  readonly tier: ComplianceTier;
  readonly capabilities: { discover: boolean; extractJd: boolean; mapForm: boolean; autofill: boolean; submit: boolean; verify: boolean };
  discover(query: string, ctx: AdapterContext): AsyncIterable<RawPosting>;
  extractJd(url: string, ctx: AdapterContext): Promise<RawPosting>;
  describeForm(url: string, ctx: AdapterContext): Promise<FormSchema>;
  fill(plan: FillPlan, ctx: AdapterContext): Promise<{ filled: string[]; needsIntervention?: string }>;
  verify(ref: SubmissionRef, ctx: AdapterContext): Promise<SubmissionEvidence | null>;
  health(): Promise<AdapterHealth>;
}

export interface MachineSubmitAdapter extends PlatformAdapter {
  readonly tier: 'T0_PARTNER_API' | 'T1_DELEGATED_BROWSER';
  readonly capabilities: PlatformAdapter['capabilities'] & { submit: true };
  submit(plan: FillPlan, ctx: AdapterContext): Promise<SubmissionEvidence>;
}
export interface HumanSubmitAdapter extends PlatformAdapter {
  readonly tier: 'T2_EXTENSION_ASSISTED' | 'T3_PREPARE_ONLY';
  readonly capabilities: PlatformAdapter['capabilities'] & { submit: false };
  // Deliberately no submit() member: T2/T3 implementations cannot submit at compile time.
}

export function assertMachineProof(evidence: SubmissionEvidence): asserts evidence is Exclude<SubmissionEvidence, {kind:'user_attested'}> {
  if (evidence.kind === 'user_attested') throw new Error('User attestation is not machine proof.');
}

export * from './http.js';
export * from './public-feeds.js';
export * from './detect.js';
export * from './filters.js';
export * from './search.js';
export * from './safe-fetch.js';
export * from './discovery.js';
export * from './companies.js';
export * from './funding.js';
export * from './web-jobs.js';
// NOTE: GreenhouseAdapter.submit needs the *employer's* Job Board API key, so it only
// works for companies that hand you one. Candidate applications go through the browser agent.
export * from './greenhouse.js';
export * from './linkedin.js';
