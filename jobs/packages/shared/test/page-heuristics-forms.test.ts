import { describe, expect, it } from 'vitest';
import { autocompleteQueries, formatChoiceGroupHeader, loadingEvidence, loadingNote, pickSuggestion, valueWasRejected } from '../src/page-heuristics.js';
import { diffPageRead } from '../src/page-diff.js';

describe('loadingEvidence', () => {
  const viewport = { width: 1280, height: 800 };
  it('ignores a small element outside a dialog (the Lever "loading" class case)', () => {
    expect(loadingEvidence([{ width: 60, height: 20, insideDialog: false, kind: 'class-guess' }], viewport, false)).toBeNull();
    expect(loadingEvidence([{ width: 70, height: 70, insideDialog: false, kind: 'indicator' }], viewport, false)).toBeNull();
  });
  it('ignores a thin full-width bar', () => {
    expect(loadingEvidence([{ width: 1280, height: 3, insideDialog: false, kind: 'indicator' }], viewport, false)).toBeNull();
  });
  it('reports an indicator inside an open dialog, even a small one', () => {
    expect(loadingEvidence([{ width: 36, height: 36, insideDialog: true, kind: 'indicator' }], viewport, false)).toBe('dialog');
  });
  it('reports a dialog without usable controls', () => {
    expect(loadingEvidence([], viewport, true)).toBe('dialog');
  });
  it('reports a large overlay and a full-width overlay', () => {
    expect(loadingEvidence([{ width: 700, height: 400, insideDialog: false, kind: 'class-guess' }], viewport, false)).toBe('overlay');
    expect(loadingEvidence([{ width: 1280, height: 120, insideDialog: false, kind: 'indicator' }], viewport, false)).toBe('overlay');
  });
  it('says what is loading and mentions a dialog only when there is one', () => {
    expect(loadingNote('dialog')).toContain('dialog');
    expect(loadingNote('overlay')).not.toContain('dialog');
  });
});

describe('pickSuggestion', () => {
  const options = ['Bengaluru Rural, India', 'Bengaluru, Karnataka, India', 'Mumbai, Maharashtra, India'];
  it('prefers an exact match, then starts-with, then all words', () => {
    expect(pickSuggestion('Mumbai, Maharashtra, India', options)).toBe(2);
    expect(pickSuggestion('Bengaluru,', options)).toBe(1);
    expect(pickSuggestion('bengaluru', options)).toBe(0);
    expect(pickSuggestion('India Maharashtra', options)).toBe(2);
  });
  it('falls back to the first suggestion, or -1 when there are none', () => {
    expect(pickSuggestion('Delhi', options)).toBe(0);
    expect(pickSuggestion('Delhi', [])).toBe(-1);
  });
});

describe('autocompleteQueries', () => {
  it('tries the full text, then the part before the first comma', () => {
    expect(autocompleteQueries('Bengaluru, Karnataka, India')).toEqual(['Bengaluru, Karnataka, India', 'Bengaluru']);
    expect(autocompleteQueries('Pune')).toEqual(['Pune']);
  });
});

describe('valueWasRejected', () => {
  it('flags an empty or different value', () => {
    expect(valueWasRejected('Bengaluru', '')).toBe(true);
    expect(valueWasRejected('Bengaluru', 'Bengaluru, Karnataka')).toBe(true);
    expect(valueWasRejected('Bengaluru', ' Bengaluru ')).toBe(false);
  });
  it('accepts a reformatted phone number', () => {
    expect(valueWasRejected('+91-8209863500', '+91 82098 63500')).toBe(false);
    expect(valueWasRejected('+91-8209863500', '+91 12345 67890')).toBe(true);
  });
  it('does not flag an empty value that was meant to be empty', () => {
    expect(valueWasRejected('', '')).toBe(false);
  });
});

describe('formatChoiceGroupHeader', () => {
  it('names the question, whether it is required and how many may be picked', () => {
    expect(formatChoiceGroupHeader({ question: 'Are you legally authorized to work in India? ✱', required: true, multiple: false }))
      .toBe('Question: "Are you legally authorized to work in India?" (required, pick one, not answered)');
    expect(formatChoiceGroupHeader({ question: 'Pronouns', required: false, multiple: true, answers: ['He/him'] })).toBe('Question: "Pronouns" (optional, pick any, answered: He/him)');
  });
  it('trims a very long question', () => {
    const header = formatChoiceGroupHeader({ question: 'x'.repeat(300), required: false, multiple: false });
    expect(header.length).toBeLessThan(190);
    expect(header).toContain('…');
  });
});

describe('diffPageRead with grouped options', () => {
  it('still recognises indented option refs', () => {
    const lines = ['URL: x', ...Array.from({ length: 50 }, (_, index) => `  r${index + 1} radio "Option ${index}" [ ]`)];
    const changed = lines.map((line, index) => (index === 3 ? line.replace('[ ]', '[checked]') : line));
    expect(diffPageRead(lines.join('\n'), changed.join('\n')).mode).toBe('diff');
  });
});
