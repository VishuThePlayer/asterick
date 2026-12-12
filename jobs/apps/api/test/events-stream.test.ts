import { describe, expect, it } from 'vitest';
import { Run } from '../src/runs.js';

describe('run event history', () => {
  it('keeps one stored entry per streamed reply while subscribers get every delta', () => {
    const run = new Run('browser_agent', 'test');
    const live: string[] = [];
    run.subscribe(event => { if (event.type === 'text_delta') live.push(event.delta); });
    run.emit({ type: 'tool_call', id: 'a', name: 'search_jobs', args: {} });
    for (const piece of ['Hel', 'lo ', 'there']) run.emit({ type: 'text_delta', messageId: 'm1', delta: piece });
    run.emit({ type: 'text_delta', messageId: 'm2', delta: 'Next' });

    expect(live).toEqual(['Hel', 'lo ', 'there', 'Next']);
    const stored = run.events.filter(event => event.type === 'text_delta');
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({ messageId: 'm1', delta: 'Hello there', full: true, seq: 3 });
    expect(stored[1]).toMatchObject({ messageId: 'm2', delta: 'Next', full: true });
  });

  it('a client that reconnects mid-reply gets the whole text so far', () => {
    const run = new Run('browser_agent', 'test');
    for (const piece of ['one ', 'two ', 'three']) run.emit({ type: 'text_delta', messageId: 'm1', delta: piece });
    // The client had received seq 0 and 1, so it asks from 2.
    const replay = run.events.filter(event => event.seq >= 2);
    expect(replay).toHaveLength(1);
    expect(replay[0]).toMatchObject({ delta: 'one two three', full: true });
  });
});
