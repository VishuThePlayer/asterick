import { describe, expect, it } from 'vitest';
import { ALERT_SOURCES, parseAlertHtml } from '../src/email-alerts.js';

const linkedin = ALERT_SOURCES.find(source => source.name === 'LinkedIn')!;

describe('job-alert email parsing', () => {
  it('extracts LinkedIn jobs with title/company/location and canonical URLs', () => {
    const html = `
      <a href="https://www.linkedin.com/comm/jobs/view/4496316778/?trackingId=abc&amp;refId=x">Backend Developer · The Alter Office · Bengaluru, Karnataka, India</a>
      <a href="https://www.linkedin.com/comm/jobs/view/4496316778/?trk=btn">View job</a>
      <a href="https://www.linkedin.com/comm/jobs/view/4495984563/">Core Platform Engineer · Playo · Bengaluru</a>
      <a href="https://www.linkedin.com/feed/">Home</a>`;
    const jobs = parseAlertHtml(html, linkedin, new Date('2026-12-02T05:00:00Z'));
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ canonicalUrl: 'https://www.linkedin.com/jobs/view/4496316778/', title: 'Backend Developer', companyName: 'The Alter Office', location: 'Bengaluru, Karnataka, India', source: 'linkedin', postedAt: '2026-12-02T05:00:00.000Z' });
    expect(jobs[1]?.companyName).toBe('Playo');
  });
});
