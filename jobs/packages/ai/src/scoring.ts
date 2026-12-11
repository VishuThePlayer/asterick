import type { CandidateProfile, Fit, RawPosting } from '@asterick/shared';
import type { RoleLlm } from './router.js';
import { modelFor } from './registry.js';

const scoreSchema = {
  type: 'object', additionalProperties: false, required: ['scores'],
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['index', 'score', 'verdict', 'reasons', 'minYearsRequired'],
        properties: {
          index: { type: 'integer' },
          score: { type: 'integer' },
          verdict: { type: 'string', enum: ['apply', 'stretch', 'skip'] },
          reasons: { type: 'array', items: { type: 'string' } },
          minYearsRequired: { type: ['number', 'null'] },
        },
      },
    },
  },
} as const;

type Scored = { scores: Array<{ index: number; score: number; verdict: Fit['verdict']; reasons: string[]; minYearsRequired: number | null }> };

/**
 * LLM fit scoring for a shortlist only (run rule scoring first). JDs are clipped to
 * ~900 chars each and sent in small batches to stay inside the per-minute budget.
 */
export async function scoreWithLlm(llm: RoleLlm, profile: CandidateProfile, postings: RawPosting[], batchSize = 5): Promise<Fit[]> {
  const config = modelFor('match_score_rubric');
  const candidate = [
    `Headline: ${profile.headline}`, `Full-time experience: ${profile.yearsExperience} years`,
    `Skills: ${profile.skills.slice(0, 40).join(', ')}`, `Target roles: ${profile.targetRoles.join(', ')}`,
    `Location: ${profile.location}`,
  ].join('\n');
  const fits: Fit[] = [];
  for (let start = 0; start < postings.length; start += batchSize) {
    const batch = postings.slice(start, start + batchSize);
    const jobs = batch.map((job, index) => `#${index} ${job.title} — ${job.companyName} (${job.location})\n${job.description.replace(/\s+/g, ' ').slice(0, 900)}`).join('\n\n');
    const result = await llm.json<Scored>({
        reasoning_effort: config.params.reasoningEffort,
      max_completion_tokens: config.params.maxTokens,
      schemaName: 'fit_scores',
      schema: scoreSchema,
      messages: [
        { role: 'system', content: 'Score how likely this candidate gets an interview call for each job (0-100). Hard rule: if the JD requires more years than the candidate has by 2+ years, score <= 30 and verdict "skip". Reasons: max 3 short, concrete strings citing the JD. Be honest, not encouraging.' },
        { role: 'user', content: `CANDIDATE\n${candidate}\n\nJOBS\n${jobs}` },
      ],
    });
    for (let index = 0; index < batch.length; index++) {
      const row = result.scores.find(item => item.index === index);
      fits.push(row
        ? { score: Math.max(0, Math.min(100, row.score)), verdict: row.verdict, reasons: row.reasons.slice(0, 3), minYearsRequired: row.minYearsRequired, scoredBy: 'llm' }
        : { score: 0, verdict: 'skip', reasons: ['Model did not score this job.'], minYearsRequired: null, scoredBy: 'llm' });
    }
  }
  return fits;
}
