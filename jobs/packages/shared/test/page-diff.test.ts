import { describe, expect, it } from 'vitest';
import { ALWAYS_FULL_BELOW_LINES, diffPageRead, isPageRef, PAGE_DIFF_PREFIX, refEpoch } from '../src/page-diff.js';

/** A long page: header lines plus `count` fields, with optional per-field values. */
const page = (count: number, values: Record<number, string> = {}) =>
  ['URL: https://example.com/form', 'Title: Form', ...Array.from({ length: count }, (_, index) => `r${index + 1} input "Field ${index + 1}"${values[index + 1] ? ` = "${values[index + 1]}"` : ''}`)].join('\n');

describe('diffPageRead', () => {
  it('sends the whole page the first time and when asked', () => {
    expect(diffPageRead(null, page(60)).mode).toBe('full');
    expect(diffPageRead(page(60), page(60, { 3: 'x' }), { full: true }).mode).toBe('full');
  });

  it('sends only the changed lines when a long page has the same elements with new values', () => {
    const result = diffPageRead(page(60), page(60, { 3: 'Asha', 7: 'India' }));
    expect(result.mode).toBe('diff');
    expect(result.changed).toBe(2);
    expect(result.text.startsWith(PAGE_DIFF_PREFIX)).toBe(true);
    expect(result.text).toContain('r3 input "Field 3" = "Asha"');
    expect(result.text).not.toContain('Field 10');
  });

  it('says plainly when nothing changed', () => {
    const result = diffPageRead(page(60), page(60));
    expect(result).toMatchObject({ mode: 'diff', changed: 0 });
    expect(result.text).toMatch(/Nothing changed/);
  });

  it('always sends short pages whole (a form step or dialog is short)', () => {
    const short = page(ALWAYS_FULL_BELOW_LINES - 10);
    expect(diffPageRead(short, short).mode).toBe('full');
  });

  it('sends the whole page when a control appeared or vanished, so nothing clickable is hidden', () => {
    // The bug this prevents: step 1 → step 2 of a form kept the same "Next" button. A diff hid it,
    // the model saw only "Back", and looped Back / Next forever.
    const stepOne = [...page(50).split('\n'), 'r90 button "Next"'].join('\n');
    const stepTwo = [...page(50).split('\n').slice(0, 40), 'r91 button "Back"', 'r90 button "Next"', ...Array.from({ length: 11 }, (_, index) => `r${100 + index} input "New ${index}"`)].join('\n');
    const result = diffPageRead(stepOne, stepTwo);
    expect(result.mode).toBe('full');
    expect(result.text).toContain('r90 button "Next"');
    expect(result.text).toContain('r91 button "Back"');
  });

  it('sends the whole page when more than half of it changed', () => {
    const values = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [index + 1, 'x']));
    expect(diffPageRead(page(60), page(60, values)).mode).toBe('full');
  });

  it('treats a new page load (new ref epoch) as new elements, so it is sent whole', () => {
    const epoch = (name: string, values: Record<number, string> = {}) => page(60, values).replace(/^r(\d+) /gm, `${name}-$1 `);
    expect(diffPageRead(epoch('k3x'), epoch('k3x', { 3: 'Asha' })).mode).toBe('diff');
    expect(diffPageRead(epoch('k3x'), epoch('q7a')).mode).toBe('full');
  });
});

describe('page refs', () => {
  it('accepts epoch refs and old r-refs, not selectors or ids', () => {
    for (const ref of ['k3x-15', 'ab-1', 'r15']) expect(isPageRef(ref)).toBe(true);
    for (const value of ['#question_123', 'question_123-label', '15', 'k3x-', 'K3X-15', 'k3x-15 ']) expect(isPageRef(value)).toBe(false);
  });

  it('names the page-load epoch of a ref', () => {
    expect(refEpoch('k3x-15')).toBe('k3x');
    expect(refEpoch('r15')).toBeNull();
    expect(refEpoch('#id')).toBeNull();
  });
});
