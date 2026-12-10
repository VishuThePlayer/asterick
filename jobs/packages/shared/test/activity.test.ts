import { describe, expect, it } from 'vitest';
import { describeTool } from '../src/index.js';

describe('describeTool', () => {
  it('uses present tense while a chat tool runs', () => {
    expect(describeTool('search_jobs', { query: 'backend roles' })).toBe('Searching job boards for backend roles');
  });
  it('uses past tense with a result', () => {
    expect(describeTool('search_jobs', { query: 'x' }, { ok: true, text: 'Scanned 9 boards, 400 postings → 12 matches (12 shown)' })).toBe('Found 12 jobs');
  });
  it('marks failed calls', () => {
    expect(describeTool('fetch_page', { url: 'https://www.example.com/a' }, { ok: false, text: 'boom' })).toBe('Read example.com (failed)');
  });
  it('keeps the browser agent labels', () => {
    expect(describeTool('fill_form', { fields: [1, 2, 3] })).toBe('Filled 3 fields');
    expect(describeTool('click', {}, { ok: true, text: 'Clicked "Submit"' })).toBe('Clicked “Submit”');
  });
  it('humanises unknown tools', () => {
    expect(describeTool('do_something_new', null)).toBe('Do something new');
  });
});
