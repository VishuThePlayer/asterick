/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { pageJob } from './page-job';
import lever from './fixtures/job-lever.html?raw';
import ashby from './fixtures/job-ashby.html?raw';
import greenhouse from './fixtures/job-greenhouse.html?raw';
import linkedin from './fixtures/job-linkedin.html?raw';

const globals = globalThis as Record<string, unknown>;
/** Runs the injected page script against a saved page, the way chrome.scripting would in the tab. */
function readJob(html: string, href: string, maxChars = 6_000) {
  const dom = parseHTML(html);
  // linkedom has no layout: give every element a box so "visible" checks pass.
  (dom.window.Element.prototype as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ width: 10, height: 10 });
  Object.assign(globals, { document: dom.document, window: dom.window, DOMParser: dom.window.DOMParser, location: { href }, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
  return pageJob(maxChars);
}
afterEach(() => { for (const key of ['document', 'window', 'DOMParser', 'location', 'getComputedStyle']) delete globals[key]; });

describe('read_job', () => {
  it('reads Lever from JSON-LD and ignores the cookie banner', () => {
    const { ok, text } = readJob(lever, 'https://jobs.lever.co/palantir/6ed76ce8-4156-4b60-b120-403538bd66cd');
    expect(ok).toBe(true);
    expect(text).toMatch(/^Title: Administrative Business Partner at Palantir Technologies\nURL: https:\/\/jobs\.lever\.co\//);
    expect(text).toContain('Location: Singapore, Singapore');
    expect(text).toContain('Type: full-time');
    expect(text).toContain('Posted: 2026-08-11');
    expect(text).toContain('Source: json-ld');
    expect(text).toMatch(/^Apply: \S+-1 a "Apply"$/m);
    expect(text).toContain('## A World-Changing Company');
    expect(text).not.toMatch(/cookies/i);
    expect(text.length).toBeLessThan(5_500);
  });

  it('reads Ashby pay and remote from JSON-LD and picks the Apply button', () => {
    const { ok, text } = readJob(ashby, 'https://jobs.ashbyhq.com/ramp/34413f8d-26bf-4bbc-8ade-eb309a0e2245');
    expect(ok).toBe(true);
    expect(text).toContain('Title: Software Engineer, Security, Cloud at Ramp');
    expect(text).toContain('Salary: USD 211,400–290,600 per year');
    expect(text).toContain('Location: New York City, NY, USA | Remote');
    expect(text).toMatch(/^Apply: \S+ (button|a) "Apply for this Job"$/m);
    expect(text).toContain('## About Ramp');
  });

  it('falls back to the visible page (Greenhouse): title, company, location, sections, salary, form', () => {
    const { ok, text } = readJob(greenhouse, 'https://job-boards.greenhouse.io/anthropic/jobs/5456619008');
    expect(ok).toBe(true);
    expect(text).toContain('Title: 3P Revenue Accounting & Reporting at Anthropic');
    expect(text).toContain('Location: San Francisco, CA | Seattle, WA');
    expect(text).toContain('Source: page');
    expect(text.split('San Francisco, CA | Seattle, WA').length).toBe(2); // the location is in the header, not repeated in the body
    expect(text).toContain('Salary: $240,000 - $300,000');
    expect(text).toMatch(/^Apply: \S+ button "Apply"$/m);
    expect(text).toMatch(/^Form: 5 fields on this page/m);
    expect(text).toContain('## Key responsibilities\n- Lead the revenue close');
    // The application form's own heading and fields are not part of the description.
    expect(text).not.toContain('Submit application');
    expect(text).not.toContain('First Name');
  });

  it('reads a LinkedIn posting without the surrounding page', () => {
    const { ok, text } = readJob(linkedin, 'https://www.linkedin.com/jobs/view/4495611385/');
    expect(ok).toBe(true);
    expect(text).toContain('Title: Full Stack Engineer at Recro');
    expect(text).toContain('Location: Bengaluru, Karnataka, India');
    expect(text).toMatch(/^Apply: \S+ button "Easy Apply to this job"$/m);
    expect(text).toContain('- 3+ years with TypeScript');
    expect(text).toContain('## Requirements');
    expect(text).not.toContain('People you can reach out to');
    expect(text).not.toContain('notifications');
  });

  it('cuts long descriptions at a word and says how much is left', () => {
    const { text } = readJob(greenhouse, 'https://job-boards.greenhouse.io/anthropic/jobs/1', 300);
    expect(text).toMatch(/…\(cut: \d+ more characters; call read_job with a larger max_chars\)$/);
  });

  it('says so when the page is not a job posting', () => {
    const { ok, text } = readJob('<html><head><title>Home</title></head><body><main><p>Welcome.</p></main></body></html>', 'https://example.com/');
    expect(ok).toBe(false);
    expect(text).toContain('No job description found');
  });
});
