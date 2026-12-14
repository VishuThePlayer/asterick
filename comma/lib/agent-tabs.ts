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
export type AgentTab = { key: string; tabId: number | null; url: string; title: string; purpose: string; lastUsed: string; runId: string; runTitle: string; /** When this tab joined the run (ISO time). */ openedAt?: string; /** Comma opened this tab itself (not the user's own tab it adopted), so Comma may close it. */ made?: boolean };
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
/** The user's rule (2026-12-14): at most this many tabs Comma opened are open at once, every owner together. */
export const MAX_OPEN_TABS = 4;
/** How long a new tab waits in the queue for a free one before it gives up. */
export const TAB_WAIT_MS = 90_000;
/** The shared owner's tabs, and an outside caller's that passed `keep: false`, close after this long with no call. */
export const CALLER_IDLE_MS = 2 * 60_000;
/** A run (or an outside caller, by default) sends no "done": it counts as ended, and its tabs close, after this long with no call. */
export const RUN_IDLE_MS = 10 * 60_000;
/** Why Comma closed a tab, the newest CLOSE_LOG_SIZE kept (tabs_list shows a caller's own; the reply that reopens one says it). */
export const CLOSE_LOG_KEY = 'commaTabCloses';
export const CLOSE_LOG_SIZE = 50;
export type TabClose = { at: number; tabId: number; key: string; owner: string; url: string; reason: string };
/** A tab Comma made that is still blank this long after, with no call running for its owner, was abandoned: it closes. */
export const BLANK_TAB_MS = 20_000;
/** Tabs that are the user's to finish or keep: never closed by the cleanup (they still count toward the limit). */
const HANDED_TO_USER = new Set([USER_CHOSEN_PURPOSE, 'your chosen tab', 'active tab', 'X composer']);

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
/**
 * Which entries survive a prune: tabs of an owner with a call running always; then tabs a run is currently
 * working in, then the rest by most recent use, up to MAX_TABS. Pure, for tests.
 */
export function pruneTabs(tabs: AgentTab[], current: Record<string, string[]>, busy: ReadonlySet<string> = new Set(), max = MAX_TABS): { kept: AgentTab[]; dropped: AgentTab[] } {
  const inUse = new Set(Object.values(current).flat());
  const sorted = [...tabs].sort((a, b) => b.lastUsed.localeCompare(a.lastUsed));
  const running = sorted.filter(tab => busy.has(tab.runId));
  const rest = sorted.filter(tab => !busy.has(tab.runId));
  const ordered = [...running, ...rest.filter(tab => inUse.has(tab.key)), ...rest.filter(tab => !inUse.has(tab.key))];
  const keep = Math.max(max, running.length);
  return { kept: ordered.slice(0, keep), dropped: ordered.slice(keep) };
}
async function write(registry: Registry) {
  const { kept, dropped } = pruneTabs(registry.tabs, registry.current, busyOwners());
  registry.tabs = kept;
  await browser.storage.local.set({ [STORE_KEY]: registry });
  // A forgotten tab must not stay open forever as an orphan: close the ones Comma opened itself.
  if (cleanupEnabled) {
    const keptIds = new Set(kept.map(tab => tab.tabId));
    for (const tab of dropped) {
      if (!tab.made || tab.tabId === null || keptIds.has(tab.tabId) || !await tabExists(tab.tabId)) continue;
      await noteClose([{ tabId: tab.tabId, key: tab.key, owner: tab.runId, url: tab.url, reason: `forgotten: over ${MAX_TABS} remembered tabs` }]);
      await browser.tabs.remove(tab.tabId).catch(() => undefined);
    }
  }
}

// ---- why tabs closed ----
let closeLock: Promise<unknown> = Promise.resolve();
/** The close log, oldest first. */
export const readCloses = async (): Promise<TabClose[]> => ((await browser.storage.local.get(CLOSE_LOG_KEY))[CLOSE_LOG_KEY] ?? []) as TabClose[];
/** Logs and keeps why Comma closes these tabs (the last CLOSE_LOG_SIZE). Never fails a close. */
async function noteClose(items: Array<Omit<TabClose, 'at'>>, now = Date.now()) {
  if (!items.length) return;
  for (const item of items) console.info(`[tabs] closed tab ${item.tabId} (${item.key || 'no entry'}, ${item.owner || 'no owner'}): ${item.reason}`);
  const work = closeLock.then(async () => {
    const list = await readCloses();
    await browser.storage.local.set({ [CLOSE_LOG_KEY]: [...list, ...items.map(item => ({ ...item, at: now }))].slice(-CLOSE_LOG_SIZE) });
  });
  closeLock = work.catch(() => undefined);
  await work.catch(() => undefined);
}
/** Comma's close of the tab an entry last had (tab ids are not reused while the browser runs), or null: closed by someone else. */
const closeOf = (list: TabClose[], entry: Pick<AgentTab, 'key' | 'tabId'>) => entry.tabId === null ? null : [...list].reverse().find(item => item.tabId === entry.tabId && (!item.key || item.key === entry.key)) ?? null;
const agoText = (ms: number) => { const seconds = Math.max(0, Math.round(ms / 1000)); return seconds < 90 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`; };

/** What a caller's next reply says when one of its tabs was found gone and opened again (taken once, by takeReopenNote). */
const reopenNotes = new Map<string, string[]>();
export function takeReopenNote(runId: string): string {
  const owner = ownerOf(runId);
  const notes = reopenNotes.get(owner) ?? [];
  reopenNotes.delete(owner);
  return notes.join(' ');
}
async function noteReopen(entry: AgentTab, url: string) {
  const closed = closeOf(await readCloses().catch(() => []), entry);
  const why = closed ? `closed ${agoText(Date.now() - closed.at)} by Comma (${closed.reason})` : 'gone: closed outside Comma\'s cleanup (by hand, or by the browser)';
  const text = `Note: your tab ${entry.key} was ${why}; it was opened again at ${url}.`;
  console.info(`[tabs] ${entry.runId}: ${text}`);
  reopenNotes.set(entry.runId, [...(reopenNotes.get(entry.runId) ?? []), text].slice(-3));
}

// ---- busy owners and cleanup ----
/** Owners with a call running right now, counted (one owner can have several unqueued calls). */
const busy = new Map<string, number>();
const busyOwners = () => new Set(busy.keys());
/**
 * When each owner's last call began or ended, and each caller's `keep` choice with when it made it. Both live in
 * storage.session too, read back before the first sweep: a restarted service worker (Edge stops an idle one) used to
 * find both empty and close a tab that had only been read and screenshotted as idle (3.10 in
 * docs/design/gemini-reuse-and-bundle.md).
 */
const lastCall = new Map<string, number>();
/**
 * An outside caller keeps its tabs RUN_IDLE_MS after its last call by default; `keep: false` on a call asks for the old
 * CALLER_IDLE_MS (for RUN_IDLE_MS from that call). `keep: true` is the default said out loud.
 */
const keepers = new Map<string, { at: number; keep: boolean }>();
export function keepTabs(runId: string, keep = true, now = Date.now()) {
  keepers.set(ownerOf(runId), { at: now, keep });
  saveActivity();
}
const ACTIVITY_KEY = 'commaTabActivity';
type Activity = { lastCall: Array<[string, number]>; keepers: Array<[string, { at: number; keep: boolean }]> };
const sessionArea = () => (browser.storage as unknown as { session?: typeof browser.storage.local }).session ?? null;
let restoring: Promise<void> | null = null;
/** Reads the two maps back from storage.session (once per worker), keeping the newer of each time. */
export function restoreActivity(): Promise<void> {
  restoring ??= (async () => {
    const stored = (await sessionArea()?.get(ACTIVITY_KEY).catch(() => undefined))?.[ACTIVITY_KEY] as Activity | undefined;
    for (const [owner, at] of stored?.lastCall ?? []) if (typeof at === 'number' && at > (lastCall.get(owner) ?? 0)) lastCall.set(owner, at);
    for (const [owner, choice] of stored?.keepers ?? []) if (choice && typeof choice.at === 'number' && choice.at > (keepers.get(owner)?.at ?? 0)) keepers.set(owner, choice);
  })().catch(() => undefined);
  return restoring;
}
/** For tests: a fresh worker (both maps empty, not yet read back). */
export function forgetActivity() { lastCall.clear(); keepers.clear(); restoring = null; }
function saveActivity() {
  const area = sessionArea();
  if (!area) return;
  // Read back first, so a save right after a restart never wipes what the earlier worker kept.
  void restoreActivity().then(() => {
    const value: Activity = { lastCall: [...lastCall].slice(-100), keepers: [...keepers].slice(-100) };
    return area.set({ [ACTIVITY_KEY]: value });
  }).catch(() => undefined);
}
/** An entry whose lastUsed is older than this is refreshed when its owner's call ends (fewer registry writes). */
const TOUCH_AFTER_MS = 30_000;

/**
 * Marks the owner busy until the returned function is called: its tabs are never pruned, closed or adopted meanwhile.
 * Every tool call does this, so the call's time is kept (lastCall, in session storage) and, at its end, the owner's
 * current tab's lastUsed is refreshed: a tab that was only read or screenshotted is not idle.
 */
export function markBusy(runId: string): () => void {
  const owner = ownerOf(runId);
  busy.set(owner, (busy.get(owner) ?? 0) + 1);
  lastCall.set(owner, Date.now());
  saveActivity();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    lastCall.set(owner, Date.now());
    const left = (busy.get(owner) ?? 1) - 1;
    if (left > 0) busy.set(owner, left); else busy.delete(owner);
    saveActivity();
    void touchOwner(owner).catch(() => undefined);
  };
}
/** The owner's current tab entry gets lastUsed = now, when it is older than TOUCH_AFTER_MS. */
const touchOwner = (owner: string) => exclusive(async () => {
  const registry = await read();
  const entry = registry.tabs.find(item => item.key === topKey(registry, owner));
  if (!entry || Date.now() - (Date.parse(entry.lastUsed) || 0) < TOUCH_AFTER_MS) return;
  entry.lastUsed = new Date().toISOString();
  await browser.storage.local.set({ [STORE_KEY]: registry });
});
/** Only the background worker closes tabs (it alone knows which calls are running); the side panel never does. */
let cleanupEnabled = false;
export const enableTabCleanup = () => { cleanupEnabled = true; };
/** The address a tab is on, or about to load: a tab just created reports an empty url and the address as pendingUrl. */
export const liveUrl = (tab: { url?: string | undefined; pendingUrl?: string | undefined } | null | undefined) => tab?.url || tab?.pendingUrl || '';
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
const extensionMade = new Map<number, number>();
const temporary = new Set<number>();
browser.tabs.onRemoved.addListener(id => { extensionMade.delete(id); temporary.delete(id); room.wake(); });
export const isExtensionMade = (tabId: number | undefined) => tabId !== undefined && extensionMade.has(tabId);
/** Ids of tabs Comma opened, kept in storage so a restarted worker can still tell its own orphans from the user's tabs. */
const MADE_KEY = 'commaMadeTabs';
const readMadeIds = async () => new Set(((await browser.storage.local.get(MADE_KEY))[MADE_KEY] ?? []) as number[]);
const noteMadeId = (id: number) => exclusiveMade(async () => { const ids = [...await readMadeIds()].filter(item => item !== id); await browser.storage.local.set({ [MADE_KEY]: [...ids, id].slice(-200) }); });
let madeLock: Promise<unknown> = Promise.resolve();
function exclusiveMade<T>(work: () => Promise<T>): Promise<T> { const result = madeLock.then(work, work); madeLock = result.catch(() => undefined); return result; }
/** Tab ids start again when the browser starts, so yesterday's ids say nothing about today's tabs. */
export const forgetMadeIds = () => browser.storage.local.set({ [MADE_KEY]: [] });

/** Owners of Gemini's tabs (its pool's slots, later its lanes) start with this. */
export const GEMINI_OWNER_PREFIX = 'gemini-web:';
/** Gemini's share of MAX_OPEN_TABS: 1 tab it can always open (never queued behind other tabs), and 2 at most. */
export const GEMINI_GUARANTEED = 1;
export const GEMINI_MAX = 2;
/** A Gemini lease ends this long after it was taken unless taken again (an open tab of its owner counts on its own). */
export const GEMINI_LEASE_MS = 10 * 60_000;
/** Owners of AI Studio's tab. One Google account, so it shares Gemini's places (plan 1.1 step 4: one budget for both sites). */
export const AISTUDIO_OWNER_PREFIX = 'aistudio:';
export type TabKind = 'general' | 'gemini';
const kindOf = (owner: string): TabKind => (owner.startsWith(GEMINI_OWNER_PREFIX) || owner.startsWith(AISTUDIO_OWNER_PREFIX) ? 'gemini' : 'general');

/**
 * May one more tab of `kind` open, given the places in use (`general`: other tabs open or promised; `gemini`: Gemini
 * owners with a tab, a lease or a tab being opened)? Gemini's first tab always may; its second only under the limit.
 * Other tabs always leave Gemini its guaranteed place. Pure, for tests.
 */
export function budgetAllows(kind: TabKind, use: { general: number; gemini: number }, limit: number): boolean {
  if (kind === 'gemini') return use.gemini < GEMINI_MAX && (use.gemini < GEMINI_GUARANTEED || use.general + use.gemini < limit);
  return use.general + Math.max(GEMINI_GUARANTEED, use.gemini) < limit;
}

/** What is open now: other tabs Comma opened, and Gemini's open tabs by owner (this worker's and an earlier one's). */
async function budgetUse(): Promise<{ general: number; gemini: Map<string, number> }> {
  const stored = await readMadeIds();
  const geminiTab = new Map<number, string>();
  for (const entry of (await read()).tabs) if (entry.tabId !== null && kindOf(entry.runId) === 'gemini') geminiTab.set(entry.tabId, entry.runId);
  let general = 0;
  const gemini = new Map<string, number>();
  const gone: number[] = [];
  for (const id of new Set([...extensionMade.keys(), ...stored])) {
    if (!await tabExists(id)) { if (stored.has(id)) gone.push(id); continue; }
    const owner = geminiTab.get(id);
    if (owner) gemini.set(owner, (gemini.get(owner) ?? 0) + 1); else general += 1;
  }
  if (gone.length > 20) await exclusiveMade(async () => { const ids = [...await readMadeIds()].filter(id => !gone.includes(id)); await browser.storage.local.set({ [MADE_KEY]: ids }); }).catch(() => undefined);
  return { general, gemini };
}

export const waitingText = (limit: number) => `All ${limit} Comma tabs are in use: waiting for a free tab.`;
export const noRoomText = (limit: number, waitedMs: number) => `No free tab: ${limit} Comma tabs stayed in use for ${Math.round(waitedMs / 1000)} s while waiting for a free tab. Close one in the Comma group, or try again shortly.`;

/**
 * The limit on open Comma tabs (see budgetAllows), with one queue per kind so Gemini never waits behind other tabs:
 * `take` gives a place for one new tab at once when the budget allows, else waits its turn (first come, first served)
 * until a tab closes, and gives up after `timeoutMs`. The place is given back with the returned function (by then the
 * new tab is open and counted). `tryLease` is the Gemini manager's contract: a place for a Gemini owner's tab, held
 * until released, or null at once when the budget is full; `onPressure` tells it when other tabs wait while Gemini
 * holds two places (so an idle second lane can close early).
 */
export class TabBudget {
  private promisedGeneral = 0;
  private promisedGemini = 0;
  /** Gemini leases by owner, each with its end: a lease nobody gave back expires instead of holding a place for ever. */
  private readonly leases = new Map<string, number>();
  private readonly wakers = new Set<() => void>();
  private readonly queues: Record<TabKind, Promise<unknown>> = { general: Promise.resolve(), gemini: Promise.resolve() };
  private readonly waiters: Record<TabKind, number> = { general: 0, gemini: 0 };
  private readonly pressure = new Set<() => void>();
  constructor(public limit: number, private readonly use: () => Promise<{ general: number; gemini: ReadonlyMap<string, number> }>) {}
  /** Calls waiting for a place right now. */
  waiting(kind?: TabKind) { return kind ? this.waiters[kind] : this.waiters.general + this.waiters.gemini; }
  /** A tab closed, or a place was given back: the first in each queue looks again. */
  wake() { for (const waker of [...this.wakers]) waker(); }
  /** Places in use: Gemini's are its open tabs, its leases that have no tab yet, and its tabs being opened. */
  private async places() {
    const now = await this.use();
    this.dropExpired();
    let gemini = this.promisedGemini;
    for (const count of now.gemini.values()) gemini += count;
    for (const owner of this.leases.keys()) if (!now.gemini.has(owner)) gemini += 1;
    const holders = new Set([...now.gemini.keys(), ...this.leases.keys()]);
    return { general: now.general + this.promisedGeneral, gemini, holders };
  }
  /** A place for `owner`'s Gemini tab, held until the returned function is called; null when the budget is full. Never waits. */
  async tryLease(kind: 'gemini', owner: string, ttlMs = GEMINI_LEASE_MS): Promise<(() => void) | null> {
    if (kindOf(owner) !== kind) throw new Error(`A Gemini lease is for a Gemini owner (${GEMINI_OWNER_PREFIX}... or ${AISTUDIO_OWNER_PREFIX}...), not "${owner}".`);
    const use = await this.places();
    // An owner that already has its tab (or a lease) takes no new place.
    if (!use.holders.has(owner) && !budgetAllows('gemini', use, this.limit)) return null;
    const end = Date.now() + ttlMs;
    this.leases.set(owner, end);
    let given = false;
    // A later lease of the same owner is not given back by an earlier one's release.
    return () => { if (given) return; given = true; if (this.leases.get(owner) === end) this.leases.delete(owner); this.wake(); };
  }
  /** Gives back every Gemini lease (the admin reset). Says how many there were. */
  releaseAll(): number { const count = this.leases.size; this.leases.clear(); this.wake(); return count; }
  /** Leases past their end, given back. */
  private dropExpired() { const now = Date.now(); for (const [owner, end] of this.leases) if (end <= now) this.leases.delete(owner); }
  /** Called when other tabs wait while Gemini holds two places. Returns the function that stops it. */
  onPressure(listener: () => void): () => void { this.pressure.add(listener); return () => { this.pressure.delete(listener); }; }
  take(owner: string, timeoutMs: number, onWait?: (text: string) => void): Promise<() => void> {
    const kind = kindOf(owner);
    // A Gemini owner holding a lease opens its tab on it.
    if (kind === 'gemini' && (this.leases.get(owner) ?? 0) > Date.now()) return Promise.resolve(() => undefined);
    this.waiters[kind] += 1;
    const turn = this.queues[kind].then(() => this.waitForPlace(kind, owner, timeoutMs, onWait)).finally(() => { this.waiters[kind] -= 1; });
    this.queues[kind] = turn.catch(() => undefined);
    return turn;
  }
  private async waitForPlace(kind: TabKind, owner: string, timeoutMs: number, onWait?: (text: string) => void): Promise<() => void> {
    const began = Date.now();
    let told = false;
    for (;;) {
      const use = await this.places();
      if (budgetAllows(kind, use, this.limit)) {
        if (kind === 'gemini') this.promisedGemini += 1; else this.promisedGeneral += 1;
        let given = false;
        return () => { if (given) return; given = true; if (kind === 'gemini') this.promisedGemini -= 1; else this.promisedGeneral -= 1; this.wake(); };
      }
      if (kind === 'general' && use.gemini >= GEMINI_MAX) for (const listener of [...this.pressure]) { try { listener(); } catch { /* a listener's failure is its own */ } }
      if (!told) { told = true; onWait?.(waitingText(this.limit)); }
      const left = began + timeoutMs - Date.now();
      if (left <= 0) throw new Error(noRoomText(this.limit, Date.now() - began));
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); this.wakers.delete(done); resolve(); };
        // A tab closed by the user is seen through onRemoved; the timer is the fallback for anything missed.
        const timer = setTimeout(done, Math.min(1_000, left));
        this.wakers.add(done);
      });
    }
  }
}
const room = new TabBudget(MAX_OPEN_TABS, budgetUse);
/** The general tab budget's contract for Gemini (docs/design/gemini-tab-manager.md, 2.1): `tryLease` and `onPressure`. */
export const tabBudget = { tryLease: (kind: 'gemini', owner: string, ttlMs?: number) => room.tryLease(kind, owner, ttlMs), onPressure: (listener: () => void) => room.onPressure(listener) };
/** Every Gemini lease given back at once (gemini_reset). */
export const releaseGeminiLeases = () => room.releaseAll();
/** For tests: a different limit (and back to MAX_OPEN_TABS). */
export const setOpenTabLimit = (limit = MAX_OPEN_TABS) => { room.limit = limit; room.wake(); };
/** Calls waiting for a free tab now (the side panel and tests). */
export const tabsWaiting = (kind?: TabKind) => room.waiting(kind);
const noteWait = (text: string) => console.info(`[tabs] ${text}`);
/** A place for one new tab of `owner`, waiting in its kind's queue when the budget is full. */
const takeRoom = (owner: string) => room.take(owner, TAB_WAIT_MS, noteWait);
const NEED_ROOM = Symbol('need room');
type Room = () => void;
/**
 * Runs `work` under the registry lock with no place for a new tab; when it says it needs one, takes a place for `owner`
 * OUTSIDE the lock (a tab closing must never wait behind the queue), then runs it again with the place. The place is
 * given back after the registry knows the new tab, so it is counted under its owner from then on.
 */
async function withRoom<T>(owner: string, work: (place: Room | null) => Promise<T | typeof NEED_ROOM>): Promise<T> {
  const first = await exclusive(() => work(null));
  if (first !== NEED_ROOM) return first as T;
  const place = await takeRoom(owner);
  try {
    const second = await exclusive(() => work(place));
    if (second === NEED_ROOM) throw new Error('Could not open a tab.');
    return second as T;
  } finally { place(); }
}
/**
 * A discarded or prerendered tab can come back under a new id. Follow it, or the registry would
 * think the tab closed and open a second copy while the first stays in the group.
 */
browser.tabs.onReplaced?.addListener((added: number, removed: number) => {
  if (extensionMade.has(removed)) { extensionMade.set(added, extensionMade.get(removed)!); extensionMade.delete(removed); }
  void exclusive(async () => {
    const registry = await read();
    const entries = registry.tabs.filter(item => item.tabId === removed);
    if (!entries.length) return;
    for (const entry of entries) entry.tabId = added;
    await browser.storage.local.set({ [STORE_KEY]: registry });
  }).catch(() => undefined);
});

/**
 * The one way Comma opens a tab: in the background, and marked so click watchers never mistake it for a page's.
 * Never more than MAX_OPEN_TABS at once: with all in use it waits in the queue (`room` is a place already taken).
 */
export async function createTab(url: string, options: { temp?: boolean; openerTabId?: number; room?: Room } = {}): Promise<number> {
  // A place given with `room` is the giver's to give back (after the registry knows the tab).
  const place = options.room ?? await takeRoom('');
  try {
    const created = await browser.tabs.create({ url, active: false, ...(options.openerTabId !== undefined ? { openerTabId: options.openerTabId } : {}) });
    if (created.id === undefined) throw new Error('Could not open a tab.');
    extensionMade.set(created.id, Date.now());
    if (options.temp) temporary.add(created.id);
    else await noteMadeId(created.id).catch(() => undefined);
    return created.id;
  } finally { if (!options.room) place(); }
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
  if (!entry) { entry = { key: newKey(), tabId, url: liveUrl(tab), title: tab.title ?? '', purpose, lastUsed: '', runId: owner, runTitle, openedAt: new Date().toISOString(), made: extensionMade.has(tabId) }; registry.tabs.push(entry); }
  // A tab just opened has no url yet, only a pendingUrl: without it the entry is stored with no address,
  // so it can neither be recognised for reuse (the Gemini slot check) nor reopened.
  entry.url = liveUrl(tab) || entry.url; entry.title = tab.title || entry.title; entry.lastUsed = new Date().toISOString();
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
  entry.url = liveUrl(tab) || entry.url; entry.title = tab.title || entry.title; entry.lastUsed = new Date().toISOString();
  await write(registry);
});

/** Create a tab without stealing focus: runs work in the background. */
const createBackgroundTab = (url: string, place: Room) => createTab(url, { room: place });

/** Open the tab again at its last URL (in the background). Its owner's next reply says it was gone, and why. */
async function reopenEntry(entry: AgentTab, place: Room): Promise<number> {
  await noteReopen(entry, entry.url || 'about:blank').catch(() => undefined);
  const id = await createBackgroundTab(entry.url || 'about:blank', place);
  entry.tabId = id;
  entry.made = true;
  entry.lastUsed = new Date().toISOString();
  void addToGroup(id);
  return id;
}

/**
 * The tab this run should act on. Its own tab (reopened if it was closed), else a new background tab.
 * Non-agent callers share the default owner; they fall back to the user's active tab like before.
 */
export const runTab = (runId: string, runTitle = ''): Promise<number> => withRoom(ownerOf(runId), async place => {
  const registry = await read();
  const owner = ownerOf(runId);
  // A current tab that was opened by a click and has since closed gives way to the one before it, not a reopened copy.
  for (let entry = registry.tabs.find(item => item.key === topKey(registry, owner)); entry; entry = registry.tabs.find(item => item.key === topKey(registry, owner))) {
    if (await tabExists(entry.tabId)) return entry.tabId as number;
    const earlier = registry.current[owner]!.length > 1;
    if (entry.purpose === 'opened by click' && earlier) { dropCurrent(registry, entry.key, owner); await write(registry); continue; }
    if (entry.url && /^https?:/.test(entry.url)) { if (!place) return NEED_ROOM; const id = await reopenEntry(entry, place); await write(registry); return id; }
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
  if (!place) return NEED_ROOM;
  const created = await createBackgroundTab('about:blank', place);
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
export const openTab = (runId: string, url: string, purpose: string, runTitle = ''): Promise<AgentTab> => withRoom(ownerOf(runId), async place => {
  if (!place) return NEED_ROOM;
  const registry = await read();
  const id = await createBackgroundTab(url, place);
  const entry = await remember(registry, id, purpose, runId, runTitle);
  if (!entry.url) entry.url = url;
  await write(registry);
  return entry;
});

/**
 * The one open tab an owner keeps for a single purpose (a Gemini slot): its open tab if it has one, else an orphan
 * in the Comma group that `fits` (adopted), else null. Extra open tabs of the owner are closed, since a slot owner
 * only ever works in one. Never touches another owner's tabs.
 */
export const reuseTab = (runId: string, fits: (url: string) => boolean, purpose: string, runTitle = ''): Promise<number | null> => exclusive(async () => {
  const registry = await read();
  const owner = ownerOf(runId);
  const mine = registry.tabs.filter(item => item.runId === owner).sort((a, b) => b.lastUsed.localeCompare(a.lastUsed));
  let chosen: number | null = null;
  for (const entry of mine) {
    const tab = await tabExists(entry.tabId);
    if (!tab?.id) continue;
    if (chosen === null) { chosen = tab.id; continue; }
    // A slot owner's tabs are all Comma's own (opened by it or adopted for it): a second open one is a leak.
    await noteClose([{ tabId: tab.id, key: entry.key, owner, url: entry.url, reason: 'a second tab of a single-tab owner' }]);
    await browser.tabs.remove(tab.id).catch(() => undefined);
    registry.tabs = registry.tabs.filter(item => item.key !== entry.key);
    dropCurrent(registry, entry.key);
  }
  if (chosen === null) {
    const orphan = (await orphanTabs(registry)).find(tab => fits(liveUrl(tab)));
    if (orphan?.id !== undefined) chosen = orphan.id;
  }
  if (chosen === null) { await write(registry); return null; }
  const entry = await remember(registry, chosen, purpose, runId, runTitle);
  entry.url = liveUrl(await tabExists(chosen)) || entry.url;
  await write(registry);
  return chosen;
});

/** Tabs in the Comma group that no registry entry knows. A temporary search tab, or one made in the last minute, is not one. */
async function orphanTabs(registry: Registry): Promise<chrome.tabs.Tab[]> {
  const groups = await chrome.tabGroups?.query({ title: 'Comma' }).catch(() => []) ?? [];
  if (!groups.length) return [];
  const known = new Set(registry.tabs.map(item => item.tabId).filter(id => id !== null));
  const grouped = (await Promise.all(groups.map(group => chrome.tabs.query({ groupId: group.id }).catch(() => [] as chrome.tabs.Tab[])))).flat();
  return grouped.filter(tab => tab.id !== undefined && !known.has(tab.id) && !temporary.has(tab.id) && Date.now() - (extensionMade.get(tab.id) ?? 0) > 60_000);
}

/**
 * What to do with each orphan in the Comma group, decided from plain data so it can be tested.
 * A Gemini tab is adopted into a free slot; any other orphan Comma made is closed; a tab Comma did not make
 * (the user's own, adopted once and forgotten) is closed only when it is a plain duplicate of another tab
 * in the group, so nothing the user has is lost. The focused tab is never touched.
 */
export function planOrphans(orphans: Array<{ id: number; url: string; active?: boolean }>, options: { made: ReadonlySet<number>; others: ReadonlySet<string>; freeSlots: string[]; isSlotTab: (url: string) => boolean }): { adopt: Array<{ id: number; owner: string }>; close: number[] } {
  const adopt: Array<{ id: number; owner: string }> = [];
  const close: number[] = [];
  const free = [...options.freeSlots];
  const seen = new Set(options.others);
  for (const tab of orphans) {
    if (tab.active) { seen.add(tab.url); continue; }
    if (options.isSlotTab(tab.url) && free.length) { adopt.push({ id: tab.id, owner: free.shift()! }); seen.add(tab.url); continue; }
    if (options.made.has(tab.id) || seen.has(tab.url)) close.push(tab.id);
    else seen.add(tab.url);
  }
  return { adopt, close };
}

/** An entry the cleanup may close: a tab Comma opened (or a page opened from a run's click), not one handed to the user. */
const closable = (entry: Pick<AgentTab, 'made' | 'purpose'>) => (entry.made === true || entry.purpose === 'opened by click') && !HANDED_TO_USER.has(entry.purpose);
/** The shared owner, or a caller that passed `keep: false`: its tabs close after CALLER_IDLE_MS; anyone else's after RUN_IDLE_MS. */
const idleLimitOf = (owner: string, short: ReadonlySet<string>) => (owner === DEFAULT_OWNER || (short.has(owner) && owner.startsWith('caller:')) ? CALLER_IDLE_MS : RUN_IDLE_MS);

export type IdleClose = { tabId: number; key: string; runId: string; reason: string };
/**
 * Which open tabs to close because their owner is done with them, and why, from plain data so it can be tested. Never: a
 * tab Comma did not open (the user's own, or one the user chose in the side panel), one handed to the user (a
 * composer), the focused tab, a tab of an owner with a call running, or a tab of a `kept` owner (the Gemini slots reuse
 * theirs). `short`: callers that asked for the old 2 minutes (`keep: false`).
 */
export function planIdleClose(
  entries: Array<Pick<AgentTab, 'key' | 'tabId' | 'runId' | 'purpose' | 'made' | 'lastUsed' | 'openedAt'>>,
  rules: { now: number; open: ReadonlySet<number>; focused: ReadonlySet<number>; busy: ReadonlySet<string>; lastCall: ReadonlyMap<string, number>; kept: ReadonlySet<string>; short?: ReadonlySet<string>; urls?: ReadonlyMap<number, string> },
): IdleClose[] {
  const close = new Map<number, IdleClose>();
  const short = rules.short ?? new Set<string>();
  for (const entry of entries) {
    if (entry.tabId === null || !rules.open.has(entry.tabId) || rules.focused.has(entry.tabId) || close.has(entry.tabId)) continue;
    if (!closable(entry) || rules.busy.has(entry.runId) || rules.kept.has(entry.runId)) continue;
    // Made, then never steered: still blank long after it was opened.
    const blank = rules.urls?.get(entry.tabId) === 'about:blank' && rules.now - (Date.parse(entry.openedAt ?? '') || rules.now) >= BLANK_TAB_MS;
    const last = Math.max(rules.lastCall.get(entry.runId) ?? 0, Date.parse(entry.lastUsed) || 0);
    const limit = idleLimitOf(entry.runId, short);
    if (blank) close.set(entry.tabId, { tabId: entry.tabId, key: entry.key, runId: entry.runId, reason: `still blank ${Math.round(BLANK_TAB_MS / 1000)} s after it opened` });
    else if (rules.now - last >= limit) close.set(entry.tabId, { tabId: entry.tabId, key: entry.key, runId: entry.runId, reason: `no call for ${Math.round(limit / 60_000)} min${limit === CALLER_IDLE_MS && entry.runId.startsWith('caller:') ? ' (keep: false)' : ''}` });
  }
  // A tab also listed under a busy or focused owner's entry is never closed through another entry.
  for (const entry of entries) if (entry.tabId !== null && (rules.busy.has(entry.runId) || rules.kept.has(entry.runId) || !closable(entry))) close.delete(entry.tabId);
  return [...close.values()];
}
const focusedIds = async () => new Set((await browser.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => [] as chrome.tabs.Tab[])).map(tab => tab.id).filter((id): id is number => id !== undefined));

/**
 * Closes the tab a call has just finished with (an X timeline read), when the cleanup may close it at all (see
 * planIdleClose: never the user's own, a chosen or focused tab). The entry stays, closed, so the owner's next call
 * reopens it at its address. True when it was closed.
 */
export const closeWhenDone = (runId: string, tabId: number): Promise<boolean> => exclusive(async () => {
  const registry = await read();
  const owner = ownerOf(runId);
  const entries = registry.tabs.filter(item => item.tabId === tabId);
  const mine = entries.find(item => item.runId === owner);
  if (!mine || entries.some(item => !closable(item)) || !await tabExists(tabId) || (await focusedIds()).has(tabId)) return false;
  // Another owner's call running in this very tab keeps it.
  if (entries.some(item => item.runId !== owner && busy.has(item.runId))) return false;
  await noteClose([{ tabId, key: mine.key, owner, url: mine.url, reason: 'its work was done' }]);
  await browser.tabs.remove(tabId).catch(() => undefined);
  await write(registry);
  return true;
});

/**
 * Clean up the Comma group: adopt or close tabs the registry has forgotten, and close the tabs owners are done with
 * (planIdleClose). Runs on startup and every minute from the background worker. `slots` are the owners of
 * single-purpose tabs (the Gemini pool), each adopting one orphan that `isSlotTab` when it has no open tab of its own
 * and no call running; their tabs are reused by design, so they are never closed for being idle.
 */
export const sweepOrphans = (slots: { owners: string[]; isSlotTab: (url: string) => boolean; purpose: string; now?: number }): Promise<{ adopted: number; closed: number; idle: number }> => exclusive(async () => {
  if (!cleanupEnabled) return { adopted: 0, closed: 0, idle: 0 };
  // A fresh worker reads back who called when before it judges any tab idle.
  await restoreActivity();
  const registry = await read();
  const idle = await closeIdle(registry, new Set(slots.owners), slots.now ?? Date.now());
  const orphans = await orphanTabs(registry);
  if (!orphans.length) { if (idle) await write(registry); return { adopted: 0, closed: 0, idle }; }
  const busyNow = busyOwners();
  const freeSlots: string[] = [];
  for (const owner of slots.owners) {
    if (busyNow.has(owner)) continue;
    const opened = await Promise.all(registry.tabs.filter(item => item.runId === owner).map(item => tabExists(item.tabId)));
    if (!opened.some(Boolean)) freeSlots.push(owner);
  }
  const others = new Set((await Promise.all(registry.tabs.map(item => tabExists(item.tabId)))).filter(Boolean).map(tab => liveUrl(tab)));
  const made = new Set([...await readMadeIds(), ...extensionMade.keys()]);
  const plan = planOrphans(orphans.map(tab => ({ id: tab.id!, url: liveUrl(tab), active: tab.active })), { made, others, freeSlots, isSlotTab: slots.isSlotTab });
  for (const { id, owner } of plan.adopt) {
    const entry = await remember(registry, id, slots.purpose, owner, '');
    entry.made = true;
  }
  await noteClose(plan.close.map(id => ({ tabId: id, key: '', owner: '', url: liveUrl(orphans.find(tab => tab.id === id)), reason: 'an orphan in the Comma group' })));
  for (const id of plan.close) await browser.tabs.remove(id).catch(() => undefined);
  await write(registry);
  return { adopted: plan.adopt.length, closed: plan.close.length, idle };
});

/** Closes the registry's tabs whose owners are done with them; the entries stay, closed, to be reopened on the next call. */
async function closeIdle(registry: Registry, kept: ReadonlySet<string>, now: number): Promise<number> {
  const open = new Set<number>();
  const urls = new Map<number, string>();
  for (const entry of registry.tabs) {
    const tab = entry.tabId !== null ? await tabExists(entry.tabId) : null;
    if (!tab || entry.tabId === null) continue;
    open.add(entry.tabId);
    urls.set(entry.tabId, liveUrl(tab));
  }
  // A caller's `keep: false` lasts RUN_IDLE_MS from the call that asked for it.
  const short = new Set([...keepers].filter(([, choice]) => !choice.keep && now - choice.at < RUN_IDLE_MS).map(([owner]) => owner));
  const close = planIdleClose(registry.tabs, { now, open, focused: await focusedIds(), busy: busyOwners(), lastCall, kept, short, urls });
  await noteClose(close.map(item => ({ tabId: item.tabId, key: item.key, owner: item.runId, url: urls.get(item.tabId) ?? '', reason: item.reason })), now);
  for (const item of close) await browser.tabs.remove(item.tabId).catch(() => undefined);
  return close.length;
}

/**
 * Make a remembered tab of this run current again (reopened at its last URL if closed).
 * With `focus` the tab is also brought to the front: only for a human clicking "Go".
 */
export const reopen = (keyOrTabId: string | number, options: { runId?: string; focus?: boolean } = {}): Promise<AgentTab> => withRoom(options.runId === undefined ? '' : ownerOf(options.runId), async place => {
  const registry = await read();
  const owner = options.runId === undefined ? null : ownerOf(options.runId);
  const entry = registry.tabs.find(item => (item.key === keyOrTabId || item.tabId === Number(keyOrTabId)) && (owner === null || item.runId === owner));
  if (!entry) throw new Error(`No remembered agent tab "${keyOrTabId}"${owner ? ' for this run' : ''}. Use tabs_list.`);
  const open = await tabExists(entry.tabId);
  if (!open) { if (!place) return NEED_ROOM; await reopenEntry(entry, place); }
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

/** Remembered tabs of one run (or of every run when `runId` is omitted, for the side panel). `current` is per run; `closed` says when and why Comma closed a closed one. */
export async function listTabs(runId?: string): Promise<Array<AgentTab & { open: boolean; current: boolean; closed?: { at: number; reason: string } }>> {
  const registry = await read();
  const owner = runId === undefined ? null : ownerOf(runId);
  const shown = registry.tabs.filter(item => owner === null || item.runId === owner);
  const closes = await readCloses().catch(() => [] as TabClose[]);
  return Promise.all(shown.map(async item => {
    const open = Boolean(await tabExists(item.tabId));
    const closed = open ? null : closeOf(closes, item);
    return { ...item, open, current: topKey(registry, item.runId) === item.key, ...(closed ? { closed: { at: closed.at, reason: closed.reason } } : {}) };
  }));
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
