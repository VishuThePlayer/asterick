import { describe, expect, it } from 'vitest';
import type { CompanyBoard, RawPosting } from '@asterick/shared';
import { discoverJobs, type BoardCache } from '../src/discovery.js';

const profile = { skills: ['TypeScript'], yearsExperience: 2, targetRoles: ['Software Engineer'] };
const brokenBoard: CompanyBoard = { name: 'BrokenWorkday', ats: 'workday', token: 'broken', host: 'broken.wd5.myworkdayjobs.com', site: 'Ext', tags: [] };

describe('discoverJobs negative caching', () => {
  it('avoids retrying failed boards within errorCooldownMs when cache is provided', async () => {
    const store = new Map<string, RawPosting[]>();
    const errs = new Map<string, string>();
    const cache: BoardCache = {
      get: key => store.get(key),
      set: (key, postings) => store.set(key, postings),
      getError: key => errs.get(key),
      setError: (key, error) => errs.set(key, error),
    };
    let calls = 0;
    const request = async () => {
      calls++;
      return { ok: false, status: 429, json: async () => ({}), text: async () => 'rate limited' };
    };

    const query = { query: 'engineer', location: '', sources: ['workday' as const], companies: [], useWebSearch: false, maxResults: 20 };
    const first = await discoverJobs(query, [brokenBoard], profile, { cache, request, workdayRetries: 0 });
    expect(calls).toBe(1);
    expect(first.errors).toHaveLength(1);

    const second = await discoverJobs(query, [brokenBoard], profile, { cache, request, workdayRetries: 0 });
    expect(calls).toBe(1);
    expect(second.errors).toHaveLength(1);
  });
});
