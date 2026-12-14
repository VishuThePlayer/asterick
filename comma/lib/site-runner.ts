/**
 * The tab-and-lane machinery of a site driver, written once as plain functions over a `site` object
 * (docs/design/aistudio-swap-plan.md 1.1, the "web" row): lane take and free, the watchdog, the slot tab (reuse, revive,
 * replace a stuck one, hand back a tab that left the site), the in-flight store, the CAPTCHA pause gate, the chat
 * registry's storage and the cleanup sweep's timing. AI Studio uses it; Gemini web keeps its own copy until it is
 * deleted (refactoring it is risky edits to code that is about to go). Imports only site-neutral files.
 */
import { browser } from 'wxt/browser';
import { closeWhenDone, forgetTab, listTabs, markBusy, openTab, releaseGeminiLeases, reuseTab, tabBudget } from './agent-tabs';
import { prepareTrustedInput as cdpPrepare, trustedClick as cdpClick, trustedKey as cdpKey, trustedType as cdpType, wakePage as cdpWake } from './cdp';
import { parseRegistry, tidy, type Registry } from './chat-registry';
import { GeminiQueue, QueueError, type JobSpec, type Lease } from './lane-queue';
import { reportProgress } from './gemini-progress';
import { serial } from './serial';
import { Backoff, backsOff, CaptchaPause, failurePayload, Pacer, pauseVerdict, recordInFlight, SiteError, type FailFacts, type InFlight, type PauseState } from './site-rules';

/** Everything the runner needs to know about a site. */
export type SiteSpec = {
  /** For log lines ("aistudio"). */
  name: string;
  /** For messages to a person ("AI Studio"). */
  label: string;
  host: string;
  /** The tab owner of a lane (`aistudio:shared:<lane>`). */
  owner: (lane: number) => string;
  /** The purpose recorded with the tab. */
  purpose: string;
  isSiteUrl: (url: string) => boolean;
  /** Where a new tab opens. */
  homeUrl: (user: number) => string;
  keys: { registry: string; inFlight: string; pause: string };
  captchaAlarm: string;
  /** What the CAPTCHA notice says. */
  needsYou: string;
  /** Lane B closes after this long idle; lane A after `residentIdleMs` (0: never). */
  laneBIdleMs: number;
  residentIdleMs: number;
};

export type Result = { ok: boolean; text: string; images?: string[] };
/** A request in session storage, with what a restarted worker needs to find its answer again. */
export type StoredRequest = InFlight<Result> & { owner?: string; user?: number; probe?: string; tabId?: number; temp?: boolean; prompt?: string };

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const PAGE_OP_MS = 20_000;
export const CDP_OP_MS = 10_000;
/** A tab must answer a tiny page script within this long to be reused. */
export const PROBE_MS = 4_000;
/** How often a step polls the page for its result. */
export const POLL_MS = 100;
export const WATCHDOG_MS = 5_000;
/** How often an idle lane A looks for chats still waiting to be deleted. */
export const SWEEP_EVERY_MS = 15_000;
/** How long an in-flight record is kept for a repeat or a recovery (it lives in storage.local, across reloads). */
export const IN_FLIGHT_KEEP_MS = 60 * 60_000;

export const ok = (value: Record<string, unknown>): Result => ({ ok: true, text: JSON.stringify(value) });
export const fail = (error: unknown, facts: FailFacts | null = null): Result => {
  const known = error instanceof SiteError ? error : new SiteError('failed', error instanceof Error ? error.message : String(error));
  return { ok: false, text: JSON.stringify(failurePayload(known, facts)) };
};

/** Polls `read` every `every` ms until `good` holds or `ms` ran out; returns the last value. */
export async function until<T>(read: () => Promise<T>, good: (value: T) => boolean, ms: number, every = POLL_MS): Promise<T> {
  const stop = Date.now() + ms;
  for (let value = await read(); ; value = await read()) {
    if (good(value) || Date.now() >= stop) return value;
    await sleep(every);
  }
}

export type SiteRunner = ReturnType<typeof createSiteRunner>;

/** The runner of one site: its queue, lanes, tabs, pause, back-off, registry and in-flight store. */
export function createSiteRunner(site: SiteSpec) {
  const tag = `[${site.name}]`;
  /** Every page and debugger call has an end: a frozen tab fails in seconds (`tab_unresponsive`) instead of holding a lane. */
  function bounded<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SiteError('tab_unresponsive', `The ${site.label} tab did not answer (${what}) within ${Math.round(ms / 1000)} s: the browser may have put it to sleep.`)), ms); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }
  const cdp = {
    prepare: (tabId: number) => bounded(cdpPrepare(tabId), CDP_OP_MS, 'debugger attach'),
    click: (tabId: number, x: number, y: number) => bounded(cdpClick(tabId, x, y), CDP_OP_MS, 'click'),
    key: (tabId: number, key: string) => bounded(cdpKey(tabId, key), CDP_OP_MS, 'key'),
    type: (tabId: number, text: string) => bounded(cdpType(tabId, text), CDP_OP_MS * 3, 'typing'),
    wake: (tabId: number) => bounded(cdpWake(tabId), CDP_OP_MS, 'wake'),
  };
  async function inPage<T>(tabId: number, func: (...args: never[]) => T | Promise<T>, args: unknown[], world?: 'MAIN', ms = PAGE_OP_MS): Promise<T | undefined> {
    const [result] = await bounded(browser.scripting.executeScript({ target: { tabId }, func: func as (...args: unknown[]) => T, args, ...(world ? { world } : {}) }), ms, func.name || 'page script');
    return result?.result as T | undefined;
  }

  // ---- the lanes: one queue, two tabs at most ----
  let laneBPlace: (() => void) | null = null;
  let askingB = false;
  let laneBDeniedUntil = 0;
  const laneUsed = [Date.now(), Date.now()];
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The tab each lane last ran on, so a lease taken back by force closes the tab its stuck holder is waiting on. */
  const laneTab: Array<number | null> = [null, null];
  /** Called when a lease is taken back or cancelled, with the request id (the driver marks it cancelled). */
  const cancelHooks: Array<(id: string) => void> = [];
  const queue = new GeminiQueue({ now: () => Date.now() }, {
    laneBReady: () => laneBPlace !== null,
    wantLaneB: () => {
      if (askingB || Date.now() < laneBDeniedUntil) return;
      askingB = true;
      void tabBudget.tryLease('gemini', site.owner(1)).then(release => {
        if (release) laneBPlace = release; else laneBDeniedUntil = Date.now() + 15_000;
      }).catch(() => { laneBDeniedUntil = Date.now() + 15_000; }).finally(() => { askingB = false; queue.pump(); });
    },
    onCancel: lease => { if (lease.id) for (const hook of cancelHooks) hook(lease.id); },
    wake: ms => { if (wakeTimer) return; wakeTimer = setTimeout(() => { wakeTimer = null; queue.pump(); }, ms + 50); },
    onRevoke: lease => {
      if (lease.id) for (const hook of cancelHooks) hook(lease.id);
      const tabId = laneTab[lease.lane] ?? null;
      laneTab[lease.lane] = null;
      if (tabId !== null && lease.why !== 'released') void browser.tabs.remove(tabId).catch(() => undefined);
      if (lease.lane === 1) dropLaneB();
    },
    log: line => console.warn(`${tag} ${line}`),
  });
  const dropLaneB = () => { const release = laneBPlace; laneBPlace = null; release?.(); };
  let watchdog: ReturnType<typeof setInterval> | null = null;
  const lastAhead = new Map<string, number>();
  /** The driver's idle work (the cleanup sweep), run by the watchdog while nothing waits. */
  let idleWork: (() => Promise<void>) | null = null;
  let sweeping = false;
  let lastSweep = 0;

  function startWatchdog() {
    if (watchdog) return;
    watchdog = setInterval(() => { void tick().catch(() => undefined); }, WATCHDOG_MS);
  }
  async function tick() {
    queue.expire();
    queue.pump();
    const view = queue.snapshot();
    for (const [index, waiter] of view.waiting.entries()) {
      if (!waiter.id || lastAhead.get(waiter.id) === index) continue;
      lastAhead.set(waiter.id, index);
      reportProgress(waiter.id, 'queued', { ahead: index, running: queue.running });
    }
    for (const id of [...lastAhead.keys()]) if (!view.waiting.some(waiter => waiter.id === id)) lastAhead.delete(id);
    await closeIdleLanes();
    if (idleWork && !sweeping && !queue.queued && !queue.holder(0) && Date.now() - lastSweep >= SWEEP_EVERY_MS) {
      lastSweep = Date.now();
      sweeping = true;
      void idleWork().catch(() => undefined).finally(() => { sweeping = false; });
    }
  }
  /** Lane B after its idle time, lane A after its own; never one in use, and never a tab he is looking at. */
  async function closeIdleLanes() {
    for (const lane of [1, 0] as const) {
      const idleMs = lane === 1 ? site.laneBIdleMs : site.residentIdleMs;
      if (!idleMs || queue.holder(lane) || Date.now() - laneUsed[lane]! < idleMs) continue;
      if (lane === 1 && queue.queued) continue;
      const tabId = await reuseTab(site.owner(lane), site.isSiteUrl, site.purpose).catch(() => null);
      if (tabId !== null && !queue.holder(lane)) await closeWhenDone(site.owner(lane), tabId).catch(() => false);
      if (lane === 1) dropLaneB();
      laneUsed[lane] = Date.now();
    }
  }
  /** A lane for a job, waiting in the queue. Turns a refusal into the tool's own failure. */
  async function takeLane(spec: JobSpec): Promise<Lease> {
    startWatchdog();
    try { return await queue.enqueue(spec); } catch (error) {
      if (!(error instanceof QueueError)) throw error;
      const code = error.code === 'busy' ? 'busy' : error.code === 'timeout' ? 'timeout' : 'cancelled';
      throw new SiteError(code, error.message, error.retryAfterMs ? { detail: `retry_after_ms=${error.retryAfterMs}` } : {});
    }
  }
  /** A lane for a short background job now (lane A only, never ahead of a waiting request), or null. */
  function background(kind: 'health' | 'snapshot' | 'forget' | 'cleanup', label: string, holdMs = 120_000): Lease | null {
    startWatchdog();
    return queue.tryTake({ id: jobId(kind), kind, cls: 2, label, deadlineAt: 0, holdMs, laneAOnly: true });
  }
  function freeLane(lease: Lease) {
    laneUsed[lease.lane] = Date.now();
    queue.release(lease);
  }
  const stillMine = (lease: Lease) => lease.state === 'held';
  /** Not taken back: held, or asked to stop and still within its grace. */
  const notTaken = (lease: Lease) => lease.state === 'held' || lease.state === 'cancelling';
  let jobIds = 0;
  const jobId = (kind: string) => `${kind}-${Date.now().toString(36)}-${(jobIds += 1)}`;

  // ---- tabs ----
  const keepTab = (tabId: number) => browser.tabs.update(tabId, { autoDiscardable: false } as never).catch(() => undefined);
  async function loaded(tabId: number, ms = 25_000) {
    await until(() => browser.tabs.get(tabId), tab => tab.status === 'complete', ms, 250);
    await sleep(500);
  }
  /** Whether a reused tab is alive: a discarded one is reloaded; any other must answer a tiny script (woken once if not). */
  async function revive(tabId: number, log: string[]): Promise<boolean> {
    const tab = await browser.tabs.get(tabId).catch(() => null) as (chrome.tabs.Tab & { frozen?: boolean }) | null;
    if (!tab) return false;
    if (tab.discarded || tab.status === 'unloaded') {
      await browser.tabs.reload(tabId).catch(() => undefined);
      log.push('tab:revived');
      await sleep(500);
      await loaded(tabId);
      return true;
    }
    const answers = (ms: number) => bounded(inPage<number>(tabId, () => 1, [], undefined, ms), ms, 'liveness probe').then(value => value === 1, () => false);
    if (!tab.frozen && await answers(PROBE_MS)) return true;
    log.push(tab.frozen ? 'tab:frozen' : 'tab:unresponsive');
    await cdp.wake(tabId).catch(() => undefined);
    return answers(PROBE_MS);
  }
  async function retireStuck(tabId: number, lane: number, log: string[], mark = 'tab:closed-stuck') {
    log.push(mark);
    console.warn(`${tag} ${mark}: tab ${tabId}${lane >= 0 ? ` (lane ${lane === 0 ? 'A' : 'B'})` : ''} did not answer; closed`);
    await bounded(browser.tabs.remove(tabId), CDP_OP_MS, 'closing a stuck tab').catch(() => undefined);
    if (lane >= 0 && laneTab[lane] === tabId) laneTab[lane] = null;
  }
  const onStuck = async (error: unknown, tabId: number | null, lane: number, log: string[]) => {
    if (tabId !== null && error instanceof SiteError && error.code === 'tab_unresponsive') await retireStuck(tabId, lane, log);
  };
  /**
   * The tab takeover rule (plan 1.2): a lane tab that left the site is his now. It is never navigated back: it is taken
   * off the owner's list and out of the Comma group (so no sweep closes it), and the lane opens a new one.
   */
  async function handBack(tabId: number, owner: string, lane: number, log: string[]) {
    log.push('tab:left-site');
    console.warn(`${tag} tab ${tabId} left ${site.host}: it is the user's now; a new one is opened`);
    for (const entry of await listTabs(owner).catch(() => [])) if (entry.tabId === tabId) await forgetTab(entry.key).catch(() => undefined);
    await (browser.tabs as unknown as { ungroup?: (ids: number) => Promise<void> }).ungroup?.(tabId)?.catch?.(() => undefined);
    if (lane >= 0 && laneTab[lane] === tabId) laneTab[lane] = null;
  }
  /** Whether the tab is still on the site (an unreadable tab counts as left: nothing is done in it). */
  async function onSite(tabId: number): Promise<boolean> {
    const tab = await browser.tabs.get(tabId).catch(() => null);
    const url = tab?.url || (tab as { pendingUrl?: string } | null)?.pendingUrl || '';
    return !!tab && site.isSiteUrl(url);
  }
  /** This lane's own background tab on the site: reused, revived, replaced when stuck, or new (a tab that left is handed back). */
  async function slotTab(owner: string, user: number, title: string, log: string[], lane = -1, url = site.homeUrl(user)): Promise<number> {
    const mine = await bounded(reuseTab(owner, site.isSiteUrl, site.purpose, title), PAGE_OP_MS, 'tab registry');
    if (mine !== null) {
      if (!await onSite(mine)) await handBack(mine, owner, lane, log);
      else {
        if (lane >= 0) laneTab[lane] = mine;
        await keepTab(mine);
        if (await revive(mine, log)) { log.push('tab:reuse'); return mine; }
        await retireStuck(mine, lane, log, 'tab:replaced-stuck');
      }
    }
    const entry = await bounded(openTab(owner, url, site.purpose, title), 100_000, 'opening a tab');
    if (entry.tabId === null) throw new SiteError('failed', 'Could not open a tab.');
    if (lane >= 0) laneTab[lane] = entry.tabId;
    log.push('load:open');
    await keepTab(entry.tabId);
    await loaded(entry.tabId);
    return entry.tabId;
  }

  // ---- the CAPTCHA pause, back-off and pacing ----
  const pacer = new Pacer();
  const backoff = new Backoff();
  const pause = new CaptchaPause({
    read: async () => (await browser.storage.local.get(site.keys.pause))[site.keys.pause] as PauseState | undefined,
    write: async state => { await browser.storage.local.set({ [site.keys.pause]: state }); },
  });
  const captchaError = () => new SiteError('captcha', `Google is asking for a CAPTCHA (unusual traffic). ${site.label} is paused: ${site.needsYou}. It resumes by itself once the check is done.`);
  const pausedError = () => new SiteError('captcha_paused', `${site.label} is paused for a CAPTCHA. ${site.needsYou}. It resumes by itself once the check is done.`);
  /** A CAPTCHA was seen: pause everything, bring the tab forward and tell him (once per pause). */
  async function onCaptcha(tabId: number | null, owner: string): Promise<void> {
    if (!await pause.pause(tabId, owner)) return;
    console.warn(`${tag} PAUSED: ${site.needsYou}`);
    if (tabId !== null) {
      const tab = await browser.tabs.update(tabId, { active: true }).catch(() => null);
      if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
    }
    await browser.notifications.create(site.captchaAlarm, { type: 'basic', iconUrl: chrome.runtime.getURL('icon-128.png'), title: `${site.label} needs you`, message: site.needsYou, requireInteraction: true }).catch(() => undefined);
    await browser.alarms.create(site.captchaAlarm, { periodInMinutes: 1 });
  }
  /** Checked before anything is opened: paused for a CAPTCHA, or this path is backing off after a failure. */
  async function refuseWhileWaiting(path: string): Promise<SiteError | null> {
    if (await pause.isPaused()) return pausedError();
    const wait = backoff.remaining(path);
    return wait > 0 ? new SiteError('backoff', `${site.label} failed a moment ago.`, { retryAt: new Date(Date.now() + wait).toISOString() }) : null;
  }
  /** The failure to report: a CAPTCHA on the page is a CAPTCHA whatever else went wrong; a failure backs its path off. */
  async function settle(error: unknown, tabId: number | null, owner: string, path: string, blocked: (tabId: number) => Promise<boolean>): Promise<SiteError> {
    let known = error instanceof SiteError ? error : new SiteError('failed', error instanceof Error ? error.message : String(error));
    if (known.code !== 'captcha' && known.code !== 'captcha_paused' && backsOff(known.code) && tabId !== null && await blocked(tabId).catch(() => false)) known = captchaError();
    if (known.code === 'captcha') await onCaptcha(tabId, owner);
    else if (backsOff(known.code)) { const wait = backoff.failed(path); console.warn(`${tag} ${known.code} on ${path}: next try in ${wait / 1000} s`); }
    return known;
  }
  /** Every minute while paused: look at the tab (never reload it); once `look` says the page is back, clear the pause. */
  async function captchaTick(look: (tabId: number) => Promise<{ composer: boolean; blocked: boolean } | null>): Promise<void> {
    const state = await pause.state();
    if (!state.paused) { await browser.alarms.clear(site.captchaAlarm); return; }
    const tab = state.tabId === null ? null : await browser.tabs.get(state.tabId).catch(() => null);
    const seen = !tab || state.tabId === null ? { tabOpen: false, composer: false, blocked: false } : await look(state.tabId).then(read => (read ? { tabOpen: true, ...read } : null)).catch(() => null);
    if (pauseVerdict(seen) === 'wait') return;
    if (await pause.resume()) {
      console.info(`${tag} resumed: the CAPTCHA is done`);
      await browser.notifications.create(site.captchaAlarm, { type: 'basic', iconUrl: chrome.runtime.getURL('icon-128.png'), title: `${site.label} is back`, message: `The check is done; ${site.label} requests resume.` }).catch(() => undefined);
    }
    await browser.alarms.clear(site.captchaAlarm);
  }
  async function resumeWatch(): Promise<void> {
    startWatchdog();
    if (await pause.isPaused()) await browser.alarms.create(site.captchaAlarm, { periodInMinutes: 1 });
  }

  // ---- storage: the chat registry and the in-flight requests ----
  const storageLock = serial();
  let registryCorrupt = false;
  async function readRegistry(): Promise<Registry> {
    const { registry, corrupt } = parseRegistry((await browser.storage.local.get(site.keys.registry))[site.keys.registry]);
    registryCorrupt = corrupt;
    return registry;
  }
  /** One read-modify-write of the registry at a time. Bad data is never overwritten (and nothing is deleted from it). */
  const changeRegistry = (apply: (registry: Registry) => Registry) => storageLock(async () => {
    const registry = await readRegistry();
    if (registryCorrupt) return registry;
    const next = tidy(apply(registry), Date.now());
    await browser.storage.local.set({ [site.keys.registry]: next });
    return next;
  });
  // storage.local, not storage.session: session storage is wiped when the extension reloads (a deploy, or the laptop's
  // reload), and a request sent before that must still be found (read again in place, or lost_after_send), never typed
  // twice. Records older than IN_FLIGHT_KEEP_MS are ignored (after a browser restart, say).
  const sessionArea = () => browser.storage.local;
  const readInFlight = async (): Promise<StoredRequest[]> => (((await sessionArea().get(site.keys.inFlight))?.[site.keys.inFlight] ?? []) as StoredRequest[]).filter(item => Date.now() - (item.at ?? 0) < IN_FLIGHT_KEEP_MS);
  /** Records a request's phase (and, from `sent` on, what a restarted worker needs to find its answer). */
  async function markInFlight(id: string, phase: StoredRequest['phase'], extra: Partial<StoredRequest> = {}) {
    const area = sessionArea();
    if (!id) return;
    await storageLock(async () => {
      const list = await readInFlight();
      const known = list.find(item => item.id === id);
      const result = extra.result && extra.result.text.length < 256_000 ? extra.result : undefined;
      const { result: _drop, ...rest } = extra;
      const entry: StoredRequest = { ...(known ?? {}), ...rest, id, phase, at: Date.now(), chatId: extra.chatId || known?.chatId || '', ...(result ? { result } : {}) };
      if (phase !== 'done') delete entry.result;
      await area.set({ [site.keys.inFlight]: recordInFlight(list as Array<InFlight<Result>>, entry) });
    }).catch(() => undefined);
  }

  /** Frees every lane and lease at once (the laptop's reset): running requests are cancelled, the lanes' tabs closed. */
  async function reset(why: string) {
    const before = queue.snapshot();
    const { freed, dropped } = queue.reset(why);
    dropLaneB();
    const leases = releaseGeminiLeases();
    backoff.clear();
    for (const lane of [0, 1]) {
      if (laneTab[lane] !== null) { await browser.tabs.remove(laneTab[lane]!).catch(() => undefined); laneTab[lane] = null; }
      laneUsed[lane] = Date.now();
    }
    console.warn(`${tag} RESET (${why}): freed ${freed.length} lane(s), dropped ${dropped.length} waiting, ${leases} budget lease(s)`);
    return { freed: freed.map(lease => ({ lane: lease.lane === 0 ? 'A' : 'B', id: lease.id, kind: lease.kind, held_ms: Date.now() - lease.since })), dropped, budget_leases: leases, before };
  }

  return {
    site, queue, laneTab, cdp, bounded, inPage, markBusy,
    startWatchdog, takeLane, background, freeLane, stillMine, notTaken, jobId,
    onIdle: (work: () => Promise<void>) => { idleWork = work; },
    onCancel: (hook: (id: string) => void) => { cancelHooks.push(hook); },
    laneBReady: () => laneBPlace !== null,
    loaded, revive, retireStuck, onStuck, handBack, onSite, slotTab, keepTab,
    pacer, backoff, pause, captchaError, pausedError, onCaptcha, refuseWhileWaiting, settle, captchaTick, resumeWatch,
    readRegistry, changeRegistry, isRegistryCorrupt: () => registryCorrupt, readInFlight, markInFlight,
    reset,
  };
}
