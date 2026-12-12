import { browser } from 'wxt/browser';
import { closeTab as closeTabById } from './cdp';

/**
 * Persistent registry of tabs the agent works in (chrome.storage.local), so it survives
 * service-worker restarts and browser restarts. A closed tab can be reopened from its
 * remembered URL. Agent tabs are kept together in an "Comma" tab group.
 *
 * Every tab belongs to one run (runId), so several runs can work side by side without
 * touching each other's tabs. Outside callers ("caller:<name>") are owners too. Internal calls
 * that are not part of a run (live view, search, system) share one default owner.
 */
export type AgentTab = { key: string; tabId: number | null; url: string; title: string; purpose: string; lastUsed: string; runId: string; runTitle: string; /** When this tab joined the run (ISO time). */ openedAt?: string };
/** `current` maps an owner (a run id, or "default") to a short stack of tab keys it worked in; the last is the current tab. */
type Registry = { tabs: AgentTab[]; current: Record<string, string[]> };
const MAX_STACK = 5;

export const STORE_KEY = 'commaAgentTabs';
const MAX_TABS = 25;
const DEFAULT_OWNER = 'default';
/** Outside callers arrive as "caller:<name>" and get their own tab; only internal calls share. */
const SHARED_RUNS = new Set(['view', 'search', 'system']);
/** Purpose given to the tab the user picked in the side panel; the next run may adopt it. */
export const USER_CHOSEN_PURPOSE = 'chosen by you';
const ADOPT_WINDOW_MS = 2 * 60_000;

/** Which owner a run id belongs to: its own id, or the shared default for non-agent calls. */
export const ownerOf = (runId: string) => (!runId || SHARED_RUNS.has(runId) ? DEFAULT_OWNER : runId);

/** True for the Asterick UI (port 8790) or a local practice page (port 8787); never adopt or steer job applications here. */
export const isInternalTestOrUiUrl = (url: string) =>
  /^https?:\/\/(localhost|127\.0\.0\.1):(8790|8787)(\/test\/|\/?$)/i.test(url);

async function read(): Promise<Registry> {
  const stored = (await browser.storage.local.get(STORE_KEY))[STORE_KEY] as (Partial<Registry> & { current?: unknown; tabs?: Array<Partial<AgentTab>> }) | undefined;
  if (!stored) return { tabs: [], current: {} };
  // Older versions stored a single current key and tabs without a run.
  const raw = typeof stored.current === 'string' ? { [DEFAULT_OWNER]: stored.current } : (stored.current as Record<string, string | string[]> | null | undefined) ?? {};
  const current = Object.fromEntries(Object.entries(raw).map(([owner, keys]) => [owner, [keys].flat()]));
  const tabs = (stored.tabs ?? []).map(tab => ({ ...tab, runId: tab.runId ?? DEFAULT_OWNER, runTitle: tab.runTitle ?? '' })) as AgentTab[];
  return { tabs, current };
}
async function write(registry: Registry) {
  const inUse = new Set(Object.values(registry.current).flat());
  const sorted = [...registry.tabs].sort((a, b) => b.lastUsed.localeCompare(a.lastUsed));
  // Never forget a tab a run is currently working in, however old.
  registry.tabs = [...sorted.filter(tab => inUse.has(tab.key)), ...sorted.filter(tab => !inUse.has(tab.key))].slice(0, MAX_TABS);
  await browser.storage.local.set({ [STORE_KEY]: registry });
}
/** The key of the tab an owner is working in now. */
const topKey = (registry: Registry, owner: string) => registry.current[owner]?.at(-1);
/** Make `key` the owner's current tab, remembering the earlier ones. */
function pushCurrent(registry: Registry, owner: string, key: string) {
  registry.current[owner] = [...(registry.current[owner] ?? []).filter(item => item !== key), key].slice(-MAX_STACK);
}
function dropCurrent(registry: Registry, key: string, owner?: string) {
  for (const [name, keys] of Object.entries(registry.current)) {
    if (owner !== undefined && name !== owner) continue;
    registry.current[name] = keys.filter(item => item !== key);
    if (!registry.current[name]!.length) delete registry.current[name];
  }
}
const tabExists = async (id: number | null) => {
  if (id === null) return null;
  try { return await browser.tabs.get(id); } catch { return null; }
};
const newKey = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * Two runs touching the registry at once would each read the same copy and overwrite the
 * other's change. Every exported function that changes it waits its turn here.
 */
let lock: Promise<unknown> = Promise.resolve();
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const result = lock.then(work, work);
  lock = result.catch(() => undefined);
  return result;
}

/**
 * Tabs Comma itself opened, by id. A tab the page opened (a link, window.open) is not in here; one made for a
 * search (`temp`) is also in `temporary` and can never become anyone's current tab. Lost when the worker
 * restarts, which is fine: the tabs that matter are in the registry.
 */
const extensionMade = new Set<number>();
const temporary = new Set<number>();
browser.tabs.onRemoved.addListener(id => { extensionMade.delete(id); temporary.delete(id); });
export const isExtensionMade = (tabId: number | undefined) => tabId !== undefined && extensionMade.has(tabId);

/** The one way Comma opens a tab: in the background, and marked so click watchers never mistake it for a page's. */
export async function createTab(url: string, options: { temp?: boolean; openerTabId?: number } = {}): Promise<number> {
  const created = await browser.tabs.create({ url, active: false, ...(options.openerTabId !== undefined ? { openerTabId: options.openerTabId } : {}) });
  if (created.id === undefined) throw new Error('Could not open a tab.');
  extensionMade.add(created.id);
  if (options.temp) temporary.add(created.id);
  return created.id;
}

async function addToGroup(tabId: number) {
  try {
    const tab = await browser.tabs.get(tabId);
    const groups = await chrome.tabGroups.query({ title: 'Comma', windowId: tab.windowId });
    const groupId = await chrome.tabs.group({ tabIds: [tabId], ...(groups[0] ? { groupId: groups[0].id } : {}) });
    if (!groups[0]) await chrome.tabGroups.update(groupId, { title: 'Comma', color: 'purple', collapsed: false });
  } catch { /* tab groups unsupported or tab in another window — fine */ }
}

/** Record (or refresh) a tab as an agent tab of a run and make it that run's current tab. */
async function remember(registry: Registry, tabId: number, purpose: string, runId: string, runTitle: string): Promise<AgentTab> {
  const owner = ownerOf(runId);
  if (temporary.has(tabId)) throw new Error('A temporary search tab cannot become a current tab.');
  const tab = await browser.tabs.get(tabId);
  let entry = registry.tabs.find(item => item.tabId === tabId);
  if (!entry) { entry = { key: newKey(), tabId, url: tab.url ?? '', title: tab.title ?? '', purpose, lastUsed: '', runId: owner, runTitle, openedAt: new Date().toISOString() }; registry.tabs.push(entry); }
  entry.url = tab.url || entry.url; entry.title = tab.title || entry.title; entry.lastUsed = new Date().toISOString();
  if (purpose) entry.purpose = purpose;
  if (runTitle) entry.runTitle = runTitle;
  entry.runId = owner;
  pushCurrent(registry, owner, entry.key);
  void addToGroup(tabId);
  return entry;
}

export const rememberTab = (tabId: number, purpose = '', runId = DEFAULT_OWNER, runTitle = ''): Promise<AgentTab> => exclusive(async () => {
  const registry = await read();
  const entry = await remember(registry, tabId, purpose, runId, runTitle);
  await write(registry);
  return entry;
});

/** Refresh the stored URL/title after navigation so reopening lands on the latest page. */
export const touchTab = (tabId: number) => exclusive(async () => {
  const registry = await read();
  const entry = registry.tabs.find(item => item.tabId === tabId);
  const tab = await tabExists(tabId);
  if (!entry || !tab) return;
  entry.url = tab.url || entry.url; entry.title = tab.title || entry.title; entry.lastUsed = new Date().toISOString();
  await write(registry);
});

/** Create a tab without stealing focus: runs work in the background. */
const createBackgroundTab = (url: string) => createTab(url);

/** Open the tab again at its last URL (in the background). */
async function reopenEntry(entry: AgentTab): Promise<number> {
  const id = await createBackgroundTab(entry.url || 'about:blank');
  entry.tabId = id;
  void addToGroup(id);
  return id;
}

/**
 * The tab this run should act on. Its own tab (reopened if it was closed), else a new background tab.
 * Non-agent callers share the default owner; they fall back to the user's active tab like before.
 */
export const runTab = (runId: string, runTitle = ''): Promise<number> => exclusive(async () => {
  const registry = await read();
  const owner = ownerOf(runId);
  // A current tab that was opened by a click and has since closed gives way to the one before it, not a reopened copy.
  for (let entry = registry.tabs.find(item => item.key === topKey(registry, owner)); entry; entry = registry.tabs.find(item => item.key === topKey(registry, owner))) {
    if (await tabExists(entry.tabId)) return entry.tabId as number;
    const earlier = registry.current[owner]!.length > 1;
    if (entry.purpose === 'opened by click' && earlier) { dropCurrent(registry, entry.key, owner); await write(registry); continue; }
    if (entry.url && /^https?:/.test(entry.url)) { const id = await reopenEntry(entry); await write(registry); return id; }
    break;
  }
  if (owner === DEFAULT_OWNER) {
    const [active] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (active?.id !== undefined && active.url && /^https?:/.test(active.url)) { const id = (await remember(registry, active.id, 'active tab', runId, runTitle)).tabId as number; await write(registry); return id; }
  } else if (!runTitle.startsWith('Apply:')) {
    // Only adopt a manually chosen tab when it is NOT an internal UI or local test-form tab.
    const chosen = registry.tabs.find(
      item => item.runId === DEFAULT_OWNER
        && item.purpose === USER_CHOSEN_PURPOSE
        && Date.now() - Date.parse(item.lastUsed) < ADOPT_WINDOW_MS
        && item.tabId !== null
        && !isInternalTestOrUiUrl(item.url),
    );
    if (chosen && await tabExists(chosen.tabId)) {
      if (topKey(registry, DEFAULT_OWNER) === chosen.key) dropCurrent(registry, chosen.key, DEFAULT_OWNER);
      const id = (await remember(registry, chosen.tabId as number, 'your chosen tab', runId, runTitle)).tabId as number;
      await write(registry);
      return id;
    }
  }
  const created = await createBackgroundTab('about:blank');
  const id = (await remember(registry, created, runTitle ? runTitle.slice(0, 40) : 'new', runId, runTitle)).tabId as number;
  await write(registry);
  return id;
});

/** Live view: passive lookup of a specific run's current tab (or the most recent agent tab if omitted). Never creates or adopts a tab. */
export const runLiveTab = (runId?: string): Promise<number | null> => exclusive(async () => {
  const registry = await read();
  if (runId) {
    const owner = ownerOf(runId);
    const currentKey = topKey(registry, owner);
    const currentEntry = currentKey ? registry.tabs.find(item => item.key === currentKey) : undefined;
    if (currentEntry && await tabExists(currentEntry.tabId)) return currentEntry.tabId as number;
    for (const entry of [...registry.tabs].filter(item => item.runId === owner).sort((a, b) => b.lastUsed.localeCompare(a.lastUsed))) {
      if (await tabExists(entry.tabId)) return entry.tabId as number;
    }
    return null;
  }
  for (const entry of [...registry.tabs].sort((a, b) => b.lastUsed.localeCompare(a.lastUsed))) {
    if (await tabExists(entry.tabId)) return entry.tabId as number;
  }
  return null;
});

/** Open a URL in a NEW background tab owned by the run, and make it that run's current tab. */
export const openTab = (runId: string, url: string, purpose: string, runTitle = ''): Promise<AgentTab> => exclusive(async () => {
  const registry = await read();
  const id = await createBackgroundTab(url);
  const entry = await remember(registry, id, purpose, runId, runTitle);
  await write(registry);
  return entry;
});

/**
 * Make a remembered tab of this run current again (reopened at its last URL if closed).
 * With `focus` the tab is also brought to the front: only for a human clicking "Go".
 */
export const reopen = (keyOrTabId: string | number, options: { runId?: string; focus?: boolean } = {}): Promise<AgentTab> => exclusive(async () => {
  const registry = await read();
  const owner = options.runId === undefined ? null : ownerOf(options.runId);
  const entry = registry.tabs.find(item => (item.key === keyOrTabId || item.tabId === Number(keyOrTabId)) && (owner === null || item.runId === owner));
  if (!entry) throw new Error(`No remembered agent tab "${keyOrTabId}"${owner ? ' for this run' : ''}. Use tabs_list.`);
  const open = await tabExists(entry.tabId);
  if (!open) await reopenEntry(entry);
  if (options.focus) {
    const target = open ?? await tabExists(entry.tabId);
    if (target?.id !== undefined) {
      await browser.tabs.update(target.id, { active: true });
      if (target.windowId !== undefined) await browser.windows.update(target.windowId, { focused: true });
    }
  }
  entry.lastUsed = new Date().toISOString();
  pushCurrent(registry, entry.runId, entry.key);
  await write(registry);
  return entry;
});

/** Bring the run's own tab to the front: only when a human is needed (CAPTCHA, approval, login). */
export async function focusRunTab(runId: string): Promise<boolean> {
  const tab = await tabExists(await runTab(runId));
  if (tab?.id === undefined) return false;
  await browser.tabs.update(tab.id, { active: true });
  if (tab.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true });
  return true;
}

/** The address of the owner's current tab, or '' when it has none. Never creates a tab. */
export async function currentUrl(runId: string): Promise<string> {
  const registry = await read();
  const entry = registry.tabs.find(item => item.key === topKey(registry, ownerOf(runId)));
  if (!entry) return '';
  return (await tabExists(entry.tabId))?.url ?? entry.url;
}

/** Remembered tabs of one run (or of every run when `runId` is omitted, for the side panel). `current` is per run. */
export async function listTabs(runId?: string): Promise<Array<AgentTab & { open: boolean; current: boolean }>> {
  const registry = await read();
  const owner = runId === undefined ? null : ownerOf(runId);
  const shown = registry.tabs.filter(item => owner === null || item.runId === owner);
  return Promise.all(shown.map(async item => ({ ...item, open: Boolean(await tabExists(item.tabId)), current: topKey(registry, item.runId) === item.key })));
}

export const forgetTab = (key: string) => exclusive(async () => {
  const registry = await read();
  registry.tabs = registry.tabs.filter(item => item.key !== key);
  dropCurrent(registry, key);
  await write(registry);
});

/** Close one of the owner's own tabs by key. Refuses a key another owner holds. The entry stays, as closed, so tabs_list can reopen it. */
export const closeOwned = (key: string, runId: string): Promise<AgentTab> => exclusive(async () => {
  const registry = await read();
  const owner = ownerOf(runId);
  const entry = registry.tabs.find(item => item.key === key && item.runId === owner);
  if (!entry) throw new Error(`No agent tab "${key}" of yours. Use tabs_list.`);
  if (entry.tabId !== null && await tabExists(entry.tabId)) await closeTabById(entry.tabId);
  dropCurrent(registry, entry.key, owner);
  await write(registry);
  return entry;
});

/** Does this caller own the tab with this key? */
export async function ownsTab(key: string, runId: string): Promise<boolean> {
  const owner = ownerOf(runId);
  return (await read()).tabs.some(item => item.key === key && item.runId === owner);
}
