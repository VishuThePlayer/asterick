import type { Scenario } from './fixtures';

type Listener = (...args: never[]) => void;
const event = () => { const listeners = new Set<Listener>(); return { addListener: (fn: Listener) => listeners.add(fn), removeListener: (fn: Listener) => listeners.delete(fn), hasListener: (fn: Listener) => listeners.has(fn), emit: (...args: unknown[]) => listeners.forEach(fn => (fn as (...a: unknown[]) => void)(...args)) }; };

const storageArea = (name: 'local' | 'session', initial: Record<string, unknown>, changed: ReturnType<typeof event>) => {
  const data = structuredClone(initial);
  return {
    get: async (keys?: string | string[] | null) => {
      const wanted = keys == null ? Object.keys(data) : typeof keys === 'string' ? [keys] : keys;
      return Object.fromEntries(wanted.filter(key => key in data).map(key => [key, structuredClone(data[key])]));
    },
    set: async (items: Record<string, unknown>) => {
      const changes = Object.fromEntries(Object.entries(items).map(([key, value]) => [key, { oldValue: data[key], newValue: value }]));
      Object.assign(data, structuredClone(items));
      changed.emit(changes, name);
    },
    remove: async (keys: string | string[]) => { for (const key of [keys].flat()) delete data[key]; },
  };
};

const ACTIVE_TAB = 1;

/** A tiny stand-in for the extension APIs the side panel touches, and for the job engine on 127.0.0.1:8787. */
export function installFakes(scenario: Scenario) {
  const changed = event();
  const [activated, updated, created, removed, focus, added, permRemoved] = Array.from({ length: 7 }, event);
  const fake = {
    storage: { local: storageArea('local', scenario.local, changed), session: storageArea('session', scenario.session, changed), onChanged: changed },
    runtime: {
      getManifest: () => ({ version: '0.3.0' }),
      sendMessage: async (message: { type: string }) => message.type === 'COMMA_PEEK' ? scenario.peek : undefined,
      onMessage: event(),
    },
    tabs: {
      query: async () => [{ id: ACTIVE_TAB, url: scenario.activeUrl, title: scenario.activeTitle, active: true }],
      get: async (id: number) => {
        if (id === ACTIVE_TAB) return { id, windowId: 1, url: scenario.activeUrl, title: scenario.activeTitle };
        if (!scenario.openTabs.includes(id)) throw new Error('No tab');
        return { id, windowId: 1 };
      },
      create: async () => ({}), update: async () => ({}),
      onActivated: activated, onUpdated: updated, onCreated: created, onRemoved: removed,
    },
    windows: { onFocusChanged: focus },
    permissions: { contains: async () => scenario.siteAccess, request: async () => true, onAdded: added, onRemoved: permRemoved },
  };
  Object.assign(globalThis, { chrome: fake, browser: fake });

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== 'http://127.0.0.1:8787') return realFetch(input, init);
    if (!scenario.engine) throw new TypeError('Failed to fetch');
    let body: unknown = {};
    if (url.pathname === '/v1/interactions') body = { pending: scenario.engine.interactions };
    else if (url.pathname === '/v1/runs') body = { runs: scenario.engine.runs };
    else if (url.pathname === '/v1/agent/runs' && init?.method === 'POST') {
      const { goal } = JSON.parse(String(init.body)) as { goal: string };
      const run = { id: 'run_new01', kind: 'browser_agent', title: goal.slice(0, 80), status: 'queued', result: '' };
      scenario.engine.runs.push(run);
      body = { run };
    }
    // Every request to the engine's address ends here, so a preview can never reach the live engine.
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  };
}
