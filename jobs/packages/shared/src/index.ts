import { z } from 'zod';
export { studioModels, studioTextModel, studioTextReadback } from './aistudio-models.js';

export const ComplianceTierSchema = z.enum(['T0_PARTNER_API', 'T1_DELEGATED_BROWSER', 'T2_EXTENSION_ASSISTED', 'T3_PREPARE_ONLY']);
export type ComplianceTier = z.infer<typeof ComplianceTierSchema>;
export const CampaignModeSchema = z.enum(['AUTONOMOUS', 'SUPERVISED', 'ASSISTED']);
export type CampaignMode = z.infer<typeof CampaignModeSchema>;
export const ApplicationStatusSchema = z.enum([
  'DISCOVERED', 'SCREENED', 'MATCHED', 'TAILORED', 'FORM_MAPPED', 'READY',
  'AWAITING_APPROVAL', 'SUBMITTING', 'AWAITING_HUMAN', 'SUBMITTED_UNVERIFIED',
  'VERIFIED', 'SELF_REPORTED', 'FAILED', 'NEEDS_INTERVENTION', 'DUPLICATE', 'ABANDONED'
]);
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;

export const ProfileSchema = z.object({
  id: z.string().uuid(), email: z.string().email(), fullName: z.string().min(1),
  headline: z.string().default(''), location: z.string().default(''), phone: z.string().default(''),
  linkedinUrl: z.string().url().optional(), portfolioUrl: z.string().url().optional(),
  verifiedFacts: z.array(z.object({ id: z.string(), text: z.string().min(1), sourceVersionId: z.string(), verifiedAt: z.string().datetime() })),
  resumeVersionId: z.string().uuid().optional()
});
export type Profile = z.infer<typeof ProfileSchema>;

export const ResumeTextImportSchema = z.object({
  sourceName: z.string().min(1).max(255).default('Pasted resume'),
  text: z.string().min(80).max(2_000_000),
});
export type ResumeTextImport = z.infer<typeof ResumeTextImportSchema>;

import { RawPostingSchema } from './posting.js';
export { RawPostingSchema, type RawPosting } from './posting.js';

export const SubmissionEvidenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('api_receipt'), status: z.number().int(), body: z.unknown(), at: z.string().datetime() }),
  z.object({ kind: z.literal('confirmation_page'), urlAfter: z.string().url(), domSignature: z.string(), screenshotKey: z.string(), at: z.string().datetime() }),
  z.object({ kind: z.literal('confirmation_email'), messageId: z.string(), from: z.string(), subject: z.string(), at: z.string().datetime() }),
  z.object({ kind: z.literal('ats_status_poll'), externalCandidateId: z.string(), status: z.string(), at: z.string().datetime() }),
  z.object({ kind: z.literal('user_attested'), userId: z.string().uuid(), at: z.string().datetime() })
]);
export type SubmissionEvidence = z.infer<typeof SubmissionEvidenceSchema>;
export const MACHINE_PROOF_KINDS = ['api_receipt', 'confirmation_page', 'confirmation_email', 'ats_status_poll'] as const;
export const ApplicationSchema = z.object({
  id: z.string().uuid(), userId: z.string().uuid(), canonicalJobUrl: z.string().url(), companyDomain: z.string(), normalizedTitle: z.string(),
  resumeVersionId: z.string().uuid(), status: ApplicationStatusSchema, evidence: z.array(SubmissionEvidenceSchema),
  idempotencyKey: z.string().regex(/^[a-f0-9]{64}$/), createdAt: z.string().datetime(), updatedAt: z.string().datetime()
}).superRefine((app, ctx) => {
  const hasMachineProof = app.evidence.some(e => MACHINE_PROOF_KINDS.includes(e.kind as typeof MACHINE_PROOF_KINDS[number]));
  if (app.status === 'VERIFIED' && !hasMachineProof) ctx.addIssue({ code: 'custom', path: ['evidence'], message: 'VERIFIED requires machine proof.' });
  if (app.status === 'SELF_REPORTED' && hasMachineProof) ctx.addIssue({ code: 'custom', path: ['status'], message: 'Machine proof must use VERIFIED status.' });
});
export type Application = z.infer<typeof ApplicationSchema>;

export const ProfileFieldIdSchema = z.enum(['fullName', 'email', 'phone', 'location', 'headline', 'linkedinUrl', 'portfolioUrl', 'workAuthorization', 'requiresSponsorship', 'salaryExpectation', 'customVerifiedFact']);
export const GroundedAnswerSchema = z.object({ value: z.string(), provenance: z.array(ProfileFieldIdSchema), confidence: z.number().min(0).max(1) }).superRefine((answer, ctx) => {
  if (answer.provenance.length === 0) ctx.addIssue({ code: 'custom', path: ['provenance'], message: 'Generated answers require verified provenance.' });
});
export type GroundedAnswer = z.infer<typeof GroundedAnswerSchema>;

export const FormFieldSchema = z.object({ id: z.string(), label: z.string(), kind: z.enum(['text', 'email', 'tel', 'textarea', 'select', 'radio', 'checkbox', 'file']), options: z.array(z.string()).default([]), required: z.boolean(), acceptedFileTypes: z.array(z.string()).default([]), semanticRole: ProfileFieldIdSchema.nullable() });
export const FormSchema = z.object({ platform: z.string(), fields: z.array(FormFieldSchema), capturedAt: z.string().datetime() });
export type FormSchema = z.infer<typeof FormSchema>;
export const FillPlanSchema = z.object({ applicationId: z.string().uuid(), answers: z.record(z.string(), GroundedAnswerSchema), resumeVersionId: z.string().uuid() });
export type FillPlan = z.infer<typeof FillPlanSchema>;

export const PolicyDecisionSchema = z.object({ allowed: z.boolean(), reason: z.string(), action: z.string(), tier: ComplianceTierSchema, mode: CampaignModeSchema, at: z.string().datetime() });
export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;
export const ApiErrorSchema = z.object({ code: z.string(), message: z.string(), traceId: z.string().optional(), details: z.unknown().optional() });

export const ExtensionJobContextSchema = z.object({
  url: z.string().url(), title: z.string(), host: z.string(), detectedAt: z.string().datetime(),
});
export type ExtensionJobContext = z.infer<typeof ExtensionJobContextSchema>;

export const ExtensionMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('JOB_DETECTED'), url: z.string().url(), title: z.string(), host: z.string() }),
  z.object({ type: z.literal('GET_JOB_CONTEXT') }),
  z.object({ type: z.literal('SAVE_JOB'), posting: RawPostingSchema }),
  z.object({ type: z.literal('REQUEST_FILL_PLAN'), applicationId: z.string().uuid(), form: FormSchema }),
  z.object({ type: z.literal('APPLY_FILL_PLAN'), tier: ComplianceTierSchema, plan: FillPlanSchema, form: FormSchema }),
  z.object({ type: z.literal('FILL_RESULT'), applicationId: z.string().uuid(), filledFieldIds: z.array(z.string()), intervention: z.string().optional() }),
  z.object({ type: z.literal('REQUEST_HOST_PERMISSION'), host: z.string().min(1) }),
  z.object({ type: z.literal('HOST_PERMISSION_RESULT'), host: z.string().min(1), granted: z.boolean() }),
  z.object({ type: z.literal('JOB_CONTEXT_RESULT'), jobContext: ExtensionJobContextSchema.nullable() }),
  z.object({ type: z.literal('EXTENSION_ACK'), action: z.string() }),
  z.object({ type: z.literal('EXTENSION_ERROR'), code: z.string(), message: z.string() })
]);
export type ExtensionMessage = z.infer<typeof ExtensionMessageSchema>;

export * from './jobs.js';
export * from './agent.js';

export { describeTool, humaniseToolName, type ToolResult } from './activity.js';
export * from './page-diff.js';
export * from './page-heuristics.js';
