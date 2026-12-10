import { describe, expect, it } from 'vitest';
import { PolicyEngine, transitionApplication, makeIdempotencyKey, isDuplicateWithin90Days } from '../src/index.js';

describe('policy tier enforcement', () => {
  it('logs both allows and denials and never upgrades T3', async () => {
    const audit: unknown[] = []; const engine = new PolicyEngine({ append: async x => { audit.push(x); } });
    const base = { userId:'u1', campaignId:'c1', mode:'AUTONOMOUS' as const, approvalGranted:false, actor:'agent' as const };
    const denied = await engine.authorize('submit', 'T3_PREPARE_ONLY', base);
    const allowed = await engine.authorize('submit', 'T0_PARTNER_API', base);
    expect(denied.allowed).toBe(false); expect(allowed.allowed).toBe(true); expect(audit).toHaveLength(2);
  });
  it('supervised T0 waits until campaign approval', async () => {
    const engine = new PolicyEngine({ append: async () => {} });
    expect((await engine.authorize('submit','T0_PARTNER_API',{userId:'u',campaignId:'c',mode:'SUPERVISED',approvalGranted:false,actor:'agent'})).allowed).toBe(false);
    expect((await engine.authorize('submit','T0_PARTNER_API',{userId:'u',campaignId:'c',mode:'SUPERVISED',approvalGranted:true,actor:'agent'})).allowed).toBe(true);
  });
  it('blocks VERIFIED without machine proof and prevents invalid transitions', () => {
    expect(() => transitionApplication('SUBMITTED_UNVERIFIED','VERIFIED','system','2xx only')).toThrow(/machine-verifiable/);
    expect(() => transitionApplication('DISCOVERED','SUBMITTING','agent','skip')).toThrow(/Invalid application transition/);
  });
  it('creates deterministic idempotency keys and surfaces recent duplicate roles', () => {
    expect(makeIdempotencyKey('u','https://job/1','v')).toBe(makeIdempotencyKey('u','https://job/1','v'));
    expect(isDuplicateWithin90Days([{companyDomain:'x.com',normalizedTitle:'Software Engineer',createdAt:new Date().toISOString(),status:'SELF_REPORTED'}],'X.com','software-engineer')).toBe(true);
  });
});
