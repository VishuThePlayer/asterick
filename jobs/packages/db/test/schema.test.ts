import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { applications, submissionEvidence } from '../src/schema.js';

describe('application persistence schema', () => {
  it('enforces idempotency and supports duplicate lookup', () => {
    const indexes = getTableConfig(applications).indexes.map(index => index.config.name);
    expect(indexes).toContain('applications_idempotency_key_unique');
    expect(indexes).toContain('applications_duplicate_lookup_idx');
  });
  it('stores submission proof separately from applications', () => {
    const columns = getTableConfig(submissionEvidence).columns.map(column => column.name);
    expect(columns).toContain('is_machine_proof');
    expect(columns).toContain('payload');
  });
});
