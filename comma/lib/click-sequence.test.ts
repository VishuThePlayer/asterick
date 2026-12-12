import { describe, expect, it } from 'vitest';
import { parseClickSequence, SEQUENCE_DEFAULT_ROUNDS, SEQUENCE_DEFAULT_WAIT_MS, SEQUENCE_MAX_ROUNDS, sequenceApprovalLabel, type ClickSequence } from './click-sequence';

const gemini = { steps: [{ label: 'More options for', match: 'prefix' }, { label: 'Delete', match: 'exact', scope: 'menu' }, { label: 'Delete', match: 'exact', scope: 'dialog' }], repeat_until_gone: true };

describe('parseClickSequence', () => {
  it('fills in the defaults', () => {
    const parsed = parseClickSequence(gemini) as ClickSequence;
    expect(parsed).toMatchObject({ repeatUntilGone: true, max: SEQUENCE_DEFAULT_ROUNDS, waitMs: SEQUENCE_DEFAULT_WAIT_MS });
    expect(parsed.steps[1]).toEqual({ label: 'Delete', match: 'exact', scope: 'menu' });
  });

  it('caps max at 50 and keeps labels case as given', () => {
    const parsed = parseClickSequence({ ...gemini, max: 500 }) as ClickSequence;
    expect(parsed.max).toBe(SEQUENCE_MAX_ROUNDS);
    expect(parsed.steps[0]!.label).toBe('More options for');
  });

  it('refuses malformed steps', () => {
    expect(parseClickSequence({})).toMatch(/steps/);
    expect(parseClickSequence({ steps: [{ label: '  ' }] })).toMatch(/label/);
    expect(parseClickSequence({ steps: [{ label: 'x', match: 'regex' }] })).toMatch(/match/);
    expect(parseClickSequence({ steps: Array.from({ length: 7 }, () => ({ label: 'x' })) })).toMatch(/At most/);
  });

  it('runs one round unless asked to repeat', () => {
    expect((parseClickSequence({ steps: [{ label: 'Next' }] }) as ClickSequence).repeatUntilGone).toBe(false);
  });
});

describe('sequenceApprovalLabel', () => {
  it('names the batch, the first label and the site, once for the whole batch', () => {
    const label = sequenceApprovalLabel(parseClickSequence(gemini) as ClickSequence, 'gemini.google.com');
    expect(label).toBe("Delete up to 25 items matching 'More options for…' (More options for → Delete → Delete) on gemini.google.com");
  });

  it('does not depend on what the page shows, so a late approval fits the retry', () => {
    const sequence = parseClickSequence({ steps: [{ label: 'Archive' }] }) as ClickSequence;
    expect(sequenceApprovalLabel(sequence, 'a.com')).toBe(sequenceApprovalLabel(sequence, 'a.com'));
    expect(sequenceApprovalLabel(sequence, 'a.com')).toBe("Click through up to 1 item matching 'Archive' (Archive) on a.com");
  });
});
