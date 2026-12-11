import { beforeEach, describe, expect, it, vi } from 'vitest';

const local = new Map<string, unknown>();
const session = new Map<string, unknown>();
const cleared: string[] = [];

const area = (store: Map<string, unknown>) => ({
  get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter(key => store.has(key)).map(key => [key, store.get(key)])),
  set: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) store.set(key, value); },
  remove: async (keys: string | string[]) => { for (const key of [keys].flat()) store.delete(key); },
});

vi.mock('wxt/browser', () => ({
  browser: { storage: { local: area(local), session: area(session) }, alarms: { clear: async (name: string) => { cleared.push(name); return true; } } },
}));

beforeEach(() => { local.clear(); session.clear(); cleared.length = 0; vi.resetModules(); });

/** A fresh copy of the module, as after a service-worker restart. */
async function restart() { return (await import('./migrate')).migrateOldKeys; }

describe('moving the settings kept under the old name', () => {
  it('keeps the agent tabs and the allowed sites, and drops what nothing reads any more', async () => {
    const tabs = { tabs: [{ key: 't1', url: 'https://boards.greenhouse.io/x' }], current: { default: 't1' } };
    local.set('applyerAgentTabs', tabs);
    local.set('applyerAllowedSites', { 'boards.greenhouse.io': null });
    local.set('applyerActionLog', [{ at: 1 }]);
    local.set('commaCallers', { kept: true });
    session.set('applyerBridge', { state: 'connected' });

    await (await restart())();

    expect(local.get('commaAgentTabs')).toEqual(tabs);
    expect(local.get('commaAllowedSites')).toEqual({ 'boards.greenhouse.io': null });
    expect([...local.keys()].filter(key => key.startsWith('applyer'))).toEqual([]);
    expect(local.get('commaCallers')).toEqual({ kept: true });
    expect(session.has('applyerBridge')).toBe(false);
    expect(cleared).toEqual(['applyer-bridge']);
  });

  it('does not overwrite a value already saved under the new key', async () => {
    local.set('applyerAllowedSites', { 'old.example': null });
    local.set('commaAllowedSites', { 'new.example': null });
    await (await restart())();
    expect(local.get('commaAllowedSites')).toEqual({ 'new.example': null });
    expect(local.has('applyerAllowedSites')).toBe(false);
  });

  it('does nothing to a fresh install, and runs once per start however many readers ask', async () => {
    const run = await restart();
    await Promise.all([run(), run(), run()]);
    expect(local.size).toBe(0);
    expect(cleared).toEqual(['applyer-bridge']);
  });
});
