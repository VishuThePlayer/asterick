import { beforeEach, describe, expect, it, vi } from 'vitest';

const store: Record<string, unknown> = {};
const listeners = new Set<(changes: Record<string, { newValue?: unknown }>, area: string) => void>();
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: store[key] }),
        set: async (items: Record<string, unknown>) => {
          Object.assign(store, items);
          for (const listener of listeners) listener(Object.fromEntries(Object.keys(items).map(key => [key, { newValue: items[key] }])), 'local');
        },
      },
      onChanged: { addListener: (listener: never) => listeners.add(listener), removeListener: (listener: never) => listeners.delete(listener) },
    },
  },
}));

const { allowOnce, approveSubmit, closeRequest, readRequests } = await import('./requests');

const pending = async () => (await readRequests()).find(request => request.kind === 'submit');
const answerSoon = (answer: (id: string) => Promise<unknown>) => setTimeout(async () => { const request = await pending(); if (request) await answer(request.id); }, 10);

describe('a submit from an outside caller waits for the user', () => {
  beforeEach(() => { for (const key of Object.keys(store)) delete store[key]; });

  it('goes through once the user allows it, and the approval is spent', async () => {
    answerSoon(allowOnce);
    expect(await approveSubmit('caller:x', 'a.com', 'Send')).toBe(true);
    expect(await pending()).toBeUndefined();
  });

  it('is refused when the user denies it', async () => {
    answerSoon(closeRequest);
    expect(await approveSubmit('caller:x', 'a.com', 'Send')).toBe(false);
  });

  it('is refused after 40 s, and a late approval is kept for the retry', async () => {
    vi.useFakeTimers();
    const first = approveSubmit('caller:x', 'a.com', 'Send');
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await first).toBe(false);
    vi.useRealTimers();
    await allowOnce((await pending())!.id);
    expect(await approveSubmit('caller:x', 'a.com', 'Send')).toBe(true);
    expect(await pending()).toBeUndefined();
  });
});
