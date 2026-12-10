import { describe, expect, it } from 'vitest';
import { ApplicationSchema, GroundedAnswerSchema } from '../src/index.js';

describe('anti-lying contracts', () => {
  const app = { id:'00000000-0000-4000-8000-000000000001', userId:'00000000-0000-4000-8000-000000000002', canonicalJobUrl:'https://example.com/jobs/1', companyDomain:'example.com', normalizedTitle:'engineer', resumeVersionId:'00000000-0000-4000-8000-000000000003', idempotencyKey:'a'.repeat(64), createdAt:new Date().toISOString(), updatedAt:new Date().toISOString() };
  it('rejects VERIFIED without machine proof', () => expect(ApplicationSchema.safeParse({ ...app, status:'VERIFIED', evidence:[] }).success).toBe(false));
  it('keeps user attestation distinct from machine proof', () => expect(ApplicationSchema.safeParse({ ...app, status:'SELF_REPORTED', evidence:[{kind:'user_attested', userId:app.userId, at:new Date().toISOString()}] }).success).toBe(true));
  it('rejects generated answers with empty provenance', () => expect(GroundedAnswerSchema.safeParse({ value:'I am authorized to work', provenance:[], confidence:.8 }).success).toBe(false));
});
