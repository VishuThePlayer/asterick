import { describe, expect, it } from 'vitest';
import type { FillPlan } from '@asterick/shared';
import { GreenhouseAdapter } from '../src/greenhouse.js';

const context = (allowed = true) => ({ userId: 'user', campaignId: 'campaign', authorize: async () => { if (!allowed) throw new Error('Denied by policy'); } });
const plan: FillPlan = { applicationId: '123e4567-e89b-12d3-a456-426614174000', resumeVersionId: '123e4567-e89b-12d3-a456-426614174001', answers: { first_name: { value: 'Ada', provenance: ['fullName'], confidence: 1 } } };

describe('GreenhouseAdapter', () => {
  it('requires both authorization and a success-shaped API receipt', async () => {
    const calls: RequestInit[] = [];
    const request = async (_url: string | URL | Request, init?: RequestInit) => { calls.push(init ?? {}); return new Response(JSON.stringify({ application_id: 'receipt-1' }), { status: 201, headers: { 'content-type': 'application/json' } }); };
    const adapter = new GreenhouseAdapter('acme', '42', { apiKey: 'vault-only' }, request as typeof fetch);
    const evidence = await adapter.submit(plan, context());
    expect(evidence.kind).toBe('api_receipt');
    expect(calls[0]?.headers).toMatchObject({ 'Idempotency-Key': plan.applicationId });
    await expect(adapter.submit(plan, context(false))).rejects.toThrow('Denied by policy');
  });

  it('rejects an ambiguous 2xx response rather than claiming submission', async () => {
    const request = async () => new Response(JSON.stringify({ message: 'queued' }), { status: 202, headers: { 'content-type': 'application/json' } });
    const adapter = new GreenhouseAdapter('acme', '42', { apiKey: 'vault-only' }, request as typeof fetch);
    await expect(adapter.submit(plan, context())).rejects.toThrow('did not confirm submission');
  });
});
