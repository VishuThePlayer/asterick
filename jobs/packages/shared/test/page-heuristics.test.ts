import { describe, expect, it } from 'vitest';
import { isDialogStillLoading, looseMatches, normalizeReadFilter } from '../src/page-heuristics.js';

describe('looseMatches', () => {
  it('matches words in any order, ignoring case', () => {
    expect(looseMatches('Easy Apply', 'easy apply to this job easy apply')).toBe(true);
    expect(looseMatches('apply easy', 'Easy Apply to this job')).toBe(true);
  });
  it('fails when a word is missing or the query is empty', () => {
    expect(looseMatches('easy submit', 'easy apply')).toBe(false);
    expect(looseMatches('  ', 'anything')).toBe(false);
  });
});

describe('isDialogStillLoading', () => {
  it('treats a dialog with only a close button as loading', () => {
    expect(isDialogStillLoading({ fieldCount: 0, buttonCount: 1, hasLoadingIndicator: false })).toBe(true);
  });
  it('treats a spinner as loading even with fields', () => {
    expect(isDialogStillLoading({ fieldCount: 3, buttonCount: 2, hasLoadingIndicator: true })).toBe(true);
  });
  it('is ready once it has fields or several buttons', () => {
    expect(isDialogStillLoading({ fieldCount: 2, buttonCount: 3, hasLoadingIndicator: false })).toBe(false);
    expect(isDialogStillLoading({ fieldCount: 0, buttonCount: 2, hasLoadingIndicator: false })).toBe(false);
  });
});

describe('normalizeReadFilter', () => {
  it('maps "all" to auto and links:true to all', () => {
    expect(normalizeReadFilter('all', undefined)).toBe('auto');
    expect(normalizeReadFilter(undefined, undefined)).toBe('auto');
    expect(normalizeReadFilter('form', false)).toBe('form');
    expect(normalizeReadFilter('interactive', true)).toBe('all');
  });
});
