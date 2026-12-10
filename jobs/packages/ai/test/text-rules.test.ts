import { describe, expect, it } from 'vitest';
import { publicAnswer, textRule } from '../src/ats-plans.js';

const profile = { fullName: 'A B', email: 'a@b.c', phone: '', location: 'Bengaluru, India', headline: '', links: [], skills: [], yearsExperience: 1, experience: [], education: [],
  answers: { 'Notice period': '30 days (actual 90; negotiable)', 'Expected CTC': '11 LPA default; 12-14 LPA at large companies', 'Current CTC': '7 LPA (700000)' } } as never;

describe('publicAnswer', () => {
  it('drops private notes', () => {
    expect(publicAnswer('30 days (actual 90; negotiable)')).toBe('30 days');
    expect(publicAnswer('11 LPA default; 12-14 LPA at large/well-funded companies')).toBe('11 LPA');
    expect(publicAnswer('7 LPA (700000)')).toBe('7 LPA');
    expect(publicAnswer('Yes')).toBe('Yes');
  });
});

describe('textRule', () => {
  it('never leaks notes into salary or notice fields', () => {
    expect(textRule('What is your official notice period?', profile)).toBe('30 days');
    expect(textRule('Expected CTC', profile)).toBe('11 LPA');
  });
  it('answers total years but not skill-specific years', () => {
    expect(textRule('Total years of experience', profile)).toBe('1');
    expect(textRule('How many years of experience you have in Java development?', profile)).toBe('');
    expect(textRule('Years of experience with Kubernetes', profile)).toBe('');
  });
  it('uses location only for where-do-you-live questions', () => {
    expect(textRule('What is your current location?', profile)).toBe('Bengaluru, India');
    expect(textRule('Please mention holding offer details (DOJ, Location, CTC), if any.', profile)).toBe('');
    expect(textRule('Preferred interview location', profile)).toBe('');
  });
});
