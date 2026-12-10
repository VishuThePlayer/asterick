import { z } from 'zod';
import { RawPostingSchema } from './posting.js';

/** Every job source the discovery engine knows how to read. */
export const JobSourceSchema = z.enum([
  'greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'recruitee', 'amazon', 'keka', 'web_search', 'manual', 'email_alert', 'linkedin',
]);
export type JobSource = z.infer<typeof JobSourceSchema>;

/** A company's careers board. `token` is the board slug; Workday also needs `host` and `site`. */
export const CompanyBoardSchema = z.object({
  name: z.string().min(1),
  ats: JobSourceSchema.exclude(['web_search', 'manual', 'email_alert', 'linkedin']),
  token: z.string().min(1),
  host: z.string().optional(),
  site: z.string().optional(),
  careersUrl: z.string().url().optional(),
  tags: z.array(z.string()).default([]),
});
export type CompanyBoard = z.infer<typeof CompanyBoardSchema>;

export const BOARD_SOURCES = [
  'greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'recruitee', 'amazon', 'keka',
] as const;
export const SEARCH_SOURCES = [...BOARD_SOURCES, 'web_search', 'linkedin'] as const;

export const DiscoveryQuerySchema = z.object({
  query: z.string().default(''),
  location: z.string().default(''),
  /** Only keep postings published on/after this ISO date. */
  since: z.string().datetime().optional(),
  sources: z.array(JobSourceSchema).default([...BOARD_SOURCES]),
  companies: z.array(z.string()).default([]),
  maxExperienceYears: z.number().min(0).max(30).optional(),
  useWebSearch: z.boolean().default(false),
  maxResults: z.number().int().min(1).max(500).default(100),
});
export type DiscoveryQuery = z.infer<typeof DiscoveryQuerySchema>;

export const FitSchema = z.object({
  score: z.number().min(0).max(100),
  verdict: z.enum(['apply', 'stretch', 'skip']),
  reasons: z.array(z.string()),
  minYearsRequired: z.number().nullable(),
  scoredBy: z.enum(['rules', 'llm']),
});
export type Fit = z.infer<typeof FitSchema>;

export const JobStatusSchema = z.enum(['NEW', 'SAVED', 'APPLYING', 'APPLIED', 'SKIPPED', 'REJECTED', 'INTERVIEW', 'OFFER']);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const JobSchema = RawPostingSchema.extend({
  id: z.string(),
  firstSeenAt: z.string().datetime(),
  status: JobStatusSchema.default('NEW'),
  fit: FitSchema.nullable().default(null),
  notes: z.string().default(''),
  citations: z.array(z.string().url()).default([]),
});
export type Job = z.infer<typeof JobSchema>;

/** Candidate profile extracted from the resume, editable by the user. */
export const CandidateProfileSchema = z.object({
  fullName: z.string().default(''),
  email: z.string().default(''),
  phone: z.string().default(''),
  location: z.string().default(''),
  headline: z.string().default(''),
  summary: z.string().default(''),
  yearsExperience: z.number().min(0).max(50).default(0),
  skills: z.array(z.string()).default([]),
  links: z.array(z.string()).default([]),
  experience: z.array(z.object({
    company: z.string(), title: z.string(), start: z.string(), end: z.string(), bullets: z.array(z.string()),
  })).default([]),
  education: z.array(z.object({ school: z.string(), degree: z.string(), end: z.string() })).default([]),
  /** Free-form answers for common application questions (notice period, CTC, work auth...). */
  answers: z.record(z.string(), z.string()).default({}),
  targetRoles: z.array(z.string()).default([]),
});
export type CandidateProfile = z.infer<typeof CandidateProfileSchema>;
