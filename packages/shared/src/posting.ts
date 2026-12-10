import { z } from 'zod';

export const RawPostingSchema = z.object({
  source: z.string().min(1),
  sourceId: z.string().min(1),
  canonicalUrl: z.string().url(),
  companyName: z.string().min(1),
  companyDomain: z.string().optional(),
  title: z.string().min(1),
  description: z.string().default(''),
  location: z.string().default(''),
  postedAt: z.string().datetime().nullable(),
  employmentType: z.string().nullable().default(null),
  salaryMin: z.number().nullable().default(null),
  salaryMax: z.number().nullable().default(null),
  /** Requisition / job reference / application number (e.g. JR102345, REF-981). */
  applicationNumber: z.string().nullable().optional(),
  /** Live applicant signal where reported (e.g. LinkedIn "12 applicants"). */
  applicantCount: z.string().nullable().optional(),
  /** Remote / Hybrid / On-site when reported or inferred. */
  workMode: z.string().nullable().optional(),
  /** Stated seniority or experience range (e.g. "2-4 yrs", "Mid-Senior level"). */
  experienceLevel: z.string().nullable().optional(),
  /** Direct application form URL if distinct from canonicalUrl. */
  applyUrl: z.string().url().nullable().optional(),
  /** True when the board supports in-platform fast apply (e.g. LinkedIn Easy Apply). */
  easyApply: z.boolean().optional(),
  raw: z.unknown().optional(),
});
export type RawPosting = z.infer<typeof RawPostingSchema>;
