import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TrajectoryLog,
  browserTools,
  buildDomFormPlan,
  selectBrowserTools,
  type RoleLlm,
  type SkillLibrary,
} from '../src/index.js';

const profile = {
  fullName: 'Ada Lovelace',
  email: 'ada@example.com',
  phone: '9876543210',
  location: 'Bengaluru',
  headline: 'Backend Engineer',
  summary: '',
  yearsExperience: 3,
  skills: ['TypeScript', 'Node.js', 'PostgreSQL'],
  links: ['https://linkedin.com/in/ada', 'https://github.com/ada'],
  experience: [{ company: 'Acme', title: 'Engineer', start: '2022', end: 'now', bullets: ['Built Node APIs'] }],
  education: [{ school: 'IIT', degree: 'B.Tech', end: '2021' }],
  answers: { 'Notice period': '30 days (actual 90)', 'Work authorization': 'Yes' },
  targetRoles: ['Backend Engineer'],
};

describe('buildDomFormPlan', () => {
  it('maps standard DOM fields, skips passwords/disabled controls, and batches custom questions', async () => {
    const pageText = [
      'URL: https://jobs.lever.co/acme/123/apply',
      'Title: Backend Engineer (Bengaluru) at Acme Corp',
      'r1 input "First Name" required',
      'r2 input "Last Name" required',
      'r3 input[email] "Email" required',
      'r4 input[tel] "Phone" required',
      'r5 input[file] "Resume/CV" required',
      'r6 input "LinkedIn URL"',
      'r7 select "Work authorization in India?" options: Select... | Yes | No required',
      'r8 input[combobox] "Will you require sponsorship?" required',
      'r9 input[checkbox] "I agree to the privacy policy" [ ] required',
      'r10 input[password] "Account password" required',
      'r11 input "Already filled" = "existing" required',
      'r12 input "Read only" disabled required',
      'r13 textarea "Describe your Node.js backend work" required',
      'r14 textarea "Tell us about your Rust OS kernel experience" required',
    ].join('\n');

    let llmCalls = 0;
    const llm = {
      json: async () => {
        llmCalls++;
        return {
          answers: [
            { index: 0, kind: 'have', answer: 'I built backend Node.js services at Acme.', honest: '', stretch: '' },
            { index: 1, kind: 'have', answer: 'I wrote Rust kernels.', honest: 'No Rust kernel work yet.', stretch: 'Strong systems fundamentals in Node.' },
          ],
        };
      },
    } as unknown as RoleLlm;

    const plan = await buildDomFormPlan(pageText, profile, llm);
    expect(llmCalls).toBe(1);
    expect(plan.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ selector: '[data-asterick-ref="r1"]', value: 'Ada', kind: 'text' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r2"]', value: 'Lovelace', kind: 'text' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r3"]', value: 'ada@example.com', kind: 'text' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r4"]', value: '+919876543210', kind: 'text' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r5"]', value: 'resume', kind: 'file' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r6"]', value: 'https://linkedin.com/in/ada', kind: 'text' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r7"]', value: 'Yes', kind: 'text' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r8"]', value: 'No', kind: 'select' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r9"]', value: true, kind: 'check' }),
      expect.objectContaining({ selector: '[data-asterick-ref="r13"]', value: 'I built backend Node.js services at Acme.', kind: 'text', source: 'llm' }),
    ]));
    // Anti-overclaiming guard downgrades missing "Rust" tech to needsUser rather than filling automatically.
    expect(plan.needsUser).toEqual([
      expect.objectContaining({ label: 'Tell us about your Rust OS kernel experience', honest: 'No Rust kernel work yet.' }),
    ]);
    // Skipped password, disabled, and already-filled fields.
    expect(plan.fields.some(item => item.selector.includes('r10') || item.selector.includes('r11') || item.selector.includes('r12'))).toBe(false);
  });
});

describe('selectBrowserTools', () => {
  const skills = { index: async () => '', get: async () => undefined } as unknown as SkillLibrary;
  const all = browserTools({ bridge: async () => ({ text: '' }), skills, mode: 'SUPERVISED', profile });

  it('chooses autofill_form on Lever and hides fill_credential until login UI appears', () => {
    const names = selectBrowserTools([{ role: 'user', content: 'Apply to https://jobs.lever.co/acme/1' }], all).map(tool => tool.name);
    expect(names).toContain('autofill_form');
    expect(names).not.toContain('greenhouse_autofill');
    expect(names).not.toContain('fill_credential');

    const withLogin = selectBrowserTools([
      { role: 'user', content: 'Apply to https://jobs.lever.co/acme/1' },
      { role: 'tool', tool_call_id: '1', name: 'read_page', content: 'URL: https://jobs.lever.co/login\nr1 input[password] "Password"' },
    ], all).map(tool => tool.name);
    expect(withLogin).toContain('fill_credential');
  });

  it('chooses greenhouse_autofill on Greenhouse and omits autofill_form', () => {
    const names = selectBrowserTools([{ role: 'user', content: 'Apply to https://job-boards.greenhouse.io/acme/jobs/42' }], all).map(tool => tool.name);
    expect(names).toContain('greenhouse_autofill');
    expect(names).not.toContain('autofill_form');
  });
});

describe('TrajectoryLog serialization', () => {
  it('allows immediate rating right after record without NOT_FOUND race', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asterick-traj-'));
    const log = new TrajectoryLog(join(dir, 'trajectories.jsonl'));
    const slowRecord = log.record({ id: 'run-1', kind: 'chat', outcome: 'unknown', model: 'test', system: 'sys', messages: [], tools: [] });
    const rate = log.rate('run-1', 'good', 'clean');
    await Promise.all([slowRecord, rate]);
    expect(await rate).toBe(true);
  });
});
