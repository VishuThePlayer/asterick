import { describe, expect, it } from 'vitest';
import type { RunEvent } from './api';
import { applyRunEvent, callsOf, newLive, type Live } from './chat-events';

let seq = 0;
const event = (partial: object) => ({ seq: seq++, at: '2026-01-01T00:00:00Z', ...partial }) as RunEvent;
const run = (events: RunEvent[]): Live => events.reduce(applyRunEvent, newLive('run-1'));
const texts = (state: Live) => state.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []);

describe('applyRunEvent', () => {
  it('appends deltas to the block of the same message', () => {
    const state = run([event({ type: 'text_delta', messageId: 'a', delta: 'Hel' }), event({ type: 'text_delta', messageId: 'a', delta: 'lo' })]);
    expect(texts(state)).toEqual(['Hello']);
  });

  it('replaces the text when a delta is marked full', () => {
    const state = run([event({ type: 'text_delta', messageId: 'a', delta: 'Hel' }), event({ type: 'text_delta', messageId: 'a', delta: 'Hello wor', full: true })]);
    expect(texts(state)).toEqual(['Hello wor']);
  });

  it('removes a reset reply', () => {
    const state = run([event({ type: 'text_delta', messageId: 'a', delta: 'oops' }), event({ type: 'text_reset', messageId: 'a' })]);
    expect(state.blocks).toEqual([]);
  });

  it('finishes a streamed reply without duplicating it', () => {
    const state = run([event({ type: 'text_delta', messageId: 'a', delta: 'Hi' }), event({ type: 'text', messageId: 'a', text: 'Hi there' })]);
    expect(texts(state)).toEqual(['Hi there']);
    expect(state.blocks[0]).toMatchObject({ finished: true });
  });

  it('creates the block when a finished text arrives first, and keeps old servers working', () => {
    expect(texts(run([event({ type: 'text', messageId: 'b', text: 'Whole' })]))).toEqual(['Whole']);
    expect(texts(run([event({ type: 'text', text: 'Plain' })]))).toEqual(['Plain']);
  });

  it('moves a tool from preparing to running to done in one row', () => {
    const start = run([event({ type: 'tool_call_start', id: 't1', name: 'search_jobs' })]);
    expect(callsOf(start.blocks)).toMatchObject([{ id: 't1', status: 'preparing' }]);
    const running = applyRunEvent(start, event({ type: 'tool_call', id: 't1', name: 'search_jobs', args: { query: 'x' } }));
    expect(callsOf(running.blocks)).toMatchObject([{ status: 'running', args: { query: 'x' } }]);
    const done = applyRunEvent(running, event({ type: 'tool_result', id: 't1', name: 'search_jobs', ok: true, text: 'ok', hasImage: false }));
    expect(callsOf(done.blocks)).toMatchObject([{ status: 'ok', output: 'ok', args: { query: 'x' } }]);
    expect(done.blocks).toHaveLength(1);
  });

  it('ignores an event whose seq was already applied', () => {
    const delta = event({ type: 'text_delta', messageId: 'a', delta: 'Hi' });
    const once = applyRunEvent(newLive('run-1'), delta);
    expect(applyRunEvent(once, delta)).toBe(once);
    expect(texts(once)).toEqual(['Hi']);
  });
});
