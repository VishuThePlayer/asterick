import { describe, expect, it } from 'vitest';
import { namedTech } from '../src/ats-plans.js';

describe('namedTech', () => {
  it('extracts technologies, not question words', () => {
    expect(namedTech('Do you have hands-on experience implementing OAuth2/OIDC flows?')).toEqual(['OAuth2', 'OIDC']);
    expect(namedTech('Have you managed or built infrastructure supporting multi-cluster Kubernetes environments?')).toEqual(['Kubernetes']);
    expect(namedTech('Briefly describe a backend system you built.')).toEqual([]);
  });
});
