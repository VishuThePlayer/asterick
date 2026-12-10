import { describe, expect, it } from 'vitest';
import { scheduleVerification, submissionRetryDisposition } from '../src/verification.js';

describe('verification scheduling', () => {
  it('schedules proof checks at +2m, +1h, +24h', () => {
    const base = new Date('2026-11-28T00:00:00.000Z');
    expect(scheduleVerification('application-1', base).map(item => item.runAt.toISOString())).toEqual(['2026-11-28T00:02:00.000Z', '2026-11-28T01:00:00.000Z', '2026-11-29T00:00:00.000Z']);
  });
  it('never treats a submit as retryable without verifying evidence', () => {
    expect(submissionRetryDisposition([])).toBe('verify_before_retry');
    expect(submissionRetryDisposition([{ kind: 'api_receipt', status: 201, body: {}, at: '2026-11-28T00:00:00.000Z' }])).toBe('verified');
  });
});
