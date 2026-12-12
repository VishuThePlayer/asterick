import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, resetFake } from './fake-chrome';

vi.mock('wxt/browser', async () => ({ browser: (await import('./fake-chrome')).fake }));

const tabs = await import('./agent-tabs');

beforeEach(resetFake);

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
