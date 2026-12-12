/** A small in-memory stand-in for the extension APIs, so tests can drive tabs, storage and the debugger without a browser. */
type Listener = (...args: any[]) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
const event = () => { const listeners = new Set<Listener>(); return { addListener: (fn: Listener) => listeners.add(fn), removeListener: (fn: Listener) => listeners.delete(fn), emit: (...args: unknown[]) => listeners.forEach(fn => fn(...args)) }; };

export type FakeTab = { id: number; url: string; title: string; windowId: number; openerTabId?: number; active: boolean };

const tabs = new Map<number, FakeTab>();
let nextId = 1;
const data: Record<string, unknown> = {};
export const commands: Array<{ method: string; params: Record<string, unknown> }> = [];
/** Reacts to debugger commands: tests set this to make the "page" respond. */
export const pageReacts: { current: ((method: string, params: Record<string, unknown>) => unknown) | null } = { current: null };

const tabEvents = { created: event(), removed: event() };
export const fake = {
  tabs: {
    create: async (info: { url?: string; active?: boolean; openerTabId?: number }) => {
      const tab: FakeTab = { id: nextId++, url: info.url ?? 'about:blank', title: '', windowId: 1, active: info.active ?? true, ...(info.openerTabId !== undefined ? { openerTabId: info.openerTabId } : {}) };
      tabs.set(tab.id, tab);
      tabEvents.created.emit(tab);
      return tab;
    },
    get: async (id: number) => { const tab = tabs.get(id); if (!tab) throw new Error(`No tab with id ${id}`); return tab; },
    query: async () => [...tabs.values()].filter(tab => tab.active),
    remove: async (id: number) => { tabs.delete(id); tabEvents.removed.emit(id); },
    update: async (id: number, info: Partial<FakeTab>) => Object.assign(tabs.get(id) ?? {}, info),
    onCreated: tabEvents.created, onRemoved: tabEvents.removed,
  },
  windows: { update: async () => ({}) },
  storage: { local: {
    get: async (key: string) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: async (items: Record<string, unknown>) => { Object.assign(data, structuredClone(items)); },
  } },
  debugger: {
    attach: async () => undefined, detach: async () => undefined,
    sendCommand: async (_target: unknown, method: string, params: Record<string, unknown> = {}) => { commands.push({ method, params }); return pageReacts.current?.(method, params) ?? {}; },
    onDetach: event(), onEvent: event(),
  },
};

/** Forget everything between tests. */
export function resetFake() {
  tabs.clear(); nextId = 1; commands.length = 0; pageReacts.current = null;
  for (const key of Object.keys(data)) delete data[key];
}
Object.assign(globalThis, { chrome: fake, browser: fake });
