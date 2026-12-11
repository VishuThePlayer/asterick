import { GroundedAnswerSchema, type GroundedAnswer } from '@asterick/shared';

export type ResumeFact = { id: string; text: string; source: 'resume'; verified: boolean; inferred: false };
export type ResumeKnowledgeBase = { sourceName: string; facts: ResumeFact[]; hints: { email?: string; phone?: string; linkedinUrl?: string } };

function normalizedLine(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/^[-•▪◦–—]\s*/, '').trim();
}

export function buildResumeKnowledgeBase(text: string, sourceName = 'resume'): ResumeKnowledgeBase {
  const lines = text.split(/\r?\n/).map(normalizedLine).filter(line => line.length >= 24);
  const facts = [...new Set(lines)].slice(0, 250).map((line, index) => ({
    id: 'resume-' + String(index + 1), text: line, source: 'resume' as const, verified: false, inferred: false as const,
  }));
  const email = text.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i)?.[0];
  const phone = text.match(/(?:\+?\d[\d\s().-]{8,}\d)/)?.[0]?.trim();
  const linkedinUrl = text.match(/https?:\/\/(?:www\.)?linkedin\.com\/[^\s)]+/i)?.[0];
  return { sourceName, facts, hints: { ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(linkedinUrl ? { linkedinUrl } : {}) } };
}

export function requireGroundedAnswer(answer: GroundedAnswer, verifiedFactIds: readonly string[]): GroundedAnswer {
  const parsed = GroundedAnswerSchema.parse(answer);
  if (parsed.provenance.includes('customVerifiedFact') && verifiedFactIds.length === 0) {
    throw new Error('Custom resume evidence requires at least one verified fact.');
  }
  return parsed;
}
