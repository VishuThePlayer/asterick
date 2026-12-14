import { browser } from 'wxt/browser';
import { markBusy, openTab, reuseTab } from './agent-tabs';
import { canActOn } from './allowed-sites';
import { aiHealth, aiSnapshot, aiThinking, type AiHealth, type AiSnapshot, type AiThinkingRead } from './aistudio-page';
import {
  AI_DEFAULT_MODEL, AI_KNOWN_MODELS, AISTUDIO_HOST, AISTUDIO_READ_CALLERS, aiOwner, aistudioArgsRefusal, isAiStudioUrl, newChatUrl, urlKind,
} from './aistudio-rules';
import { AI_IDLE_CONTROLS, AI_REQUIRED_CONTROLS, AISTUDIO_SELECTORS, SNAPSHOT_OPENERS } from './aistudio-selectors';
import { raise } from './requests';
import { serial } from './serial';
import { failurePayload, healthDue, HEALTH_EVERY_MS, SiteError } from './site-rules';

/**
 * The read-only aistudio tools of phase 0 (docs/design/aistudio-swap-plan.md 7): aistudio_health, aistudio_snapshot
 * and aistudio_models. They open (or reuse) ONE background tab owned `aistudio:shared:0`, which shares Gemini's place
 * in the tab budget (TabKind 'gemini'), and run one at a time. No prompt is typed, run or saved; the only presses are
 * the openers of the selector table (a menu, the Thinking list), each closed again with Escape.
 */
type Context = { runId: string; runTitle: string };
type Result = { ok: boolean; text: string };

const SEL = AISTUDIO_SELECTORS;
const OWNER = aiOwner(0);
const PURPOSE = 'ai studio';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** One tool at a time on the one tab. */
const oneTab = serial();

/** Every page call has an end: a frozen tab fails in seconds instead of holding the tool for ever. */
const PAGE_OP_MS = 20_000;
function bounded<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SiteError('tab_unresponsive', `The AI Studio tab did not answer (${what}) within ${Math.round(ms / 1000)} s: the browser may have put it to sleep.`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
async function inPage<T>(tabId: number, func: (...args: never[]) => T | Promise<T>, args: unknown[], ms = PAGE_OP_MS): Promise<T | undefined> {
  const [result] = await bounded(browser.scripting.executeScript({ target: { tabId }, func: func as (...args: unknown[]) => T, args }), ms, func.name || 'page script');
  return result?.result as T | undefined;
}

const fail = (error: unknown): Result => {
  const known = error instanceof SiteError ? error : new SiteError('failed', error instanceof Error ? error.message : String(error));
  return { ok: false, text: JSON.stringify(failurePayload(known)) };
};
const ok = (value: Record<string, unknown>): Result => ({ ok: true, text: JSON.stringify(value) });

const userOf = (raw: Record<string, unknown>) => (typeof raw.user === 'number' && Number.isInteger(raw.user) && raw.user >= 0 && raw.user < 10 ? raw.user : 1);

async function gate(context: Context, tool: string, user: number): Promise<void> {
  if (!AISTUDIO_READ_CALLERS.has(context.runId)) throw new SiteError('forbidden_caller', `${tool} is only for Asterick, Relay and the aistudio-probe shell client.`);
  if (!await canActOn(newChatUrl(user, AI_DEFAULT_MODEL))) {
    await raise('site', OWNER, AISTUDIO_HOST).catch(() => undefined);
    throw new SiteError('site_not_allowed', `Allow ${AISTUDIO_HOST} in the Comma side panel first ("This site"), then try again.`);
  }
}

async function loaded(tabId: number, ms = 25_000) {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab) throw new SiteError('failed', 'The AI Studio tab was closed.');
    if (tab.status === 'complete') break;
    await sleep(250);
  }
  await sleep(500);
}

/** A tab answers a tiny page script within this long, or it is replaced. */
const PROBE_MS = 4_000;
const alive = (tabId: number) => bounded(inPage<number>(tabId, () => 1, [], PROBE_MS), PROBE_MS, 'liveness probe').then(value => value === 1, () => false);

/** The one AI Studio tab: the owner's open one (reloaded when discarded, replaced when stuck), else a new one on `url`. */
async function aiTab(url: string, log: string[]): Promise<number> {
  const mine = await bounded(reuseTab(OWNER, isAiStudioUrl, PURPOSE, 'AI Studio'), PAGE_OP_MS, 'tab registry');
  if (mine !== null) {
    const tab = await browser.tabs.get(mine).catch(() => null);
    if (tab?.discarded || tab?.status === 'unloaded') { await browser.tabs.reload(mine).catch(() => undefined); await sleep(500); await loaded(mine); log.push('tab:revived'); return mine; }
    if (tab && await alive(mine)) { log.push('tab:reuse'); return mine; }
    log.push('tab:replaced-stuck');
    await browser.tabs.remove(mine).catch(() => undefined);
  }
  const entry = await bounded(openTab(OWNER, url, PURPOSE, 'AI Studio'), 100_000, 'opening a tab');
  if (entry.tabId === null) throw new SiteError('failed', 'Could not open a tab.');
  await browser.tabs.update(entry.tabId, { autoDiscardable: false } as never).catch(() => undefined);
  log.push('load:open');
  await loaded(entry.tabId);
  return entry.tabId;
}

/** Steers the tab to `url` (a reload of the same address is skipped) and waits for the page to load. */
async function go(tabId: number, url: string, log: string[]) {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (tab?.url === url) return;
  await browser.tabs.update(tabId, { url });
  log.push(`load:${urlKind(url)}`);
  await sleep(300);
  await loaded(tabId);
}

const health = (tabId: number) => inPage<AiHealth>(tabId, aiHealth, [SEL, [...AI_IDLE_CONTROLS], [...AI_REQUIRED_CONTROLS]]);
/** AI Studio draws its page after the load: read until `good` holds (or the sign-in page shows), at most `ms`. */
async function settled(tabId: number, good: (read: AiHealth) => boolean, ms = 12_000): Promise<AiHealth> {
  const stop = Date.now() + ms;
  for (;;) {
    const read = await health(tabId);
    if (!read) throw new SiteError('failed', 'The page could not be read.');
    if (good(read) || read.login || read.captcha || Date.now() >= stop) return read;
    await sleep(250);
  }
}

const lastHealth: { at: number; result: (AiHealth & { checked_at: string }) | null } = { at: 0, result: null };

/**
 * `aistudio_health`: on the AI Studio tab, a new chat on the default model is read (nothing typed or run): per
 * control which candidate matched or `missing`, the sign-in and CAPTCHA signs, the Temporary chat marker, the model
 * read back and the Thinking level. Cached for 6 hours unless `refresh`.
 */
export async function aistudioHealthTool(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const refused = aistudioArgsRefusal('aistudio_health', raw);
  if (refused) return fail(new SiteError('bad_args', refused));
  if (raw.refresh !== true && lastHealth.result && !healthDue(lastHealth.at, Date.now()) && AISTUDIO_READ_CALLERS.has(context.runId)) {
    return ok({ ...lastHealth.result, cached: true, stale: Date.now() - lastHealth.at >= HEALTH_EVERY_MS });
  }
  const user = userOf(raw);
  return oneTab(async () => {
    const idle = markBusy(OWNER);
    const log: string[] = [];
    try {
      await gate(context, 'aistudio_health', user);
      const url = newChatUrl(user, AI_DEFAULT_MODEL);
      const tabId = await aiTab(url, log);
      if (urlKind((await browser.tabs.get(tabId)).url ?? '') !== 'new-chat') await go(tabId, url, log);
      const read = await settled(tabId, look => look.controls.composer !== 'missing' && look.controls['model-label'] !== 'missing');
      lastHealth.at = Date.now();
      lastHealth.result = { ...read, checked_at: new Date(lastHealth.at).toISOString() };
      if (read.missing.length) console.warn(`[aistudio] health: missing ${read.missing.join(', ')}`);
      return ok({ ...lastHealth.result, cached: false, paths: log });
    } catch (error) { return fail(error); } finally { idle(); }
  });
}

/**
 * `aistudio_snapshot`: the AI Studio tab's page as a fixture, personal parts blanked (aistudio-page.ts aiSnapshot).
 * `url` (an aistudio.google.com address) is opened first; with none, the tab's current page (a new chat when no tab
 * is open). `open` presses one opener of the selector table to show its menu, then Escape. A dev tool for the phase-0
 * probes and drift fixes.
 */
export async function aistudioSnapshotTool(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const refused = aistudioArgsRefusal('aistudio_snapshot', raw);
  if (refused) return fail(new SiteError('bad_args', refused));
  const user = userOf(raw);
  return oneTab(async () => {
    const idle = markBusy(OWNER);
    const log: string[] = [];
    try {
      await gate(context, 'aistudio_snapshot', user);
      const url = typeof raw.url === 'string' && raw.url ? raw.url : '';
      const tabId = await aiTab(url || newChatUrl(user, AI_DEFAULT_MODEL), log);
      if (url) await go(tabId, url, log);
      // A page that is still drawing is waited for: its idle controls, or 12 s.
      const look = await settled(tabId, read => read.url_kind !== 'new-chat' || read.controls.composer !== 'missing');
      const open = typeof raw.open === 'string' ? raw.open : '';
      const shot = await inPage<AiSnapshot>(tabId, aiSnapshot, [SEL, open, [...SNAPSHOT_OPENERS]], 30_000);
      if (!shot) throw new SiteError('failed', 'The page could not be read.');
      if (open && !shot.pressed) log.push(`open:${open}:absent`);
      if (shot.pressed && !shot.closed) log.push(`open:${open}:still-open`);
      return ok({ html: shot.html, url: look.url, url_kind: look.url_kind, opened: shot.opened, pressed: shot.pressed, closed: shot.closed, paths: log });
    } catch (error) { return fail(error); } finally { idle(); }
  });
}

export const MODELS_KEY = 'commaAiStudioModels';
const MODELS_TTL_MS = 6 * 3_600_000;
/** aistudio_models gives up on the ids left after this long (the bridge waits 120 s), and says which were not read. */
const MODELS_BUDGET_MS = 100_000;
export type AiModelRow = {
  id: string; label: string;
  /** The id the page shows after opening new_chat?model=<id>; another one means the id is unknown (the page fell back). */
  id_read: string; available: boolean;
  thinking: AiThinkingRead | null;
};
type ModelCache = { at: number; user: number; models: AiModelRow[] };

/**
 * `aistudio_models`: for each known id, opens a new chat on it by URL and reads the model's label, the id read back
 * and its Thinking control (the levels offered, or a budget). No prompt is spent. Cached 6 hours in storage
 * (`commaAiStudioModels`); `refresh` reads again.
 */
export async function aistudioModels(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const refused = aistudioArgsRefusal('aistudio_models', raw);
  if (refused) return fail(new SiteError('bad_args', refused));
  const user = userOf(raw);
  if (!AISTUDIO_READ_CALLERS.has(context.runId)) return fail(new SiteError('forbidden_caller', 'aistudio_models is only for Asterick, Relay and the aistudio-probe shell client.'));
  const cached = (await browser.storage.local.get(MODELS_KEY))[MODELS_KEY] as ModelCache | undefined;
  if (raw.refresh !== true && cached?.models.length && cached.user === user && Date.now() - cached.at < MODELS_TTL_MS) return ok({ models: cached.models, cached: true, read_at: new Date(cached.at).toISOString() });
  return oneTab(async () => {
    const idle = markBusy(OWNER);
    const log: string[] = [];
    const started = Date.now();
    try {
      await gate(context, 'aistudio_models', user);
      const tabId = await aiTab(newChatUrl(user, AI_DEFAULT_MODEL), log);
      const models: AiModelRow[] = [];
      const skipped: string[] = [];
      for (const id of AI_KNOWN_MODELS) {
        if (Date.now() - started > MODELS_BUDGET_MS) { skipped.push(id); continue; }
        await go(tabId, newChatUrl(user, id), log);
        const read = await settled(tabId, look => !!look.model.id);
        if (read.login) throw new SiteError('not_logged_in', 'Not signed in to AI Studio.');
        if (read.captcha) throw new SiteError('captcha', 'Google is asking for a CAPTCHA (unusual traffic): tick the check in the AI Studio tab.');
        const thinking = await inPage<AiThinkingRead>(tabId, aiThinking, [SEL]).catch(() => null) ?? null;
        models.push({ id, label: read.model.label, id_read: read.model.id, available: read.model.id === id, thinking });
      }
      // Left on a new chat on the default model.
      await go(tabId, newChatUrl(user, AI_DEFAULT_MODEL), log).catch(() => undefined);
      if (!models.some(model => model.id_read)) throw new SiteError('selector_drift', 'No model could be read back from Run settings.');
      if (!skipped.length) await browser.storage.local.set({ [MODELS_KEY]: { at: Date.now(), user, models } satisfies ModelCache });
      return ok({ models, cached: false, ...(skipped.length ? { skipped } : {}), paths: log });
    } catch (error) { return fail(error); } finally { idle(); }
  });
}

/** The aistudio tools that are in `KNOWN` but not built yet: they answer at once and touch nothing. */
export const AISTUDIO_NOT_BUILT: ReadonlySet<string> = new Set(['aistudio_chat', 'aistudio_cancel', 'aistudio_status', 'aistudio_forget', 'aistudio_reset', 'aistudio_build', 'aistudio_build_status', 'aistudio_export']);
export const notBuilt = (tool: string): Result => ({ ok: false, text: `not_built: ${tool} is not built yet (AI Studio phase 0 has only aistudio_health, aistudio_snapshot and aistudio_models).` });
