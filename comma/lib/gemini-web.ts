import { browser } from 'wxt/browser';
import { listTabs, openTab } from './agent-tabs';
import { canActOn } from './allowed-sites';
import { prepareTrustedInput, trustedClick, trustedKey, trustedType, wakePage } from './cdp';
import { raise } from './requests';
import { serial } from './serial';
import { geminiAct, geminiFetchImages, geminiRead, geminiWatch, type GeminiActResult, type GeminiSample } from './gemini-page';
import { chatIdOf, chatUrl, classifyNotice, GEMINI_CALLERS, GEMINI_HOST, GeminiError, imagePrompt, isNewChatUrl, matchModel, modelMissing, newChatUrl, parseGeminiArgs, SlotPool, slotOwner, DEFAULT_POOL, type GeminiArgs } from './gemini-web-rules';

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
async function slotTab(owner: string, args: GeminiArgs, title: string): Promise<number> {
  const mine = (await listTabs(owner)).find(tab => tab.open && tab.tabId !== null && tab.url.startsWith(`https://${GEMINI_HOST}/`));
  if (mine?.tabId) return mine.tabId;
  const entry = await openTab(owner, newChatUrl(args.user), 'gemini web', title);
  if (entry.tabId === null) throw new GeminiError('failed', 'Could not open a tab.');
  await loaded(entry.tabId);
  return entry.tabId;
}

async function newChat(tabId: number, user: number): Promise<GeminiSample> {
  const tab = await browser.tabs.get(tabId);
  if (!isNewChatUrl(tab.url ?? '', user)) { await browser.tabs.update(tabId, { url: newChatUrl(user) }); await sleep(400); await loaded(tabId); }
  await wakePage(tabId).catch(() => undefined);
  const seen = await until(() => sample(tabId).catch(() => null), value => !!value && (value.composer || value.loginNeeded || value.blocked), 25_000);
  if (!seen) throw new GeminiError('no_composer', 'The Gemini page did not load.');
  if (seen.blocked) throw new GeminiError('captcha', 'Google is asking for a CAPTCHA (unusual traffic). Solve it in the Gemini tab of the browser, wait a while, then try again.');
  if (seen.loginNeeded && !seen.blocked) throw new GeminiError('not_logged_in', `Not logged in to Gemini (account /u/${user}). Sign in in the browser, then try again.`);
  if (!seen.composer) throw new GeminiError('no_composer', 'Gemini showed no prompt box (the page changed, or the account has no access).');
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
    if (chatIdOf((await browser.tabs.get(tabId)).url ?? '') !== chat.id) { await browser.tabs.update(tabId, { url: chatUrl(chat.user, chat.id) }); await sleep(400); await loaded(tabId); }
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

export async function geminiWeb(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const args = parseGeminiArgs(raw);
  if (typeof args === 'string') return fail(new GeminiError('bad_args', args));
  pool.setLimit(args.pool);
  const slot = await pool.acquire().catch(() => -1);
  const owner = slotOwner(context.runId, slot);
  const log: string[] = [`slot:${slot}`];
  try {
    await gate(context, owner, args.user);
    const tabId = await slotTab(owner, args, `Gemini web (${context.runId.replace(/^caller:/, '')})`);
    await sweepLeftovers(tabId, owner, log).catch(() => undefined);
    return await runRequest(tabId, owner, args, log);
  } catch (error) { return fail(error); } finally { pool.release(slot); }
}

async function runRequest(tabId: number, owner: string, args: GeminiArgs, log: string[]): Promise<Result> {
  const fresh = await newChat(tabId, args.user);
  let chat: MadeChat | null = null;
  let deleted = false;
  try {
    const model = args.model ? await chooseModel(tabId, args.model, log) : '';
    if (args.images.length) await attachFiles(tabId, args.images, log);
    const prompt = args.mode === 'image' ? imagePrompt(args.prompt, args.images.length > 0) : args.prompt;
    await typePrompt(tabId, prompt, log);
    await sendPrompt(tabId, fresh.responses, log);
    const ids = await until(() => sample(tabId), value => value.chatId !== '', 8_000, 300);
    if (ids.chatId) { chat = { id: ids.chatId, owner, user: args.user }; await noteMade(chat); }
    const outcome = await watchAnswer(tabId, fresh.responses, args.mode === 'image' ? 200_000 : 170_000, args.mode === 'image');
    if (outcome.reason === 'login') throw new GeminiError('not_logged_in', 'Gemini asked to sign in.');
    if (outcome.reason === 'notice') throw classified(outcome.sample.notice, '') ?? new GeminiError('failed', outcome.sample.notice);
    if (outcome.reason === 'timeout') throw new GeminiError('timeout', `Gemini did not finish answering in time${outcome.sample.notice ? `: ${outcome.sample.notice}` : ''}.`);
    const [read] = await browser.scripting.executeScript({ target: { tabId }, func: geminiRead });
    const answer = read?.result as ReturnType<typeof geminiRead>;
    const refusal = classified(outcome.sample.notice, answer.text);
    if (refusal && answer.images.length === 0) throw refusal;
    let images: string[] = [];
    let imageFailures = 0;
    if (answer.images.length) {
      const [fetched] = await browser.scripting.executeScript({ target: { tabId }, func: geminiFetchImages, args: [answer.images] });
      const got = fetched?.result as { images: string[]; failed: number } | undefined;
      images = got?.images ?? [];
      imageFailures = got?.failed ?? answer.images.length;
    }
    if (args.mode === 'image' && images.length === 0) throw new GeminiError(imageFailures ? 'failed' : 'refused', imageFailures ? 'Gemini made a picture but it could not be read from the page.' : `Gemini made no picture: ${answer.text.slice(0, 200)}`);
    if (chat && !args.keepChat) deleted = await deleteChat(tabId, chat, log);
    chat = null;
    const shown = args.model ? model : (await act(tabId, { op: 'picker-current' }).catch(() => ({ text: '' }))).text;
    return { ok: true, text: JSON.stringify({ text: answer.text, model: shown || modelCache.current, chat_deleted: deleted, kept_chat_id: args.keepChat ? ids.chatId : '', image_failures: imageFailures, paths: log }), ...(images.length ? { images } : {}) };
  } catch (error) {
    if (chat && args.keepChat && error instanceof GeminiError) throw new GeminiError(error.code, `${error.message} (chat ${chat.id} kept)`);
    throw error;
  } finally {
    // A failed request still removes its own chat, unless the caller keeps it.
    if (chat && !args.keepChat) await deleteChat(tabId, chat, log);
  }
}

/**
 * Waits for the answer in short page watches, so the debugger is refreshed and the page woken between them
 * (the debugger detaches after 90 s idle, which would drop the focus emulation a background tab needs).
 */
async function watchAnswer(tabId: number, baseline: number, totalMs: number, wantPicture: boolean): Promise<{ done: boolean; reason: 'done' | 'timeout' | 'notice' | 'login'; sample: GeminiSample }> {
  const stop = Date.now() + totalMs;
  for (;;) {
    await wakePage(tabId).catch(() => undefined);
    const [watched] = await browser.scripting.executeScript({ target: { tabId }, func: geminiWatch as (...args: unknown[]) => unknown, args: [baseline, 25_000, 1_500, wantPicture] });
    const outcome = watched?.result as { done: boolean; reason: 'done' | 'timeout' | 'notice' | 'login'; sample: GeminiSample } | undefined;
    if (!outcome) throw new GeminiError('failed', `The page stopped answering (${JSON.stringify(watched ?? null).slice(0, 300)}).`);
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
  pool.setLimit(args.pool);
  const slot = await pool.acquire();
  const owner = slotOwner(context.runId, slot);
  const log: string[] = [];
  try {
    await gate(context, owner, user);
    const tabId = await slotTab(owner, args, `Gemini web (${context.runId.replace(/^caller:/, '')})`);
    await newChat(tabId, user);
    const { names, current } = await readPicker(tabId, log);
    await closePicker(tabId);
    if (!names.length) throw new GeminiError('failed', 'The model picker could not be read.');
    Object.assign(modelCache, { names, current, at: Date.now(), user });
    return { ok: true, text: JSON.stringify({ models: names, current, cached: false, paths: log }) };
  } catch (error) { return fail(error); } finally { pool.release(slot); }
}
