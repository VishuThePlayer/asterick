/** A small in-memory stand-in for the extension APIs, so tests can drive tabs, storage and the debugger without a browser. */
type Listener = (...args: any[]) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
const event = () => { const listeners = new Set<Listener>(); return { addListener: (fn: Listener) => listeners.add(fn), removeListener: (fn: Listener) => listeners.delete(fn), emit: (...args: unknown[]) => listeners.forEach(fn => fn(...args)) }; };

export type FakeTab = { id: number; url: string; pendingUrl?: string; title: string; windowId: number; openerTabId?: number; active: boolean; groupId?: number };

const tabs = new Map<number, FakeTab>();
let nextId = 1;
const groups = new Map<number, { id: number; title: string; windowId: number }>();
let nextGroup = 100;
/** Like Chrome, a tab just created reports url "" and the address as pendingUrl until `finishLoading`. */
export const realism = { pendingUrls: false };
export const finishLoading = () => { for (const tab of tabs.values()) if (tab.pendingUrl) { tab.url = tab.pendingUrl; delete tab.pendingUrl; } };
const data: Record<string, unknown> = {};
/** `storage.session`: like local, but a test can clear it alone to play a browser restart. */
const sessionData: Record<string, unknown> = {};
const area = (store: Record<string, unknown>) => ({
  get: async (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in store).map(key => [key, structuredClone(store[key])])),
  set: async (items: Record<string, unknown>) => { Object.assign(store, structuredClone(items)); },
  remove: async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key]; },
});
/** What `scripting.executeScript` does: tests that drive a page set this. */
export const scriptRunner: { current: ((call: { target: { tabId: number }; func: (...args: unknown[]) => unknown; args?: unknown[]; world?: string }) => Promise<Array<{ result: unknown }>>) | null } = { current: null };
export const commands: Array<{ method: string; params: Record<string, unknown> }> = [];
/** Reacts to debugger commands: tests set this to make the "page" respond. */
export const pageReacts: { current: ((method: string, params: Record<string, unknown>) => unknown) | null } = { current: null };

const tabEvents = { created: event(), removed: event(), replaced: event() };
export const fake = {
  tabs: {
    create: async (info: { url?: string; active?: boolean; openerTabId?: number }) => {
      const url = info.url ?? 'about:blank';
      const tab: FakeTab = { id: nextId++, url: realism.pendingUrls ? '' : url, ...(realism.pendingUrls ? { pendingUrl: url } : {}), title: '', windowId: 1, active: info.active ?? true, ...(info.openerTabId !== undefined ? { openerTabId: info.openerTabId } : {}) };
      tabs.set(tab.id, tab);
      tabEvents.created.emit(tab);
      return tab;
    },
    get: async (id: number) => { const tab = tabs.get(id); if (!tab) throw new Error(`No tab with id ${id}`); return tab; },
    query: async (info: { groupId?: number } = {}) => [...tabs.values()].filter(tab => info.groupId !== undefined ? tab.groupId === info.groupId : tab.active),
    group: async (info: { tabIds: number[]; groupId?: number }) => {
      const groupId = info.groupId ?? nextGroup++;
      if (!groups.has(groupId)) groups.set(groupId, { id: groupId, title: '', windowId: 1 });
      for (const id of info.tabIds) { const tab = tabs.get(id); if (tab) tab.groupId = groupId; }
      return groupId;
    },
    remove: async (id: number) => { tabs.delete(id); tabEvents.removed.emit(id); },
    reload: async (id: number) => { if (!tabs.has(id)) throw new Error(`No tab with id ${id}`); },
    update: async (id: number, info: Partial<FakeTab>) => Object.assign(tabs.get(id) ?? {}, info),
    onCreated: tabEvents.created, onRemoved: tabEvents.removed, onReplaced: tabEvents.replaced,
  },
  tabGroups: {
    query: async (info: { title?: string }) => [...groups.values()].filter(group => info.title === undefined || group.title === info.title),
    update: async (id: number, info: { title?: string }) => Object.assign(groups.get(id) ?? {}, info),
  },
  windows: { update: async () => ({}) },
  storage: { local: area(data), session: area(sessionData) },
  scripting: { executeScript: async (call: { target: { tabId: number }; func: (...args: unknown[]) => unknown; args?: unknown[]; world?: string }) => { if (!scriptRunner.current) throw new Error('no page in this test'); return scriptRunner.current(call); } },
  alarms: { create: async () => undefined, clear: async () => true },
  notifications: { create: async () => '' },
  runtime: { getURL: (path: string) => `chrome-extension://test/${path}`, getManifest: () => ({ version: 'test' }) },
  debugger: {
    attach: async () => undefined, detach: async () => undefined,
    sendCommand: async (_target: unknown, method: string, params: Record<string, unknown> = {}) => { commands.push({ method, params }); return pageReacts.current?.(method, params) ?? {}; },
    onDetach: event(), onEvent: event(),
  },
};

/** A tab the user (or a page) opened, not Comma: optionally already in a group. */
export function userTab(url: string, groupId?: number): FakeTab {
  const tab: FakeTab = { id: nextId++, url, title: '', windowId: 1, active: false, ...(groupId !== undefined ? { groupId } : {}) };
  tabs.set(tab.id, tab);
  return tab;
}
/** Chrome swapping a tab for a new id (discard, prerender). */
export function replaceTabId(oldId: number): number {
  const tab = tabs.get(oldId)!;
  tabs.delete(oldId);
  const id = nextId++;
  tabs.set(id, { ...tab, id });
  tabEvents.replaced.emit(id, oldId);
  return id;
}
export const fakeTabs = () => [...tabs.values()];

/** Forget everything between tests. */
export function resetFake() {
  for (const id of [...tabs.keys()]) tabEvents.removed.emit(id);
  tabs.clear(); groups.clear(); nextId = 1; realism.pendingUrls = false; commands.length = 0; pageReacts.current = null;
  for (const key of Object.keys(data)) delete data[key];
  for (const key of Object.keys(sessionData)) delete sessionData[key];
  scriptRunner.current = null;
}
Object.assign(globalThis, { chrome: fake, browser: fake });
