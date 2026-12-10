import { describe, expect, it } from 'vitest';
import { playbookAppender } from '../src/browser-agent.js';

const skill = (name: string, body: string) => ({ name, description: '', appliesTo: ['linkedin.com'], body });
const skills = { forHost: async (host: string) => host.endsWith('linkedin.com') ? [skill('linkedin-referral', 'REFERRAL'), skill('linkedin-easy-apply', 'EASY')] : [] };

describe('playbookAppender', () => {
  it('appends the apply playbook once per host, never the others', async () => {
    const append = playbookAppender(skills);
    const first = await append({ text: 'URL: https://www.linkedin.com/jobs/view/1\nTitle: x' });
    expect(first.text).toContain('PLAYBOOK for www.linkedin.com (follow it):\nEASY');
    expect(first.text).not.toContain('REFERRAL');
    const second = await append({ text: 'Now at https://www.linkedin.com/jobs/view/2 — "x"' });
    expect(second.text).not.toContain('PLAYBOOK');
  });
  it('ignores hosts without an apply playbook and errors', async () => {
    const append = playbookAppender(skills);
    expect((await append({ text: 'URL: https://example.com/\nTitle: x' })).text).not.toContain('PLAYBOOK');
    expect((await append({ text: 'URL: https://www.linkedin.com/', isError: true })).text).not.toContain('PLAYBOOK');
  });
});
