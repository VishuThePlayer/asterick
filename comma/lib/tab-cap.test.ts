// The tab rule (2026-12-14): at most 4 tabs Comma opened are open at once, every owner together; a 5th waits in a
// queue; tabs close when their work is done; the user's own, chosen, focused and mid-call tabs are never closed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, fakeTabs, resetFake, scriptRunner, userTab } from './fake-chrome';

vi.mock('wxt/browser', async () => ({ browser: (await import('./fake-chrome')).fake }));

const tabs = await import('./agent-tabs');

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const openIds = () => fakeTabs().map(tab => tab.id);
const slot = 'gemini-web:shared:0';
const gemini = (url: string) => url.startsWith('https://gemini.google.com/');
const sweep = (now = Date.now()) => tabs.sweepOrphans({ owners: [slot], isSlotTab: gemini, purpose: 'gemini web', now });

beforeEach(() => { resetFake(); tabs.setOpenTabLimit(); tabs.enableTabCleanup(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('at most 4 Comma tabs at once', () => {
  it('a 5th open waits in the queue until one closes, then opens; Gemini, temp and every owner count together', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await tabs.openTab('caller:a', 'https://a.example/', 'work');
    await tabs.openTab('run-1', 'https://b.example/', 'work');
    const geminiTab = await tabs.openTab(slot, 'https://gemini.google.com/u/1/app', 'gemini web');
    const temp = await tabs.createTab('https://html.duckduckgo.com/html/?q=x', { temp: true });
    // The user's own tabs never count.
    for (let index = 0; index < 5; index += 1) userTab(`https://mine.example/${index}`);
    let fifth: number | null = null;
    const waiting = tabs.openTab('caller:b', 'https://c.example/', 'work').then(entry => { fifth = entry.tabId; });
    await vi.waitFor(() => expect(tabs.tabsWaiting()).toBe(1));
    expect(fifth).toBeNull();
    expect(info).toHaveBeenCalledWith(expect.stringContaining(tabs.waitingText(4)));
    await fake.tabs.remove(temp);
    await waiting;
    expect(fifth).not.toBeNull();
    expect(tabs.tabsWaiting()).toBe(0);
    expect(openIds()).toContain(geminiTab.tabId);
    expect(openIds()).not.toContain(temp);
  });

  it('serves the queue in order, and a waiter gives up with a clear "waiting for a free tab" error', async () => {
    tabs.setOpenTabLimit(1);
    const first = await tabs.openTab('caller:a', 'https://a.example/', 'work');
    const order: string[] = [];
    const b = tabs.openTab('caller:b', 'https://b.example/', 'work').then(() => order.push('b'));
    const c = tabs.openTab('caller:c', 'https://c.example/', 'work').then(() => order.push('c'));
    await vi.waitFor(() => expect(tabs.tabsWaiting()).toBe(2));
    await fake.tabs.remove(first.tabId as number);
    await b;
    expect(order).toEqual(['b']);
    // c is still waiting: nothing else closed.
    expect(tabs.tabsWaiting()).toBe(1);
    await fake.tabs.remove(fakeTabs()[0]!.id);
    await c;
    expect(order).toEqual(['b', 'c']);

    vi.useFakeTimers();
    const late = tabs.createTab('https://d.example/').catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(tabs.TAB_WAIT_MS + 2_000);
    expect(await late).toMatch(/No free tab: 1 Comma tabs .*waiting for a free tab/);
    expect(fakeTabs()).toHaveLength(1);
  });

  it('a closed tab reopened by runTab waits for a place too', async () => {
    tabs.setOpenTabLimit(1);
    const mine = await tabs.openTab('caller:a', 'https://a.example/', 'work');
    await fake.tabs.remove(mine.tabId as number);
    const other = await tabs.openTab('caller:b', 'https://b.example/', 'work');
    let reopened: number | null = null;
    const again = tabs.runTab('caller:a').then(id => { reopened = id; });
    await vi.waitFor(() => expect(tabs.tabsWaiting()).toBe(1));
    expect(reopened).toBeNull();
    await fake.tabs.remove(other.tabId as number);
    await again;
    expect((await fake.tabs.get(reopened!)).url).toBe('https://a.example/');
  });
});

describe('tabs close when their work is done', () => {
  it('an X reader\'s tab closes after its read and reopens on the next call; the user\'s, chosen and focused tabs never do', async () => {
    const reader = await tabs.openTab('caller:asterick-auto', 'https://x.com/home', 'X reader');
    expect(await tabs.closeWhenDone('caller:asterick-auto', reader.tabId as number)).toBe(true);
    expect(openIds()).not.toContain(reader.tabId);
    const back = await tabs.runTab('caller:asterick-auto');
    expect((await fake.tabs.get(back)).url).toBe('https://x.com/home');

    const own = userTab('https://x.com/i/bookmarks');
    await tabs.rememberTab(own.id, 'active tab', 'caller:relay');
    expect(await tabs.closeWhenDone('caller:relay', own.id)).toBe(false);
    const chosen = userTab('https://x.com/someone');
    await tabs.rememberTab(chosen.id, tabs.USER_CHOSEN_PURPOSE);
    await tabs.rememberTab(chosen.id, 'your chosen tab', 'caller:other');
    expect(await tabs.closeWhenDone('caller:other', chosen.id)).toBe(false);
    const looked = await tabs.openTab('caller:c', 'https://x.com/c', 'X reader');
    await fake.tabs.update(looked.tabId as number, { active: true });
    expect(await tabs.closeWhenDone('caller:c', looked.tabId as number)).toBe(false);
    expect(openIds()).toEqual(expect.arrayContaining([own.id, chosen.id, looked.tabId]));
  });

  it('the sweep closes a caller\'s tabs after 2 idle minutes and a run\'s after 10, never mid-call, focused, a composer or a Gemini slot', async () => {
    const t0 = Date.now();
    const caller = await tabs.openTab('caller:whatsapp', 'https://web.whatsapp.com/', 'work');
    const run = await tabs.openTab('run-7', 'https://jobs.example/apply', 'Apply: x');
    const composer = await tabs.openTab('caller:asterick', 'https://x.com/compose/post', 'X composer');
    const geminiTab = await tabs.openTab(slot, 'https://gemini.google.com/u/1/app', 'gemini web');
    await flush();
    expect(await sweep(t0 + 60_000)).toMatchObject({ idle: 0 });
    // A call running for the caller keeps its tab, however long ago it began.
    const call = tabs.markBusy('caller:whatsapp');
    expect(await sweep(t0 + 3 * 60_000)).toMatchObject({ idle: 0 });
    call();
    expect(await sweep(Date.now() + tabs.CALLER_IDLE_MS + 1_000)).toMatchObject({ idle: 1 });
    expect(openIds()).not.toContain(caller.tabId);
    expect(openIds()).toContain(run.tabId);
    // The run ends (no call for 10 minutes): its tab closes; the composer and the Gemini slot's tab stay.
    await sweep(Date.now() + tabs.RUN_IDLE_MS + 1_000);
    expect(openIds()).not.toContain(run.tabId);
    expect(openIds()).toEqual(expect.arrayContaining([composer.tabId, geminiTab.tabId]));
    // Closed entries stay, to be reopened on the owner's next call.
    expect((await tabs.listTabs('caller:whatsapp')).map(tab => tab.open)).toEqual([false]);
  });

  it('never closes the focused tab, nor a tab another owner is using mid-call', () => {
    const entry = (key: string, tabId: number, runId: string, purpose = 'work', made = true) => ({ key, tabId, runId, purpose, made, lastUsed: '2026-01-01T00:00:00Z' });
    const now = Date.parse('2026-01-02T00:00:00Z');
    const plan = tabs.planIdleClose([
      entry('a', 1, 'caller:a'), entry('b', 2, 'caller:b'), entry('c', 3, 'caller:c'), entry('c2', 3, 'run-busy'),
      entry('d', 4, 'caller:d', 'active tab', false), entry('e', 5, 'caller:e', 'opened by click', false), entry('f', 6, 'caller:f', 'work', false),
    ], { now, open: new Set([1, 2, 3, 4, 5, 6]), focused: new Set([2]), busy: new Set(['run-busy']), lastCall: new Map(), kept: new Set() });
    expect(plan.sort()).toEqual([1, 5]);
  });
});

describe('the X timeline reader', () => {
  it('closes its tab once the read is done', async () => {
    const { executeTool } = await import('./tools');
    const reader = await tabs.openTab('caller:asterick-auto', 'https://x.com/home', 'X reader');
    await fake.tabs.update(reader.tabId as number, { status: 'complete' } as never);
    const page = { page: 'x', captured_at: '', profile_followers: null, stopped_by_wall: false, posts: [{ id: '1', views: 3 }] };
    scriptRunner.current = async () => [{ result: { ok: true, text: JSON.stringify(page) } }];
    const answer = await executeTool({ kind: 'call', id: 'r1', tool: 'x_read_timeline', runId: 'caller:asterick-auto', args: { scrolls: 0 } } as never);
    expect(answer).toMatchObject({ ok: true });
    expect(openIds()).not.toContain(reader.tabId);
  }, 20_000);
});
