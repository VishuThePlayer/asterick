import { browser } from 'wxt/browser';
import { closeWhenDone, markBusy, openTab, releaseGeminiLeases, reuseTab, sweepOrphans, tabBudget } from './agent-tabs';
import { canActOn } from './allowed-sites';
import { prepareTrustedInput as cdpPrepare, trustedClick as cdpClick, trustedKey as cdpKey, trustedType as cdpType, wakePage as cdpWake } from './cdp';
import { raise } from './requests';
import { serial } from './serial';
import { geminiAct, geminiCanvas, geminiCanvasCopy, geminiCanvasModels, geminiCanvasScroll, geminiFetchImages, geminiHealth, geminiRead, geminiSnapshot, geminiWatch, type ClickKind, type GeminiActResult, type GeminiCanvas, type GeminiPrepared, type GeminiHealth, type GeminiReading, type GeminiSample, type WatchOutcome } from './gemini-page';
import { hasProgressSink, reportPartial, reportProgress, reportSuffix } from './gemini-progress';
import { BACKGROUND_HOLD_MS, classOf, GeminiQueue, QueueError, type JobSpec, type Lease } from './gemini-queue';
import {
  ADOPT_ONCE, adoptKnown, afterDeleted, afterDeleteFailed, cleanupSummary, deletable, deleteDrift, dueFor, keepChat as keepRecord, markDone, migrateV1, noteLive, parseRegistry, probeHashOf, probeMatches,
  requeue, tidy, type ChatReason, type ChatRecord, type DeleteStep, type Registry,
} from './gemini-registry';
import { CONTROL_WORDS, GEMINI_SELECTORS, IDLE_CONTROLS, IMAGE_TOOL_NAMES, PICTURE_CONTROLS, REQUIRED_CONTROLS, type Control } from './gemini-selectors';
import {
  artifactKind, backsOff, documentFile, Backoff, CaptchaPause, canvasBlock, canvasEntry, chatIdOf, chatUrl, classifyNotice, DEGRADED_NOTES, DriftTracker, failurePayload, finishOf, firstSentence,
  GEMINI_CALLERS, GEMINI_HOST, GeminiError, healthDue, HEALTH_EVERY_MS, imagePrompt, interruptedVerdict, isGeminiUrl, isNewChatUrl, isToolPrompt, limitFiles, matchModel, matchThinking,
  geminiArgsRefusal, labelModel, labelThinking, modelMissing, PREWARM_FRESH_MS, prewarmWanted, newChatUrl, onAccount, Pacer, stablePrefix, Timings, type PickerHint, parseGeminiArgs, pathOf, pauseVerdict, recordInFlight, RequestLog, slotOwner, uniquePaths, useTemporary, watchBudget,
  CDP_TYPE_FROM, composerHolds, newFacts, stallOf, squeeze, typeWaitMs, type FailFacts, type PartialShape, type TypeVia,
  DEFAULT_POOL, MAX_POOL, type Artifact, type CanvasPart, type CanvasReadBy, type GeminiArgs, type InFlight, type PauseState,
} from './gemini-web-rules';

/**
 * The gemini_web, gemini_models, gemini_health and gemini_forget tools: Gemini's web chat in the user's own signed-in
 * browser. Up to `pool` requests run side by side, each in its own background tab; a tab does one request at a time
 * and is reused. The page is driven from script first (events, click(), a MutationObserver); a real CDP click or key is
 * used only where the page ignored the script, and the path that ran is reported in `paths`. Signs of a page that
 * changed are reported in `notes`; a control a request cannot do without fails fast as `selector_drift`.
 */
type Context = { runId: string; runTitle: string };
type Result = { ok: boolean; text: string; images?: string[] };

const SEL = GEMINI_SELECTORS;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// ---- every page and debugger call has an end ----
/**
 * A tab the browser froze (Edge's sleeping tabs, energy saver) runs no page script and answers no debugger command
 * until it is woken: an `executeScript` on it never settles. Every such call is raced against a timer, so a request
 * on a frozen tab fails in seconds (`tab_unresponsive`) and gives its lane back, instead of holding it for ever.
 */
export const PAGE_OP_MS = 20_000;
export const CDP_OP_MS = 10_000;
export function bounded<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new GeminiError('tab_unresponsive', `The Gemini tab did not answer (${what}) within ${Math.round(ms / 1000)} s: the browser may have put it to sleep.`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
const prepareTrustedInput = (tabId: number) => bounded(cdpPrepare(tabId), CDP_OP_MS, 'debugger attach');
const trustedClick = (tabId: number, x: number, y: number) => bounded(cdpClick(tabId, x, y), CDP_OP_MS, 'click');
const trustedKey = (tabId: number, key: string) => bounded(cdpKey(tabId, key), CDP_OP_MS, 'key');
const trustedType = (tabId: number, text: string) => bounded(cdpType(tabId, text), CDP_OP_MS * 3, 'typing');
const wakePage = (tabId: number) => bounded(cdpWake(tabId), CDP_OP_MS, 'wake');

// ---- the lanes: one queue, two tabs at most (docs/design/gemini-tab-manager.md 2.1, 2.2) ----
/** Lane B closes after this long without a request; lane A (the resident tab) after RESIDENT_IDLE_MS (0: never). */
export const LANE_B_IDLE_MS = 2 * 60_000;
export const RESIDENT_IDLE_MS = 30 * 60_000;
/** What the bridge waits for a call with no deadline (GEMINI_TIMEOUT_MS there): a request's lease ends 20 s after it. */
const BRIDGE_WAIT_MS = 240_000;
const LEASE_SLACK_MS = 20_000;
const WATCHDOG_MS = 5_000;
const laneOwner = (lane: number) => slotOwner('shared', lane);
/** Lane B's place in the general tab budget (null: it has none, so it does not open). */
let laneBPlace: (() => void) | null = null;
let askingB = false;
let laneBDeniedUntil = 0;
const laneUsed = [Date.now(), Date.now()];
let wakeTimer: ReturnType<typeof setTimeout> | null = null;
/** The tab each lane last ran on, so a lease taken back by force closes the tab its stuck holder is waiting on. */
const laneTab: Array<number | null> = [null, null];
const queue = new GeminiQueue({ now: () => Date.now() }, {
  laneBReady: () => laneBPlace !== null,
  wantLaneB: () => {
    if (askingB || Date.now() < laneBDeniedUntil) return;
    askingB = true;
    void tabBudget.tryLease('gemini', laneOwner(1)).then(release => {
      if (release) laneBPlace = release; else laneBDeniedUntil = Date.now() + 15_000;
    }).catch(() => { laneBDeniedUntil = Date.now() + 15_000; }).finally(() => { askingB = false; queue.pump(); });
  },
  onCancel: lease => { if (lease.id) requests.cancel(lease.id); },
  wake: ms => { if (wakeTimer) return; wakeTimer = setTimeout(() => { wakeTimer = null; queue.pump(); }, ms + 50); },
  onRevoke: lease => {
    // The holder may be stuck on a page call that never returns: closing its tab makes that call fail, and its request
    // is marked cancelled so it stops at its next step. Its late release frees nothing (the token moved on).
    if (lease.id) requests.cancel(lease.id);
    const tabId = laneTab[lease.lane] ?? null;
    laneTab[lease.lane] = null;
    if (tabId !== null && lease.why !== 'released') void browser.tabs.remove(tabId).catch(() => undefined);
    if (lease.lane === 1) dropLaneB();
  },
  log: line => console.warn(`[gemini_web] ${line}`),
});
const dropLaneB = () => { const release = laneBPlace; laneBPlace = null; release?.(); };
let watchdog: ReturnType<typeof setInterval> | null = null;
const lastAhead = new Map<string, number>();
/** Every 5 s: stale leases expire, waiting requests hear how many are ahead, and idle lanes close. */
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
  void sweepDue().catch(() => undefined);
}

/** How often an idle Comma looks for chats still waiting to be deleted. */
export const SWEEP_EVERY_MS = 15_000;
let sweeping = false;
let lastSweep = 0;
/**
 * Pays the cleanup debt while nothing is asking for Gemini: a burst of Neon turns (each its own chat) makes every
 * request's cleanup yield to the next one, and a pass deletes at most CLEANUP_PER_PASS, so the rest used to wait for
 * a later request. Here a free lane A deletes what is due (registry chats only, the same checks as any delete).
 */
async function sweepDue(): Promise<void> {
  if (sweeping || queue.queued || queue.holder(0) || Date.now() - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = Date.now();
  sweeping = true;
  try {
    if (registryCorrupt || await pause.isPaused()) return;
    // tidy() runs on every write: a `live` chat whose request died becomes due here.
    const registry = await changeRegistry(current => current);
    const due = dueFor(registry, '', Date.now());
    if (!due.length) return;
    const lease = queue.tryTake({ id: jobId('sweep'), kind: 'forget', cls: 2, label: 'cleanup', deadlineAt: 0, holdMs: BACKGROUND_HOLD_MS, laneAOnly: true });
    if (!lease) return;
    const owner = laneOwner(lease.lane);
    const idle = markBusy(owner);
    try {
      // No permission prompt from a background sweep: without the site allowed, it simply does not run.
      if (!await canActOn(newChatUrl(due[0]!.user))) return;
      const tabId = await slotTab(owner, { user: due[0]!.user }, 'Gemini web (cleanup)', [], lease.lane);
      await cleanup(tabId, owner, lease, []);
    } catch (error) {
      await onStuck(error, laneTab[lease.lane] ?? null, lease.lane, []);
    } finally { idle(); freeLane(lease); }
  } finally { sweeping = false; }
}
/** Lane B after 2 minutes idle, lane A after 30; never one in use, and never a tab he is looking at (closeWhenDone). */
async function closeIdleLanes() {
  for (const lane of [1, 0] as const) {
    const idleMs = lane === 1 ? LANE_B_IDLE_MS : RESIDENT_IDLE_MS;
    if (!idleMs || queue.holder(lane) || Date.now() - laneUsed[lane]! < idleMs) continue;
    if (lane === 1 && queue.queued) continue;
    const tabId = await reuseTab(laneOwner(lane), isGeminiUrl, 'gemini web').catch(() => null);
    if (tabId !== null && !queue.holder(lane)) await closeWhenDone(laneOwner(lane), tabId).catch(() => false);
    if (lane === 1) dropLaneB();
    laneUsed[lane] = Date.now();
  }
}
/** A lane for a job, waiting in the queue. Turns a refusal into the tool's own failure. */
async function takeLane(spec: JobSpec): Promise<Lease> {
  startWatchdog();
  try { return await queue.enqueue(spec); }
  catch (error) {
    if (!(error instanceof QueueError)) throw error;
    const code = error.code === 'busy' ? 'busy' : error.code === 'timeout' ? 'timeout' : 'cancelled';
    throw new GeminiError(code, error.message, error.retryAfterMs ? { detail: `retry_after_ms=${error.retryAfterMs}` } : {});
  }
}
/** Gives a lane back (a no-op when it was already taken back). */
function freeLane(lease: Lease) {
  laneUsed[lease.lane] = Date.now();
  queue.release(lease);
}
const stillMine = (lease: Lease) => lease.state === 'held';
/** Not taken back: held, or asked to stop and still within its grace (a short cleanup may still run). */
const notTaken = (lease: Lease) => lease.state === 'held' || lease.state === 'cancelling';
let jobIds = 0;
const jobId = (kind: string) => `${kind}-${Date.now().toString(36)}-${(jobIds += 1)}`;

/** Request starts are at least 3 s apart across all slots; a failed path waits 1, 2, 4, 8 minutes. */
const pacer = new Pacer();
const backoff = new Backoff();
const drift = new DriftTracker();
/** The last health read (memory only: a restarted service worker reads it again on its first request). */
const health: { at: number; result: (GeminiHealth & { checked_at: string }) | null } = { at: 0, result: null };
/** "Paused: captcha" lives in extension storage, so a restarted service worker still knows it. */
const PAUSE_KEY = 'commaGeminiPause';
const pause = new CaptchaPause({
  read: async () => (await browser.storage.local.get(PAUSE_KEY))[PAUSE_KEY] as PauseState | undefined,
  write: async state => { await browser.storage.local.set({ [PAUSE_KEY]: state }); },
});
export const CAPTCHA_ALARM = 'comma-gemini-captcha';
const NEEDS_YOU = 'Gemini needs you: tick the check in the Gemini tab';
const storageLock = serial();
/** The old lists (before the registry): read once to migrate, then removed. */
const CHATS_KEY = 'commaGeminiChats';
const KEPT_KEY = 'commaGeminiKept';
export const REGISTRY_KEY = 'commaGeminiRegistry';
export const ADOPTED_KEY = 'commaGeminiAdopted';
const IN_FLIGHT_KEY = 'commaGeminiInFlight';
const MODELS_TTL_MS = 6 * 3_600_000;
const modelCache = { names: [] as string[], current: '', at: 0, user: -1 };
/** One in-page watch round, and how late it may come back (a hidden tab's timers run late) before it is given up. */
export const WATCH_ROUND_MS = 15_000;
const WATCH_LATE_MS = 15_000;
/** An empty answer is waited for this long before it counts as `empty`. */
export const EMPTY_MS = 10_000;

/** A failure reply; with `facts`, what the request knew when it failed (stage, paths, timings, whether it was sent). */
const fail = (error: unknown, facts: FailFacts | null = null): Result => {
  const known = error instanceof GeminiError ? error : new GeminiError('failed', error instanceof Error ? error.message : String(error));
  return { ok: false, text: JSON.stringify(failurePayload(known, facts)) };
};
const ok = (value: Record<string, unknown>): Result => ({ ok: true, text: JSON.stringify(value) });

// ---- the chats this tool made (only they are ever deleted, even after a restart) ----
let registryCorrupt = false;
/** The registry, migrated from the old lists on first use, with the owner's three test chats adopted once. */
async function readRegistry(): Promise<Registry> {
  const stored = await browser.storage.local.get([REGISTRY_KEY, CHATS_KEY, KEPT_KEY, ADOPTED_KEY]);
  let { registry, corrupt } = parseRegistry(stored[REGISTRY_KEY]);
  registryCorrupt = corrupt;
  let changed = false;
  if (stored[REGISTRY_KEY] === undefined && (stored[CHATS_KEY] !== undefined || stored[KEPT_KEY] !== undefined)) {
    registry = migrateV1((stored[CHATS_KEY] ?? []) as Array<{ id: string; owner: string; user: number }>, (stored[KEPT_KEY] ?? []) as Array<{ id: string; owner: string; user: number; at: number; reason: string }>, Date.now());
    changed = true;
  }
  if (!stored[ADOPTED_KEY] && !corrupt) { registry = adoptKnown(registry, ADOPT_ONCE, 1, Date.now()); changed = true; }
  if (changed) {
    await browser.storage.local.set({ [REGISTRY_KEY]: registry, [ADOPTED_KEY]: 1 });
    await browser.storage.local.remove([CHATS_KEY, KEPT_KEY]).catch(() => undefined);
  }
  return registry;
}
/** One read-modify-write of the registry at a time. Bad data is never overwritten (and nothing is deleted from it). */
const changeRegistry = (apply: (registry: Registry) => Registry) => storageLock(async () => {
  const registry = await readRegistry();
  if (registryCorrupt) return registry;
  const next = tidy(apply(registry), Date.now());
  await browser.storage.local.set({ [REGISTRY_KEY]: next });
  return next;
});

/** Keeps a chat for "Open in Gemini" a week: no cleanup deletes it. Returns its address. */
async function keep(chat: { id: string; user: number }, reason: ChatReason): Promise<string> {
  await changeRegistry(registry => keepRecord(registry, chat.id, reason, Date.now()));
  return chatUrl(chat.user, chat.id);
}

// ---- requests interrupted by a service-worker restart (session storage outlives the worker, not the browser) ----
type Stored = InFlight<Result>;
const sessionArea = () => (browser.storage as unknown as { session?: typeof browser.storage.local }).session ?? null;
const readInFlight = async (): Promise<Stored[]> => ((await sessionArea()?.get(IN_FLIGHT_KEY))?.[IN_FLIGHT_KEY] ?? []) as Stored[];
async function markInFlight(id: string, phase: Stored['phase'], chatId = '', result?: Result) {
  const area = sessionArea();
  if (!id || !area) return;
  await storageLock(async () => {
    const list = await readInFlight();
    const known = list.find(item => item.id === id);
    // A finished request keeps its result for a repeat after a restart, when it is small enough to store.
    const keepResult = result && result.text.length + (result.images ?? []).reduce((sum, image) => sum + image.length, 0) < 256_000 ? result : undefined;
    await area.set({ [IN_FLIGHT_KEY]: recordInFlight(list, { id, phase, at: Date.now(), chatId: chatId || known?.chatId || '', ...(keepResult ? { result: keepResult } : {}) }) });
  }).catch(() => undefined);
}

// ---- page access ----
async function act(tabId: number, action: Parameters<typeof geminiAct>[0]): Promise<GeminiActResult> {
  const [result] = await bounded(browser.scripting.executeScript({ target: { tabId }, func: geminiAct as (...args: unknown[]) => GeminiActResult, args: [action, SEL] }), PAGE_OP_MS, action.op);
  return (result?.result as GeminiActResult | undefined) ?? { ok: false, text: 'page script returned nothing' };
}
async function sample(tabId: number): Promise<GeminiSample> {
  const [result] = await bounded(browser.scripting.executeScript({ target: { tabId }, func: geminiWatch as (...args: unknown[]) => GeminiSample, args: [0, 0, 0, false, SEL] }), PAGE_OP_MS, 'read');
  return result?.result as GeminiSample;
}
async function inPage<T>(tabId: number, func: (...args: never[]) => T | Promise<T>, args: unknown[], world?: 'MAIN', ms = 30_000): Promise<T | undefined> {
  const [result] = await bounded(browser.scripting.executeScript({ target: { tabId }, func: func as (...args: unknown[]) => T, args, ...(world ? { world } : {}) }), ms, func.name || 'page script');
  return result?.result as T | undefined;
}
/** How often a step polls the page for its result (live 2026-12-14: 250 to 300 ms polls were a good share of the overhead). */
export const POLL_MS = 100;
async function until<T>(read: () => Promise<T>, good: (value: T) => boolean, ms: number, every = POLL_MS): Promise<T> {
  const stop = Date.now() + ms;
  for (let value = await read(); ; value = await read()) {
    if (good(value) || Date.now() >= stop) return value;
    await sleep(every);
  }
}

/** Press a control from script; if `worked` does not turn true, press it with a real click. Says which path ran. */
async function press(tabId: number, kind: ClickKind, name: string | undefined, worked: () => Promise<boolean>, log: string[]): Promise<boolean> {
  const spec = { kind, ...(name ? { name } : {}) };
  const clicked = await act(tabId, { op: 'click', ...spec });
  if (clicked.ok && await until(worked, Boolean, 2_500)) { log.push(`${kind}:script`); return true; }
  const point = await act(tabId, { op: 'point', ...spec });
  if (!point.ok || point.x === undefined || point.y === undefined) return false;
  await prepareTrustedInput(tabId).catch(() => undefined);
  await trustedClick(tabId, point.x, point.y);
  const done = await until(worked, Boolean, 3_000);
  log.push(`${kind}:${done ? 'cdp' : 'failed'}`);
  return done;
}

async function loaded(tabId: number, ms = 25_000) {
  await until(() => browser.tabs.get(tabId), tab => tab.status === 'complete', ms, 250);
  await sleep(500);
}

/** This lane's own background tab on Gemini (opened once, then reused; a stuck one is replaced). */
async function slotTab(owner: string, args: Pick<GeminiArgs, 'user'>, title: string, log: string[], lane = -1): Promise<number> {
  // The slot's open tab is reused whatever page it is on (a chat, a sign-in redirect): newChat steers it back.
  // With none, a forgotten Gemini tab in the Comma group is adopted before a new one is opened.
  const mine = await bounded(reuseTab(owner, isGeminiUrl, 'gemini web', title), PAGE_OP_MS, 'tab registry');
  if (mine !== null) {
    if (lane >= 0) laneTab[lane] = mine;
    await keepTab(mine);
    if (await revive(mine, log)) { log.push('tab:reuse'); return mine; }
    // Live 2026-12-14: a reused tab whose page scripts never returned held both lanes until it was closed by hand.
    await retireStuck(mine, lane, log, 'tab:replaced-stuck');
  }
  // Opening may wait for a place in the general tab budget (at most TAB_WAIT_MS there).
  const entry = await bounded(openTab(owner, newChatUrl(args.user), 'gemini web', title), 100_000, 'opening a tab');
  if (entry.tabId === null) throw new GeminiError('failed', 'Could not open a tab.');
  if (lane >= 0) laneTab[lane] = entry.tabId;
  log.push('load:open');
  await keepTab(entry.tabId);
  await loaded(entry.tabId);
  return entry.tabId;
}
/** A tab must answer a tiny page script within this long to be reused. */
export const PROBE_MS = 4_000;
/**
 * Whether a reused tab is alive, before anything is typed. A discarded or unloaded tab (Edge restores tabs unloaded
 * after a restart) is reloaded. Any other must answer a tiny page script within PROBE_MS; one that does not (frozen,
 * Edge's sleeping tabs, or a page stuck mid-load) is woken over the debugger and probed once more. False: stuck.
 */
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
  await wakePage(tabId).catch(() => undefined);
  return answers(PROBE_MS);
}
/**
 * A stuck tab is closed (a page call still waiting on it fails with it) and forgotten by its lane; the next use opens
 * a fresh one. Logged, and said in the request's paths.
 */
async function retireStuck(tabId: number, lane: number, log: string[], mark = 'tab:closed-stuck') {
  log.push(mark);
  console.warn(`[gemini_web] ${mark}: tab ${tabId}${lane >= 0 ? ` (lane ${lane === 0 ? 'A' : 'B'})` : ''} did not answer; closed`);
  await bounded(browser.tabs.remove(tabId), CDP_OP_MS, 'closing a stuck tab').catch(() => undefined);
  if (lane >= 0 && laneTab[lane] === tabId) laneTab[lane] = null;
}
/** A page call ran past its deadline: the tab is stuck. Closed, so the lane's next use starts on a fresh one. */
const onStuck = async (error: unknown, tabId: number | null, lane: number, log: string[]) => {
  if (tabId !== null && error instanceof GeminiError && error.code === 'tab_unresponsive') await retireStuck(tabId, lane, log);
};
/** A slot tab is never discarded by the browser to save memory: a discarded tab loses a request mid-answer. */
const keepTab = (tabId: number) => browser.tabs.update(tabId, { autoDiscardable: false } as never).catch(() => undefined);

/** Starts a fresh chat inside the open tab with Gemini's own "New chat" (no page load). False when the page has no such button. */
async function pressNewChat(tabId: number, user: number, log: string[]): Promise<boolean> {
  const clicked = await act(tabId, { op: 'click', kind: 'new-chat' });
  if (!clicked.ok) return false;
  const there = await until(async () => isNewChatUrl((await browser.tabs.get(tabId)).url ?? '', user), Boolean, 6_000);
  await sleep(100);
  if (there) log.push('new-chat:click');
  return there;
}

/** The last requests by id, so a repeat is never typed into Gemini again and Cancel can find a running one. */
const requests = new RequestLog<Result>();
const cancelledError = () => new GeminiError('cancelled', 'The caller cancelled this request.');
/** A control the request cannot do without is missing: the page changed. Fails in seconds, naming the control. */
const driftError = (control: Control) => new GeminiError('selector_drift', `Gemini's page changed: ${CONTROL_WORDS[control] ?? control} (${control}) was not found. Neon is degraded until Comma is updated.`, { detail: control });

async function newChat(tabId: number, user: number, log: string[], notes: string[]): Promise<GeminiSample & { prepared: GeminiPrepared | null }> {
  // A CAPTCHA already on the page is reported before anything is clicked or loaded.
  const before = await sample(tabId).catch(() => null);
  if (before?.blocked) throw captchaError();
  // A tab lane A left on a fresh new chat (prewarm), still on it with nothing in it: no New chat click. The account,
  // CAPTCHA, notice and prompt-box checks below still run on it.
  const warmAt = prewarmed.get(tabId) ?? 0;
  prewarmed.delete(tabId);
  const warm = !!before && Date.now() - warmAt < PREWARM_FRESH_MS && isNewChatUrl((await browser.tabs.get(tabId)).url ?? '', user) && before.composer && before.responses === 0 && !before.loginNeeded;
  if (warm) log.push('new-chat:warm');
  const pressed = warm ? false : await pressNewChat(tabId, user, log);
  // Only when the tab is not on a new chat and has no "New chat" button (gone or broken) is it navigated: a page load.
  if (!isNewChatUrl((await browser.tabs.get(tabId)).url ?? '', user)) { await browser.tabs.update(tabId, { url: newChatUrl(user) }); log.push('load:navigate'); await sleep(400); await loaded(tabId); }
  await wakePage(tabId).catch(() => undefined);
  const began = Date.now();
  // A page that shows Gemini's other controls but no prompt box for 8 s has changed: that is said at once, not after 25 s.
  const seen = await until(() => sample(tabId).catch(() => null), value => !!value && (value.loginNeeded || value.blocked || (value.composer && (!pressed || value.responses === 0)) || (value.appShown && !value.composer && Date.now() - began >= 8_000)), 25_000);
  if (!seen) throw new GeminiError('no_composer', 'The Gemini page did not load.');
  if (seen.blocked) throw captchaError();
  if (seen.loginNeeded && !seen.blocked) throw new GeminiError('not_logged_in', `Not logged in to Gemini (account /u/${user}). Sign in in the browser, then try again.`);
  if (!seen.composer && seen.appShown) throw driftError('composer');
  if (!seen.composer) throw new GeminiError('no_composer', 'Gemini showed no prompt box (the page changed, or the account has no access).');
  // Google may send the tab to another signed-in account (/u/0 for /u/1): never run a request there.
  const url = (await browser.tabs.get(tabId)).url ?? seen.url;
  if (!onAccount(url, user)) {
    const account = (await act(tabId, { op: 'account' }).catch(() => null))?.text.replace(/^google account:?\s*/i, '') ?? '';
    const path = (() => { try { return new URL(url).pathname.split('/app')[0] || '/'; } catch { return url; } })();
    throw new GeminiError('wrong_account', `Edge is on a different Google account (${account || path}), not account /u/${user}. Switch to that account in the Gemini tab, or change the Neon account in Settings.`);
  }
  await closeDialogs(tabId, notes, seen);
  // A freshly opened tab shows the prompt box before the model picker: wait for the picker too. The same page call
  // reads what the request looks at next (the picker's label, Temporary chat, tools, account), so they cost no more.
  let ready = await until(() => act(tabId, { op: 'prepare' }), read => read.ok, 10_000);
  // No model picker after 10 s on a new chat (a stale Gemini bundle in a long-open tab, a half-drawn page): the page is
  // reloaded once and read again, so a request never goes on blind (it would fail "no model in its picker").
  if (!ready.ok) {
    log.push('picker:reload');
    await browser.tabs.update(tabId, { url: newChatUrl(user) }).catch(() => undefined);
    await browser.tabs.reload(tabId).catch(() => undefined);
    await sleep(400);
    await loaded(tabId);
    await wakePage(tabId).catch(() => undefined);
    ready = await until(() => act(tabId, { op: 'prepare' }), read => read.ok, 15_000);
  }
  // Task mode of the Chat | Task toggle is switched back to Chat before anything is typed (Chat is what a request needs).
  if (ready.prepare?.mode === 'task') {
    const back = await press(tabId, 'mode-chat', undefined, async () => (await act(tabId, { op: 'mode-state' })).text !== 'task', log);
    if (back) { notes.push('mode:chat-restored'); ready = await until(() => act(tabId, { op: 'prepare' }), read => read.ok, 5_000); }
    else notes.push('mode:task-stuck');
  }
  return { ...seen, prepared: ready.prepare ?? null };
}

/**
 * A promo or notice over the page is closed with Escape, and only with Escape: no button in it is ever pressed, so no
 * terms are ever accepted for anyone. One that stays is `dialog`, for a person to close.
 */
async function closeDialogs(tabId: number, notes: string[], known: GeminiSample | null = null) {
  let seen = known ?? await sample(tabId).catch(() => null);
  if (!seen?.dialog) return;
  for (let round = 0; round < 2 && seen?.dialog; round += 1) {
    await act(tabId, { op: 'escape' });
    await sleep(400);
    seen = await sample(tabId).catch(() => null);
    if (seen?.dialog) {
      await prepareTrustedInput(tabId).catch(() => undefined);
      await trustedKey(tabId, 'Escape').catch(() => undefined);
      await sleep(500);
      seen = await sample(tabId).catch(() => null);
    }
  }
  if (seen?.dialog) throw new GeminiError('dialog', 'Gemini is showing a notice. Open the tab and close it.', { detail: seen.dialog });
  if (!notes.includes('dialog:closed')) notes.push('dialog:closed');
}

// ---- Temporary chat (live test T4: text only; it resets on New chat and on reload) ----
export const CONFIG_KEY = 'commaGeminiConfig';
export type GeminiConfig = { temp: 'off' | 'auto' };
const readConfig = async (): Promise<GeminiConfig> => ({ temp: 'auto', ...((await browser.storage.local.get(CONFIG_KEY))[CONFIG_KEY] as Partial<GeminiConfig> | undefined) });
/**
 * Turns Temporary chat on in the fresh new-chat page and confirms it by two signals (the toggle now says "Turn off
 * temporary chat", and the page shows "Just stopping by?"). True only when confirmed; anything else is a normal chat for
 * this request, noted `temp:unavailable` (three in a row show as drift in gemini_status).
 */
async function startTemporary(tabId: number, log: string[], notes: string[], known = ''): Promise<boolean> {
  const state = async () => (await act(tabId, { op: 'temp-state' })).text;
  let now = known || await state();
  if (now === 'absent') { notes.push('temp:unavailable'); log.push('temp:no-toggle'); return false; }
  if (now !== 'on') {
    const pressed = await press(tabId, 'temp-toggle', undefined, async () => (await state()) === 'on', log);
    now = pressed ? 'on' : await state();
  }
  if (now === 'on') { log.push('temp:on'); return true; }
  notes.push('temp:unavailable');
  log.push(`temp:${now}`);
  // A toggle that says it is on without the marker is turned back off, so the request runs in a plain normal chat.
  if (now === 'toggle-only') await press(tabId, 'temp-toggle', undefined, async () => (await state()) !== 'toggle-only', log).catch(() => false);
  return false;
}

/** A picture request on a page in Temporary chat (left so by hand, or a toggle that held): one New chat turns it off. */
async function leaveTemporary(tabId: number, user: number, known: string, log: string[], notes: string[]) {
  const state = known || (await act(tabId, { op: 'temp-state' }).catch(() => null))?.text || '';
  if (state !== 'on' && state !== 'toggle-only') return;
  log.push('temp:on-before-image');
  await pressNewChat(tabId, user, log);
  const after = (await act(tabId, { op: 'temp-state' }).catch(() => null))?.text ?? '';
  if (after === 'on' || after === 'toggle-only') notes.push('temp:stuck-for-image');
}

// ---- models ----
async function readPicker(tabId: number, log: string[]): Promise<{ names: string[]; titles: string[]; current: string }> {
  const current = (await act(tabId, { op: 'picker-current' })).text;
  const opened = await press(tabId, 'picker', undefined, async () => (await act(tabId, { op: 'picker-names' })).ok, log);
  const read = opened ? await act(tabId, { op: 'picker-names' }) : null;
  return { names: read?.names ?? [], titles: read?.titles ?? [], current };
}

async function closePicker(tabId: number) {
  await act(tabId, { op: 'escape' });
  if (!(await act(tabId, { op: 'picker-names' })).ok) return;
  await prepareTrustedInput(tabId).catch(() => undefined);
  await trustedKey(tabId, 'Escape').catch(() => undefined);
}

/** What each lane last set its picker to: a hint only (the title-to-name map); the label on the page decides. */
const laneHint: Array<PickerHint | null> = [null, null];

/**
 * Sets the model. The picker's label is read first (in the request's one `prepare` call): when it already names the
 * wanted model, nothing is clicked (`model:same`). Else the picker is opened once. Says the model and the label after.
 */
async function chooseModel(tabId: number, wanted: string, log: string[], label = '', lane = 0): Promise<{ model: string; label: string }> {
  const shown = labelModel(label, wanted, laneHint[lane] ?? null);
  if (shown) { log.push('model:same'); modelCache.current = label; return { model: shown, label }; }
  const { names, titles, current } = await readPicker(tabId, log);
  if (names.length) Object.assign(modelCache, { names, at: Date.now() });
  // A model can be asked for by its name ("Neon") or by the title the picker shows over it ("Deeper analysis").
  const byTitle = matchModel(titles, wanted);
  const match = matchModel(names, wanted) ?? (byTitle ? names[titles.indexOf(byTitle)] ?? null : null);
  if (!match) { await closePicker(tabId); throw modelMissing(wanted, names); }
  const chosen = await press(tabId, 'option', match, async () => !(await act(tabId, { op: 'picker-names' })).ok || (await act(tabId, { op: 'picker-current' })).text.toLowerCase().includes(match.toLowerCase()), log);
  if (!chosen) { await closePicker(tabId); throw new GeminiError('failed', `Could not select the model "${match}".`); }
  const after = await until(() => act(tabId, { op: 'picker-current' }), read => read.text.toLowerCase().includes(match.toLowerCase()), 1_500);
  modelCache.current = after.text || current;
  laneHint[lane] = { model: match, thinking: laneHint[lane]?.thinking ?? '', names, titles, at: Date.now() };
  return { model: match, label: modelCache.current };
}

/**
 * Sets the thinking level in the model picker's "Thinking level" submenu. It only reads first and clicks when the level
 * differs. A level is a wish, not a gate: when the control is missing (Auto has none), locked, or has no such level,
 * nothing fails; the answer just says `thinking_set: false`.
 */
async function chooseThinking(tabId: number, wanted: string, log: string[], label = ''): Promise<boolean> {
  if (!wanted) return false;
  // The label shows the level too ("Neon High"): the same level needs no click at all.
  if (labelThinking(label) === wanted.toLowerCase()) { log.push('thinking:same-label'); return true; }
  try {
    const opened = await press(tabId, 'picker', undefined, async () => (await act(tabId, { op: 'picker-names' })).ok, log);
    if (!opened || !(await act(tabId, { op: 'point', kind: 'thinking' })).ok) { log.push('thinking:absent'); await closePicker(tabId); return false; }
    const shown = await press(tabId, 'thinking', undefined, async () => (await act(tabId, { op: 'thinking-names' })).ok, log);
    const read = shown ? await act(tabId, { op: 'thinking-current' }) : null;
    const match = read ? matchThinking(read.names ?? [], wanted) : null;
    if (!read || !match) { log.push('thinking:absent'); await closePicker(tabId); return false; }
    if (read.text.toLowerCase() === match.toLowerCase()) { log.push('thinking:same'); await closePicker(tabId); return true; }
    const set = await press(tabId, 'thinking-option', match, async () => !(await act(tabId, { op: 'thinking-names' })).ok || (await act(tabId, { op: 'thinking-current' })).text.toLowerCase() === match.toLowerCase(), log);
    await sleep(100);
    await closePicker(tabId);
    log.push(set ? 'thinking:set' : 'thinking:failed');
    return set;
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    log.push('thinking:error');
    await closePicker(tabId).catch(() => undefined);
    return false;
  }
}

// ---- tools picked in the prompt box (Deep Research, Canvas, ...) ----
const toolSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'tool';
const activeTools = async (tabId: number) => (await act(tabId, { op: 'tool-chips' })).names ?? [];

/**
 * Switches off every tool chip the request did not ask for (a Deep Research or Video chip left picked would turn the
 * answer into something else), and picks Canvas when asked. True when Canvas is picked for this request.
 */
async function settleTools(tabId: number, args: GeminiArgs, prompt: string, log: string[], notes: string[], known: string[] | null = null): Promise<boolean> {
  const wantCanvas = args.canvas && args.mode === 'text' && !isToolPrompt(prompt);
  const wanted = (name: string) => (wantCanvas && /^canvas$/i.test(name)) || (args.mode === 'image' && /\bimages?\b/i.test(name));
  for (const name of known ?? await activeTools(tabId)) {
    if (wanted(name)) continue;
    const off = await press(tabId, 'tool-off', name, async () => !(await activeTools(tabId)).some(item => item.toLowerCase() === name.toLowerCase()), log);
    notes.push(`tool-chip:${off ? 'off' : 'stuck'}:${toolSlug(name)}`);
    if (/^canvas$/i.test(name) && off) log.push('canvas:off');
  }
  if (args.mode === 'image') { await pickImageTool(tabId, log); return false; }
  if (!wantCanvas) return false;
  if ((await activeTools(tabId)).some(name => /^canvas$/i.test(name))) return true;
  const opened = await press(tabId, 'tools-menu', undefined, async () => (await act(tabId, { op: 'point', kind: 'tool-item', name: 'Canvas' })).ok, log);
  const picked = opened && await press(tabId, 'tool-item', 'Canvas', async () => (await activeTools(tabId)).some(name => /^canvas$/i.test(name)), log);
  if (!picked) { await act(tabId, { op: 'escape' }); log.push('canvas:no-control'); }
  return picked;
}

/**
 * A picture request picks Gemini's image tool when the tools menu ("Upload & tools" on the live page) offers one, so
 * Gemini draws instead of answering with a card. UNVERIFIED: the menu and the item's name (gemini-selectors.ts
 * `tools-menu`, IMAGE_TOOL_NAMES) were not captured live. Not offered: noted, and the prompt alone asks for a picture.
 */
async function pickImageTool(tabId: number, log: string[]): Promise<boolean> {
  const has = async () => (await activeTools(tabId)).some(name => /\bimages?\b/i.test(name));
  if (await has()) { log.push('image-tool:already'); return true; }
  const offered = async () => { for (const name of IMAGE_TOOL_NAMES) if ((await act(tabId, { op: 'point', kind: 'tool-item', name })).ok) return name; return ''; };
  const opened = await press(tabId, 'tools-menu', undefined, async () => !!await offered(), log);
  const name = opened ? await offered() : '';
  const picked = !!name && await press(tabId, 'tool-item', name, has, log);
  if (!picked && opened) await act(tabId, { op: 'escape' }).catch(() => undefined);
  log.push(picked ? 'image-tool:picked' : 'image-tool:absent');
  return picked;
}

// ---- attachments ----
async function attachFiles(tabId: number, files: string[], log: string[]) {
  await prepareTrustedInput(tabId);
  const send = <T>(method: string, params: Record<string, unknown>) => chrome.debugger.sendCommand({ tabId }, method, params) as Promise<T>;
  const findInput = async () => {
    const doc = await send<{ root: { nodeId: number } }>('DOM.getDocument', { depth: 0 });
    return (await send<{ nodeId: number }>('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type="file"]' })).nodeId;
  };
  let nodeId = await findInput();
  if (!nodeId) { await act(tabId, { op: 'click', kind: 'upload-menu' }); await sleep(600); nodeId = await findInput(); }
  if (nodeId) await send('DOM.setFileInputFiles', { nodeId, files });
  else {
    // No input in the page: let the page open its own file dialog, and answer it with the files.
    let backendNodeId = 0;
    const onEvent = (source: chrome.debugger.Debuggee, method: string, params?: object) => { if (source.tabId === tabId && method === 'Page.fileChooserOpened') backendNodeId = (params as { backendNodeId?: number }).backendNodeId ?? 0; };
    chrome.debugger.onEvent.addListener(onEvent);
    try {
      await send('Page.setInterceptFileChooserDialog', { enabled: true });
      const point = await act(tabId, { op: 'point', kind: 'upload-item' });
      if (point.ok && point.x !== undefined && point.y !== undefined) await trustedClick(tabId, point.x, point.y);
      await until(async () => backendNodeId, Boolean, 4_000, 150);
      if (!backendNodeId) throw new GeminiError('upload_failed', 'Gemini offered no file input or upload dialog.');
      await send('DOM.setFileInputFiles', { backendNodeId, files });
    } finally { chrome.debugger.onEvent.removeListener(onEvent); await send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => undefined); }
  }
  log.push('attach:setFileInputFiles');
  const seen = await until(() => sample(tabId), value => value.attached >= files.length, 30_000, 500);
  if (seen.attached < files.length) log.push('attach:unconfirmed');
}

// ---- typing and sending ----
const probeOf = (prompt: string) => squeeze(prompt).slice(0, 24);

/**
 * Types the prompt and reads it back (start and end, whitespace ignored: the box's text has no line breaks). A long
 * prompt shows late (live 2026-12-14: `type` took up to 3.2 s), so the read-back waits 1 s plus 1 ms per 20 characters,
 * at most 6 s; a miss empties the box and types once more before it fails. The box's length is kept in `facts`.
 */
async function typePrompt(tabId: number, prompt: string, log: string[], facts: FailFacts | null = null): Promise<TypeVia> {
  const shows = async () => { const text = (await act(tabId, { op: 'composer-text' })).text; if (facts) facts.composerChars = text.length; return composerHolds(text, prompt); };
  // A long prompt goes straight to one CDP insert: the script path and its read-back wait cost more than they save.
  if (prompt.length <= CDP_TYPE_FROM) {
    const typed = await act(tabId, { op: 'type', text: prompt });
    // No fixed wait: the prompt box is read back at once, and for a moment more only when it does not show the text yet.
    if (typed.ok && await until(shows, Boolean, 600, 50)) { log.push(`type:script(${typed.text})`); return 'script'; }
  }
  const wait = typeWaitMs(prompt.length);
  if (facts) facts.typeVia = 'cdp';
  for (let round = 1; round <= 2; round += 1) {
    if (round === 2) { log.push('type:retype'); await act(tabId, { op: 'composer-clear' }).catch(() => undefined); }
    const point = await act(tabId, { op: 'point', kind: 'composer' });
    if (!point.ok || point.x === undefined || point.y === undefined) throw driftError('composer');
    await prepareTrustedInput(tabId);
    await trustedClick(tabId, point.x, point.y);
    await trustedKey(tabId, 'ctrl+a');
    // One Input.insertText for the whole prompt (never key by key, never the clipboard).
    await trustedType(tabId, prompt);
    if (await until(shows, Boolean, wait, 50)) { log.push('type:cdp'); return 'cdp'; }
  }
  throw new GeminiError('failed', 'The prompt could not be typed into Gemini.');
}

/**
 * Sends the typed prompt: a script click, then a real click, then Enter. Before each further way the prompt box is
 * read again: a prompt that already left it was sent, and is never sent a second time.
 */
async function sendPrompt(tabId: number, baseline: number, prompt: string, log: string[], facts: FailFacts | null = null) {
  const probe = probeOf(prompt);
  const started = async () => { const now = await sample(tabId); return now.streaming || now.responses > baseline; };
  const stillTyped = async () => squeeze((await act(tabId, { op: 'composer-text' })).text).includes(probe);
  /** From the first press on, the prompt may have reached Gemini: a failure after it is never typed again. */
  const pressing = () => { if (facts) facts.sent = true; };
  /** The prompt left the box (it was sent) but no answer shows: wait for one, and never send again. */
  const leftBox = async (how: string) => {
    log.push(`send:${how}`);
    if (await until(started, Boolean, 8_000)) return;
    if (await responseMissing(tabId)) throw driftError('response');
    throw new GeminiError('failed', 'Gemini took the prompt but showed no answer. It was not sent again.');
  };
  const clicked = await act(tabId, { op: 'send' });
  if (clicked.ok) pressing();
  if (clicked.ok && await until(started, Boolean, 3_000)) { log.push('send:script'); return; }
  if (!await stillTyped()) return leftBox('script-late');
  const point = await act(tabId, { op: 'point', kind: 'send' });
  if (!point.ok) log.push('send:missing');
  await prepareTrustedInput(tabId);
  if (point.ok && point.x !== undefined && point.y !== undefined) {
    pressing();
    await trustedClick(tabId, point.x, point.y);
    if (await until(started, Boolean, 3_000)) { log.push('send:cdp-click'); return; }
    if (!await stillTyped()) return leftBox('cdp-click-late');
  }
  // The proven manual path: focus the prompt box and press Enter.
  const box = await act(tabId, { op: 'point', kind: 'composer' });
  if (box.ok && box.x !== undefined && box.y !== undefined) await trustedClick(tabId, box.x, box.y);
  pressing();
  await trustedKey(tabId, 'Enter');
  if (await until(started, Boolean, 4_000)) { log.push('send:cdp-enter'); return; }
  if (!await stillTyped()) return leftBox('enter-late');
  if (!point.ok) throw driftError('send');
  throw new GeminiError('failed', 'Gemini did not start answering after the prompt was sent.');
}

/** The tab moved to a chat (the prompt was taken) but no answer element can be found: the answer selector drifted. */
async function responseMissing(tabId: number): Promise<boolean> {
  const now = await sample(tabId).catch(() => null);
  return !!now && now.chatId !== '' && now.responseVia === 'none' && !now.streaming;
}

// ---- deleting the chats this tool made (docs/design/gemini-tab-manager.md 3.3) ----
type DeleteOutcome = { ok: true } | { ok: false; step: DeleteStep; suspect?: boolean };
/**
 * Deletes one chat of the registry, only when every check holds; else nothing is clicked. The checks: the id is in the
 * registry and due (`deletable`); after loading it the tab really is on `/u/N/app/<id>`; the first prompt on the page
 * matches the one Comma typed (when it can be read); the menu pressed is the one in the sidebar row holding the link to
 * that id; the confirm dialog says it deletes a chat, and only its Delete button is pressed. This is Comma's own code
 * path: it never goes through the outside callers' click guard, and it can reach only ids in the registry.
 */
async function deleteChat(tabId: number, chat: ChatRecord, log: string[], alive: () => boolean = () => true): Promise<DeleteOutcome> {
  /** The lane was taken back mid-delete: stop before the next click (nothing half done is left: each step is one click). */
  const going = () => { if (!alive()) throw new GeminiError('cancelled', 'The lane was taken back.'); };
  prewarmed.delete(tabId);
  try {
    if (!deletable((await readRegistry())[chat.id], Date.now()) || registryCorrupt) return { ok: false, step: 'entry', suspect: false };
    if (chatIdOf((await browser.tabs.get(tabId)).url ?? '') !== chat.id) {
      await browser.tabs.update(tabId, { url: chatUrl(chat.user, chat.id) });
      log.push('load:delete-chat');
      await sleep(400);
      await loaded(tabId);
    }
    const menuOf = () => act(tabId, { op: 'chat-menu', chatId: chat.id });
    let listed = await until(menuOf, item => item.ok, 3_000, 200);
    // A collapsed sidebar shows no chat rows: it is opened (its own toggle, nothing else) and the row looked for again.
    if (!listed.ok && (await act(tabId, { op: 'sidebar-state' })).text === 'closed') {
      going();
      if (await press(tabId, 'sidebar-toggle', undefined, async () => (await act(tabId, { op: 'sidebar-state' })).text === 'open', log)) log.push('sidebar:opened');
    }
    if (!listed.ok) listed = await until(menuOf, item => item.ok, 9_000, 400);
    const url = (await browser.tabs.get(tabId)).url ?? '';
    if (!listed.ok) {
      // Gone already (deleted by hand, or by an earlier try whose success was not seen): the page left the chat and the
      // sidebar does not list it. Nothing is clicked either way.
      if (chatIdOf(url) !== chat.id && !(await act(tabId, { op: 'chat-listed', chatId: chat.id })).ok) { log.push('delete:already-gone'); return { ok: true }; }
      log.push('delete:entry-not-found');
      return { ok: false, step: 'entry' };
    }
    if (chatIdOf(url) !== chat.id || !onAccount(url, chat.user)) { log.push('delete:url-mismatch'); return { ok: false, step: 'url', suspect: true }; }
    if (chat.probeHash) {
      const first = (await act(tabId, { op: 'first-turn' })).text;
      if (first && !probeMatches(first, chat.probeHash)) { log.push('delete:probe-mismatch'); return { ok: false, step: 'probe', suspect: true }; }
      if (!first) log.push('delete:probe-unread');
    }
    going();
    const gone = async () => !(await act(tabId, { op: 'chat-listed', chatId: chat.id })).ok || chatIdOf((await browser.tabs.get(tabId)).url ?? '') !== chat.id;
    const deleteVisible = async () => (await act(tabId, { op: 'point', kind: 'menu-delete' })).ok;
    const dialogVisible = async () => (await act(tabId, { op: 'point', kind: 'dialog-delete' })).ok;
    if (!await press(tabId, 'more', undefined, deleteVisible, log)) { await act(tabId, { op: 'escape' }).catch(() => undefined); return { ok: false, step: 'more' }; }
    going();
    if (!await press(tabId, 'menu-delete', undefined, dialogVisible, log)) {
      // No confirm dialog that says it deletes a chat: Escape only, and say so loudly (the dialog may have changed).
      await act(tabId, { op: 'escape' }).catch(() => undefined);
      console.warn(`[gemini_web] delete of ${chat.id}: no "Delete chat" confirm dialog appeared; nothing confirmed`);
      return { ok: false, step: 'dialog' };
    }
    going();
    await press(tabId, 'dialog-delete', undefined, async () => await gone(), log);
    return await until(gone, Boolean, 8_000, 400) ? { ok: true } : { ok: false, step: 'gone' };
  } catch (error) {
    if (error instanceof GeminiError && error.code === 'cancelled') { await act(tabId, { op: 'escape' }).catch(() => undefined); return { ok: false, step: 'entry', suspect: false }; }
    if (error instanceof GeminiError && error.code === 'tab_unresponsive') return { ok: false, step: 'load' };
    return { ok: false, step: 'error' };
  }
}

/** Records how a delete ended: a success is a tombstone; a failure is tried again later, never forgotten. */
async function recordDelete(chat: ChatRecord, outcome: DeleteOutcome, log: string[]) {
  const now = Date.now();
  if (outcome.ok) { await changeRegistry(registry => afterDeleted(registry, chat.id, now)); log.push('chat:deleted'); return; }
  // A check that never got to run (the record moved on meanwhile) changes nothing.
  if (outcome.step === 'entry' && outcome.suspect === false) return;
  const next = await changeRegistry(registry => afterDeleteFailed(registry, chat.id, outcome.step, now, outcome.suspect === true));
  const record = next[chat.id];
  log.push(`delete:failed:${outcome.step}`);
  if (record?.state === 'delete_failed') console.warn(`[gemini_web] chat ${chat.id} could not be deleted (${record.reason || outcome.step}); it is on the list for the owner (gemini_status.cleanup.failed)`);
}

/** At most this many chats are deleted in one pass, so a lane is never held long for cleanup. */
export const CLEANUP_PER_PASS = 3;
/** The longest one cleanup pass may hold its lane before the queue asks it to stop. */
const CLEANUP_HOLD_MS = 90_000;
/**
 * Pays a lane's cleanup debt: its own due chats and the adopted ones. Runs after the answer was returned, never while
 * paused for a CAPTCHA, and stops as soon as the lane is wanted back (cancel, expiry, reset). Says how many it deleted.
 */
async function cleanup(tabId: number, owner: string, lease: Lease | null, log: string[]): Promise<number> {
  if (await pause.isPaused() || registryCorrupt) return 0;
  // Three chats in a row failing at one step: the delete controls drifted; per-request deletes stop, one try at a time.
  const drifted = deleteDrift(await readRegistry()) !== '';
  let deleted = 0;
  // A job waiting for a lane comes first: the pass stops before its next click (the chat stays due for the next pass).
  const mine = () => (!lease || notTaken(lease)) && queue.queued === 0;
  for (const chat of dueFor(await readRegistry(), owner, Date.now()).slice(0, drifted ? 1 : CLEANUP_PER_PASS)) {
    if (!mine()) { log.push('cleanup:yielded'); break; }
    if (await pause.isPaused()) break;
    const outcome = await deleteChat(tabId, chat, log, mine);
    await recordDelete(chat, outcome, log);
    if (outcome.ok) deleted += 1;
    // The page stopped answering mid-cleanup: the tab is stuck; closed, and the rest waits for a fresh one.
    if (!outcome.ok && outcome.step === 'load') { await retireStuck(tabId, lease?.lane ?? -1, log); break; }
  }
  return deleted;
}

// ---- the tools ----
/** Shared gate: who may call, and whether the site is allowed. */
async function gate(context: Context, owner: string, user: number): Promise<void> {
  if (!GEMINI_CALLERS.has(context.runId)) throw new GeminiError('forbidden_caller', 'gemini_web is only for Asterick and Relay.');
  if (!await canActOn(newChatUrl(user))) {
    await raise('site', owner, GEMINI_HOST).catch(() => undefined);
    throw new GeminiError('site_not_allowed', `Allow ${GEMINI_HOST} in the Comma side panel first ("This site"), then try again.`);
  }
}

const captchaError = () => new GeminiError('captcha', `Google is asking for a CAPTCHA (unusual traffic). Gemini web is paused: ${NEEDS_YOU}. It resumes by itself once the check is done.`);
const pausedError = () => new GeminiError('captcha_paused', `Gemini web is paused for a CAPTCHA. ${NEEDS_YOU}. It resumes by itself once the check is done.`);

/** A CAPTCHA was seen: pause everything, bring the tab forward and tell the user (once per pause). Opens and reloads nothing. */
async function onCaptcha(tabId: number | null, owner: string): Promise<void> {
  const fresh = await pause.pause(tabId, owner);
  if (!fresh) return;
  console.warn(`[gemini_web] PAUSED: ${NEEDS_YOU}`);
  if (tabId !== null) {
    const tab = await browser.tabs.update(tabId, { active: true }).catch(() => null);
    if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
  }
  await browser.notifications.create('comma-gemini-captcha', { type: 'basic', iconUrl: chrome.runtime.getURL('icon-128.png'), title: 'Gemini needs you', message: NEEDS_YOU, requireInteraction: true }).catch(() => undefined);
  await browser.alarms.create(CAPTCHA_ALARM, { periodInMinutes: 1 });
}

/** The failure to report: a CAPTCHA on the page is a CAPTCHA whatever else went wrong; a failure backs its path off. */
async function settle(error: unknown, tabId: number | null, owner: string, path: string): Promise<GeminiError> {
  let known = error instanceof GeminiError ? error : new GeminiError('failed', error instanceof Error ? error.message : String(error));
  if (known.code !== 'captcha' && known.code !== 'captcha_paused' && backsOff(known.code) && tabId !== null) {
    if ((await sample(tabId).catch(() => null))?.blocked) known = captchaError();
  }
  if (known.code === 'captcha') await onCaptcha(tabId, owner);
  else if (backsOff(known.code)) { const wait = backoff.failed(path); console.warn(`[gemini_web] ${known.code} on ${path}: next try in ${wait / 1000} s`); }
  return known;
}

/** Checked before anything is opened: paused for a CAPTCHA, or this path is backing off after a failure. */
async function refuseWhileWaiting(path: string): Promise<GeminiError | null> {
  if (await pause.isPaused()) return pausedError();
  const wait = backoff.remaining(path);
  // When it may be tried again travels as `retry_at`, so the caller can count down; the words carry no seconds.
  return wait > 0 ? new GeminiError('backoff', 'Gemini failed a moment ago.', { retryAt: new Date(Date.now() + wait).toISOString() }) : null;
}

const lostError = () => new GeminiError('lost_after_send', 'This request was sent to Gemini before Comma restarted, and its answer was lost. It was not sent again; retry to ask once more.', { sent: true });

export async function geminiWeb(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const args = parseGeminiArgs(raw);
  if (typeof args === 'string') return fail(new GeminiError('bad_args', args));
  // A deadline counts from when the request arrived, waiting in the pool included.
  const arrived = Date.now();
  const deadlineAt = args.deadlineMs ? arrived + args.deadlineMs : 0;
  // A repeat of an id this worker never ran may be from before a restart: answered from the record, never typed twice.
  if (args.requestId && !requests.has(args.requestId)) {
    const earlier = (await readInFlight().catch(() => [] as Stored[])).find(item => item.id === args.requestId);
    const verdict = interruptedVerdict(earlier);
    if (verdict === 'replay' && earlier?.result) return earlier.result;
    if (verdict === 'lost') { await markInFlight(args.requestId, 'lost'); return fail(lostError()); }
  }
  const { result, repeat } = requests.run(args.requestId, () => geminiWebOnce(context, args, deadlineAt, arrived));
  if (repeat) console.info(`[gemini_web] request ${args.requestId} asked again: answered from the first run, not typed again`);
  return result;
}

/**
 * Cancels a request by its id: a queued one leaves the queue at once (nothing typed); a running one stops at its next
 * step (before the send nothing is typed; after it the watch stops). One that does not stop within 35 s (stuck on a
 * page that does not answer) has its lane taken back by force and its tab closed.
 */
export async function geminiCancel(raw: Record<string, unknown>): Promise<Result> {
  const refused = geminiArgsRefusal('gemini_cancel', raw);
  if (refused) return fail(new GeminiError('bad_args', refused));
  const id = raw.request_id as string;
  const known = requests.cancel(id);
  const inQueue = queue.cancel(id);
  return ok({ request_id: id, known: known || inQueue });
}

/**
 * `gemini_reset` (the bridge's laptop-only POST /v1/comma/gemini-reset): frees every lane and lease at once. Running
 * requests are cancelled, waiting ones fail `cancelled`, the lanes' tabs are closed (a stuck page call fails with
 * them), lane B's place in the tab budget and every Gemini budget lease are given back, and back-off is cleared.
 */
export async function geminiReset(context: Context): Promise<Result> {
  // Only the bridge's own laptop route sends it (as "system"); an outside caller cannot reset the lanes.
  if (context.runId !== 'system') return fail(new GeminiError('forbidden_caller', 'gemini_reset is only for the laptop (POST /v1/comma/gemini-reset).'));
  const before = queue.snapshot();
  const { freed, dropped } = queue.reset(`reset by ${context.runId}`);
  dropLaneB();
  const leases = releaseGeminiLeases();
  backoff.clear();
  prewarmed.clear();
  for (const lane of [0, 1]) {
    // A lane nobody held may still have a stuck tab of a holder that was already taken back: it is closed too.
    if (laneTab[lane] !== null) { await browser.tabs.remove(laneTab[lane]!).catch(() => undefined); laneTab[lane] = null; }
    laneUsed[lane] = Date.now();
  }
  const line = `[gemini_web] RESET by ${context.runId}: freed ${freed.length} lane(s) (${freed.map(lease => `${lease.kind} ${lease.id || '-'}`).join(', ') || 'none'}), dropped ${dropped.length} waiting, ${leases} budget lease(s)`;
  console.warn(line);
  return ok({ reset: true, freed: freed.map(lease => ({ lane: lease.lane === 0 ? 'A' : 'B', id: lease.id, kind: lease.kind, held_ms: Date.now() - lease.since })), dropped, budget_leases: leases, before });
}

/** A request's hard end: its deadline, else the bridge's wait, plus a little; after it the lane is taken back. */
const requestHoldMs = (deadlineAt: number, arrived: number) => Math.max(30_000, (deadlineAt || arrived + BRIDGE_WAIT_MS) - Date.now()) + LEASE_SLACK_MS;

async function geminiWebOnce(context: Context, args: GeminiArgs, deadlineAt: number, arrived: number): Promise<Result> {
  const path = pathOf(args);
  // Cancelled before it even began: nothing is opened or typed.
  if (requests.cancelled(args.requestId)) return fail(cancelledError());
  const refused = await refuseWhileWaiting(path);
  if (refused) return fail(refused);
  const id = args.requestId || jobId('req');
  const busyBefore = queue.running >= (args.pool === 1 ? 1 : 2) || queue.queued > 0;
  if (busyBefore) reportProgress(args.requestId, 'queued', { ahead: queue.queued, running: queue.running });
  // Every step's time, for the result's `timings` (the benchmark reads them).
  const timings = new Timings(arrived);
  const log: string[] = [];
  const facts = newFacts(log, timings);
  let lease: Lease;
  try {
    lease = await takeLane({ id, kind: 'request', cls: classOf(context.runId, args.priority), label: context.runId, deadlineAt, holdMs: requestHoldMs(deadlineAt, arrived), laneAOnly: args.pool === 1 });
  } catch (error) { return fail(error, facts); }
  const queuedMs = Date.now() - arrived;
  timings.lap('queued');
  // Every caller shares the same tabs, so there are never more than MAX_POOL Gemini tabs in all.
  const owner = laneOwner(lease.lane);
  const idle = markBusy(owner);
  log.push(`lane:${lease.lane === 0 ? 'A' : 'B'}`);
  const notes: string[] = [];
  let tabId: number | null = null;
  let debt = false;
  await markInFlight(args.requestId, 'started');
  try {
    reportProgress(args.requestId, 'opening');
    facts.stage = 'opening';
    lease.stage = 'opening';
    const waited = await pacer.waitTurn();
    if (waited > 0) log.push(`paced:${waited}ms`);
    timings.lap('pace');
    // A pause (or a failure on another slot) may have begun while this request waited its turn.
    const stopped = await refuseWhileWaiting(path);
    if (stopped) throw stopped;
    if (!stillMine(lease) || requests.cancelled(args.requestId)) throw cancelledError();
    await gate(context, owner, args.user);
    tabId = await slotTab(owner, args, `Gemini web (${context.runId.replace(/^caller:/, '')})`, log, lease.lane);
    if (requests.cancelled(args.requestId)) throw cancelledError();
    const result = await runRequest(tabId, owner, args, log, notes, deadlineAt, queuedMs, lease, timings, facts);
    backoff.succeeded(path);
    console.info(`[gemini_web] lane ${lease.lane === 0 ? 'A' : 'B'}: ${log.filter(item => item.startsWith('load:')).length} page loads (${log.join(' ')})`);
    // The result is stored before any cleanup starts, and returned before the first delete click.
    await markInFlight(args.requestId, 'done', '', result);
    debt = true;
    return result;
  } catch (error) {
    // A lane taken back (cancel not let go, expiry, reset) ends its request as cancelled, whatever its last step said.
    const known = lease.state === 'revoked' ? new GeminiError('cancelled', `Gemini web took this request's tab back (${lease.why}).`) : await settle(error, tabId, owner, path);
    await onStuck(known, tabId, lease.lane, log);
    console.info(`[gemini_web] lane ${lease.lane === 0 ? 'A' : 'B'} failed (${known.code}): ${log.filter(item => item.startsWith('load:')).length} page loads`);
    const result = fail(known, facts);
    await markInFlight(args.requestId, 'done', '', result);
    // A failed request still removes its own chat (after answering), unless it is kept; never on a CAPTCHA.
    debt = known.code !== 'captcha' && known.code !== 'captcha_paused' && known.code !== 'tab_unresponsive';
    return result;
  } finally {
    if (tabId !== null) drift.observe(notesOf(log, notes));
    lease.stage = debt ? 'cleanup' : 'done';
    // Cleanup runs after the caller has its answer; the lane stays held until it is done.
    if (debt && tabId !== null && notTaken(lease)) void afterAnswer(tabId, owner, lease, log, idle, args);
    else { idle(); freeLane(lease); }
  }
}

/** A normal chat whose id had not shown when the answer was returned: the lane's cleanup registers it first. */
type LateId = { user: number; owner: string; requestId: string; probeHash: string; until: number };
const lateIds = new Map<number, LateId>();
/** The chat id shows in the address 5 to 7 s after the send (live test T1): it is waited for at most this long. */
export const CHAT_ID_MS = 10_000;
async function registerLate(tabId: number, late: LateId, log: string[]) {
  const seen = await until(() => sample(tabId).catch(() => null), value => !!value?.chatId, Math.max(0, late.until - Date.now()), 300).catch(() => null);
  const id = seen?.chatId ?? '';
  if (!id) return;
  const now = Date.now();
  await changeRegistry(registry => markDone(noteLive(registry, { id, user: late.user, owner: late.owner, requestId: late.requestId, probeHash: late.probeHash }, now), id, now));
  log.push('chat-id:late');
}

/** The lane's cleanup after an answer was returned, then the lane is given back (always, whatever cleanup did). */
async function afterAnswer(tabId: number, owner: string, lease: Lease, log: string[], idle: () => void, args: Pick<GeminiArgs, 'user' | 'mode'> | null = null) {
  try {
    // The answer goes out first: the cleanup starts on the next turn of the event loop.
    await sleep(0);
    const late = lateIds.get(tabId);
    lateIds.delete(tabId);
    if (late && notTaken(lease)) await registerLate(tabId, late, log);
    // Room for one cleanup pass. It is not cut short by a timer (a delete half done would then run on beside the next
    // request); every page call in it has its own end, and a pass that still hangs is taken back by the queue.
    if (lease.state === 'held') lease.expiresAt = Math.max(lease.expiresAt, Date.now() + CLEANUP_HOLD_MS);
    await cleanup(tabId, owner, lease, log);
    if (args) await prewarm(tabId, lease, args, log);
  } catch { /* the chats stay due; the next cleanup tries them again */ } finally { idle(); freeLane(lease); }
}

/** Tabs left on a fresh new chat by `prewarm`, and when: the next request there skips its New chat click. */
const prewarmed = new Map<number, number>();
/**
 * Leaves lane A on a fresh new chat after its cleanup, so the next request starts there with no click (see
 * prewarmWanted for when it does not). It yields: a job that comes meanwhile waits at most LANE_B_GRACE_MS.
 */
async function prewarm(tabId: number, lease: Lease, args: Pick<GeminiArgs, 'user' | 'mode'>, log: string[]) {
  prewarmed.delete(tabId);
  if (!prewarmWanted({ lane: lease.lane, held: lease.state === 'held', queued: queue.queued, paused: await pause.isPaused(), backoffMs: backoff.remaining(pathOf(args)) })) return;
  lease.stage = 'prewarm';
  try {
    if (await pressNewChat(tabId, args.user, log)) { prewarmed.set(tabId, Date.now()); log.push('prewarm:new-chat'); }
  } catch { /* not warm: the next request presses New chat itself */ }
}

/** The request's notes: the ones said on purpose, and the degraded-page marks of its path log. */
const notesOf = (log: string[], notes: string[]) => [...new Set([...notes, ...log.filter(item => DEGRADED_NOTES.has(item))])];

/** The pause state, the notes seen in three requests in a row, and the last health read, for the bridge's status (reads no page). */
export async function geminiStatus(): Promise<Result> {
  const state = await pause.state();
  queue.expire();
  const registry = await readRegistry().catch(() => ({} as Registry));
  const cleanupState = cleanupSummary(registry, chatUrl);
  const selectorDrift = [...drift.drift(), ...(cleanupState.drift ? [{ note: `cleanup:${cleanupState.drift}`, count: 3 }] : [])];
  const split = typeof (chrome as unknown as { tabs?: { createSplit?: unknown } }).tabs?.createSplit === 'function';
  return ok({
    paused: state.paused, reason: state.reason, since: state.since ? new Date(state.since).toISOString() : '', message: state.paused ? NEEDS_YOU : '', selector_drift: selectorDrift, health: health.result,
    // Who holds each lane, for how long, and who waits: a lane that looks stuck says why (gemini_reset frees it).
    lanes: queue.snapshot(), lane_b_place: laneBPlace !== null, cleanup: { ...cleanupState, ...(registryCorrupt ? { registry_reset: true } : {}) }, split_api: split,
    lane_a_warm: laneTab[0] !== null && prewarmed.has(laneTab[0]!),
  });
}

/** Every minute while paused: look at the tab's DOM (never reload it); once the prompt box is back, clear the pause. */
export async function geminiCaptchaTick(): Promise<void> {
  const state = await pause.state();
  if (!state.paused) { await browser.alarms.clear(CAPTCHA_ALARM); return; }
  let look: { tabOpen: boolean; composer: boolean; blocked: boolean } | null = null;
  const tab = state.tabId === null ? null : await browser.tabs.get(state.tabId).catch(() => null);
  if (!tab || state.tabId === null) look = { tabOpen: false, composer: false, blocked: false };
  else { const seen = await sample(state.tabId).catch(() => null); look = seen ? { tabOpen: true, composer: seen.composer, blocked: seen.blocked } : null; }
  if (pauseVerdict(look) === 'wait') return;
  if (await pause.resume()) {
    console.info('[gemini_web] resumed: the CAPTCHA is done');
    await browser.notifications.create('comma-gemini-captcha', { type: 'basic', iconUrl: chrome.runtime.getURL('icon-128.png'), title: 'Gemini is back', message: 'The check is done; Gemini requests resume.' }).catch(() => undefined);
  }
  await browser.alarms.clear(CAPTCHA_ALARM);
}

/** On a service-worker start: if a pause is still set, keep watching for it to end. */
export async function geminiResumeWatch(): Promise<void> {
  // The lanes' watchdog runs from the worker's start, so a lane B tab adopted from before closes when idle.
  startWatchdog();
  if (await pause.isPaused()) await browser.alarms.create(CAPTCHA_ALARM, { periodInMinutes: 1 });
}

// ---- Canvas ----
type CanvasRead = { title: string; files: CanvasPart[]; partial: boolean; found: number; read: number; readBy: CanvasReadBy[] };
const slugOf = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'canvas';
const EXT: Record<string, string> = { javascript: 'js', jsx: 'jsx', typescript: 'ts', tsx: 'tsx', python: 'py', html: 'html', css: 'css', json: 'json', markdown: 'md', rust: 'rs', svg: 'svg' };

/** The open panel's files, by the first way that works: Monaco's models, the panel's Copy button, a scroll harvest, the DOM. */
async function readOpenPanel(tabId: number, canvas: GeminiCanvas, log: string[]): Promise<{ files: CanvasPart[]; partial: boolean; readBy: CanvasReadBy | null }> {
  const title = canvas.title || 'canvas';
  if (canvas.kind === 'document') {
    const doc = await inPage<GeminiReading>(tabId, geminiRead, [SEL, 'canvas-doc']).catch(() => undefined);
    const file = documentFile(title, doc?.text ?? '', canvas.files[0]?.code ?? '');
    return file ? { files: [file], partial: false, readBy: 'document' } : { files: [], partial: false, readBy: null };
  }
  const models = await inPage<CanvasPart[]>(tabId, geminiCanvasModels, [canvas.hint], 'MAIN').catch(() => undefined) ?? [];
  if (models.length) return { files: models.map((file, index) => ({ ...file, path: file.path || canvas.files[index]?.path || `${slugOf(title)}.${EXT[file.language] ?? 'txt'}` })), partial: false, readBy: 'monaco' };
  const named = canvas.files[0] ?? { path: `${slugOf(title)}.txt`, language: '', code: '' };
  // The editor drew every line: what the DOM holds is the whole file.
  if (canvas.files.length && !canvas.partial) return { files: canvas.files, partial: false, readBy: 'dom' };
  if (canvas.copy) {
    const copied = await inPage<{ ok: boolean; text: string; reason: string }>(tabId, geminiCanvasCopy, [SEL], 'MAIN').catch(() => undefined);
    if (copied?.ok) return { files: [{ ...named, code: copied.text.replace(/\s+$/, '') }], partial: false, readBy: 'copy' };
    log.push(`canvas:copy-${copied?.reason || 'failed'}`);
  }
  const scrolled = await inPage<{ ok: boolean; code: string; lines: number; complete: boolean; language: string }>(tabId, geminiCanvasScroll, [SEL]).catch(() => undefined);
  if (scrolled?.ok && scrolled.code.length >= (canvas.files[0]?.code.length ?? 0)) {
    const language = named.language || scrolled.language;
    return { files: [{ ...named, language, code: scrolled.code }], partial: !scrolled.complete, readBy: 'scroll' };
  }
  return canvas.files.length ? { files: canvas.files, partial: canvas.partial, readBy: 'dom' } : { files: [], partial: false, readBy: null };
}

/**
 * The last answer's Canvas chips, each opened and read; null when the answer has none. Chips of one answer make one
 * artifact. The panel is closed afterwards, so the next request starts clean. Never throws: an unreadable Canvas is
 * `read: 0` and the note `canvas:unread`.
 */
async function readCanvas(tabId: number, log: string[]): Promise<CanvasRead | null> {
  const look = () => inPage<GeminiCanvas>(tabId, geminiCanvas, [SEL]);
  try {
    const first = await look();
    if (!first?.found) return null;
    log.push('canvas:found');
    const count = Math.max(1, first.chips.length);
    const files: CanvasPart[] = [];
    const readBy: CanvasReadBy[] = [];
    let partial = false;
    let read = 0;
    for (let index = 0; index < count; index += 1) {
      let canvas: GeminiCanvas | undefined = first;
      const wantTitle = first.chips[index]?.title ?? '';
      const alreadyOpen = first.open && (count === 1 || (!!wantTitle && first.title === wantTitle));
      if (first.chips.length && !alreadyOpen && (await act(tabId, { op: 'click', kind: 'canvas', name: String(index) })).ok) {
        canvas = await until(look, value => !!value?.open && !value.busy && (count === 1 || !wantTitle || value.title === wantTitle), 6_000, 300) ?? canvas;
      }
      if (!canvas?.open) continue;
      // A code Canvas may open on its Preview: its Code tab shows the editor.
      if ((await act(tabId, { op: 'click', kind: 'canvas-code-tab' })).ok) canvas = await until(look, value => !!value?.open && value.kind !== '', 3_000, 300) ?? canvas;
      // A panel still being written, or not yet filled, is read once it settles (an early read finds nothing).
      if (canvas.busy || canvas.kind === '') canvas = await until(look, value => !!value?.open && !value.busy && value.kind !== '', 5_000, 300) ?? canvas;
      const got = await readOpenPanel(tabId, canvas, log);
      if (!got.files.length) continue;
      read += 1;
      files.push(...got.files);
      partial ||= got.partial;
      if (got.readBy && !readBy.includes(got.readBy)) readBy.push(got.readBy);
    }
    if (!(await act(tabId, { op: 'click', kind: 'canvas-close' })).ok) await act(tabId, { op: 'escape' });
    log.push(files.length ? `canvas:files:${files.length}${partial ? ':partial' : ''}` : 'canvas:unread');
    if (!files.length) console.warn('[gemini_web] a Canvas was found but none of its content could be read: the page may have changed');
    return { title: first.chips.length > 1 ? first.chips[0]?.title || first.title : first.title, files: uniquePaths(files), partial, found: count, read, readBy };
  } catch {
    log.push('canvas:error');
    return null;
  }
}

/** One answer's Canvas as an artifact, within the size limits. */
function canvasArtifact(canvas: CanvasRead, chatId: string): { artifact: Artifact; files: CanvasPart[]; complete: boolean } {
  const limited = limitFiles(canvas.files);
  const complete = limited.complete && !canvas.partial && canvas.read === canvas.found;
  const files = limited.files.map(file => ({ path: file.path, language: file.language, content: file.code }));
  return {
    artifact: { id: `c-${chatId || 'chat'}-1`, title: canvas.title || 'Canvas', kind: artifactKind(limited.files), files, entry: canvasEntry(limited.files), source: 'gemini-canvas', complete, read_by: canvas.readBy },
    files: limited.files,
    complete,
  };
}

// ---- one request ----
type Attempt = { result: Result } | { retry: 'empty' | 'plan' };

async function runRequest(tabId: number, owner: string, args: GeminiArgs, log: string[], notes: string[], deadlineAt: number, queuedMs: number, lease: Lease | null = null, timings = new Timings(Date.now()), facts: FailFacts = newFacts(log, timings)): Promise<Result> {
  for (let attempt = 1; ; attempt += 1) {
    const outcome = await attemptOnce(tabId, owner, args, log, notes, deadlineAt, queuedMs, attempt, lease, timings, facts);
    if ('result' in outcome) return outcome.result;
    // One more try in a new chat, only when the deadline leaves room for it.
    const room = !deadlineAt || deadlineAt - Date.now() > 60_000;
    if (attempt === 1 && room) { notes.push(`${outcome.retry}:retried`); log.push(`retry:${outcome.retry}`); continue; }
    if (outcome.retry === 'empty') throw new GeminiError('empty', 'Gemini answered with nothing.');
    throw new GeminiError('needs_confirmation', 'Gemini opened Deep Research instead of answering, and it is waiting for "Start research". Neon switched it off and asked again, and Gemini did the same. Open the Gemini tab to decide, or ask without research.');
  }
}

/** The lane was taken back (cancel, expiry, reset) or the caller cancelled: stop before the next step. */
const stopIfGone = (lease: Lease | null, requestId: string) => { if ((lease && !stillMine(lease)) || requests.cancelled(requestId)) throw cancelledError(); };

async function attemptOnce(tabId: number, owner: string, args: GeminiArgs, log: string[], notes: string[], deadlineAt: number, queuedMs: number, attempt: number, lease: Lease | null, timings: Timings, facts: FailFacts): Promise<Attempt> {
  facts.stage = 'opening';
  const fresh = await newChat(tabId, args.user, log, notes);
  timings.lap('open');
  facts.stage = 'setup';
  if (attempt === 1 && healthDue(health.at, Date.now())) { await checkHealth(tabId).catch(() => undefined); timings.lap('health'); }
  let chat: { id: string; user: number } | null = null;
  /** After the send: waits (up to 10 s from it) for the chat id to show and registers it. */
  let waitForId: (() => Promise<void>) | null = null;
  let kept = false;
  try {
    stopIfGone(lease, args.requestId);
    // A plain text one-shot runs in Temporary chat (nothing lands in his history); Canvas, pictures and kept chats in a
    // normal chat that is deleted after the answer is read. Not confirmed: a normal chat, noted `temp:unavailable`.
    const prepared = fresh.prepared;
    const temp = useTemporary(args, await readConfig()) ? await startTemporary(tabId, log, notes, prepared?.temp ?? '') : false;
    // A picture never runs in Temporary chat (it refuses pictures): a tab left in it gets New chat first (costs nothing when off).
    if (args.mode === 'image') await leaveTemporary(tabId, args.user, prepared?.temp ?? '', log, notes);
    timings.lap('temp');
    const lane = lease?.lane ?? 0;
    const picked = await chooseModel(tabId, args.model, log, prepared?.label ?? '', lane);
    const model = picked.model;
    timings.lap('model');
    const thinkingSet = await chooseThinking(tabId, args.thinking, log, picked.label);
    if (thinkingSet && laneHint[lane]) laneHint[lane]!.thinking = args.thinking;
    timings.lap('thinking');
    // No picker was opened: the tool chips read with the label still hold.
    const untouched = log.includes('model:same') && (!args.thinking || log.includes('thinking:same-label'));
    if (args.images.length) { await attachFiles(tabId, args.images, log); timings.lap('attach'); }
    let prompt = args.mode === 'image' ? imagePrompt(args.prompt, args.images.length > 0, args.aspect) : args.prompt;
    const canvasSet = await settleTools(tabId, args, prompt, log, notes, untouched && prepared ? prepared.tools : null);
    // Canvas asked for on a page with no such control: asked for in words instead.
    if (args.canvas && args.mode === 'text' && !canvasSet && !isToolPrompt(prompt) && prompt.length < 29_900) prompt = `${prompt}\n\nUse Canvas for this.`;
    await closeDialogs(tabId, notes);
    timings.lap('tools');
    // Cancelled before the prompt is sent: nothing is typed.
    stopIfGone(lease, args.requestId);
    reportProgress(args.requestId, 'typing');
    if (lease) lease.stage = 'typing';
    facts.stage = 'typing';
    facts.promptChars = prompt.length;
    facts.typeVia = 'script';
    const via = await typePrompt(tabId, prompt, log, facts);
    facts.typeVia = via;
    timings.via(via);
    timings.lap('type');
    stopIfGone(lease, args.requestId);
    facts.stage = 'sending';
    await sendPrompt(tabId, fresh.responses, prompt, log, facts);
    timings.lap('send');
    const sentAt = Date.now();
    facts.sent = true;
    facts.sentAt = sentAt;
    facts.stage = 'answering';
    await markInFlight(args.requestId, 'sent');
    if (lease) lease.stage = 'answering';
    reportProgress(args.requestId, 'sent');
    reportProgress(args.requestId, args.mode === 'image' ? 'drawing' : 'answering');
    const probeHash = probeHashOf(prompt);
    /** A chat id in the tab: registered at once, so a failure (or a restart) still deletes it. In "temporary" mode it is a leak. */
    const register = async (id: string) => {
      if (!id || chat) return;
      chat = { id, user: args.user };
      await changeRegistry(registry => noteLive(registry, { id, user: args.user, owner, requestId: args.requestId, probeHash }, Date.now()));
      await markInFlight(args.requestId, 'sent', id);
      if (temp) { notes.push('temp:leaked'); console.warn(`[gemini_web] a Temporary chat got an id (${id}): registered, and deleted like any other`); }
    };
    // The address shows the chat id 5 to 7 s after the send (live test T1); a Temporary chat has none. It is looked for
    // beside the watch, not before it (a short answer no longer waits for it), and once more after the answer.
    let watching = true;
    const idSeen = temp ? Promise.resolve() : (async () => {
      const until10s = Date.now() + 10_000;
      while (watching && !chat && Date.now() < until10s) {
        const id = (await sample(tabId).catch(() => null))?.chatId ?? '';
        if (id) { await register(id); return; }
        await sleep(300);
      }
    })().catch(() => undefined);
    const idBy = sentAt + CHAT_ID_MS;
    waitForId = async () => {
      if (temp || chat) return;
      const seen = await until(() => sample(tabId).catch(() => null), value => !!value?.chatId, Math.max(0, idBy - Date.now()), 300).catch(() => null);
      await register(seen?.chatId ?? '');
    };
    timings.lap('chat_id');
    let outcome: WatchOutcome & { stalledMs?: number };
    // High from the request or from what the tab shows, whichever is higher: a lane left on High thinks for longer.
    const high = args.thinking === 'high' || labelThinking(picked.label) === 'high';
    try { outcome = await watchAnswer(tabId, fresh.responses, watchBudget(args.mode, deadlineAt, Date.now()), args.mode === 'image', args.requestId, log, lease, { sentAt, high }, { shape: args.partials, timings, facts }); }
    finally { watching = false; await idSeen; }
    facts.stage = 'reading';
    if (outcome.stalledMs) timings.stalled(outcome.stalledMs);
    timings.lap('answer');
    timings.firstText(outcome.firstTextAt ?? 0, sentAt);
    await register((await sample(tabId).catch(() => null))?.chatId ?? '');
    if (outcome.reason === 'login') throw new GeminiError('not_logged_in', 'Gemini asked to sign in.');
    if (outcome.reason === 'notice') throw classified(outcome.sample.notice, '') ?? new GeminiError('failed', outcome.sample.notice);
    if (outcome.reason === 'timeout') throw new GeminiError('timeout', `Gemini did not finish answering in time${outcome.sample.notice ? `: ${outcome.sample.notice}` : ''}.`);
    if (outcome.reason === 'empty') {
      // Retried once, only when the first answer never had any words.
      if (!outcome.sawText) { await waitForId(); return { retry: 'empty' }; }
      throw new GeminiError('empty', 'Gemini answered with nothing.');
    }
    const answer = (await inPage<GeminiReading>(tabId, geminiRead, [SEL]))!;
    if (answer.responseVia === 'fallback') notes.push('response:fallback-selector');
    if (answer.video) notes.push('media:video');
    if (answer.audio) notes.push('media:audio');
    // A Deep Research plan waiting for "Start research" is not an answer; Start is never pressed.
    if (answer.plan) { await waitForId(); return { retry: 'plan' }; }
    if (answer.sourcesVia === 'links') notes.push('sources:links');
    if (args.mode === 'image') await checkPictures(tabId, answer.images.length > 0 && outcome.sample.pictures === 0, notes);
    // Words, or no picture in time: the answer is read first, and a picture found its own way (a bare <img>) is fetched.
    if ((outcome.reason === 'words' || outcome.reason === 'no_picture') && !answer.images.length) {
      const refusal = classified(outcome.sample.notice, answer.text);
      if (refusal) throw refusal;
      // Nothing said and nothing drawn: the picture is most likely in elements Comma does not know (the page changed).
      if (!answer.text.trim() && !outcome.sample.notice) { log.push('picture:none-seen'); throw driftError('picture'); }
      throw new GeminiError('no_image', outcome.reason === 'words' ? 'Gemini answered in words instead of drawing.' : 'Gemini made no picture.', { detail: answer.text || outcome.sample.notice });
    }
    const finish = finishOf(answer.text, answer.stopped);
    if (finish === 'length') log.push('finish:length');
    // A Canvas answer leaves only a chip in the chat: its code is read from the panel and returned with the text.
    const canvas = args.mode === 'text' ? await readCanvas(tabId, log) : null;
    const refusal = classified(outcome.sample.notice, answer.text);
    if (refusal && answer.images.length === 0 && !canvas) throw refusal;
    let images: string[] = [];
    let imageFailures = 0;
    let sizes: Array<[number, number]> = [];
    if (answer.images.length) {
      if (args.mode === 'image') reportProgress(args.requestId, 'picture-seen');
      reportProgress(args.requestId, 'fetching');
      const got = await inPage<{ images: string[]; failed: number; sizes?: Array<[number, number]> }>(tabId, geminiFetchImages, [answer.images]);
      images = got?.images ?? [];
      sizes = got?.sizes ?? [];
      imageFailures = got?.failed ?? answer.images.length;
    }
    if (args.mode === 'image' && images.length === 0) {
      if (imageFailures) await waitForId();
      if (imageFailures && chat) {
        // Drawn but not fetchable: the chat is kept so the picture can be opened in Gemini.
        const url = await keep(chat, 'image');
        kept = true;
        throw new GeminiError('image_unreadable', 'Gemini drew it but the picture could not be fetched.', { chatUrl: url });
      }
      if (imageFailures) throw new GeminiError('image_unreadable', 'Gemini drew it but the picture could not be fetched.');
      if (!answer.text.trim()) { log.push('picture:none-seen'); throw driftError('picture'); }
      throw new GeminiError('no_image', 'Gemini answered in words instead of drawing.', { detail: answer.text });
    }
    // The model the picker shows after the answer: a quiet switch to another model (a limit) is said, not hidden.
    const after = (await act(tabId, { op: 'picker-current' }).catch(() => null))?.text ?? '';
    if (after && model && !after.toLowerCase().includes(model.toLowerCase()) && !model.toLowerCase().includes(after.toLowerCase())) notes.push('model_downgraded');
    const accountLabel = (prepared?.account || (await act(tabId, { op: 'account' }).catch(() => null))?.text || '').replace(/^google account:?\s*/i, '');
    // A chat with a Canvas (read or not) or one the caller keeps stays for "Open in Gemini"; any other is deleted.
    const keptReason: ChatReason | null = args.keepChat ? 'caller' : canvas ? 'canvas' : null;
    // A kept chat needs its id now (for "Open in Gemini"); any other may get it after the answer is returned.
    if (keptReason) await waitForId();
    let keptId = '';
    let url = '';
    const made = chat as { id: string; user: number } | null;
    if (made && keptReason) { keptId = made.id; url = await keep(made, keptReason); kept = true; }
    // No id yet: the lane's cleanup waits for it (up to 10 s from the send), registers it and deletes the chat.
    const late = !temp && !made;
    if (late) lateIds.set(tabId, { user: args.user, owner, requestId: args.requestId, probeHash, until: idBy });
    // Deleted after the answer is returned (the lane's cleanup), so the caller never waits for it.
    const cleanupWord = temp && !made ? 'temporary' : kept ? 'kept' : made || late ? 'after' : 'none';
    let text = answer.text;
    timings.lap('read');
    let artifacts: Artifact[] = [];
    let canvasSummary: Record<string, unknown> | null = null;
    if (canvas) {
      const built = canvasArtifact(canvas, keptId || made?.id || '');
      if (canvas.read) artifacts = [built.artifact];
      else notes.push('canvas:unread');
      text = [answer.text, canvasBlock(canvas.title, built.files, !built.complete && canvas.read > 0, url)].filter(Boolean).join('\n\n');
      canvasSummary = { found: canvas.found, read: canvas.read, title: canvas.title, partial: canvas.partial, complete: built.complete, read_by: canvas.readBy, entry: built.artifact.entry };
    }
    return {
      result: {
        ok: true,
        text: JSON.stringify({
          text, finish, ...(canvasSummary ? { canvas: canvasSummary } : {}), ...(artifacts.length ? { artifacts } : {}),
          model: model || modelCache.current, model_after: after, thinking: thinkingSet ? args.thinking : '', thinking_set: thinkingSet, canvas_set: canvasSet,
          account: args.user, account_label: accountLabel, ...(images.length ? { sizes } : {}), chat_deleted: false, chat_cleanup: cleanupWord, temporary: temp, kept_chat_id: keptId, chat_url: url,
          image_failures: imageFailures, page_loads: log.filter(item => item.startsWith('load:')).length, queued_ms: queuedMs, request_id: args.requestId,
          notes: notesOf(log, notes), paths: log, timings: timings.report(), ...(answer.sources?.length ? { sources: answer.sources } : {}),
        }),
        ...(images.length ? { images } : {}),
      },
    };
  } catch (error) {
    // A request that fails after its send still has its chat registered (and deleted), as when the id was awaited first.
    if (!kept) await waitForId?.().catch(() => undefined);
    const made = chat as { id: string; user: number } | null;
    if (made && !kept && args.keepChat && error instanceof GeminiError) {
      const url = await keep(made, 'caller');
      kept = true;
      throw new GeminiError(error.code, `${error.message} (chat kept)`, { ...error.extra, chatUrl: url });
    }
    throw error;
  } finally {
    // The answer was read (or the request failed): the chat is due, and the lane's cleanup deletes it after answering.
    const made = chat as { id: string; user: number } | null;
    if (made && !kept) await changeRegistry(registry => markDone(registry, made.id, Date.now())).catch(() => undefined);
  }
}

/** The quiet that ends an answer once its stop button went away and its action row shows (else 1.5 s; 6 s with no indicator). */
export const ACTION_QUIET_MS = 500;
/** How often the answer so far is read while a text answer streams. */
export const PARTIAL_EVERY_MS = 250;
/** A reset of the streamed text (after the page rewrote what was sent) is sent at most this often. */
export const PARTIAL_RESET_MS = 1_000;
/**
 * While a text answer streams, reads it every PARTIAL_EVERY_MS and sends its stable prefix when it grew (`partial`, for
 * the bridge's SSE deltas). With `shape` "suffix" only the added part goes out, and when the page rewrote what was sent
 * (a list number, a citation mark) the whole text again as a reset, at most once a second, so the stream never goes
 * deaf; the legacy shape sends the whole text and skips a rewrite. Reads only; a read that fails or is slow is skipped,
 * never the request. The counts go into `timings` (partials, partial_rewrites, partial_fails, partial_first_ms).
 * Returns the way to stop it (the watch ended, the lane was taken back, or the request was cancelled).
 */
function streamPartials(tabId: number, baseline: number, requestId: string, alive: () => boolean, shape: PartialShape = 'text', timings: Timings | null = null, sentAt = Date.now()): () => void {
  if (!requestId || !hasProgressSink()) return () => undefined;
  let stopped = false;
  let sent = '';
  let seq = 0;
  let resetAt = 0;
  const counts = { partials: 0, rewrites: 0, fails: 0, firstMs: -1 };
  const keep = () => {
    if (!timings) return;
    timings.count('partials', counts.partials);
    timings.count('partial_rewrites', counts.rewrites);
    timings.count('partial_fails', counts.fails);
    if (counts.firstMs >= 0) timings.count('partial_first_ms', counts.firstMs);
  };
  keep();
  // Gemini's thinking mark before the first word is said as its own stage, and Answering once words come.
  let stage = 'answering' as 'answering' | 'thinking';
  void (async () => {
    while (!stopped) {
      await sleep(PARTIAL_EVERY_MS);
      if (stopped || !alive() || requests.cancelled(requestId)) return;
      const read = await inPage<GeminiReading>(tabId, geminiRead, [SEL], undefined, 5_000).catch(() => undefined);
      if (stopped) return;
      if (!read) { counts.fails += 1; keep(); continue; }
      if ((read.responses ?? 0) <= baseline) continue;
      const next: 'answering' | 'thinking' = !read.text && read.thinking ? 'thinking' : read.text ? 'answering' : stage;
      if (next !== stage) { stage = next; reportProgress(requestId, stage); }
      const stable = stablePrefix(read.text);
      let went = false;
      if (stable.length > sent.length && stable.startsWith(sent)) {
        const at = sent.length;
        sent = stable;
        seq += 1;
        went = true;
        if (shape === 'suffix') reportSuffix(requestId, seq, at, stable.slice(at)); else reportPartial(requestId, seq, stable);
      } else if (!stable.startsWith(sent) && !sent.startsWith(stable)) {
        // Rewritten (not only cut shorter for a moment): the old shape waits for the final text; the new one resets.
        counts.rewrites += 1;
        if (shape === 'suffix' && Date.now() - resetAt >= PARTIAL_RESET_MS) {
          resetAt = Date.now();
          sent = stable;
          seq += 1;
          went = true;
          reportSuffix(requestId, seq, 0, stable, true);
        }
      }
      if (went) { counts.partials += 1; if (counts.firstMs < 0) counts.firstMs = Math.max(0, Date.now() - sentAt); }
      keep();
    }
  })().catch(() => undefined);
  return () => { stopped = true; keep(); };
}

/**
 * Waits for the answer in short page watches, so the debugger is refreshed and the page woken between them
 * (the debugger detaches after 90 s idle, which would drop the focus emulation a background tab needs).
 */
type WatchExtra = { shape: PartialShape; timings: Timings | null; facts: FailFacts | null };
async function watchAnswer(tabId: number, baseline: number, totalMs: number, wantPicture: boolean, requestId: string, log: string[], lease: Lease | null = null, stall: { sentAt: number; high: boolean } | null = null, extra: WatchExtra = { shape: 'text', timings: null, facts: null }): Promise<WatchOutcome & { stalledMs?: number }> {
  const stop = Date.now() + totalMs;
  let sawIndicator = false;
  let sawText = false;
  let firstTextAt = 0;
  let quietMs = 1_500;
  // When the answer last grew, for the stall rule (a picture has its own rules, run in the page: `drawSince`, `markAt`).
  let length = 0;
  let grewAt = Date.now();
  let markAt = 0;
  const drawSince = wantPicture && stall ? stall.sentAt : 0;
  const stopPartials = wantPicture ? () => undefined : streamPartials(tabId, baseline, requestId, () => !lease || stillMine(lease), extra.shape, extra.timings, stall?.sentAt ?? Date.now());
  try { for (;;) {
    // A CAPTCHA on another lane stops new sends, not this read (reading the DOM sends nothing); one on this tab stops it.
    if (await pause.isPaused() && (await sample(tabId).catch(() => null))?.blocked !== false) throw pausedError();
    stopIfGone(lease, requestId);
    await wakePage(tabId).catch(() => undefined);
    // Short rounds, so a cancel is seen within one (and the holder lets go well inside the queue's FORCE_AFTER_MS).
    const watchMs = Math.min(WATCH_ROUND_MS, Math.max(1_000, stop - Date.now()));
    // The in-page watch runs on page timers, which a hidden tab may delay: the service worker's own timer ends it.
    const [watched] = await bounded(browser.scripting.executeScript({ target: { tabId }, func: geminiWatch as (...args: unknown[]) => unknown, args: [baseline, watchMs, quietMs, wantPicture, SEL, EMPTY_MS, ACTION_QUIET_MS, sawIndicator, drawSince, markAt] }), watchMs + WATCH_LATE_MS, 'answer watch');
    const outcome = watched?.result as WatchOutcome | undefined;
    if (!outcome) throw new GeminiError('failed', `The page stopped answering (${JSON.stringify(watched ?? null).slice(0, 300)}).`);
    sawIndicator ||= outcome.sawIndicator === true;
    sawText ||= outcome.sawText === true;
    firstTextAt ||= outcome.firstTextAt ?? 0;
    markAt = Math.max(markAt, outcome.markAt ?? 0);
    if (extra.facts && outcome.sample) { extra.facts.streaming = outcome.sample.streaming; extra.facts.thinking = outcome.sample.thinking; }
    if (outcome.reason === 'no_picture') log.push(markAt ? 'picture:mark-gone' : 'picture:no-mark');
    // No stop button or thinking mark was ever seen: the page may have changed, and a 1.5 s pause is not an end. Watch again with a longer quiet.
    if (outcome.reason === 'done' && !sawIndicator && quietMs < 6_000 && !wantPicture) { quietMs = 6_000; log.push('stream-indicator:absent'); continue; }
    // The tab is on the new chat and nothing streams, but no answer element is found: the answer selector drifted.
    if (outcome.reason === 'timeout' && outcome.sample.chatId && outcome.sample.responseVia === 'none' && !outcome.sample.streaming) throw driftError('response');
    if ((outcome.sample.textLength ?? 0) > length) { length = outcome.sample.textLength; grewAt = Date.now(); }
    // Standing still: no first word long after the send fails fast; words that stopped growing are the answer.
    const still = outcome.reason === 'timeout' && stall && !wantPicture ? stallOf({ ...stall, now: Date.now(), sawText, lastGrowthAt: grewAt, streaming: outcome.sample.streaming, thinking: outcome.sample.thinking, sawIndicator }) : null;
    if (still === 'no_start') { log.push('answer:stalled'); throw new GeminiError('stalled', 'Gemini did not start answering.'); }
    if (still === 'no_growth') { log.push('answer:stalled'); return { ...outcome, done: true, reason: 'done', sawIndicator, sawText, firstTextAt, stalledMs: Date.now() - grewAt }; }
    if (outcome.reason !== 'timeout' || Date.now() >= stop) return { ...outcome, sawIndicator, sawText, firstTextAt };
  } } finally { stopPartials(); }
}

const classified = (notice: string, answer: string) => { const found = classifyNotice(notice, answer); return found ? new GeminiError(found.code, found.message, found.extra ?? (found.code === 'refused' ? { detail: firstSentence(answer) } : {})) : null; };

/**
 * After a picture request: which candidate of `picture` and `picture-pending` the answer page matches, kept in the last
 * health read (gemini_health shows it). A picture found only its own way (a bare <img>) is `picture:fallback`, so a
 * drift shows as `selector_drift` in gemini_status after three requests, not as "no picture". Never throws.
 */
async function checkPictures(tabId: number, fallback: boolean, notes: string[]) {
  if (fallback) notes.push('picture:fallback');
  const only = Object.fromEntries(PICTURE_CONTROLS.map(control => [control, SEL[control]]));
  const read = await inPage<GeminiHealth>(tabId, geminiHealth, [only, [...PICTURE_CONTROLS], []]).catch(() => undefined);
  if (!read) return;
  if (health.result) {
    const controls = { ...health.result.controls, ...read.controls };
    const missing = [...new Set([...health.result.missing.filter(name => !PICTURE_CONTROLS.includes(name as Control)), ...read.missing])];
    health.result = { ...health.result, controls, missing };
  }
}

/** Reads which candidate of each control the idle page matches, and keeps it as the last health read. */
async function checkHealth(tabId: number): Promise<GeminiHealth & { checked_at: string }> {
  const read = await inPage<GeminiHealth>(tabId, geminiHealth, [SEL, [...IDLE_CONTROLS], [...REQUIRED_CONTROLS]]);
  if (!read) throw new GeminiError('failed', 'The page could not be read.');
  health.at = Date.now();
  health.result = { ...read, checked_at: new Date(health.at).toISOString() };
  if (read.missing.length) console.warn(`[gemini_web] health: missing ${read.missing.join(', ')}`);
  return health.result;
}

/**
 * `gemini_health`: on an idle slot tab, only reads the page (types nothing, sends nothing, uses no quota) and says, per
 * control, which candidate matched or `missing`. Cached for 6 hours unless `refresh`.
 */
export async function geminiHealthTool(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const user = typeof raw.user === 'number' && Number.isInteger(raw.user) && raw.user >= 0 && raw.user < 10 ? raw.user : 1;
  const cached = () => ok({ ...health.result, drift: drift.drift(), cached: true, stale: Date.now() - health.at >= HEALTH_EVERY_MS });
  if (raw.refresh !== true && health.result && !healthDue(health.at, Date.now())) return cached();
  if (await pause.isPaused()) return health.result ? cached() : fail(pausedError());
  const lease = background('health', context);
  if (!lease) return health.result ? cached() : fail(busyError('the health read waits for a free tab'));
  const owner = laneOwner(lease.lane);
  const idle = markBusy(owner);
  const log: string[] = [];
  let tabId: number | null = null;
  try {
    await gate(context, owner, user);
    tabId = await slotTab(owner, { user }, `Gemini web (${context.runId.replace(/^caller:/, '')})`, log, lease.lane);
    // A drifted prompt box is still read: that is what the report is for.
    try { await newChat(tabId, user, log, []); } catch (error) { if (!(error instanceof GeminiError && error.code === 'selector_drift')) throw error; }
    const read = await checkHealth(tabId);
    return ok({ ...read, drift: drift.drift(), cached: false, paths: log });
  } catch (error) {
    const known = error instanceof GeminiError ? error : new GeminiError('failed', error instanceof Error ? error.message : String(error));
    if (known.code === 'captcha') await onCaptcha(tabId, owner);
    await onStuck(known, tabId, lease.lane, log);
    return fail(known);
  } finally { idle(); freeLane(lease); }
}

/** A lane for a short background job now (lane A only, never ahead of a waiting request), or null. */
function background(kind: 'health' | 'snapshot' | 'forget', context: Context): Lease | null {
  startWatchdog();
  return queue.tryTake({ id: jobId(kind), kind, cls: 2, label: context.runId, deadlineAt: 0, holdMs: BACKGROUND_HOLD_MS, laneAOnly: true });
}
const busyError = (why: string) => {
  const holder = queue.holder(0);
  const who = holder ? ` (lane A: ${holder.kind} ${holder.id || ''} for ${Math.round((Date.now() - holder.since) / 1000)} s, ${holder.stage})` : '';
  return new GeminiError('busy', `Gemini web is busy answering; ${why}. Try again shortly${who}.`);
};

/**
 * `gemini_forget`: takes a kept chat (or one whose delete failed) off its list and deletes it: now when lane A is free,
 * else in the next cleanup. Only a chat in the registry can be named; any other id is left alone.
 */
export async function geminiForget(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const refused = geminiArgsRefusal('gemini_forget', raw);
  if (refused) return fail(new GeminiError('bad_args', refused));
  const id = raw.chat_id as string;
  if (!GEMINI_CALLERS.has(context.runId)) return fail(new GeminiError('forbidden_caller', 'gemini_forget is only for Asterick and Relay.'));
  const entry = (await readRegistry())[id];
  if (!entry || (entry.state !== 'kept' && entry.state !== 'delete_failed' && entry.state !== 'done')) return ok({ chat_id: id, known: false, deleted: false });
  const record = (await changeRegistry(registry => requeue(registry, id, Date.now())))[id] ?? entry;
  if (await pause.isPaused()) return ok({ chat_id: id, known: true, deleted: false, later: true });
  const lease = background('forget', context);
  if (!lease) return ok({ chat_id: id, known: true, deleted: false, later: true });
  const owner = laneOwner(lease.lane);
  const idle = markBusy(owner);
  try {
    await gate(context, owner, record.user);
    const tabId = await slotTab(owner, { user: record.user }, `Gemini web (${context.runId.replace(/^caller:/, '')})`, [], lease.lane);
    const log: string[] = [];
    const outcome = await deleteChat(tabId, record, log, () => notTaken(lease));
    await recordDelete(record, outcome, log);
    return ok({ chat_id: id, known: true, deleted: outcome.ok, later: !outcome.ok, ...(outcome.ok ? {} : { step: outcome.step }) });
  } catch (error) {
    await onStuck(error, laneTab[lease.lane] ?? null, lease.lane, []);
    // The chat stays due: the next cleanup deletes it.
    return ok({ chat_id: id, known: true, deleted: false, later: true, error: error instanceof Error ? error.message : String(error) });
  } finally { idle(); freeLane(lease); }
}

/**
 * `gemini_snapshot`: the current page of an idle lane tab as a fixture, personal parts blanked (see geminiSnapshot).
 * A dev tool for drift fixes; it reads only, and runs only while lane A is free.
 */
export async function geminiSnapshotTool(context: Context): Promise<Result> {
  if (!GEMINI_CALLERS.has(context.runId)) return fail(new GeminiError('forbidden_caller', 'gemini_snapshot is only for Asterick and Relay.'));
  if (await pause.isPaused()) return fail(pausedError());
  const lease = background('snapshot', context);
  if (!lease) return fail(busyError('take the snapshot when a tab is free'));
  const owner = laneOwner(lease.lane);
  const idle = markBusy(owner);
  try {
    const found = await bounded(reuseTab(owner, isGeminiUrl, 'gemini web', 'Gemini web'), PAGE_OP_MS, 'tab registry');
    if (found === null) return fail(new GeminiError('failed', 'No Gemini tab is open yet: send one request first.'));
    laneTab[lease.lane] = found;
    if (!await revive(found, [])) { await retireStuck(found, lease.lane, [], 'tab:replaced-stuck'); return fail(new GeminiError('tab_unresponsive', 'The Gemini tab did not answer, so it was closed; the next request opens a fresh one.')); }
    try { return ok({ html: (await inPage<string>(found, geminiSnapshot, [])) ?? '' }); }
    catch (error) { await onStuck(error, found, lease.lane, []); throw error; }
  } catch (error) { return fail(error); } finally { idle(); freeLane(lease); }
}

/** The picker's models by display name, read once and cached. */
export async function geminiModels(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const user = typeof raw.user === 'number' ? raw.user : 1;
  const args = parseGeminiArgs({ prompt: 'models', user, pool: raw.pool });
  if (typeof args === 'string') return fail(new GeminiError('bad_args', args));
  if (raw.refresh !== true && modelCache.names.length && modelCache.user === user && Date.now() - modelCache.at < MODELS_TTL_MS) {
    return ok({ models: modelCache.names, current: modelCache.current, cached: true });
  }
  if (await pause.isPaused()) return fail(pausedError());
  // Background work: it waits behind requests, and gives up before its caller does (Relay waits 90 s).
  let lease: Lease;
  try { lease = await takeLane({ id: jobId('models'), kind: 'models', cls: 2, label: context.runId, deadlineAt: Date.now() + 85_000, holdMs: BACKGROUND_HOLD_MS, laneAOnly: true }); }
  catch (error) { return fail(error); }
  const owner = laneOwner(lease.lane);
  const idle = markBusy(owner);
  const log: string[] = [];
  let tabId: number | null = null;
  try {
    await pacer.waitTurn();
    if (await pause.isPaused()) throw pausedError();
    await gate(context, owner, user);
    tabId = await slotTab(owner, args, `Gemini web (${context.runId.replace(/^caller:/, '')})`, log, lease.lane);
    await newChat(tabId, user, log, []);
    const { names, current } = await readPicker(tabId, log);
    await closePicker(tabId);
    if (!names.length) throw new GeminiError('failed', 'The model picker could not be read.');
    Object.assign(modelCache, { names, current, at: Date.now(), user });
    return ok({ models: names, current, cached: false, paths: log });
  } catch (error) {
    const known = error instanceof GeminiError && error.code === 'captcha_paused' ? error : await settle(error, tabId, owner, pathOf(args));
    await onStuck(known, tabId, lease.lane, log);
    return fail(known);
  } finally { idle(); freeLane(lease); }
}

/** Adopts or closes tabs the registry forgot in the Comma group; a forgotten Gemini tab fills an empty pool slot first. */
export const sweepCommaGroup = () => sweepOrphans({ owners: Array.from({ length: MAX_POOL }, (_, slot) => slotOwner('shared', slot)), isSlotTab: isGeminiUrl, purpose: 'gemini web' });
