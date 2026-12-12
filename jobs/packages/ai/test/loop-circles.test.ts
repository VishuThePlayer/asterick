import { describe, expect, it } from 'vitest';
import { runToolLoop, type GroqResponse, type RoleLlm } from '../src/index.js';

let turn = 0;
const reply = (name: string, args: string): GroqResponse => ({
  id: 'x', model: 'm', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: `c${++turn}`, type: 'function', function: { name, arguments: args } }] } }],
});
/** A model that clicks Back, then Next, then Back… forever, with a page read in between. */
const circlingLlm = (): RoleLlm => {
  let step = 0;
  return { role: 'browser_agent', vision: false, lastProvider: () => null, json: async () => { throw new Error('unused'); },
    chat: async () => { const phase = step++ % 4; return phase === 0 ? reply('click', '{"ref":"r19"}') : phase === 2 ? reply('click', '{"ref":"r14"}') : reply('read_page', '{}'); } };
};
const tools = [
  { name: 'click', description: '', parameters: {}, run: async () => ({ text: 'Clicked.' }) },
  { name: 'read_page', description: '', parameters: {}, run: async () => ({ text: 'page' }) },
];

describe('going in circles', () => {
  it('warns after 6 alternating actions and stops after 10 instead of burning every step', async () => {
    const result = await runToolLoop({ llm: circlingLlm(), system: 's', messages: [{ role: 'user', content: 'apply' }], tools, maxSteps: 60, maxTokens: 10 });
    expect(result.finalText).toMatch(/blocked/);
    expect(result.steps).toBeLessThan(25);
    const warned = result.messages.some(message => message.role === 'tool' && /going in circles/.test(message.content));
    expect(warned).toBe(true);
  });
});

describe('invalid tool names', () => {
  it('retries after Groq rejects a made-up tool name, and lists the real tools', async () => {
    let calls = 0;
    const seen: string[] = [];
    const llm: RoleLlm = { role: 'browser_agent', vision: false, lastProvider: () => null, json: async () => { throw new Error('unused'); },
      chat: async request => {
        calls++;
        const last = request.messages.at(-1);
        if (last && typeof last.content === 'string') seen.push(last.content);
        if (calls === 1) throw new Error(`Groq 400: {"error":{"message":"tool call validation failed: attempted to call tool 'selectcondition' which was not in request.tools","type":"invalid_request_error"}}`);
        return { id: 'x', model: 'm', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }] };
      } };
    const result = await runToolLoop({ llm, system: 's', messages: [{ role: 'user', content: 'go' }], tools, maxSteps: 5, maxTokens: 10 });
    expect(result.finalText).toBe('done');
    expect(seen.some(text => /no tool called "selectcondition"/.test(text) && /click/.test(text) && /read_page/.test(text))).toBe(true);
  });
});
