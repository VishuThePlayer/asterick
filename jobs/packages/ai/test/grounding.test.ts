import { describe, expect, it } from 'vitest';
import { buildResumeKnowledgeBase, requireGroundedAnswer } from '../src/grounding.js';

describe('resume knowledge base', () => {
  it('extracts reviewable facts and contact hints without marking claims as verified', () => {
    const knowledge = buildResumeKnowledgeBase('Ada Lovelace\nada@example.com\n• Built a TypeScript platform serving 20 teams.\n• Led a migration from legacy services to event-driven architecture.', 'ada.pdf');
    expect(knowledge.hints.email).toBe('ada@example.com');
    expect(knowledge.facts).toHaveLength(2);
    expect(knowledge.facts.every(fact => !fact.verified && !fact.inferred)).toBe(true);
  });
  it('rejects custom evidence when no verified fact exists', () => {
    expect(() => requireGroundedAnswer({ value: 'I led a migration.', provenance: ['customVerifiedFact'], confidence: 0.8 }, [])).toThrow('verified fact');
  });
});
