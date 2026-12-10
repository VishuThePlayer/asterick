import { describe, expect, it } from 'vitest';
import { looksLikeJobPage } from './job-page';

describe('looksLikeJobPage', () => {
  it.each([
    'https://boards.greenhouse.io/stripe/jobs/5731204',
    'https://job-boards.greenhouse.io/stripe/jobs/5731204',
    'https://jobs.lever.co/ramp/0b6c2e91-4f7a',
    'https://jobs.ashbyhq.com/linear/4c1e9d2a',
    'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/Remote/Engineer_R123',
    'https://jobs.smartrecruiters.com/Acme/743999',
    'https://careers-acme.icims.com/jobs/4521/engineer/job',
    'https://jobs.jobvite.com/acme/job/oAbC123',
    'https://apply.workable.com/acme/j/ABC123/',
    'https://www.linkedin.com/jobs/view/3912874455/',
    'https://www.linkedin.com/jobs/search/?currentJobId=3912874455',
    'https://BOARDS.GREENHOUSE.IO/stripe/jobs/1',
  ])('accepts %s', url => expect(looksLikeJobPage(url)).toBe(true));

  it.each([
    'https://www.linkedin.com/feed/',
    'https://www.linkedin.com/jobs/search/',
    'https://boards.greenhouse.io/',
    'https://boards.greenhouse.io/stripe',
    'https://jobs.lever.co/ramp',
    'https://jobs.ashbyhq.com/linear',
    'https://jobs.smartrecruiters.com/Acme',
    'https://acme.myworkdayjobs.com/en-US/careers',
    'https://careers-acme.icims.com/jobs/search',
    'https://apply.workable.com/acme/',
    'http://boards.greenhouse.io/stripe/jobs/5731204',
    'https://example.com/careers/engineer',
    'https://notgreenhouse.io/jobs/1',
    'not a url',
  ])('rejects %s', url => expect(looksLikeJobPage(url)).toBe(false));
});
