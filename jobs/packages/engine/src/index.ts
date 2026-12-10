import { createHash } from 'node:crypto';
import type { ApplicationStatus, CampaignMode, ComplianceTier, PolicyDecision, SubmissionEvidence } from '@applyer/shared';
import { MACHINE_PROOF_KINDS } from '@applyer/shared';

export type Action = 'discover' | 'extract_jd' | 'map_form' | 'fill' | 'submit' | 'verify' | 'record_outcome';
export type Actor = 'system' | 'agent' | 'user';
export interface PolicyAuditSink { append(decision: PolicyDecision & { userId: string; campaignId: string }): Promise<void> }
export interface PolicyContext { userId: string; campaignId: string; mode: CampaignMode; approvalGranted: boolean; actor: Actor }

export class PolicyEngine {
  constructor(private readonly audit: PolicyAuditSink) {}
  async authorize(action: Action, tier: ComplianceTier, context: PolicyContext): Promise<PolicyDecision> {
    const { mode, actor } = context;
    let allowed = false; let reason = '';
    if (action === 'discover' || action === 'extract_jd' || action === 'verify' || action === 'record_outcome') {
      allowed = true; reason = 'Read or record action is permitted for this adapter.';
    } else if (action === 'submit') {
      if (tier === 'T2_EXTENSION_ASSISTED' || tier === 'T3_PREPARE_ONLY') reason = `${tier} has no machine-submit capability.`;
      else if (actor === 'user') { allowed = true; reason = 'User explicitly initiated submission.'; }
      else if (mode === 'AUTONOMOUS') { allowed = true; reason = 'Campaign mode permits autonomous machine submission for T0/T1.'; }
      else if (context.approvalGranted) { allowed = true; reason = 'Approval recorded for supervised submission.'; }
      else reason = `Campaign mode ${mode} requires approval before machine submission.`;
    } else if (action === 'fill') {
      if (tier === 'T3_PREPARE_ONLY') reason = 'T3 adapters cannot read or fill the application DOM.';
      else if (tier === 'T2_EXTENSION_ASSISTED') { allowed = actor === 'user' || context.approvalGranted || mode !== 'ASSISTED'; reason = allowed ? 'T2 permits in-browser autofill; human remains responsible for submit.' : 'Assisted mode requires approval before autofill.'; }
      else if (mode === 'AUTONOMOUS' || context.approvalGranted) { allowed = true; reason = 'T0/T1 form filling authorized by campaign policy.'; }
      else reason = `Campaign mode ${mode} requires approval before form filling.`;
    } else if (action === 'map_form') {
      allowed = tier !== 'T3_PREPARE_ONLY'; reason = allowed ? 'Form mapping is available for this tier.' : 'T3 does not inspect application forms.';
    }
    const decision: PolicyDecision = { allowed, reason, action, tier, mode, at: new Date().toISOString() };
    await this.audit.append({ ...decision, userId: context.userId, campaignId: context.campaignId });
    return decision;
  }
}

export type ApplicationEvent = { from: ApplicationStatus; to: ApplicationStatus; actor: Actor; reason: string; at: string };
const transitions: Record<ApplicationStatus, ApplicationStatus[]> = {
  DISCOVERED: ['SCREENED','DUPLICATE','ABANDONED'], SCREENED: ['MATCHED','NEEDS_INTERVENTION','ABANDONED'], MATCHED: ['TAILORED','NEEDS_INTERVENTION','ABANDONED'],
  TAILORED: ['FORM_MAPPED','READY','NEEDS_INTERVENTION','ABANDONED'], FORM_MAPPED: ['READY','NEEDS_INTERVENTION','ABANDONED'], READY: ['AWAITING_APPROVAL','SUBMITTING','AWAITING_HUMAN','ABANDONED'],
  AWAITING_APPROVAL: ['SUBMITTING','READY','ABANDONED'], SUBMITTING: ['SUBMITTED_UNVERIFIED','FAILED','NEEDS_INTERVENTION'], AWAITING_HUMAN: ['SELF_REPORTED','SUBMITTED_UNVERIFIED','ABANDONED'],
  SUBMITTED_UNVERIFIED: ['VERIFIED','SELF_REPORTED','FAILED','NEEDS_INTERVENTION'], VERIFIED: [], SELF_REPORTED: [], FAILED: ['READY','ABANDONED'], NEEDS_INTERVENTION: ['READY','ABANDONED'], DUPLICATE: [], ABANDONED: []
};

export function transitionApplication(current: ApplicationStatus, next: ApplicationStatus, actor: Actor, reason: string, evidence: SubmissionEvidence[] = []): ApplicationEvent {
  if (!transitions[current].includes(next)) throw new Error(`Invalid application transition: ${current} → ${next}`);
  const machineProof = evidence.some(item => MACHINE_PROOF_KINDS.includes(item.kind as typeof MACHINE_PROOF_KINDS[number]));
  if (next === 'VERIFIED' && !machineProof) throw new Error('VERIFIED requires machine-verifiable submission evidence.');
  if (next === 'SELF_REPORTED' && machineProof) throw new Error('Machine proof must be recorded as VERIFIED.');
  return { from: current, to: next, actor, reason, at: new Date().toISOString() };
}

export function makeIdempotencyKey(userId: string, canonicalJobUrl: string, resumeVersionId: string): string {
  return createHash('sha256').update(`${userId}|${canonicalJobUrl}|${resumeVersionId}`).digest('hex');
}

export function isDuplicateWithin90Days(existing: { companyDomain: string; normalizedTitle: string; createdAt: string; status: ApplicationStatus }[], companyDomain: string, title: string, now = Date.now()): boolean {
  const cutoff = now - 90 * 24 * 60 * 60 * 1000;
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return existing.some(app => Date.parse(app.createdAt) >= cutoff && app.companyDomain.toLowerCase() === companyDomain.toLowerCase() && normalize(app.normalizedTitle) === normalize(title) && !['DUPLICATE', 'ABANDONED'].includes(app.status));
}

export function verifiedApplicationStatus(evidence: SubmissionEvidence[]): 'VERIFIED' | 'SELF_REPORTED' | 'SUBMITTED_UNVERIFIED' {
  if (evidence.some(item => MACHINE_PROOF_KINDS.includes(item.kind as typeof MACHINE_PROOF_KINDS[number]))) return 'VERIFIED';
  if (evidence.some(item => item.kind === 'user_attested')) return 'SELF_REPORTED';
  return 'SUBMITTED_UNVERIFIED';
}
