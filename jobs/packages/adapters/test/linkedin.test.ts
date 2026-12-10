import { describe, expect, it } from 'vitest';
import { LinkedInPrepareOnlyAdapter } from '../src/linkedin.js';

const context = { userId: 'user', campaignId: 'campaign', authorize: async () => {} };
describe('LinkedInPrepareOnlyAdapter', () => {
  it('is incapable of automated discovery, form mapping, autofill, and submission', async () => {
    const adapter = new LinkedInPrepareOnlyAdapter();
    expect(adapter.tier).toBe('T3_PREPARE_ONLY');
    expect(adapter.capabilities).toMatchObject({ discover: false, mapForm: false, autofill: false, submit: false });
    await expect(adapter.describeForm('https://www.linkedin.com/jobs/view/1', context)).rejects.toThrow('prepare-only');
  });
});
