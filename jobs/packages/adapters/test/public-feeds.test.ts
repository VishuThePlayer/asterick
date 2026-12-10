import { describe, expect, it } from 'vitest';
import { discoverBoard, discoverPublicBoards, enrichBoardPosting, fetchBoard } from '../src/public-feeds.js';

const request = async (url: string) => ({
  ok: true,
  text: async () => '',
  json: async () => url.includes('greenhouse')
    ? { jobs: [{ id: 1, title: 'Backend Engineer', absolute_url: 'https://boards.greenhouse.io/example/jobs/1', location: { name: 'Remote' }, updated_at: '2026-11-28T00:00:00Z', content: 'TypeScript' }] }
    : url.includes('lever')
      ? [{ id: 'lever-1', text: 'Backend Engineer', hostedUrl: 'https://jobs.lever.co/example/lever-1', descriptionPlain: 'TypeScript', categories: { location: 'Bengaluru' }, createdAt: 1795824000000 }]
      : { jobs: [{ id: 'ashby-1', title: 'Backend Engineer', jobUrl: 'https://jobs.ashbyhq.com/example/ashby-1', descriptionPlain: 'TypeScript', location: 'Remote', publishedAt: '2026-11-28T00:00:00Z' }] },
});

describe('public ATS discovery', () => {
  it('normalizes each supported public board into RawPosting', async () => {
    for (const source of ['greenhouse', 'lever', 'ashby'] as const) {
      const postings = await discoverBoard({ source, token: 'example' }, request);
      expect(postings).toHaveLength(1);
      expect(postings[0]?.canonicalUrl).toMatch(/^https:/);
    }
  });
  it('filters and deduplicates normalized jobs by canonical URL', async () => {
    const jobs = await discoverPublicBoards([{ source: 'greenhouse', token: 'example' }, { source: 'lever', token: 'example' }], 'backend', request);
    expect(jobs).toHaveLength(2);
  });

  it('enriches sparse Workday and SmartRecruiters postings with full descriptions and req IDs', async () => {
    const wdBoard = { name: 'Acme', ats: 'workday' as const, token: 'acme', host: 'acme.wd5.myworkdayjobs.com', site: 'Ext', tags: [] };
    const wdListReq = async () => ({
      ok: true,
      text: async () => '',
      json: async () => ({
        jobPostings: [{ title: 'Platform Engineer', externalPath: '/job/Bengaluru/Platform-Engineer_JR55', locationsText: 'Bengaluru', postedOn: 'Posted Today', bulletFields: ['JR55', 'Hybrid'] }],
      }),
    });
    const wdItems = await fetchBoard(wdBoard, wdListReq, { workdayPages: 1 });
    expect(wdItems[0]).toMatchObject({ applicationNumber: 'JR55', workMode: 'Hybrid' });

    const wdEnriched = await enrichBoardPosting(wdItems[0]!, wdBoard, async () => ({
      ok: true,
      text: async () => '',
      json: async () => ({
        jobPostingInfo: { jobDescription: '<p>Full Workday job description for Platform Engineer.</p>', jobReqId: 'JR-5500', timeType: 'Full time', remoteType: 'Hybrid', externalUrl: 'https://acme.example/apply/55' },
      }),
    }));
    expect(wdEnriched).toMatchObject({
      description: 'Full Workday job description for Platform Engineer.',
      applicationNumber: 'JR-5500',
      employmentType: 'Full time',
      workMode: 'Hybrid',
      applyUrl: 'https://acme.example/apply/55',
    });

    const srBoard = { name: 'Beta', ats: 'smartrecruiters' as const, token: 'beta', tags: [] };
    const srEnriched = await enrichBoardPosting({
      source: 'smartrecruiters', sourceId: 'sr-9', canonicalUrl: 'https://jobs.smartrecruiters.com/beta/sr-9',
      companyName: 'Beta', title: 'SDE', description: '', location: 'Bengaluru', postedAt: null, employmentType: null, salaryMin: null, salaryMax: null,
    }, srBoard, async () => ({
      ok: true,
      text: async () => '',
      json: async () => ({
        refNumber: 'REF-909',
        jobAd: { sections: { jobDescription: { text: '<p>Build Node services.</p>' }, qualifications: { text: '<p>TypeScript</p>' } } },
        typeOfEmployment: { label: 'Full-time' },
        experienceLevel: { label: 'Mid-Senior level' },
      }),
    }));
    expect(srEnriched).toMatchObject({
      applicationNumber: 'REF-909',
      employmentType: 'Full-time',
      experienceLevel: 'Mid-Senior level',
      description: 'Build Node services.\n\nTypeScript',
    });
  });
});
