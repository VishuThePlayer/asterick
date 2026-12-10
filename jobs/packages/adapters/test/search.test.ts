import { describe, expect, it } from 'vitest';
import { searchDuckDuckGo, webSearch } from '../src/search.js';
import { enrichWebPosting } from '../src/web-jobs.js';

describe('web search engines and enrichment', () => {
  it('throws on DuckDuckGo HTTP 202 bot challenge and falls back to next configured engine', async () => {
    const request = async (url: string) => {
      if (url.includes('duckduckgo.com')) {
        return { status: 202, ok: true, text: async () => '<div class="anomaly-modal">challenge</div>', json: async () => ({}) };
      }
      return {
        status: 200,
        ok: true,
        text: async () => '',
        json: async () => ({
          web: { results: [{ title: 'Backend Engineer - Acme - Bengaluru', url: 'https://acme.com/jobs/be-123', description: 'Posted 20 minutes ago' }] },
        }),
      };
    };

    await expect(searchDuckDuckGo('backend engineer', request)).rejects.toThrow(/DuckDuckGo challenge/i);
    const hits = await webSearch('backend engineer', request, { braveApiKey: 'test-key', freshness: 'day' });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ engine: 'brave', url: 'https://acme.com/jobs/be-123' });
  });

  it('enriches plain web postings from HTML body text when JSON-LD is absent', async () => {
    const now = new Date('2026-12-02T12:00:00.000Z');
    const enriched = await enrichWebPosting({
      source: 'web_search',
      sourceId: 'https://acme.com/jobs/be-123',
      canonicalUrl: 'https://acme.com/jobs/be-123',
      companyName: 'Acme',
      title: 'Backend Engineer',
      description: 'Short snippet',
      location: 'Bengaluru',
      postedAt: null,
      employmentType: null,
      salaryMin: null,
      salaryMax: null,
    }, async () => ({
      ok: true,
      json: async () => ({}),
      text: async () => '<html><body><main><h1>Backend Engineer</h1><p>Posted 30 minutes ago</p><p>Job ID: ACME-42</p><p>Hybrid role building distributed payments and webhook pipelines in TypeScript and PostgreSQL.</p><p>14 applicants</p></main></body></html>',
    }), now);

    expect(enriched).toMatchObject({
      description: expect.stringContaining('distributed payments'),
      postedAt: '2026-12-02T11:30:00.000Z',
      applicationNumber: 'ACME-42',
      applicantCount: '14 applicants',
      workMode: 'Hybrid',
    });
  });
});
