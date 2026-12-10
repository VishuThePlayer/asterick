import { describe, expect, it } from 'vitest';
import { browserTools, redactSecret, runToolLoop, type GroqResponse, type RoleLlm, type SkillLibrary, type ToolOutput } from '../src/index.js';

const reply = (calls: Array<{ id: string; name: string }>): GroqResponse => ({
  id: 'x', model: 'm', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: '{}' } })) } }],
});
const fakeLlm = (chat: RoleLlm['chat']): RoleLlm => ({ role: 'chat', vision: false, lastProvider: () => null, chat, json: async () => { throw new Error('unused'); } });

describe('runToolLoop abort handling', () => {
  it('does not execute tool calls returned after Stop was pressed', async () => {
    const controller = new AbortController();
    let ran = 0;
    const result = await runToolLoop({
      llm: fakeLlm(async () => { controller.abort(); return reply([{ id: 'c1', name: 'click' }]); }),
      system: 's', messages: [{ role: 'user', content: 'go' }], maxSteps: 3, maxTokens: 10, signal: controller.signal,
      tools: [{ name: 'click', description: '', parameters: {}, run: async () => { ran++; return { text: 'clicked' }; } }],
    });
    expect(ran).toBe(0);
    expect(result.stopped).toBe('aborted');
  });

  it('skips the rest of a parallel batch after Stop but keeps tool_call/tool pairing', async () => {
    const controller = new AbortController();
    let ran = 0;
    const result = await runToolLoop({
      llm: fakeLlm(async () => reply([{ id: 'a', name: 't' }, { id: 'b', name: 't' }])),
      system: 's', messages: [{ role: 'user', content: 'go' }], maxSteps: 3, maxTokens: 10, signal: controller.signal,
      tools: [{ name: 't', description: '', parameters: {}, run: async () => { ran++; controller.abort(); return { text: 'ok' }; } }],
    });
    expect(ran).toBe(1);
    expect(result.stopped).toBe('aborted');
    const toolIds = result.messages.filter(message => message.role === 'tool').map(message => (message as { tool_call_id: string }).tool_call_id);
    expect(toolIds).toEqual(['a', 'b']);
  });

  it('returns aborted (not an error) when the in-flight model call is cancelled', async () => {
    const controller = new AbortController();
    const result = await runToolLoop({
      llm: fakeLlm(async (_request, options) => new Promise((_resolve, reject) => { options?.signal?.addEventListener('abort', () => reject(new Error('aborted'))); controller.abort(); })),
      system: 's', messages: [{ role: 'user', content: 'go' }], tools: [], maxSteps: 3, maxTokens: 10, signal: controller.signal,
    });
    expect(result.stopped).toBe('aborted');
  });
});

describe('fill_credential', () => {
  const skills = { index: async () => '', get: async () => undefined } as unknown as SkillLibrary;
  const setup = (pageUrl: string, formInput: (args: Record<string, unknown>) => ToolOutput) => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const tools = browserTools({
      mode: 'AUTONOMOUS', skills,
      bridge: async (tool, args) => { calls.push({ tool, args }); return tool === 'read_page' ? { text: `URL: ${pageUrl}\nTitle: x` } : formInput(args); },
      credentials: { get: async host => host === 'mybank.com' || host === 'jobs.acme.com' ? { username: 'me', password: 'hunter2-secret' } : null, save: async () => undefined, askSecret: async () => '' },
    });
    return { tool: tools.find(item => item.name === 'fill_credential')!, calls };
  };

  it('refuses to fill a login for a different site than the open page', async () => {
    const { tool, calls } = setup('https://evil.example/login', () => ({ text: 'ok' }));
    const output = await tool.run({ ref: 'r1', site: 'mybank.com', kind: 'password' }, {});
    expect(output.isError).toBe(true);
    expect(calls.some(call => call.tool === 'form_input')).toBe(false);
  });

  it('never echoes the secret back from an extension error', async () => {
    const { tool } = setup('https://jobs.acme.com/apply', args => ({ text: `No option matching "${String(args.value)}".`, isError: true }));
    const output = await tool.run({ ref: 'r1', site: 'jobs.acme.com', kind: 'password' }, {});
    expect(output.text).not.toContain('hunter2-secret');
    expect(output.isError).toBe(true);
  });

  it('redactSecret strips case variants', () => {
    expect(redactSecret('x Hunter2 hunter2 y', 'Hunter2')).toBe('x (hidden) (hidden) y');
  });
});

import { unbackedClaims } from '../src/chat-agent.js';
describe('claim checker', () => {
  it('flags an apply claim with no apply_with_browser call', () => {
    expect(unbackedClaims('**Launching the browser assistant to start the New Relic application.**', new Set(['list_jobs']))).toEqual(['apply/launch agent']);
    expect(unbackedClaims('Launching the browser agent now.', new Set(['apply_with_browser']))).toEqual([]);
    expect(unbackedClaims('I can start the browser agent if you want.', new Set())).toEqual([]);
  });
});
