import { describe, expect, it } from 'vitest';
import {
  hitToPosting,
  linkedinCardsToPostings,
  parseJobHtmlDetails,
  parseRelativeOrIsoDate,
  splitJobTitle,
} from '../src/web-jobs.js';

describe('web-search jobs', () => {
  it('splits common title shapes', () => {
    expect(splitJobTitle('Backend Engineer - Acme - Bengaluru | Naukri.com')).toEqual({ title: 'Backend Engineer', company: 'Acme', location: 'Bengaluru' });
    expect(splitJobTitle('Acme hiring Backend Engineer in Bengaluru | LinkedIn')).toEqual({ title: 'Backend Engineer', company: 'Acme', location: 'Bengaluru' });
    expect(splitJobTitle('Software Engineer at Globex')).toEqual({ title: 'Software Engineer', company: 'Globex', location: '' });
  });
  it('keeps single postings and drops list pages and ATS links', () => {
    expect(hitToPosting({ title: 'Backend Engineer - Acme - Bengaluru', url: 'https://www.naukri.com/job-listings-backend-engineer-acme-bengaluru-1-to-3-years-011226?utm_source=x', snippet: 'Node.js' }))
      .toMatchObject({ source: 'web_search', title: 'Backend Engineer', companyName: 'Acme', canonicalUrl: 'https://www.naukri.com/job-listings-backend-engineer-acme-bengaluru-1-to-3-years-011226' });
    expect(hitToPosting({ title: 'Backend Engineer Jobs in Bengaluru', url: 'https://www.naukri.com/backend-engineer-jobs-in-bengaluru', snippet: '' })).toBeNull();
    expect(hitToPosting({ title: 'Careers', url: 'https://acme.com/careers', snippet: '' })).toBeNull();
    expect(hitToPosting({ title: 'SWE at New Relic', url: 'https://job-boards.greenhouse.io/newrelic/jobs/5395056008', snippet: '' })).toBeNull();
    expect(hitToPosting({ title: 'Acme hiring SDE in Pune | LinkedIn', url: 'https://in.linkedin.com/jobs/view/sde-at-acme-4012345678', snippet: '' })).toMatchObject({ source: 'linkedin', companyName: 'Acme' });
    // Tightened list/category/marketing page rejections
    expect(hitToPosting({ title: 'Software Engineer Openings, Bengaluru', url: 'https://www.instahyre.com/software-engineer-jobs-bangalore/', snippet: '' })).toBeNull();
    expect(hitToPosting({ title: 'Explore Engineering Careers at Acme', url: 'https://acme.com/careers/teams/engineering', snippet: '' })).toBeNull();
    expect(hitToPosting({ title: 'Engineering Roles', url: 'https://acme.com/careers/software-engineering', snippet: '' })).toBeNull();
    expect(hitToPosting({ title: 'Current Openings - Acme', url: 'https://acme.com/careers/current-openings', snippet: '' })).toBeNull();
    expect(hitToPosting({ title: 'Backend Developer Jobs - Glassdoor', url: 'https://www.glassdoor.co.in/Job/bengaluru-backend-jobs-SRCH_IL.0,9.htm', snippet: '' })).toBeNull();
    expect(hitToPosting({ title: 'Join our Engineering team - Acme', url: 'https://acme.com/jobs/open-roles?location=Bengaluru', snippet: '' })).toBeNull();
    // Valid custom company posting still kept
    expect(hitToPosting({ title: 'Backend Engineer at Acme', url: 'https://acme.com/careers/backend-engineer-bengaluru-123', snippet: 'Node.js & Postgres' }))
      .toMatchObject({ source: 'web_search', title: 'Backend Engineer', companyName: 'Acme' });
  });
  it('drops a LinkedIn card whose title is a button label and keeps a clean one', () => {
    const postings = linkedinCardsToPostings([
      { id: '4011111111', title: 'Share negative feedback', company: '', location: '', postedAt: '', url: '' },
      { id: '4022222222', title: 'Dismiss Backend Engineer job', company: 'Acme', location: 'Pune', postedAt: '', url: '' },
      { id: '4033333333', title: 'Backend Engineer', company: 'Acme', location: 'Pune', postedAt: '', url: '' },
      { id: '4044444444', title: 'Platform Engineer', company: '', location: 'Pune', postedAt: '', url: '' },
    ]);
    expect(postings.map(posting => posting.sourceId)).toEqual(['4033333333', '4044444444']);
    expect(postings[0]).toMatchObject({ title: 'Backend Engineer', companyName: 'Acme' });
    // An empty company is only filled in as a last resort.
    expect(postings[1]).toMatchObject({ companyName: 'Unknown (LinkedIn)' });
  });
  it('maps LinkedIn cards with descriptions, applicant counts, and req numbers', () => {
    const fixedNow = new Date('2026-12-02T12:00:00.000Z');
    expect(linkedinCardsToPostings([
      {
        id: '4012345678',
        title: 'Verified · Software Engineer Software Engineer with verification',
        company: 'Acme · Bengaluru (Hybrid)',
        location: 'Promoted · Easy Apply',
        postedAt: '3 hours ago',
        url: '',
        description: 'Build TypeScript APIs. Requisition ID: REQ-8821. 18 applicants clicked apply.',
        applicantCount: '18 applicants',
        workMode: 'Hybrid',
        employmentType: 'Full-time',
        experienceLevel: 'Associate',
        easyApply: true,
      },
      { id: '4012345678', title: 'Duplicate card', company: 'Acme', location: 'Bengaluru', postedAt: '', url: '' },
      { id: '4098765432', title: 'Backend Developer', company: 'Globex', location: 'Pune · Be an early applicant', postedAt: '2026-12-01', url: '' },
      { id: 'x', title: 'bad', company: '', location: '', postedAt: '', url: '' },
    ], fixedNow))
      .toMatchObject([
        {
          source: 'linkedin',
          title: 'Software Engineer',
          companyName: 'Acme',
          location: 'Bengaluru (Hybrid)',
          canonicalUrl: 'https://www.linkedin.com/jobs/view/4012345678/',
          postedAt: '2026-12-02T09:00:00.000Z',
          applicationNumber: 'REQ-8821',
          applicantCount: '18 applicants',
          workMode: 'Hybrid',
          employmentType: 'Full-time',
          experienceLevel: 'Associate',
          easyApply: true,
          description: expect.stringContaining('Build TypeScript APIs'),
        },
        {
          source: 'linkedin',
          title: 'Backend Developer',
          companyName: 'Globex',
          location: 'Pune',
          applicationNumber: '4098765432',
          canonicalUrl: 'https://www.linkedin.com/jobs/view/4098765432/',
          postedAt: '2026-12-01T00:00:00.000Z',
        },
      ]);
  });

  it('parses relative dates accurately for 15 min / 1 hour / 10 hour windows', () => {
    const now = new Date('2026-12-02T12:00:00.000Z');
    const cutoff15m = new Date(now.getTime() - 15 * 60_000).toISOString();
    const cutoff1h = new Date(now.getTime() - 60 * 60_000).toISOString();
    const cutoff10h = new Date(now.getTime() - 10 * 60 * 60_000).toISOString();

    const p10m = hitToPosting({ title: 'SDE at Acme', url: 'https://acme.com/jobs/sde-1001', snippet: 'Posted 10 minutes ago · Node.js' }, now);
    const p45m = hitToPosting({ title: 'SDE at Beta', url: 'https://beta.com/jobs/sde-1002', snippet: 'Posted 45 mins ago · 1-3 years experience' }, now);
    const p8h = hitToPosting({ title: 'SDE at Gamma', url: 'https://gamma.com/jobs/sde-1003', snippet: 'Posted 8 hours ago · Req ID: G-771' }, now);
    const p2d = hitToPosting({ title: 'SDE at Delta', url: 'https://delta.com/jobs/sde-1004', snippet: 'Posted 2 days ago · Remote' }, now);

    expect(p10m?.postedAt! >= cutoff15m).toBe(true);
    expect(p45m?.postedAt! >= cutoff15m).toBe(false);
    expect(p45m?.postedAt! >= cutoff1h).toBe(true);
    expect(p8h?.postedAt! >= cutoff1h).toBe(false);
    expect(p8h?.postedAt! >= cutoff10h).toBe(true);
    expect(p8h?.applicationNumber).toBe('G-771');
    expect(p2d?.postedAt! >= cutoff10h).toBe(false);
    // "3+ years experience" must never be misparsed as an age timestamp.
    expect(parseRelativeOrIsoDate('Requires 3+ years experience in Go', now)).toBeNull();
  });

  it('extracts JSON-LD JobPosting details, req IDs, and applicant counts from HTML', () => {
    const html = `
      <html><body>
        <script type="application/ld+json">${JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'JobPosting',
          description: '<p>Own distributed backend queues and billing APIs at scale across India.</p>',
          datePosted: '2026-12-02T11:20:00.000Z',
          employmentType: 'FULL_TIME',
          jobLocationType: 'TELECOMMUTE',
          identifier: { '@type': 'PropertyValue', value: 'JR-2048' },
          baseSalary: { value: { minValue: 1800000, maxValue: 2600000 } },
        })}</script>
        <div>Be among the first 25 applicants</div>
      </body></html>`;
    const details = parseJobHtmlDetails(html, 'https://acme.com/careers/backend-1', new Date('2026-12-02T12:00:00.000Z'));
    expect(details).toMatchObject({
      description: expect.stringContaining('Own distributed backend queues'),
      postedAt: '2026-12-02T11:20:00.000Z',
      employmentType: 'FULL_TIME',
      workMode: 'Remote',
      applicationNumber: 'JR-2048',
      salaryMin: 1800000,
      salaryMax: 2600000,
      applicantCount: 'Be among the first 25 applicants',
    });
  });
});
