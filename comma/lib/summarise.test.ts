import { describe, expect, it } from 'vitest';
import { outcomeOf, plainUrl, sequenceClicked, summarise } from './summarise';

describe('what the activity log may keep', () => {
  it('counts typed values and never stores them', () => {
    const typed = summarise('type', { ref: 'r4', text: 'hunter2secret' }, 'https://a.com/login?next=/home');
    const form = summarise('form_input', { ref: 'r5', value: 'hunter2secret', secret: true }, 'https://a.com/login');
    const filled = summarise('fill_form', { fields: [{ ref: 'r1', value: 'hunter2secret' }] }, 'https://a.com/login');
    expect(typed.target).toBe('13 characters');
    expect(form.target).toBe('13 characters');
    expect(filled.target).toBe('1 fields');
    expect(JSON.stringify([typed, form, filled])).not.toContain('hunter2secret');
  });

  it('cuts the query string and fragment from addresses', () => {
    expect(plainUrl('https://a.com/p?token=abc#top')).toBe('a.com/p');
    expect(plainUrl('https://a.com/')).toBe('a.com');
    expect(summarise('navigate', { url: 'https://a.com/p?token=abc' }, '').target).toBe('a.com/p');
    expect(plainUrl(`https://a.com/${'x'.repeat(100)}`).length).toBeLessThanOrEqual('a.com/'.length + 60);
  });

  it('keeps only key names that look like keys', () => {
    expect(summarise('key', { keys: 'Control+Enter' }, '').target).toBe('Control+Enter');
    expect(summarise('key', { keys: 'hunter2secret' }, '').target).toBe('keys');
  });

  it('drops the outcome of a value-bearing tool on success', () => {
    expect(outcomeOf('type', { ref: 'r4', text: 'hunter2secret' }, true, 'Typed "hunter2secret" into r4.')).toBeUndefined();
  });

  it('masks every long string argument when a value-bearing tool fails', () => {
    const outcome = outcomeOf('fill_form', { fields: [{ ref: 'r1', value: 'hunter2secret' }] }, false, '✗ r1: hunter2secret was rejected\nsecond line');
    expect(outcome).toBe('✗ r1: ••• was rejected');
    expect(outcomeOf('type', { ref: 'r4', text: 'hunter2secret' }, false, 'r4 cleared the text "hunter2secret"')).not.toContain('hunter2secret');
  });

  it('keeps the first error line of other tools, cut at 160 characters', () => {
    expect(outcomeOf('read_page', {}, false, `${'e'.repeat(300)}\nmore`)?.length).toBe(160);
  });

  it('keeps small facts from successful reads', () => {
    expect(outcomeOf('web_search', { query: 'x' }, true, '[{"a":1},{"a":2}]')).toBe('2 results');
    expect(outcomeOf('navigate', { url: 'https://a.com' }, true, 'Now at https://a.com/ — "Home". Call read_page.')).toBe('Home');
    expect(outcomeOf('read_page', {}, true, 'Title: Secret page\nURL: https://a.com')).toBeUndefined();
  });
});

describe('click_sequence in the activity log', () => {
  const result = JSON.stringify({ clicked: ['More options for Chat A', 'Delete', 'Delete'], rounds: 1, remaining: 0 });
  it('keeps every clicked label, in order', () => {
    expect(sequenceClicked(result)).toEqual(['More options for Chat A', 'Delete', 'Delete']);
    expect(sequenceClicked('Refused: no')).toEqual([]);
  });
  it('sums up the batch in one line', () => {
    expect(outcomeOf('click_sequence', {}, true, result)).toBe('1 round, 3 clicks, 0 left');
  });
});

describe('read_job', () => {
  it('is logged as reading a job posting, with the posting title as its outcome', () => {
    expect(summarise('read_job', {}, 'https://jobs.lever.co/acme/1')).toMatchObject({ verb: 'Reading job posting', done: 'Read job posting', host: 'jobs.lever.co' });
    expect(outcomeOf('read_job', {}, true, 'Title: Engineer at Acme\nURL: https://jobs.lever.co/acme/1')).toBe('Engineer at Acme');
  });
});
