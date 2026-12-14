import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, fakeTabs, realism, replaceTabId, resetFake, userTab } from './fake-chrome';

vi.mock('wxt/browser', async () => ({ browser: (await import('./fake-chrome')).fake }));

const tabs = await import('./agent-tabs');

beforeEach(() => { resetFake(); tabs.setOpenTabLimit(); });

const open = async (owner: string, url: string, purpose = 'work') => tabs.openTab(owner, url, purpose);

describe('tab ownership', () => {
  it('marks every tab Comma opens, and a temp search tab can never become anyone\'s current tab', async () => {
    const mine = await open('caller:whatsapp', 'https://web.whatsapp.com/');
    const temp = await tabs.createTab('https://html.duckduckgo.com/html/?q=x', { temp: true });
    expect(tabs.isExtensionMade(temp)).toBe(true);
    await expect(tabs.rememberTab(temp, 'opened by click', 'caller:whatsapp')).rejects.toThrow(/temporary/);
    await fake.tabs.remove(temp);
    // The other client's tab list and current tab are untouched, and nothing is reopened at the search address.
    expect((await tabs.listTabs('caller:whatsapp')).map(tab => [tab.key, tab.current])).toEqual([[mine.key, true]]);
    expect(await tabs.runTab('caller:whatsapp')).toBe(mine.tabId);
    expect(await tabs.listTabs('caller:search')).toEqual([]);
  });

  it('keeps one owner\'s tabs apart from another\'s, and refuses a key it does not own', async () => {
    const a = await open('caller:a', 'https://a.example/');
    const b = await open('caller:b', 'https://b.example/');
    expect(await tabs.ownsTab(a.key, 'caller:a')).toBe(true);
    expect(await tabs.ownsTab(a.key, 'caller:b')).toBe(false);
    await expect(tabs.closeOwned(a.key, 'caller:b')).rejects.toThrow(/No agent tab/);
    expect(await tabs.runTab('caller:a')).toBe(a.tabId);
    expect(await tabs.runTab('caller:b')).toBe(b.tabId);
  });

  it('falls back to the earlier tab when a tab opened by a click is gone, instead of reopening it', async () => {
    const first = await open('caller:a', 'https://a.example/inbox');
    const second = await tabs.openTab('caller:a', 'https://a.example/popup', 'opened by click');
    expect(await tabs.runTab('caller:a')).toBe(second.tabId);
    await fake.tabs.remove(second.tabId as number);
    expect(await tabs.runTab('caller:a')).toBe(first.tabId);
    const listed = await tabs.listTabs('caller:a');
    expect(listed.find(tab => tab.key === first.key)?.current).toBe(true);
  });

  it('reopens a closed tab of its own work as before when there is nothing earlier', async () => {
    const only = await open('caller:a', 'https://a.example/');
    await fake.tabs.remove(only.tabId as number);
    const again = await tabs.runTab('caller:a');
    expect(again).not.toBe(only.tabId);
    expect((await fake.tabs.get(again)).url).toBe('https://a.example/');
  });

  it('closes an owned tab by key and drops it from the current stack', async () => {
    const first = await open('caller:a', 'https://a.example/1');
    const second = await open('caller:a', 'https://a.example/2');
    await tabs.closeOwned(second.key, 'caller:a');
    expect(await tabs.runTab('caller:a')).toBe(first.tabId);
  });
});

describe('no tab leaks', () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const gemini = (url: string) => url.startsWith('https://gemini.google.com/');
  const slot = 'gemini-web:shared:0';
  const later = () => vi.setSystemTime(Date.now() + 5 * 60_000);
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); tabs.enableTabCleanup(); });
  afterEach(() => { vi.useRealTimers(); });

  it('stores the address of a tab that is still loading (Chrome gives only a pendingUrl)', async () => {
    realism.pendingUrls = true;
    const entry = await tabs.openTab(slot, 'https://gemini.google.com/u/1/app', 'gemini web');
    expect(entry.url).toBe('https://gemini.google.com/u/1/app');
    expect((await tabs.listTabs(slot))[0]?.url).toBe('https://gemini.google.com/u/1/app');
  });

  it('a Gemini slot reuses its one tab, whatever page it is on, and closes extra copies', async () => {
    expect(await tabs.reuseTab(slot, gemini, 'gemini web')).toBeNull();
    const first = await tabs.openTab(slot, 'https://gemini.google.com/u/1/app', 'gemini web');
    const extra = await tabs.openTab(slot, 'https://gemini.google.com/u/1/app', 'gemini web');
    await fake.tabs.update(first.tabId as number, { url: 'https://accounts.google.com/signin' });
    const reused = await tabs.reuseTab(slot, gemini, 'gemini web');
    expect([first.tabId, extra.tabId]).toContain(reused);
    expect(fakeTabs()).toHaveLength(1);
    expect(await tabs.reuseTab(slot, gemini, 'gemini web')).toBe(reused);
    expect(fakeTabs()).toHaveLength(1);
  });

  it('a slot adopts a forgotten Gemini tab in the Comma group instead of opening another', async () => {
    const lost = await tabs.openTab('caller:relay', 'https://gemini.google.com/u/1/app', 'gemini web');
    await flush();
    await tabs.forgetTab(lost.key);
    later();
    expect(await tabs.reuseTab(slot, gemini, 'gemini web')).toBe(lost.tabId);
    expect((await tabs.listTabs(slot)).map(tab => tab.tabId)).toEqual([lost.tabId]);
  });

  it('pruning keeps current and busy tabs and drops the oldest', () => {
    const tab = (key: string, runId: string, lastUsed: string) => ({ key, tabId: 1, url: '', title: '', purpose: '', lastUsed, runId, runTitle: '' });
    const list = [tab('a', 'r1', '2026-01-01'), tab('b', 'r2', '2026-01-02'), tab('c', 'r3', '2026-01-03'), tab('d', 'r4', '2026-01-04')];
    const { kept, dropped } = tabs.pruneTabs(list, { r1: ['a'] }, new Set(['r2']), 3);
    expect(kept.map(item => item.key).sort()).toEqual(['a', 'b', 'd']);
    expect(dropped.map(item => item.key)).toEqual(['c']);
  });

  it('a pruned tab Comma opened is closed, not left behind; an adopted user tab stays open', async () => {
    const user = userTab('https://mail.example/');
    await tabs.rememberTab(user.id, 'active tab', 'caller:a');
    // Many tabs at once only to reach the registry's size (the 4-tab limit is tested in tab-cap.test.ts).
    tabs.setOpenTabLimit(100);
    const opened = [];
    for (let index = 0; index < 30; index += 1) { later(); opened.push(await tabs.openTab('caller:a', `https://x.com/p${index}`, 'X reader')); }
    expect((await tabs.listTabs()).length).toBe(25);
    const open = new Set(fakeTabs().map(tab => tab.id));
    expect(open.has(user.id)).toBe(true);
    expect(opened.slice(0, 5).some(tab => open.has(tab.tabId as number))).toBe(false);
    expect(opened.slice(5).every(tab => open.has(tab.tabId as number))).toBe(true);
  });

  it('never prunes the tabs of an owner with a call running', () => {
    const tab = (key: string, runId: string, lastUsed: string) => ({ key, tabId: 1, url: '', title: '', purpose: '', lastUsed, runId, runTitle: '' });
    const { kept } = tabs.pruneTabs([tab('a', 'r1', '2026-01-01'), tab('b', 'r2', '2026-01-02')], {}, new Set(['r1']), 1);
    expect(kept.map(item => item.key)).toEqual(['a']);
  });

  it('decides orphans safely: adopt into a free slot, close Comma\'s own, keep the user\'s, close plain duplicates, skip the focused tab', () => {
    const plan = tabs.planOrphans([
      { id: 1, url: 'https://gemini.google.com/u/1/app' },
      { id: 2, url: 'https://gemini.google.com/u/1/app' },
      { id: 3, url: 'https://x.com/a' },
      { id: 4, url: 'https://mine.example/' },
      { id: 5, url: 'https://x.com/known' },
      { id: 6, url: 'https://x.com/b', active: true },
    ], { made: new Set([3, 6]), others: new Set(['https://x.com/known']), freeSlots: [slot], isSlotTab: gemini });
    expect(plan.adopt).toEqual([{ id: 1, owner: slot }]);
    expect(plan.close.sort()).toEqual([2, 3, 5]);
  });

  it('sweeps the Comma group: forgotten tabs are closed, the user\'s tabs outside the group and busy slots are untouched', async () => {
    const outside = userTab('https://x.com/home');
    const known = await tabs.openTab('caller:asterick-auto', 'https://x.com/replies', 'X reader');
    const orphan = await tabs.openTab('caller:gone', 'https://x.com/replies', 'X reader');
    const geminiOrphan = await tabs.openTab('caller:gone2', 'https://gemini.google.com/u/1/app', 'gemini web');
    await flush();
    await tabs.forgetTab(orphan.key);
    await tabs.forgetTab(geminiOrphan.key);
    later();
    // The known tab was just used, so it is not idle.
    await tabs.touchTab(known.tabId as number);
    const idle = tabs.markBusy(slot);
    const swept = await tabs.sweepOrphans({ owners: [slot], isSlotTab: gemini, purpose: 'gemini web' });
    idle();
    expect(swept).toEqual({ adopted: 0, closed: 2, idle: 0 });
    expect(fakeTabs().map(tab => tab.id).sort()).toEqual([outside.id, known.tabId].sort());
  });

  it('follows a tab Chrome gave a new id, instead of opening a second copy', async () => {
    const mine = await tabs.openTab('caller:asterick-auto', 'https://x.com/replies', 'X reader');
    const id = replaceTabId(mine.tabId as number);
    await flush(); await flush();
    expect(await tabs.runTab('caller:asterick-auto')).toBe(id);
    expect(fakeTabs()).toHaveLength(1);
  });
});
