import { describe, expect, it } from 'vitest';
import { matchesQuery, minYearsRequired } from '../src/filters.js';

describe('minYearsRequired', () => {
  it('takes the headline bar, not a secondary requirement', () => {
    expect(minYearsRequired('- 3+ years of non-internship professional software development experience\n- 2+ years of non-internship design or architecture experience')).toBe(3);
  });
  it('ignores company-age phrases', () => {
    expect(minYearsRequired('Over the last 20+ years, our company has grown. Requirements: 1+ years of experience with Node.js')).toBe(1);
  });
  it('handles ranges and "minimum of"', () => {
    expect(minYearsRequired('We need 2-4 years of experience building APIs')).toBe(2);
    expect(minYearsRequired('Minimum of 5 years of professional experience')).toBe(5);
    expect(minYearsRequired('No requirement stated')).toBeNull();
  });
});

describe('matchesQuery synonyms', () => {
  const job = (title: string) => ({ title }) as never;
  it('treats developer/SDE/engineer as the same role word', () => {
    expect(matchesQuery(job('Backend Developer'), 'backend engineer')).toBe(true);
    expect(matchesQuery(job('SDE I'), 'software engineer')).toBe(true);
    expect(matchesQuery(job('Product Designer'), 'software engineer OR backend engineer')).toBe(false);
  });
});
