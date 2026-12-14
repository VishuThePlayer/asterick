import { browser } from 'wxt/browser';
import { markBusy, openTab, reuseTab, sweepOrphans } from './agent-tabs';
import { canActOn } from './allowed-sites';
import { prepareTrustedInput, trustedClick, trustedKey, trustedType, wakePage } from './cdp';
import { raise } from './requests';
import { serial } from './serial';
import { geminiAct, geminiCanvas, geminiCanvasModels, geminiFetchImages, geminiRead, geminiWatch, type GeminiActResult, type GeminiCanvas, type GeminiSample } from './gemini-page';
import { backsOff, Backoff, CaptchaPause, chatIdOf, chatUrl, classifyNotice, GEMINI_CALLERS, GEMINI_HOST, GeminiError, canvasBlock, finishOf, imagePrompt, isNewChatUrl, isToolPrompt, onAccount, RequestLog, watchBudget, matchModel, matchThinking, modelMissing, newChatUrl, Pacer, parseGeminiArgs, pathOf, pauseVerdict, SlotPool, slotOwner, isGeminiUrl, DEFAULT_POOL, MAX_POOL, MAX_WAITING, type GeminiArgs, type PauseState } from './gemini-web-rules';

/**
 * The gemini_web and gemini_models tools: Gemini's web chat in the user's own signed-in browser. Up to `pool` requests
 * run side by side, each in its own background tab of the caller; a tab does one request at a time and is reused.
 * The page is driven from script first (events, click(), a MutationObserver); a real CDP click or key is used only
 * where the page ignored the script, and the path that ran is reported in `paths`.
 */
type Context = { runId: string; runTitle: string };
type Result = { ok: boolean; text: string; images?: string[] };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const pool = new SlotPool(DEFAULT_POOL);
/** Request starts are at least 3 s apart across all slots; a failed path waits 1, 2, 4, 8 minutes. */
const pacer = new Pacer();
const backoff = new Backoff();
/** "Paused: captcha" lives in extension storage, so a restarted service worker still knows it. */
const PAUSE_KEY = 'commaGeminiPause';
const pause = new CaptchaPause({
  read: async () => (await browser.storage.local.get(PAUSE_KEY))[PAUSE_KEY] as PauseState | undefined,
  write: async state => { await browser.storage.local.set({ [PAUSE_KEY]: state }); },
});
export const CAPTCHA_ALARM = 'comma-gemini-captcha';
const NEEDS_YOU = 'Gemini needs you: tick the check in the Gemini tab';
const storageLock = serial();
const CHATS_KEY = 'commaGeminiChats';
type MadeChat = { id: string; owner: string; user: number };
const MODELS_TTL_MS = 6 * 3_600_000;
const modelCache = { names: [] as string[], current: '', at: 0, user: -1 };

const fail = (error: unknown): Result => {
  const known = error instanceof GeminiError ? error : new GeminiError('failed', error instanceof Error ? error.message : String(error));
  return { ok: false, text: JSON.stringify({ error: known.code, message: known.message }) };
};

// ---- chats this tool made (so only they are ever deleted, even after a restart) ----
const readMade = async (): Promise<MadeChat[]> => ((await browser.storage.local.get(CHATS_KEY))[CHATS_KEY] ?? []) as MadeChat[];
const changeMade = (apply: (list: MadeChat[]) => MadeChat[]) => storageLock(async () => { await browser.storage.local.set({ [CHATS_KEY]: apply(await readMade()).slice(-100) }); });
const noteMade = (chat: MadeChat) => changeMade(list => [...list.filter(item => item.id !== chat.id), chat]);
const forgetMade = (id: string) => changeMade(list => list.filter(item => item.id !== id));

// ---- page access ----
async function act(tabId: number, action: Parameters<typeof geminiAct>[0]): Promise<GeminiActResult> {
  const [result] = await browser.scripting.executeScript({ target: { tabId }, func: geminiAct as (...args: unknown[]) => GeminiActResult, args: [action] });
  return (result?.result as GeminiActResult | undefined) ?? { ok: false, text: 'page script returned nothing' };
}
async function sample(tabId: number): Promise<GeminiSample> {
  const [result] = await browser.scripting.executeScript({ target: { tabId }, func: geminiWatch as (...args: unknown[]) => GeminiSample, args: [0, 0] });
  return result?.result as GeminiSample;
}
async function until<T>(read: () => Promise<T>, good: (value: T) => boolean, ms: number, every = 300): Promise<T> {
  const stop = Date.now() + ms;
  for (let value = await read(); ; value = await read()) {
    if (good(value) || Date.now() >= stop) return value;
    await sleep(every);
  }
}

/** Press a control from script; if `worked` does not turn true, press it with a real click. Says which path ran. */
async function press(tabId: number, kind: Parameters<typeof geminiAct>[0] extends infer A ? (A extends { op: 'click'; kind: infer K } ? K : never) : never, name: string | undefined, worked: () => Promise<boolean>, log: string[]): Promise<boolean> {
  const spec = { kind, ...(name ? { name } : {}) };
  const clicked = await act(tabId, { op: 'click', ...spec });
  if (clicked.ok && await until(worked, Boolean, 2_500, 250)) { log.push(`${kind}:script`); return true; }
  const point = await act(tabId, { op: 'point', ...spec });
  if (!point.ok || point.x === undefined || point.y === undefined) return false;
  await prepareTrustedInput(tabId).catch(() => undefined);
  await trustedClick(tabId, point.x, point.y);
  const ok = await until(worked, Boolean, 3_000, 250);
  log.push(`${kind}:${ok ? 'cdp' : 'failed'}`);
  return ok;
}

async function loaded(tabId: number, ms = 25_000) {
  await until(() => browser.tabs.get(tabId), tab => tab.status === 'complete', ms, 250);
  await sleep(500);
}

/** This slot's own background tab on Gemini (opened once, then reused). */
async function slotTab(owner: string, args: GeminiArgs, title: string, log: string[]): Promise<number> {
  // The slot's open tab is reused whatever page it is on (a chat, a sign-in redirect): newChat steers it back.
  // With none, a forgotten Gemini tab in the Comma group is adopted before a new one is opened.
  const mine = await reuseTab(owner, isGeminiUrl, 'gemini web', title);
  if (mine !== null) { log.push('tab:reuse'); return mine; }
  const entry = await openTab(owner, newChatUrl(args.user), 'gemini web', title);
  if (entry.tabId === null) throw new GeminiError('failed', 'Could not open a tab.');
  log.push('load:open');
  await loaded(entry.tabId);
  return entry.tabId;
}

/** Starts a fresh chat inside the open tab with Gemini's own "New chat" (no page load). False when the page has no such button. */
async function pressNewChat(tabId: number, user: number, log: string[]): Promise<boolean> {
  const clicked = await act(tabId, { op: 'click', kind: 'new-chat' });
  if (!clicked.ok) return false;
  const there = await until(async () => isNewChatUrl((await browser.tabs.get(tabId)).url ?? '', user), Boolean, 6_000, 250);
  await sleep(300);
  if (there) log.push('new-chat:click');
  return there;
}

/** The last requests by id, so a repeat is never typed into Gemini again and Cancel can find a running one. */
const requests = new RequestLog<Result>();
const cancelledError = () => new GeminiError('cancelled', 'The caller cancelled this request.');

async function newChat(tabId: number, user: number, log: string[]): Promise<GeminiSample> {
  // A CAPTCHA already on the page is reported before anything is clicked or loaded.
  const before = await sample(tabId).catch(() => null);
  if (before?.blocked) throw captchaError();
  const pressed = await pressNewChat(tabId, user, log);
  // Only when the tab is not on a new chat and has no "New chat" button (gone or broken) is it navigated: a page load.
  if (!isNewChatUrl((await browser.tabs.get(tabId)).url ?? '', user)) { await browser.tabs.update(tabId, { url: newChatUrl(user) }); log.push('load:navigate'); await sleep(400); await loaded(tabId); }
  await wakePage(tabId).catch(() => undefined);
  const seen = await until(() => sample(tabId).catch(() => null), value => !!value && (value.loginNeeded || value.blocked || (value.composer && (!pressed || value.responses === 0))), 25_000);
  if (!seen) throw new GeminiError('no_composer', 'The Gemini page did not load.');
  if (seen.blocked) throw captchaError();
  if (seen.loginNeeded && !seen.blocked) throw new GeminiError('not_logged_in', `Not logged in to Gemini (account /u/${user}). Sign in in the browser, then try again.`);
  if (!seen.composer) throw new GeminiError('no_composer', 'Gemini showed no prompt box (the page changed, or the account has no access).');
  // Google may send the tab to another signed-in account (/u/0 for /u/1): never run a request there.
  const url = (await browser.tabs.get(tabId)).url ?? seen.url;
  if (!onAccount(url, user)) throw new GeminiError('wrong_account', `Edge is on a different Google account (${new URL(url).pathname.split('/app')[0] || '/'}), not account /u/${user}. Switch to that account in the Gemini tab, or change the Neon account.`);
  // A freshly opened tab shows the prompt box before the model picker: wait for the picker too.
  await until(() => act(tabId, { op: 'picker-current' }), button => button.ok, 10_000);
  return seen;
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

async function chooseModel(tabId: number, wanted: string, log: string[]): Promise<string> {
  const { names, titles, current } = await readPicker(tabId, log);
  if (names.length) Object.assign(modelCache, { names, at: Date.now() });
  // A model can be asked for by its name ("Neon") or by the title the picker shows over it ("Deeper analysis").
  const byTitle = matchModel(titles, wanted);
  const match = matchModel(names, wanted) ?? (byTitle ? names[titles.indexOf(byTitle)] ?? null : null);
  if (!match) { await closePicker(tabId); throw modelMissing(wanted, names); }
  const ok = await press(tabId, 'option', match, async () => !(await act(tabId, { op: 'picker-names' })).ok || (await act(tabId, { op: 'picker-current' })).text.toLowerCase().includes(match.toLowerCase()), log);
  if (!ok) { await closePicker(tabId); throw new GeminiError('failed', `Could not select the model "${match}".`); }
  await sleep(400);
  modelCache.current = (await act(tabId, { op: 'picker-current' })).text || current;
  return match;
}

/**
 * Sets the thinking level in the model picker's "Thinking level" submenu. It only reads first and clicks when the level
 * differs. A level is a wish, not a gate: when the control is missing (Auto has none), locked, or has no such level,
 * nothing fails; the answer just says `thinking_set: false`.
 */
async function chooseThinking(tabId: number, wanted: string, log: string[]): Promise<boolean> {
  if (!wanted) return false;
  try {
    const opened = await press(tabId, 'picker', undefined, async () => (await act(tabId, { op: 'picker-names' })).ok, log);
    if (!opened || !(await act(tabId, { op: 'point', kind: 'thinking' })).ok) { log.push('thinking:absent'); await closePicker(tabId); return false; }
    const shown = await press(tabId, 'thinking', undefined, async () => (await act(tabId, { op: 'thinking-names' })).ok, log);
    const read = shown ? await act(tabId, { op: 'thinking-current' }) : null;
    const match = read ? matchThinking(read.names ?? [], wanted) : null;
    if (!read || !match) { log.push('thinking:absent'); await closePicker(tabId); return false; }
    if (read.text.toLowerCase() === match.toLowerCase()) { log.push('thinking:same'); await closePicker(tabId); return true; }
    const ok = await press(tabId, 'thinking-option', match, async () => !(await act(tabId, { op: 'thinking-names' })).ok || (await act(tabId, { op: 'thinking-current' })).text.toLowerCase() === match.toLowerCase(), log);
    await sleep(300);
    await closePicker(tabId);
    log.push(ok ? 'thinking:set' : 'thinking:failed');
    return ok;
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    log.push('thinking:error');
    await closePicker(tabId).catch(() => undefined);
    return false;
  }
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
async function typePrompt(tabId: number, prompt: string, log: string[]) {
  const probe = prompt.replace(/\s+/g, ' ').slice(0, 24);
  const typed = await act(tabId, { op: 'type', text: prompt });
  await sleep(200);
  if (typed.ok && (await act(tabId, { op: 'composer-text' })).text.includes(probe)) { log.push(`type:script(${typed.text})`); return; }
  const point = await act(tabId, { op: 'point', kind: 'composer' });
  if (!point.ok || point.x === undefined || point.y === undefined) throw new GeminiError('no_composer', 'Could not find the prompt box.');
  await prepareTrustedInput(tabId);
  await trustedClick(tabId, point.x, point.y);
  await trustedKey(tabId, 'ctrl+a');
  await trustedType(tabId, prompt);
  await sleep(200);
  if (!(await act(tabId, { op: 'composer-text' })).text.includes(probe)) throw new GeminiError('failed', 'The prompt could not be typed into Gemini.');
  log.push('type:cdp');
}

async function sendPrompt(tabId: number, baseline: number, log: string[]) {
  const started = async () => { const now = await sample(tabId); return now.streaming || now.responses > baseline; };
  const clicked = await act(tabId, { op: 'send' });
  if (clicked.ok && await until(started, Boolean, 3_000, 250)) { log.push('send:script'); return; }
  const point = await act(tabId, { op: 'point', kind: 'send' });
  await prepareTrustedInput(tabId);
  if (point.ok && point.x !== undefined && point.y !== undefined) {
    await trustedClick(tabId, point.x, point.y);
    if (await until(started, Boolean, 3_000, 250)) { log.push('send:cdp-click'); return; }
  }
  // The proven manual path: focus the prompt box and press Enter.
  const box = await act(tabId, { op: 'point', kind: 'composer' });
  if (box.ok && box.x !== undefined && box.y !== undefined) await trustedClick(tabId, box.x, box.y);
  await trustedKey(tabId, 'Enter');
  if (!await until(started, Boolean, 4_000, 250)) throw new GeminiError('failed', 'Gemini did not start answering after the prompt was sent.');
  log.push('send:cdp-enter');
}

// ---- deleting the chat this tool made ----
async function deleteChat(tabId: number, chat: MadeChat, log: string[]): Promise<boolean> {
  try {
    // Only a chat this tool recorded is ever opened here, and only its own sidebar entry is pressed.
    if (!(await readMade()).some(item => item.id === chat.id)) return false;
    if (chatIdOf((await browser.tabs.get(tabId)).url ?? '') !== chat.id) { await browser.tabs.update(tabId, { url: chatUrl(chat.user, chat.id) }); log.push('load:delete-chat'); await sleep(400); await loaded(tabId); }
    const listed = await until(() => act(tabId, { op: 'chat-menu', chatId: chat.id }), item => item.ok, 12_000, 400);
    if (!listed.ok) { log.push('delete:entry-not-found'); return false; }
    const gone = async () => !(await act(tabId, { op: 'chat-listed', chatId: chat.id })).ok || chatIdOf((await browser.tabs.get(tabId)).url ?? '') !== chat.id;
    const deleteVisible = async () => (await act(tabId, { op: 'point', kind: 'menu-delete' })).ok;
    const dialogVisible = async () => (await act(tabId, { op: 'point', kind: 'dialog-delete' })).ok;
    if (!await press(tabId, 'more', undefined, deleteVisible, log)) return false;
    if (!await press(tabId, 'menu-delete', undefined, dialogVisible, log)) return false;
    await press(tabId, 'dialog-delete', undefined, async () => await gone(), log);
    const done = await until(gone, Boolean, 8_000, 400);
    if (done) await forgetMade(chat.id);
    return done;
  } catch { return false; }
}

async function sweepLeftovers(tabId: number, owner: string, log: string[]) {
  for (const chat of (await readMade()).filter(item => item.owner === owner)) {
    if (await deleteChat(tabId, chat, log)) log.push('swept-old-chat');
    else await forgetMade(chat.id);
  }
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
  return wait > 0 ? new GeminiError('backoff', `Gemini failed a moment ago; this path waits ${Math.ceil(wait / 1000)} s before another try.`) : null;
}

export async function geminiWeb(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const args = parseGeminiArgs(raw);
  if (typeof args === 'string') return fail(new GeminiError('bad_args', args));
  // A deadline counts from when the request arrived, waiting in the pool included.
  const deadlineAt = args.deadlineMs ? Date.now() + args.deadlineMs : 0;
  const { result, repeat } = requests.run(args.requestId, () => geminiWebOnce(context, args, deadlineAt));
  if (repeat) console.info(`[gemini_web] request ${args.requestId} asked again: answered from the first run, not typed again`);
  return result;
}

/** Cancels a running request by its id: its watch stops at the next look and its chat is deleted as usual. */
export async function geminiCancel(raw: Record<string, unknown>): Promise<Result> {
  const id = typeof raw.request_id === 'string' ? raw.request_id : '';
  if (!id) return fail(new GeminiError('bad_args', 'request_id is required.'));
  return { ok: true, text: JSON.stringify({ request_id: id, known: requests.cancel(id) }) };
}

async function geminiWebOnce(context: Context, args: GeminiArgs, deadlineAt: number): Promise<Result> {
  const path = pathOf(args);
  const refused = await refuseWhileWaiting(path);
  if (refused) return fail(refused);
  pool.setLimit(args.pool);
  const slot = await pool.acquire().catch(() => -1);
  if (slot < 0) return fail(new GeminiError('busy', `Gemini web is busy: ${MAX_POOL} tasks running and ${MAX_WAITING} waiting. Try again shortly.`));
  // Every caller shares the same tabs, so there are never more than MAX_POOL Gemini tabs in all.
  const owner = slotOwner('shared', slot);
  const idle = markBusy(owner);
  const log: string[] = [`slot:${slot}`];
  let tabId: number | null = null;
  try {
    const waited = await pacer.waitTurn();
    if (waited > 0) log.push(`paced:${waited}ms`);
    // A pause (or a failure on another slot) may have begun while this request waited its turn.
    const stopped = await refuseWhileWaiting(path);
    if (stopped) throw stopped;
    await gate(context, owner, args.user);
    tabId = await slotTab(owner, args, `Gemini web (${context.runId.replace(/^caller:/, '')})`, log);
    await sweepLeftovers(tabId, owner, log).catch(() => undefined);
    if (requests.cancelled(args.requestId)) throw cancelledError();
    const result = await runRequest(tabId, owner, args, log, deadlineAt);
    backoff.succeeded(path);
    console.info(`[gemini_web] slot ${slot}: ${log.filter(item => item.startsWith('load:')).length} page loads (${log.join(' ')})`);
    return result;
  } catch (error) {
    const known = await settle(error, tabId, owner, path);
    console.info(`[gemini_web] slot ${slot} failed (${known.code}): ${log.filter(item => item.startsWith('load:')).length} page loads`);
    return fail(known);
  } finally { idle(); pool.release(slot); }
}

/** The pause state and the paths that are backing off, for the bridge's status (reads storage only). */
export async function geminiStatus(): Promise<Result> {
  const state = await pause.state();
  return { ok: true, text: JSON.stringify({ paused: state.paused, reason: state.reason, since: state.since ? new Date(state.since).toISOString() : '', message: state.paused ? NEEDS_YOU : '' }) };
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
  if (await pause.isPaused()) await browser.alarms.create(CAPTCHA_ALARM, { periodInMinutes: 1 });
}

/** Takes the Canvas chip out of the prompt box for a tool turn (Gemini's own Canvas tool, when it was left picked). */
async function keepCanvasOff(tabId: number, log: string[]) {
  try {
    if ((await act(tabId, { op: 'click', kind: 'canvas-off' })).ok) log.push('canvas:off');
  } catch { log.push('canvas:off-error'); }
}

/**
 * The last answer's Canvas, read from the page: the panel is opened from its chip when it is closed, and Monaco's whole
 * files replace the editor's drawn lines when the page lets them be read. Null when the answer has no Canvas.
 */
async function readCanvas(tabId: number, log: string[]): Promise<GeminiCanvas | null> {
  const read = async () => (await browser.scripting.executeScript({ target: { tabId }, func: geminiCanvas }))[0]?.result as GeminiCanvas | undefined;
  try {
    let canvas = await read();
    if (!canvas?.found) return null;
    log.push('canvas:found');
    if (!canvas.open && (await act(tabId, { op: 'click', kind: 'canvas' })).ok) {
      canvas = await until(read, value => !!value?.open && value.files.length > 0, 4_000, 300) ?? canvas;
    }
    try {
      const [models] = await browser.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: geminiCanvasModels });
      const whole = (models?.result ?? []) as GeminiCanvas['files'];
      if (whole.length) canvas = { ...canvas, files: whole.map(file => ({ ...file, path: file.path || canvas!.files[0]?.path || 'canvas.txt' })), partial: false };
    } catch { /* the DOM read stands */ }
    log.push(canvas.files.length ? `canvas:files:${canvas.files.length}${canvas.partial ? ':partial' : ''}` : 'canvas:unread');
    if (!canvas.files.length) console.warn('[gemini_web] a Canvas was found but none of its content could be read: the page may have changed');
    return canvas;
  } catch {
    log.push('canvas:error');
    return null;
  }
}

async function runRequest(tabId: number, owner: string, args: GeminiArgs, log: string[], deadlineAt: number): Promise<Result> {
  const fresh = await newChat(tabId, args.user, log);
  let chat: MadeChat | null = null;
  let deleted = false;
  let skipDelete = false;
  try {
    const model = await chooseModel(tabId, args.model, log);
    const thinkingSet = await chooseThinking(tabId, args.thinking, log);
    if (args.images.length) await attachFiles(tabId, args.images, log);
    const prompt = args.mode === 'image' ? imagePrompt(args.prompt, args.images.length > 0, args.aspect) : args.prompt;
    if (args.mode === 'text' && isToolPrompt(prompt)) await keepCanvasOff(tabId, log);
    if (requests.cancelled(args.requestId)) throw cancelledError();
    await typePrompt(tabId, prompt, log);
    await sendPrompt(tabId, fresh.responses, log);
    const ids = await until(() => sample(tabId), value => value.chatId !== '', 8_000, 300);
    // A kept chat is not recorded as made, so the next request's sweep does not delete it.
    if (ids.chatId) { chat = { id: ids.chatId, owner, user: args.user }; if (!args.keepChat) await noteMade(chat); }
    const outcome = await watchAnswer(tabId, fresh.responses, watchBudget(args.mode, deadlineAt, Date.now()), args.mode === 'image', args.requestId, log);
    if (outcome.reason === 'login') throw new GeminiError('not_logged_in', 'Gemini asked to sign in.');
    if (outcome.reason === 'notice') throw classified(outcome.sample.notice, '') ?? new GeminiError('failed', outcome.sample.notice);
    if (outcome.reason === 'timeout') throw new GeminiError('timeout', `Gemini did not finish answering in time${outcome.sample.notice ? `: ${outcome.sample.notice}` : ''}.`);
    const [read] = await browser.scripting.executeScript({ target: { tabId }, func: geminiRead });
    const answer = read?.result as ReturnType<typeof geminiRead>;
    const finish = finishOf(answer.text, answer.stopped);
    if (finish === 'length') log.push('finish:length');
    // A Canvas answer leaves only a chip in the chat: its code is read from the panel and returned with the text.
    const canvas = args.mode === 'text' ? await readCanvas(tabId, log) : null;
    if (canvas) answer.text = [answer.text, canvasBlock(canvas.title, canvas.files, canvas.partial)].filter(Boolean).join('\n\n');
    const refusal = classified(outcome.sample.notice, answer.text);
    if (refusal && answer.images.length === 0) throw refusal;
    let images: string[] = [];
    let imageFailures = 0;
    let sizes: Array<[number, number]> = [];
    if (answer.images.length) {
      const [fetched] = await browser.scripting.executeScript({ target: { tabId }, func: geminiFetchImages, args: [answer.images] });
      const got = fetched?.result as { images: string[]; failed: number; sizes?: Array<[number, number]> } | undefined;
      images = got?.images ?? [];
      sizes = got?.sizes ?? [];
      imageFailures = got?.failed ?? answer.images.length;
    }
    if (args.mode === 'image' && images.length === 0) throw new GeminiError(imageFailures ? 'failed' : 'refused', imageFailures ? 'Gemini made a picture but it could not be read from the page.' : `Gemini made no picture: ${answer.text.slice(0, 200)}`);
    if (chat && !args.keepChat) deleted = await deleteChat(tabId, chat, log);
    chat = null;
    const shown = model;
    return { ok: true, text: JSON.stringify({ text: answer.text, finish, ...(canvas ? { canvas: { title: canvas.title, files: canvas.files, partial: canvas.partial } } : {}), model: shown || modelCache.current, thinking: thinkingSet ? args.thinking : '', thinking_set: thinkingSet, ...(images.length ? { sizes } : {}), chat_deleted: deleted, kept_chat_id: args.keepChat ? ids.chatId : '', image_failures: imageFailures, page_loads: log.filter(item => item.startsWith('load:')).length, paths: log }), ...(images.length ? { images } : {}) };
  } catch (error) {
    // On a CAPTCHA nothing more is touched: no chat is opened to be deleted.
    if (error instanceof GeminiError && (error.code === 'captcha' || error.code === 'captcha_paused')) skipDelete = true;
    if (chat && args.keepChat && error instanceof GeminiError) throw new GeminiError(error.code, `${error.message} (chat ${chat.id} kept)`);
    throw error;
  } finally {
    // A failed request still removes its own chat, unless the caller keeps it.
    if (chat && !args.keepChat && !skipDelete && !await pause.isPaused()) await deleteChat(tabId, chat, log);
  }
}

/**
 * Waits for the answer in short page watches, so the debugger is refreshed and the page woken between them
 * (the debugger detaches after 90 s idle, which would drop the focus emulation a background tab needs).
 */
async function watchAnswer(tabId: number, baseline: number, totalMs: number, wantPicture: boolean, requestId: string, log: string[]): Promise<{ done: boolean; reason: 'done' | 'timeout' | 'notice' | 'login'; sample: GeminiSample }> {
  const stop = Date.now() + totalMs;
  let sawIndicator = false;
  let quietMs = 1_500;
  for (;;) {
    if (await pause.isPaused()) throw pausedError();
    if (requests.cancelled(requestId)) throw cancelledError();
    await wakePage(tabId).catch(() => undefined);
    const [watched] = await browser.scripting.executeScript({ target: { tabId }, func: geminiWatch as (...args: unknown[]) => unknown, args: [baseline, Math.min(25_000, Math.max(1_000, stop - Date.now())), quietMs, wantPicture] });
    const outcome = watched?.result as { done: boolean; reason: 'done' | 'timeout' | 'notice' | 'login'; sample: GeminiSample; sawIndicator?: boolean } | undefined;
    if (!outcome) throw new GeminiError('failed', `The page stopped answering (${JSON.stringify(watched ?? null).slice(0, 300)}).`);
    sawIndicator ||= outcome.sawIndicator === true;
    // No stop button or thinking mark was ever seen: the page may have changed, and a 1.5 s pause is not an end. Watch again with a longer quiet.
    if (outcome.reason === 'done' && !sawIndicator && quietMs < 6_000 && !wantPicture) { quietMs = 6_000; log.push('stream-indicator:absent'); continue; }
    if (outcome.reason !== 'timeout' || Date.now() >= stop) return outcome;
  }
}

const classified = (notice: string, answer: string) => { const found = classifyNotice(notice, answer); return found ? new GeminiError(found.code, found.message) : null; };

/** The picker's models by display name, read once and cached. */
export async function geminiModels(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const user = typeof raw.user === 'number' ? raw.user : 1;
  const args = parseGeminiArgs({ prompt: 'models', user, pool: raw.pool });
  if (typeof args === 'string') return fail(new GeminiError('bad_args', args));
  if (raw.refresh !== true && modelCache.names.length && modelCache.user === user && Date.now() - modelCache.at < MODELS_TTL_MS) {
    return { ok: true, text: JSON.stringify({ models: modelCache.names, current: modelCache.current, cached: true }) };
  }
  if (await pause.isPaused()) return fail(pausedError());
  pool.setLimit(args.pool);
  const slot = await pool.acquire().catch(() => -1);
  if (slot < 0) return fail(new GeminiError('busy', 'Gemini web is busy. Try again shortly.'));
  const owner = slotOwner('shared', slot);
  const idle = markBusy(owner);
  const log: string[] = [];
  let tabId: number | null = null;
  try {
    await pacer.waitTurn();
    if (await pause.isPaused()) throw pausedError();
    await gate(context, owner, user);
    tabId = await slotTab(owner, args, `Gemini web (${context.runId.replace(/^caller:/, '')})`, log);
    await newChat(tabId, user, log);
    const { names, current } = await readPicker(tabId, log);
    await closePicker(tabId);
    if (!names.length) throw new GeminiError('failed', 'The model picker could not be read.');
    Object.assign(modelCache, { names, current, at: Date.now(), user });
    return { ok: true, text: JSON.stringify({ models: names, current, cached: false, paths: log }) };
  } catch (error) {
    const known = error instanceof GeminiError && error.code === 'captcha_paused' ? error : await settle(error, tabId, owner, pathOf(args));
    return fail(known);
  } finally { idle(); pool.release(slot); }
}

/** Adopts or closes tabs the registry forgot in the Comma group; a forgotten Gemini tab fills an empty pool slot first. */
export const sweepCommaGroup = () => sweepOrphans({ owners: Array.from({ length: MAX_POOL }, (_, slot) => slotOwner('shared', slot)), isSlotTab: isGeminiUrl, purpose: 'gemini web' });
