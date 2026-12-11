import type { CandidateProfile } from '@asterick/shared';
import type { RoleLlm } from './router.js';
import { modelFor } from './registry.js';

const str = { type: 'string' } as const;
const strArr = { type: 'array', items: str } as const;

/** Strict JSON schema (every key required, no extras) — Groq constrained decoding. */
export const profileJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['fullName', 'email', 'phone', 'location', 'headline', 'summary', 'yearsExperience', 'skills', 'links', 'experience', 'education', 'targetRoles'],
  properties: {
    fullName: str, email: str, phone: str, location: str, headline: str, summary: str,
    yearsExperience: { type: 'number' },
    skills: strArr, links: strArr, targetRoles: strArr,
    experience: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['company', 'title', 'start', 'end', 'bullets'], properties: { company: str, title: str, start: str, end: str, bullets: strArr } } },
    education: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['school', 'degree', 'end'], properties: { school: str, degree: str, end: str } } },
  },
} as const;

/**
 * Resume text -> structured profile. The model is told to copy, not invent; anything
 * missing stays empty. yearsExperience counts full-time work only (internships that
 * overlap a degree are a common way profiles get mis-levelled).
 */
export async function parseResumeText(llm: RoleLlm, text: string): Promise<Omit<CandidateProfile, 'answers'>> {
  const config = modelFor('resume_parse');
  const parsed = await llm.json<Omit<CandidateProfile, 'answers'>>({
    reasoning_effort: config.params.reasoningEffort,
    max_completion_tokens: config.params.maxTokens,
    schemaName: 'candidate_profile',
    schema: profileJsonSchema,
    messages: [
      { role: 'system', content: 'Extract a candidate profile from resume text. Copy facts exactly; never invent employers, dates, metrics or skills. Use "" or [] when absent. yearsExperience = full-time professional experience in years (decimal), excluding internships and roles that overlap full-time study. targetRoles = 2-5 job titles this person is realistically qualified for now.' },
      { role: 'user', content: text.slice(0, 24_000) },
    ],
  });
  return parsed;
}
