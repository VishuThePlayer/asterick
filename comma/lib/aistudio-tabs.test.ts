// One tab budget for both Google sites (docs/design/aistudio-swap-plan.md 1.1 step 4): AI Studio's tab owner is of
// TabKind 'gemini', so Gemini web and AI Studio together hold at most GEMINI_MAX tabs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFake } from './fake-chrome';
import { aiOwner } from './aistudio-rules';

vi.mock('wxt/browser', async () => ({ browser: (await import('./fake-chrome')).fake }));

const tabs = await import('./agent-tabs');

beforeEach(() => { resetFake(); tabs.setOpenTabLimit(); tabs.enableTabCleanup(); tabs.forgetActivity(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the AI Studio tab shares Gemini\'s places', () => {
  it('an aistudio owner takes a Gemini lease, and with Gemini\'s tab open no third Gemini-kind place is left', async () => {
    expect(aiOwner(0)).toBe('aistudio:shared:0');
    await tabs.openTab('gemini-web:shared:0', 'https://gemini.google.com/u/1/app', 'gemini web');
    await tabs.openTab(aiOwner(0), 'https://aistudio.google.com/u/1/prompts/new_chat?model=gemini-4-neon', 'ai studio');
    expect(await tabs.tabBudget.tryLease('gemini', 'gemini-web:shared:1')).toBeNull();
    // The owner that already has its tab gets its lease (it takes no new place).
    const own = await tabs.tabBudget.tryLease('gemini', aiOwner(0));
    expect(own).not.toBeNull();
    own!();
  });
});
