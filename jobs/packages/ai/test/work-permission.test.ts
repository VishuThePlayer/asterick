import { describe, expect, it } from 'vitest';
import { abroadWorkPermission, buildDomFormPlan } from '../src/ats-plans.js';

const profile = { fullName: 'Test Person', email: 't@example.com', phone: '9000000000', location: 'Bengaluru, India', headline: '', yearsExperience: 1, skills: [], experience: [], education: [], links: [], answers: { 'Work authorization (India)': 'Yes', 'Needs visa sponsorship': 'No' } } as never;

const page = (country: string) => [
  'URL: https://jobs.lever.co/x/1/apply',
  'Title: X - Engineer',
  'r1 input "Legal Name" required',
  `Question: "Are you authorized to work in ${country}?" (required, pick one, not answered)`,
  '  r2 radio "Yes" [ ]',
  '  r3 radio "No" [ ]',
].join('\n');

describe('work permission', () => {
  it('spots questions about other countries only', () => {
    expect(abroadWorkPermission('Are you legally authorized to work in the United States?')).toBe(true);
    expect(abroadWorkPermission('Will you require visa sponsorship to work in the UK?')).toBe(true);
    expect(abroadWorkPermission('Are you authorized to work in India?')).toBe(false);
    expect(abroadWorkPermission('Do you require sponsorship to work for us?')).toBe(false);
  });

  it('leaves a foreign question to the user', async () => {
    const plan = await buildDomFormPlan(page('the United States'), profile, null);
    expect(plan.fields.map(field => field.selector)).toEqual(['[data-asterick-ref="r1"]']);
    expect(plan.needsUser[0]?.label).toContain('United States');
  });

  it('asks when neither the question nor the job says India', async () => {
    const plan = await buildDomFormPlan(page('this country'), profile, null);
    expect(plan.needsUser).toHaveLength(1);
  });

  it('answers an India question from the saved answer', async () => {
    const plan = await buildDomFormPlan(page('India'), profile, null);
    expect(plan.fields.some(field => field.selector === '[data-asterick-ref="r2"]' && field.value === true)).toBe(true);
  });
});
