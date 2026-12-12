import { describe, expect, it } from 'vitest';
import { PAGE_DIFF_PREFIX } from '@asterick/shared';
import { compactHistory, describeMissing, runToolLoop, type GroqMessage, type GroqResponse, type RoleLlm } from '../src/index.js';

const pageRead = (url: string, count: number): GroqMessage => ({ role: 'tool', tool_call_id: url, name: 'read_page', content: [`URL: ${url}`, 'Title: T', ...Array.from({ length: count }, (_, index) => `r${index + 1} input "Field ${index + 1}" ${'x'.repeat(40)}`)].join('\n') });

describe('compactHistory page reads', () => {
  it('collapses older full page reads to one line and keeps the newest whole', () => {
    const messages: GroqMessage[] = [
      pageRead('https://a.test/1', 30),
      { role: 'tool', tool_call_id: 'c', name: 'click', content: 'Clicked.' },
      pageRead('https://a.test/2', 30),
      { role: 'tool', tool_call_id: 'd', name: 'click', content: 'Clicked.' },
      { role: 'tool', tool_call_id: 'e', name: 'click', content: 'Clicked.' },
      { role: 'tool', tool_call_id: 'f', name: 'click', content: 'Clicked.' },
    ];
    const out = compactHistory(messages, 1, 100);
    expect(out[0]).toMatchObject({ content: '[earlier page read: https://a.test/1, 30 elements]' });
    // Newest full read survives even though it is older than the 3 most recent tool outputs.
    expect((out[2] as { content: string }).content).toBe((messages[2] as { content: string }).content);
  });

  it('keeps "same page" diffs that follow the newest full read', () => {
    const diff: GroqMessage = { role: 'tool', tool_call_id: 'x', name: 'read_page', content: `${PAGE_DIFF_PREFIX} 1 lines changed, 40 unchanged (not repeated):\n${'r5 input "A" = "'.padEnd(300, 'z')}"` };
    const out = compactHistory([pageRead('https://a.test/1', 30), diff, { role: 'tool', tool_call_id: 'a', name: 'click', content: 'ok' }, { role: 'tool', tool_call_id: 'b', name: 'click', content: 'ok' }, { role: 'tool', tool_call_id: 'c', name: 'click', content: 'ok' }], 1, 100);
    expect((out[0] as { content: string }).content).toMatch(/^URL: /);
    expect(out[1]).toEqual(diff);
  });
});

describe('malformed tool call recovery', () => {
  const okReply: GroqResponse = { id: 'x', model: 'm', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }] };

  it('names the missing parameter and retries without streaming', async () => {
    const calls: Array<{ streamed: boolean; lastUser: string }> = [];
    const llm: RoleLlm = {
      role: 'browser_agent', vision: false, lastProvider: () => null, json: async () => { throw new Error('unused'); },
      chat: async (request, options) => {
        calls.push({ streamed: Boolean(options?.stream), lastUser: String([...request.messages].reverse().find(message => message.role === 'user')?.content ?? '') });
        if (calls.length === 1) throw new Error(`Groq 400: tool_use_failed: parameters for tool upload_resume did not match schema: missing properties: ['ref']`);
        return okReply;
      },
    };
    const events: string[] = [];
    const result = await runToolLoop({ llm, system: 's', messages: [{ role: 'user', content: 'go' }], tools: [], maxSteps: 5, maxTokens: 10, onEvent: event => events.push(event.type) });
    expect(result.finalText).toBe('done');
    expect(calls[0]?.streamed).toBe(true);
    expect(calls[1]?.streamed).toBe(false);
    expect(calls[1]?.lastUser).toMatch(/upload_resume was missing the required parameter: ref/);
    expect(events).toContain('text_reset');
  });

  it('describeMissing handles JSON-escaped names and unknown errors', () => {
    expect(describeMissing('parameters for tool click did not match schema: missing properties: \\"intent\\", \\"ref\\"')).toMatch(/click was missing the required parameters: intent, ref/);
    expect(describeMissing('something else')).toBe('');
  });
});
