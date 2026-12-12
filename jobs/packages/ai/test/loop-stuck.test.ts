import { describe, expect, it } from 'vitest';
import { runToolLoop, type GroqResponse, type RoleLlm } from '../src/index.js';

let n = 0;
const scrollReply = (): GroqResponse => ({
  id: 'x', model: 'm', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: 'Let me scroll down to find the form.', tool_calls: [{ id: `c${++n}`, type: 'function', function: { name: 'scroll', arguments: '{"direction":"down"}' } }] } }],
});
const fakeLlm = (): RoleLlm => ({ role: 'browser_agent', vision: false, lastProvider: () => null, chat: async () => scrollReply(), json: async () => { throw new Error('unused'); } });
const tools = [{ name: 'scroll', description: '', parameters: {}, run: async () => ({ text: 'Scrolled.' }) }];

describe('stuck detection', () => {
  it('nudges, then asks the user, and stops when the user says skip', async () => {
    const questions: string[] = [];
    const result = await runToolLoop({ llm: fakeLlm(), system: 's', messages: [{ role: 'user', content: 'apply' }], tools, maxSteps: 40, maxTokens: 10,
      askUser: async question => { questions.push(question); return '2'; } });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatch(/stuck/i);
    expect(result.finalText).toMatch(/blocked/);
    expect(result.steps).toBeLessThan(15);
  });

  it('without a user, gives up instead of burning every step', async () => {
    const result = await runToolLoop({ llm: fakeLlm(), system: 's', messages: [{ role: 'user', content: 'apply' }], tools, maxSteps: 40, maxTokens: 10 });
    expect(result.finalText).toMatch(/blocked/);
    expect(result.steps).toBeLessThan(20);
  });
});
