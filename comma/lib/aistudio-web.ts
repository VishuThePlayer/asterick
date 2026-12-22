import { browser } from 'wxt/browser';
import { canActOn } from './allowed-sites';
import { closeWhenDone, openTab } from './agent-tabs';
import { nativeSchema, sameNativeSchema, schemaDifference, assertNativeState, VIDER_CALLER, nativeId, isNative, publicId } from './aistudio-native';
import { studioTextModel } from '@asterick/shared';
import {
  aiAct, aiCopyMarkdown, aiHealth, aiJson, aiRead, aiSnapshot, aiThinking, aiWatch,
  type AiActResult, type AiBox, type AiClick, type AiJsonRead, type AiHealth, type AiOp, type AiReading, type AiSample, type AiSnapshot, type AiState, type AiThinkingRead, type AiWatchOutcome,
} from './aistudio-page';
import {
  AI_DEFAULT_MODEL, AI_DEGRADED_NOTES, AI_KNOWN_MODELS, AI_OFF_TOOLS, AI_SEARCH_SWITCH, AI_STRUCTURED_SWITCH, AI_SYSTEM_NEW_ENTRY, AI_SYSTEM_PLACEHOLDER, AISTUDIO_CALLERS, AISTUDIO_HOST, AISTUDIO_READ_CALLERS, aiOwner, aiUrl, aistudioArgsRefusal,
  classifyAiNotice, firstJson, isAiStudioUrl, LEVEL_ORDER, mapThinking, markdownTail, newChatUrl, parseAiChatArgs, promptIdOf, schemaHash, schemaInPrompt, systemSame, toolSlug, urlKind, type AiChatArgs,
} from './aistudio-rules';
import { AI_CONTROL_WORDS, AI_IDLE_CONTROLS, AI_REQUIRED_CONTROLS, AISTUDIO_SELECTORS, SNAPSHOT_OPENERS, type AiControl } from './aistudio-selectors';
import {
  afterDeleted, afterDeleteFailed, cleanupSummary, deletable, deleteDrift, dueFor, keepChat as keepRecord, markDone, noteLive, probeHashOf, probeMatches, requeue,
  type ChatRecord, type DeleteStep, type Registry,
} from './chat-registry';
import { attachImages, readPicture, settleImage, type ImageDriver, type PictureRead } from './aistudio-image';
import { trustedHover } from './cdp';
import { reportProgress } from './gemini-progress';
import { classOf, type Lease } from './lane-queue';
import { raise } from './requests';
import { createSiteRunner, fail, ok, sleep, until, type Result, type StoredRequest } from './site-runner';
import {
  CDP_TYPE_FROM, composerHolds, DEADLINE_MARGIN_MS, DriftTracker, healthDue, HEALTH_EVERY_MS, interruptedVerdict, newFacts, onAccount, PICTURE_GONE_MS, PICTURE_START_MS, RequestLog, SiteError, squeeze, stallOf, Timings, typeWaitMs,
  type FailFacts, type TypeVia,
} from './site-rules';

/**
 * The aistudio_* tools (docs/design/aistudio-swap-plan.md 1.1 to 1.3, 2.1 to 2.9, 6.1). Phase 0: aistudio_health,
 * aistudio_snapshot and aistudio_models (they read). Phase 1: aistudio_chat in text mode, aistudio_cancel, _status,
 * _forget and _reset. Phase 3: mode image (aistudio-image.ts: the picture settings, input pictures, the picture read
 * and its Download). Two lanes (A resident, B on demand), each one tab owned `aistudio:shared:<lane>`, sharing
 * Gemini's place in the tab budget (TabKind 'gemini'); the lane machinery is site-runner.ts. A one-shot request runs in
 * Temporary chat (nothing saved); with Temporary chat not confirmed, or `keep_chat`, the saved prompt enters the chat
 * registry and is deleted after the answer was returned (a kept one after 7 days). Every page step is in
 * aistudio-page.ts, every selector in aistudio-selectors.ts.
 */
type Context = { runId: string; runTitle: string };

const SEL = AISTUDIO_SELECTORS;
const PURPOSE = 'ai studio';
export const REGISTRY_KEY = 'commaAiStudioRegistry';
export const IN_FLIGHT_KEY = 'commaAiStudioInFlight';
export const PAUSE_KEY = 'commaAiStudioPause';
export const CONFIG_KEY = 'commaAiStudioConfig';
export const CAPTCHA_ALARM = 'comma-aistudio-captcha';
const NEEDS_YOU = 'AI Studio needs you: tick the check in the AI Studio tab';

const R = createSiteRunner({
  name: 'aistudio', label: 'AI Studio', host: AISTUDIO_HOST, owner: aiOwner, purpose: PURPOSE, isSiteUrl: isAiStudioUrl,
  homeUrl: user => newChatUrl(user, AI_DEFAULT_MODEL),
  keys: { registry: REGISTRY_KEY, inFlight: IN_FLIGHT_KEY, pause: PAUSE_KEY },
  captchaAlarm: CAPTCHA_ALARM, needsYou: NEEDS_YOU, laneBIdleMs: 2 * 60_000, residentIdleMs: 30 * 60_000,
});
const chatUrlOf = (user: number, id: string) => aiUrl(user, `prompts/${id}`);
const drift = new DriftTracker(AI_DEGRADED_NOTES);
/** Models that showed the Unlock dialog: out until the next aistudio_models refresh. */
const lockedModels = new Set<string>();

// ---- the request log: a repeat is never typed again, Cancel finds a running one ----
const requests = new RequestLog<Result>();
R.onCancel(id => { requests.cancel(id); });
const cancelledError = () => new SiteError('cancelled', 'The caller cancelled this request.');
const driftError = (control: AiControl | string) => new SiteError('selector_drift', `AI Studio's page changed: ${AI_CONTROL_WORDS[control as AiControl] ?? control} (${control}) was not found. AI Studio is degraded until Comma is updated.`, { detail: control });
/** Per tab, the hash of the schema last saved in its dialog (2.4: typed again only when it differs). */
const schemaOnTab = new Map<number, string>();
/** Per tab, the saved-instruction picker's value Comma last left in System instructions (an entry Comma's own typing made). */
const systemEntryOnTab = new Map<number, string>();
const lostError = () => new SiteError('lost_after_send', 'This request was sent to AI Studio before Comma restarted (or its tab was taken over), and its answer was lost. It was not sent again; retry to ask once more.', { sent: true });

// ---- page access ----
async function act(tabId: number, action: AiOp): Promise<AiActResult> {
  return (await R.inPage<AiActResult>(tabId, aiAct, [action, SEL, ['composer', 'run']])) ?? { ok: false, text: 'page script returned nothing' };
}
const state = async (tabId: number): Promise<AiState> => (await act(tabId, { op: 'state' })).state!;
// Angular may still be animating a dismissed dialog after the new control
// state becomes visible. Never read through a modal or dismiss an unknown one.
async function nativeState(tabId: number, args: AiChatArgs, thinking?: string, step = 'tool-switch') {
  const page = await until(() => state(tabId), s => !s.dialog && !!s.model.id && s.composer && s.run, 2_000);
  if (page.dialog) throw new SiteError('dialog', 'A dialog is still open.', { detail: step });
  assertNativeState(page, args.user, thinking, args.model);
  return page;
}
const sample = async (tabId: number): Promise<AiSample> => (await R.inPage<AiSample>(tabId, aiWatch, [0, 0, SEL]))!;
const escape = (tabId: number) => act(tabId, { op: 'escape' }).catch(() => undefined);

/** Press a control from script; if `worked` does not turn true, press it with a real click. Says which path ran. */
async function press(tabId: number, kind: AiClick, name: string | undefined, worked: () => Promise<boolean>, log: string[]): Promise<boolean> {
  const spec = { kind, ...(name ? { name } : {}) };
  const clicked = await act(tabId, { op: 'click', ...spec });
  if (clicked.ok && await until(worked, Boolean, 2_500)) { log.push(`${kind}:script`); return true; }
  const point = await act(tabId, { op: 'point', ...spec });
  if (!point.ok || point.x === undefined || point.y === undefined) { if (clicked.ok) log.push(`${kind}:failed`); return false; }
  await R.cdp.prepare(tabId).catch(() => undefined);
  await R.cdp.click(tabId, point.x, point.y);
  const done = await until(worked, Boolean, 3_000);
  log.push(`${kind}:${done ? 'cdp' : 'failed'}`);
  return done;
}

/** Steers the tab to `url` and waits for the page to load. */
async function go(tabId: number, url: string, log: string[]) {
  await browser.tabs.update(tabId, { url });
  log.push(`load:${urlKind(url)}`);
  await sleep(300);
  await R.loaded(tabId);
}

// ---- the gate: who may call, and whether the site is allowed ----
async function gate(context: Context, owner: string, user: number, callers: ReadonlySet<string> = AISTUDIO_CALLERS, tool = 'aistudio_chat'): Promise<void> {
  if (!callers.has(context.runId)) throw new SiteError('forbidden_caller', `${tool} is only for Asterick${callers === AISTUDIO_READ_CALLERS ? ', Relay and the aistudio-probe shell client' : ' and Relay'}.`);
  if (!await canActOn(newChatUrl(user, AI_DEFAULT_MODEL))) {
    await raise('site', owner, AISTUDIO_HOST).catch(() => undefined);
    throw new SiteError('site_not_allowed', `Allow ${AISTUDIO_HOST} in the Comma side panel first ("This site"), then try again.`);
  }
}

// ---- config: Temporary chat for one-shot requests (on unless turned off) ----
/**
 * `system`: where System instructions go. 'prompt' (the default) puts them in front of the prompt, as the stateless
 * flattening does. 'field' types them into the System instructions field; live 2026-12-15 every typing there made a
 * saved "Untitled" instruction in his picker (kept in the browser's local storage), so it is off unless turned on.
 */
/**
 * `schema`: how a JSON schema is applied. 'prompt' (the default) leaves Structured outputs off and asks for one JSON
 * object matching the schema in the prompt (`schema:in-prompt`); 'dialog' sets it in the Structured outputs dialog,
 * which live 2026-12-15 never kept Comma's text (it saved its own example), and falls back to the prompt when the
 * schema cannot be set and read back.
 */
export type AiStudioConfig = { temp: 'off' | 'auto'; system: 'prompt' | 'field'; schema: 'prompt' | 'dialog' };
const readConfig = async (): Promise<AiStudioConfig> => ({ temp: 'auto', system: 'prompt', schema: 'prompt', ...((await browser.storage.local.get(CONFIG_KEY))[CONFIG_KEY] as Partial<AiStudioConfig> | undefined) });

// ---- the steps of one request ----
/** Lane A's tab parked on a new chat (prewarm): the address it was left on, and when. */
const prewarmed = new Map<number, { url: string; at: number }>();
const PREWARM_FRESH_MS = 10 * 60_000;

/** The tab on a fresh new chat of the model (by URL, 2.1), loaded, with the model read back. */
async function openChat(tabId: number, args: AiChatArgs, log: string[], notes: string[]): Promise<AiState> {
  const url = newChatUrl(args.user, args.model);
  const warm = prewarmed.get(tabId);
  prewarmed.delete(tabId);
  const here = (await browser.tabs.get(tabId)).url ?? '';
  const fresh = !!warm && warm.url === url && here === url && Date.now() - warm.at < PREWARM_FRESH_MS;
  if (fresh) log.push('new-chat:warm'); else await go(tabId, url, log);
  await R.cdp.wake(tabId).catch(() => undefined);
  const began = Date.now();
  let seen = await until(() => state(tabId).catch(() => null), read => !!read && (read.login || read.blocked || read.locked || (read.composer && !!read.model.id && read.turns === 0) || (read.composer && Date.now() - began >= 8_000)), 15_000);
  // A warm tab that shows an old answer is loaded once after all.
  if (fresh && seen && seen.turns > 0) { await go(tabId, url, log); seen = await until(() => state(tabId).catch(() => null), read => !!read && (read.login || read.blocked || read.locked || (read.composer && !!read.model.id && read.turns === 0)), 15_000); }
  if (!seen) throw new SiteError('no_composer', 'The AI Studio page did not load.');
  if (seen.blocked) throw R.captchaError();
  if (seen.login) throw new SiteError('not_logged_in', `Not signed in to AI Studio (account /u/${args.user}). Sign in in the browser, then try again.`);
  const at = (await browser.tabs.get(tabId)).url ?? seen.url;
  if (!onAccount(at, args.user)) throw new SiteError('wrong_account', `Edge is on a different Google account (${seen.account.replace(/^google account:?\s*/i, '') || at}), not account /u/${args.user}. Switch accounts in the AI Studio tab, or change the account in Settings.`);
  if (seen.locked) {
    lockedModels.add(args.model);
    await escape(tabId);
    throw new SiteError('model_locked', `AI Studio offers ${args.model} only after an upgrade ("Unlock"). Not retried; it is out until the models are read again.`, { sent: false, detail: seen.dialog });
  }
  for (const control of seen.missing) throw driftError(control);
  // An unknown id silently opens another model (seen live): the id read back must be the one asked for.
  if (seen.model.id !== args.model) {
    const later = await until(() => state(tabId).catch(() => null), read => read?.model.id === args.model, 2_000);
    if (later?.model.id !== args.model) throw new SiteError('model_not_found', `AI Studio has no model "${args.model}" on this account (the page opened ${seen.model.id || 'no model'}). Nothing was typed.`, { sent: false });
    seen = later;
  }
  if (seen.dialog) await closeDialogs(tabId, notes);
  return seen;
}

/** A notice over the page is closed with Escape, and only with Escape: no button in it is ever pressed. */
async function closeDialogs(tabId: number, notes: string[]) {
  for (let round = 0; round < 2; round += 1) {
    await escape(tabId);
    await sleep(300);
    if (!(await act(tabId, { op: 'dialog' })).ok) { notes.push('dialog:closed'); return; }
    await R.cdp.prepare(tabId).catch(() => undefined);
    await R.cdp.key(tabId, 'Escape').catch(() => undefined);
    await sleep(400);
  }
  const left = await act(tabId, { op: 'dialog' });
  if (left.ok) throw new SiteError('dialog', 'AI Studio is showing a notice. Open the tab and close it.', { detail: left.text });
}

/**
 * Temporary chat (1.3): turned on for a one-shot request and confirmed by the toolbar title before anything is typed;
 * turned off for a kept chat. The notice it shows is answered only with its own Continue. Never guessed: a mode that
 * cannot be confirmed is a normal chat for this request (`temp:unavailable`), deleted through the registry.
 */
async function settleTemporary(tabId: number, want: boolean, now: AiState, log: string[], notes: string[]): Promise<boolean> {
  const on = async () => (await state(tabId)).temp;
  if (now.temp === want) { if (want) { log.push('temp:sticky'); notes.push('temp:on'); } return want; }
  const menu = await press(tabId, 'more-actions', undefined, async () => (await act(tabId, { op: 'menu-items' })).ok, log);
  if (!menu || !(await act(tabId, { op: 'point', kind: 'temp-toggle' })).ok) { await escape(tabId); log.push('temp:no-toggle'); notes.push(want ? 'temp:unavailable' : 'temp:stuck'); return !want; }
  const changed = await press(tabId, 'temp-toggle', undefined, async () => (await on()) === want || (await act(tabId, { op: 'point', kind: 'temp-continue' })).ok, log);
  if (changed && want && !(await on())) await press(tabId, 'temp-continue', undefined, on, log);
  const after = await until(on, value => value === want, 1_500);
  if (after === want) { if (want) notes.push('temp:on'); else log.push('temp:off'); return want; }
  await escape(tabId);
  notes.push(want ? 'temp:unavailable' : 'temp:stuck');
  return !want;
}

type Applied = { asked: string; applied: string };
/** The thinking level, set on every request and read back (2.2); a level not offered is mapped, and a difference noted. */
async function settleThinking(tabId: number, asked: AiChatArgs['thinking'], log: string[], notes: string[]): Promise<Applied> {
  const listed = async () => (await act(tabId, { op: 'thinking-options' })).ok;
  const opened = await press(tabId, 'thinking', undefined, listed, log);
  if (!opened) { notes.push('thinking:absent'); return { asked, applied: '' }; }
  const read = await act(tabId, { op: 'thinking-options' });
  const map = mapThinking(asked, read.names ?? []);
  if (map.noted) notes.push(map.noted);
  if (map.apply.kind !== 'level') { await escape(tabId); return { asked, applied: '' }; }
  const level = map.apply.level;
  const shows = async () => (await state(tabId)).thinking.toLowerCase() === level.toLowerCase();
  if ((read.text || '').toLowerCase() === level.toLowerCase()) { log.push('thinking:same'); await escape(tabId); }
  else await press(tabId, 'thinking-option', level, shows, log);
  if ((await act(tabId, { op: 'thinking-options' })).ok) await escape(tabId);
  const after = (await state(tabId)).thinking.toLowerCase();
  if (after !== level.toLowerCase()) notes.push('thinking:not-applied');
  return { asked, applied: (LEVEL_ORDER as readonly string[]).includes(after) ? after : after.replace(/\s+/g, '-') };
}

/**
 * Structured outputs on with a schema and off without one (2.5), then Search on or off as asked, and every other tool
 * that is on switched off (2.6). Structured outputs goes first: Search may be disabled while it is on (probe U5), so
 * each switch is read again just before it is set. Says what Search ended as.
 */
async function settleTools(tabId: number, search: boolean, structured: boolean, log: string[], notes: string[]): Promise<boolean> {
  const switchNow = async (name: string) => (await state(tabId)).switches.find(item => item.name.toLowerCase() === name.toLowerCase());
  const names = (await state(tabId)).switches.map(item => item.name);
  const order = [...names.filter(name => AI_STRUCTURED_SWITCH.test(name)), ...names.filter(name => !AI_STRUCTURED_SWITCH.test(name))];
  let searchOn: boolean | null = null;
  let structuredSeen = false;
  for (const name of order) {
    const item = await switchNow(name);
    if (!item) continue;
    const isSearch = AI_SEARCH_SWITCH.test(name);
    const isStructured = AI_STRUCTURED_SWITCH.test(name);
    const want = isSearch ? search : isStructured ? structured : false;
    if (!isSearch && !isStructured && !AI_OFF_TOOLS.some(test => test.test(name))) continue;
    if (isStructured) structuredSeen = true;
    if (item.checked === want || item.disabled) {
      if (isSearch) { searchOn = item.checked; if (item.disabled && item.checked !== want) notes.push(structured ? 'search:disabled-with-structured' : 'search:disabled'); }
      if (isStructured && item.checked !== want) throw new SiteError('selector_drift', `Structured outputs could not be switched ${want ? 'on' : 'off'} (it is disabled). Nothing was typed.`, { detail: 'tool-switch' });
      continue;
    }
    const set = await press(tabId, 'tool-switch', name, async () => (await switchNow(name))?.checked === want, log);
    if (isSearch) { searchOn = set ? want : item.checked; if (!set) notes.push('search:stuck'); }
    else if (isStructured) {
      if (!set) throw new SiteError('selector_drift', `Structured outputs could not be switched ${want ? 'on' : 'off'}. Nothing was typed.`, { detail: 'tool-switch' });
      log.push(`structured:${want ? 'on' : 'off'}`);
      if (!want) schemaOnTab.delete(tabId);
    } else notes.push(`tool:${set ? 'off' : 'stuck'}:${toolSlug(name)}`);
  }
  if (structured && !structuredSeen) throw driftError('tool-switch');
  if (searchOn === null) { if (search) notes.push('search:absent'); return false; }
  return searchOn;
}

/**
 * Sets a text box (System instructions, the JSON schema) and reads it back: from the page (the value and an input
 * event), else over CDP (a click, Ctrl+A, one Input.insertText, or Backspace to empty it). True once it holds `text`.
 */
async function fillBox(tabId: number, box: AiBox, text: string, same: (shown: string) => boolean, log: string[], cdpFirst = false): Promise<boolean> {
  const tag = box === 'schema-box' ? 'schema' : 'system';
  const holds = async () => { const read = await act(tabId, { op: 'box-text', box }); return read.ok && same(read.text); };
  const filled = cdpFirst ? null : await act(tabId, { op: 'fill', box, text });
  if (filled?.ok && await until(holds, Boolean, 600, 50)) { log.push(`${tag}:script`); return true; }
  const point = await act(tabId, { op: 'point', kind: box });
  if (!point.ok || point.x === undefined || point.y === undefined) { log.push(`${tag}:failed`); return false; }
  await R.cdp.prepare(tabId);
  await R.cdp.click(tabId, point.x, point.y);
  // The box focused from the page too (a dialog may keep focus on its Save button), then all of it replaced.
  await act(tabId, { op: 'box-clear', box }).catch(() => undefined);
  await R.cdp.key(tabId, 'ctrl+a');
  if (text) await R.cdp.type(tabId, text); else await R.cdp.key(tabId, 'Backspace');
  // A throttled tab takes its time over a trusted insert (live: about 2.6 ms a character), so the box gets more than the prompt does.
  const done = await until(holds, Boolean, Math.min(30_000, Math.max(typeWaitMs(text.length), 2_000 + text.length * 10)), 100);
  if (!done) { const read = await act(tabId, { op: 'box-text', box }).catch(() => null); log.push(`${tag}:failed(len=${read?.text.length ?? -1}/${text.length},at=${point.x}x${point.y})`); }
  else log.push(`${tag}:cdp`);
  return done;
}

/**
 * The schema in the Structured outputs dialog (2.5): Edit JSON schema, the box, Save the current schema. Typed only when
 * its hash differs from the one last saved on this tab and the switch was already on when the page loaded (a page that
 * reset its settings shows it off). A schema the dialog will not save is `bad_schema`, before anything is typed.
 */
async function settleSchema(tabId: number, schema: Record<string, unknown>, wasOn: boolean, log: string[], strict = false): Promise<void> {
  const hash = schemaHash(schema);
  if (!strict && wasOn && schemaOnTab.get(tabId) === hash) { log.push('schema:same'); return; }
  const open = async () => (await act(tabId, { op: 'box-text', box: 'schema-box' })).ok;
  // Enabling Structured outputs can open the schema editor automatically.
  // Never click Edit behind that modal or accept another dialog's textarea.
  if (!await open() && !await press(tabId, 'schema-edit', undefined, open, log)) throw driftError('schema-edit');
  const initial = (await act(tabId, { op: 'box-text', box: 'schema-box' })).text;
  const want = JSON.stringify(strict ? nativeSchema(schema, initial) : schema);
  const same = (shown: string) => { try { return strict ? sameNativeSchema(schema, shown) : JSON.stringify(JSON.parse(shown)) === want; } catch { return false; } };
  if (same(initial)) log.push('schema:box-same');
  else if (strict) {
    // Keep the editor's form model in sync. Do not transiently clear/recreate the
    // textarea or type into whichever element happens to be focused.
    await R.cdp.prepare(tabId);
    if (!(await act(tabId, { op: 'schema-select' })).ok) throw driftError('schema-box');
    await R.cdp.type(tabId, want);
    const holds = async () => same((await act(tabId, { op: 'box-text', box: 'schema-box' })).text);
    if (!await until(holds, Boolean, Math.min(30_000, 2500 + 6 * want.length)))
      throw new SiteError('bad_schema', 'Schema editor did not accept the requested JSON.', { detail: 'schema-input' });
    // Some versions parse on keyup. One trailing space is JSON whitespace.
    if ((await act(tabId, { op: 'schema-focused' })).ok) await R.cdp.key(tabId, 'Space');
    await sleep(900);
    await act(tabId, { op: 'schema-commit' });
    await sleep(500);
    if (!await holds()) throw new SiteError('bad_schema', 'Schema changed before Save.', { detail: 'schema-commit' });
  }
  // Live 2026-12-15 one run's answer came wrapped in the dialog's example schema (`{"response": string}`) after the box
  // was set from the page: so the saved schema is read back below before anything is typed.
  else if (!await fillBox(tabId, 'schema-box', JSON.stringify(schema), same, log, true)) log.push('schema:typed-unseen');
  if (strict) {
    // Long schemas can be validated after the input event and blur. Do not
    // press a disabled button, even via the trusted click path.
    const availability = await until(() => act(tabId, { op: 'schema-status' }), r => r.ok, 4_000, 250);
    if (!availability.ok) {
      const code = availability.text === 'disabled' ? 'bad_schema' : 'schema_save_' + availability.text;
      throw new SiteError(code, 'The native schema editor did not enable Save.', { detail: 'schema-save' });
    }
  }
  if (strict) {
    const saved = await act(tabId, { op: 'click', kind: 'schema-save' });
    if (!saved.ok || !await until(async () => !(await open()), Boolean, 1_500)) {
      const reason = await act(tabId, { op: 'schema-rejection' });
      throw new SiteError('schema_save_' + reason.text, 'The native schema editor remained open after Save.', { detail: 'schema-save' });
    }
  } else if (!await press(tabId, 'schema-save', undefined, async () => !(await open()), log)) {
    // The dialog's own words (its error line) say why.
    const said = (await act(tabId, { op: 'dialog' }).catch(() => null))?.text.replace(/^.*?API documentation for examples\.?/i, '').trim() ?? '';
    await escape(tabId);
    throw new SiteError('bad_schema', `AI Studio did not take the schema (Save stayed disabled, or the dialog stayed open). Nothing was typed.${!strict && said ? ` It says: ${said.slice(0, 240)}` : ''}`, { detail: 'schema-save' });
  }
  // Read back: the dialog opened again must hold the schema (else nothing is typed: a run on the wrong schema is a lost prompt).
  if (!await press(tabId, 'schema-edit', undefined, open, log)) throw driftError('schema-edit');
  const readBack = async () => (await act(tabId, { op: 'box-text', box: 'schema-box' })).text;
  const shown = strict ? await until(readBack, same, 2_000) : await readBack();
  const kept = same(shown);
  if (!kept) log.push(`schema:readback(len=${shown.length})`);
  // Some versions leave the schema dialog open on Escape. Use its own
  // Save control to close the unchanged, just-verified schema when possible.
  if (!(strict && kept && await press(tabId, 'schema-save', undefined, async () => !(await open()), log))) {
    await escape(tabId);
    if (!await until(async () => !(await open()), Boolean, 1_500)) { await R.cdp.key(tabId, 'Escape').catch(() => undefined); await until(async () => !(await open()), Boolean, 1_500); }
  }
  if (!kept) throw new SiteError(strict ? schemaDifference(schema, shown, initial) : 'bad_schema', 'AI Studio did not keep the schema (the dialog, opened again, holds another one). Nothing was typed.', { detail: 'schema-readback' });
  log.push('schema:kept');
  if (!strict) schemaOnTab.set(tabId, hash);
}

// Only touch an empty, unselected instruction on a new temporary tab. Reopen
// the panel to check the app's saved value, not just the textarea we typed in.
async function nativeSystem(tabId: number, text: string, log: string[]) {
  const read = () => act(tabId, { op: 'box-text', box: 'system-box' });
  const open = () => press(tabId, 'system', undefined, async () => (await read()).ok, log);
  const reject = () => new SiteError('system_unverified', 'A separate new system field could not be verified.');
  if (!await open()) throw reject();
  const entry = await act(tabId, { op: 'system-entry' });
  if (!entry.ok || !AI_SYSTEM_NEW_ENTRY.test(entry.text) || (await read()).text.trim()) throw reject();
  if (!await fillBox(tabId, 'system-box', text, shown => systemSame(shown, text), log)) throw reject();
  await sleep(400);
  await closeSystem(tabId, log);
  if ((await read()).ok || !await open()) throw reject();
  const confirmed = await read();
  await closeSystem(tabId, log);
  if (!confirmed.ok || !systemSame(confirmed.text, text) || (await read()).ok) throw reject();
  return true;
}

/** Closes the System instructions panel: Close panel, else Escape. */
async function closeSystem(tabId: number, log: string[]) {
  const gone = async () => !(await act(tabId, { op: 'box-text', box: 'system-box' })).ok;
  if (await gone()) return;
  if (await press(tabId, 'system-close', undefined, gone, log)) return;
  await escape(tabId);
  if (!await until(gone, Boolean, 1_000)) log.push('system:panel-open');
}

/**
 * System instructions (2.3, probe U4): before typing, the field holds exactly what was asked, and nothing when nothing
 * was (it may keep text across new chats). The card's placeholder subtitle says it is empty without opening it. Only a
 * field whose saved-instruction picker shows "Create new instruction" (or the entry Comma itself left) is typed into:
 * an instruction of his is never edited. True when the field holds it; false when the text must go in the prompt
 * (`system:in-prompt`). A field holding text Comma cannot clear fails before typing. With `use` 'prompt' (the default,
 * see AiStudioConfig) nothing is typed there: the field is only checked empty, and the text goes in the prompt.
 */
async function settleSystem(tabId: number, asked: string, now: AiState, log: string[], notes: string[], use: AiStudioConfig['system'] = 'field'): Promise<boolean> {
  if (asked && use === 'prompt') {
    log.push('system:prompt');
    return (await settleSystem(tabId, '', now, log, notes)) && false;
  }
  const want = asked;
  if (!want && now.systemCard !== null && AI_SYSTEM_PLACEHOLDER.test(now.systemCard)) { log.push('system:empty'); return true; }
  const giveUp = async (why: string): Promise<boolean> => {
    await closeSystem(tabId, log);
    log.push(`system:${why}`);
    if (want) { notes.push('system:in-prompt'); return false; }
    throw new SiteError('selector_drift', `AI Studio's System instructions hold text Comma could not clear (${why}). Nothing was typed.`, { detail: 'system-box' });
  };
  const shows = async () => (await act(tabId, { op: 'box-text', box: 'system-box' })).ok;
  if (!await press(tabId, 'system', undefined, shows, log)) return giveUp('no-panel');
  const entry = (await act(tabId, { op: 'system-entry' })).text;
  const current = (await act(tabId, { op: 'box-text', box: 'system-box' })).text;
  if (systemSame(current, want)) log.push('system:same');
  else {
    const ours = !entry || AI_SYSTEM_NEW_ENTRY.test(entry) || systemEntryOnTab.get(tabId) === entry;
    if (!ours) return giveUp('not-ours');
    if (!await fillBox(tabId, 'system-box', want, shown => systemSame(shown, want), log)) return giveUp('not-set');
  }
  const after = (await act(tabId, { op: 'system-entry' })).text;
  // What the picker shows after Comma's typing (an entry it made, never one of his): its name says whether a saved instruction was created.
  if (after && after !== entry) log.push(`system:entry-changed:${toolSlug(after).slice(0, 40)}`);
  if (after) systemEntryOnTab.set(tabId, after);
  await closeSystem(tabId, log);
  log.push(want ? 'system:set' : 'system:cleared');
  return true;
}

/**
 * Types the prompt and reads it back: from the page (the value and an input event), or over CDP (a click, Ctrl+A, one
 * Input.insertText; never key by key, never the clipboard) on a miss or a long prompt. A miss empties the box and types
 * once more before it fails. Nothing is typed after a send.
 */
async function typePrompt(tabId: number, prompt: string, log: string[], facts: FailFacts): Promise<TypeVia> {
  const shows = async () => { const text = (await act(tabId, { op: 'composer-text' })).text; facts.composerChars = text.length; return composerHolds(text, prompt); };
  // A real textarea: the page's value is set at once at any length (CDP_TYPE_FROM is Gemini's contenteditable rule; live
  // 2026-12-15 a 5,000-character prompt took 13 s over CDP here), so the script goes first always.
  {
    const typed = await act(tabId, { op: 'type', text: prompt });
    if (typed.ok && await until(shows, Boolean, Math.min(3_000, 600 + Math.round(prompt.length / 50)), 50)) { log.push('type:script'); return 'script'; }
  }
  const wait = typeWaitMs(prompt.length);
  facts.typeVia = 'cdp';
  for (let round = 1; round <= 2; round += 1) {
    if (round === 2) { log.push('type:retype'); await act(tabId, { op: 'composer-clear' }).catch(() => undefined); }
    const point = await act(tabId, { op: 'point', kind: 'composer' });
    if (!point.ok || point.x === undefined || point.y === undefined) throw driftError('composer');
    await R.cdp.prepare(tabId);
    await R.cdp.click(tabId, point.x, point.y);
    await R.cdp.key(tabId, 'ctrl+a');
    await R.cdp.type(tabId, prompt);
    if (await until(shows, Boolean, wait, 50)) { log.push('type:cdp'); return 'cdp'; }
  }
  throw new SiteError('failed', 'The prompt could not be typed into AI Studio.');
}

/**
 * Sends the typed prompt: Run from the page, then a real click, then Ctrl+Enter (2.7). Before each further way the
 * prompt box is read again: a prompt that left it was sent, and is never sent a second time.
 */
async function sendPrompt(tabId: number, baseline: number, prompt: string, log: string[], facts: FailFacts) {
  const probe = squeeze(prompt).slice(0, 24);
  // A notice (a rate limit) may come instead of a turn: the watch reads it.
  const started = async () => { const now = await sample(tabId); return now.stop || now.turns > baseline || !!now.notice; };
  const stillTyped = async () => squeeze((await act(tabId, { op: 'composer-text' })).text).includes(probe);
  const pressing = () => { facts.sent = true; };
  const leftBox = async (how: string) => {
    log.push(`send:${how}`);
    if (await until(started, Boolean, 8_000)) return;
    throw new SiteError('failed', 'AI Studio took the prompt but showed no answer. It was not sent again.', { sent: true });
  };
  const clicked = await act(tabId, { op: 'click', kind: 'run' });
  if (clicked.ok) pressing();
  if (clicked.ok && await until(started, Boolean, 3_000)) { log.push('send:script'); return; }
  if (!await stillTyped()) return leftBox('script-late');
  const point = await act(tabId, { op: 'point', kind: 'run' });
  await R.cdp.prepare(tabId);
  if (point.ok && point.x !== undefined && point.y !== undefined) {
    pressing();
    await R.cdp.click(tabId, point.x, point.y);
    if (await until(started, Boolean, 3_000)) { log.push('send:cdp-click'); return; }
    if (!await stillTyped()) return leftBox('cdp-click-late');
  }
  // The button is named "Run Ctrl…": the shortcut (UNVERIFIED) in the focused prompt box.
  const box = await act(tabId, { op: 'point', kind: 'composer' });
  if (box.ok && box.x !== undefined && box.y !== undefined) await R.cdp.click(tabId, box.x, box.y);
  pressing();
  await R.cdp.key(tabId, 'ctrl+Enter');
  if (await until(started, Boolean, 4_000)) { log.push('send:cdp-ctrl-enter'); return; }
  if (!await stillTyped()) return leftBox('ctrl-enter-late');
  if (!point.ok) throw driftError('run');
  throw new SiteError('failed', 'AI Studio did not start answering after the prompt was sent.', { sent: true });
}

/** One in-page watch round, and how late it may come back (a hidden tab's timers run late) before it is given up. */
export const WATCH_ROUND_MS = 15_000;
/** How often a running watch looks for a cancel. */
const CANCEL_POLL_MS = 250;
const WATCH_LATE_MS = 15_000;
const NATIVE_SAMPLE_MS = 750;
const NATIVE_READ_LIMIT_MS = 12_000;
type Watched = AiWatchOutcome & { stalledMs?: number };
/** `picture`: a picture request (plan 3 item 4): the picture stall rule (PICTURE_START_MS, PICTURE_GONE_MS) instead of the text one. */
type WatchCtx = { tabId: number; baseline: number; stopAt: number; requestId: string; lease: Lease | null; sentAt: number; high: boolean; log: string[]; facts: FailFacts | null; seenId: (id: string) => Promise<void>; picture?: boolean; nativeHighDeadline?: boolean };
/**
 * Waits for the answer in short in-page watches (aiWatch raced against this worker's own timer),
 * reporting `thinking` and `answering` as they show. Before every round the tab must still be on the site (1.2).
 */
async function watchAnswer(ctx: WatchCtx): Promise<Watched> {
  const stop = ctx.stopAt;
  const checkDeadline = () => {
    if (ctx.nativeHighDeadline && Date.now() >= stop)
      throw new SiteError('timeout', 'AI Studio did not finish answering in time.', { sent: true });
  };
  let sawIndicator = false;
  let sawText = false;
  let firstTextAt = 0;
  let stage = '';
  let length = 0;
  let grewAt = Date.now();
  let markAt = 0;
  const workerTick = ctx.nativeHighDeadline ? { startedAt: ctx.sentAt, lastLength: -1, stableSince: ctx.sentAt } : null;
  let nextWake = 0;
  let retryUsed = false;
  for (;;) {
    checkDeadline();
    if (await R.pause.isPaused() && (await sample(ctx.tabId).catch(() => null))?.blocked !== false) throw R.pausedError();
    stopIfGone(ctx.lease, ctx.requestId);
    if (!await R.onSite(ctx.tabId)) throw new TabLeft();
    if (!workerTick || Date.now() >= nextWake) {
      await R.cdp.wake(ctx.tabId).catch(() => undefined);
      nextWake = Date.now() + WATCH_ROUND_MS;
    }
    checkDeadline();
    const watchMs = Math.min(WATCH_ROUND_MS, Math.max(1_000, stop - Date.now()));
    // A cancel (or the lane taken back) ends the wait at once, not at the end of the 15 s round (live 2026-12-15: a
    // cancel 4 s into the answer was too late, the answer came back). The page's own watch then just runs out.
    let poll: ReturnType<typeof setInterval> | null = null;
    const gone = new Promise<never>((_, reject) => {
      poll = setInterval(() => {
        // A background tab's page timers may be late. Use the worker clock as well.
        try { stopIfGone(ctx.lease, ctx.requestId); checkDeadline(); } catch (error) { reject(error); }
      }, CANCEL_POLL_MS);
    });
    const options = {
      stage, indicatorBefore: sawIndicator, ...(workerTick ? { workerTick } : {}),
      ...(ctx.picture ? { picture: { since: ctx.sentAt, markBefore: markAt, startMs: PICTURE_START_MS, goneMs: PICTURE_GONE_MS } } : {}),
    };
    const watch = browser.scripting.executeScript({ target: { tabId: ctx.tabId }, func: aiWatch as (...args: unknown[]) => unknown, args: [ctx.baseline, watchMs, SEL, options] });
    const readLimit = workerTick ? NATIVE_READ_LIMIT_MS : watchMs + WATCH_LATE_MS;
    const raced = await Promise.race([R.bounded(watch, readLimit, 'answer watch'), gone]).catch(error => {
      // One missed snapshot is not proof of a frozen tab. Wake and resample the
      // same owned tab once. There is no navigation, second send or fresh budget.
      if (!workerTick || retryUsed || !(error instanceof SiteError) || error.code !== 'tab_unresponsive') throw error;
      retryUsed = true;
      nextWake = 0;
      workerTick.lastLength = -1;
      return null;
    }).finally(() => { if (poll) clearInterval(poll); });
    checkDeadline();
    if (raced === null) continue;
    const [watched] = raced as unknown as Array<{ result?: unknown }>;
    const outcome = watched?.result as AiWatchOutcome | undefined;
    if (!outcome) throw new SiteError('failed', 'The page stopped answering.', { sent: true });
    if (workerTick && (workerTick.lastLength !== outcome.sample.textLength || outcome.sample.stop)) {
      workerTick.lastLength = outcome.sample.textLength;
      workerTick.stableSince = Date.now();
    }
    sawIndicator ||= outcome.sawIndicator;
    sawText ||= outcome.sawText;
    firstTextAt ||= outcome.firstTextAt;
    markAt = Math.max(markAt, outcome.markAt ?? 0);
    if (ctx.facts) { ctx.facts.streaming = outcome.sample.stop; ctx.facts.thinking = outcome.sample.thinking; }
    if (outcome.sample.promptId) await ctx.seenId(outcome.sample.promptId);
    if (outcome.sample.textLength > length) { length = outcome.sample.textLength; grewAt = Date.now(); }
    if (outcome.reason === 'stage') {
      stage = outcome.stage;
      reportProgress(ctx.requestId, stage === 'thinking' ? 'thinking' : stage === 'drawing' ? 'drawing' : 'answering');
      if (Date.now() < stop) continue;
    }
    // A picture has its own stall rule, run in the page (aiWatch `picture`).
    const still = (outcome.reason === 'timeout' || outcome.reason === 'stage') && !ctx.picture ? stallOf({ sentAt: ctx.sentAt, now: Date.now(), high: ctx.high, sawText, lastGrowthAt: grewAt, streaming: outcome.sample.stop, thinking: outcome.sample.thinking, sawIndicator }) : null;
    // Run/Stop and thinking marks can both disappear before the first JSON is
    // rendered. With a native High deadline only explicit errors or the hard
    // stop end that wait. Keep the normal no-growth guard once text is visible.
    if (still === 'no_start' && !ctx.nativeHighDeadline) {
      ctx.log.push('answer:stalled');
      throw new SiteError('stalled', 'AI Studio did not start answering.', { sent: true });
    }
    if (still === 'no_growth') { ctx.log.push('answer:stalled'); return { ...outcome, reason: 'done', sawIndicator, sawText, firstTextAt, stalledMs: Date.now() - grewAt }; }
    if ((outcome.reason !== 'timeout' && outcome.reason !== 'stage') || Date.now() >= stop) return { ...outcome, sawIndicator, sawText, firstTextAt };
    if (workerTick) await sleep(Math.min(NATIVE_SAMPLE_MS, Math.max(0, stop - Date.now())));
  }
}
/** The tab left the site mid-request (1.2): it is his now. */
class TabLeft extends Error { constructor() { super('The AI Studio tab left the site.'); } }

const stopIfGone = (lease: Lease | null, requestId: string) => { if ((lease && !R.stillMine(lease)) || requests.cancelled(requestId)) throw cancelledError(); };

/** Reads the answer: "Copy as Markdown" through the wrapped copy when it says what the DOM says, else the DOM walk (2.7). */
async function readAnswer(tabId: number, log: string[], notes: string[], copy = true): Promise<AiReading> {
  await act(tabId, { op: 'show-code' }).catch(() => undefined);
  const reading = await R.inPage<AiReading>(tabId, aiRead, [SEL]);
  if (!reading) throw new SiteError('failed', 'The answer could not be read.', { sent: true });
  if (reading.via === 'fallback') notes.push('response:fallback-selector');
  if (!reading.text || !copy) return reading;
  const copied = await R.inPage<{ ok: boolean; text: string; reason: string }>(tabId, aiCopyMarkdown, [SEL], 'MAIN', 8_000).catch(() => null);
  if (!copied?.ok) { log.push(`read:dom(${copied?.reason ?? 'copy-failed'})`); return reading; }
  const tail = markdownTail(copied.text, reading.text);
  if (!tail) { notes.push('copy:mismatch'); log.push('read:dom'); return reading; }
  log.push('read:copy');
  return { ...reading, text: tail };
}

type Steps = 'queued' | 'open' | 'settings' | 'image' | 'schema' | 'system' | 'attach' | 'type' | 'send' | 'answer' | 'read';

/** The page steps aistudio-image.ts may take on a tab (plan 3): this file's act and press, the bounded page call, and CDP. */
const driver = (tabId: number): ImageDriver => ({
  tabId, act: op => act(tabId, op), press: (kind, name, worked, log) => press(tabId, kind, name, worked, log), escape: () => escape(tabId),
  inPage: (func, args, ms) => R.inPage(tabId, func, args, undefined, ms),
  cdp: { prepare: () => R.cdp.prepare(tabId), click: (x, y) => R.cdp.click(tabId, x, y), hover: (x, y) => R.bounded(trustedHover(tabId, x, y), 10_000, 'hover') },
});

/**
 * A structured answer's JSON (2.5): the code viewer's DOM text, else its copy icon through the wrapped copy (aiJson),
 * else the first JSON in the answer's text. The bridge checks it against the schema; none is `json:unread`.
 */
async function readJson(tabId: number, answer: AiReading, log: string[], notes: string[]): Promise<{ json: unknown; text: string } | null> {
  const read = await R.inPage<AiJsonRead>(tabId, aiJson, [SEL], 'MAIN', 8_000).catch(() => null);
  log.push(`json:${read?.via ?? 'failed'}${read?.reason ? `(${read.reason})` : ''}`);
  for (const text of [read?.text ?? '', answer.text]) {
    if (!text) continue;
    const value = firstJson(text);
    if (value !== null && typeof value === 'object') {
      let exact = '';
      try { exact = JSON.stringify(JSON.parse(text.trim())) === JSON.stringify(value) ? text.trim() : ''; } catch { exact = ''; }
      return { json: value, text: exact || JSON.stringify(value, null, 2) };
    }
  }
  notes.push('json:unread');
  return null;
}
type Made = { id: string; user: number } | null;
type Run = { tabId: number; owner: string; lane: number; lease: Lease; args: AiChatArgs; log: string[]; notes: string[]; timings: Timings<Steps>; facts: FailFacts; queuedMs: number; deadlineAt: number };
/** A normal chat whose id had not shown when the answer was returned: the lane's cleanup registers it first. */
const lateIds = new Map<number, { user: number; owner: string; requestId: string; probeHash: string; until: number }>();
export const CHAT_ID_MS = 10_000;

/** One request on its tab, from the new chat to the stored result. */
async function attempt(run: Run): Promise<Result> {
  const { args, log, notes, timings, facts, lease } = run;
  facts.stage = 'opening';
  let now = await openChat(run.tabId, args, log, notes);
  timings.lap('open');
  facts.stage = 'setup';
  stopIfGone(lease, args.requestId);
  const strict = isNative(args.requestId);
  const config: AiStudioConfig = strict ? { temp: 'auto', schema: 'dialog', system: 'field' } : await readConfig();
  const temp = await settleTemporary(run.tabId, !args.keepChat && config.temp !== 'off', now, log, notes);
  if (strict) {
    if (!temp) throw new SiteError('temporary_required', 'Temporary Chat could not be enabled.');
    await nativeState(run.tabId, args);
  }
  const thinking = await settleThinking(run.tabId, args.thinking, log, notes);
  if (strict && thinking.applied !== args.thinking) throw new SiteError('thinking_unverified', 'Thinking level did not match.');
  const structuredWasOn = now.switches.find(item => AI_STRUCTURED_SWITCH.test(item.name))?.checked === true;
  let schemaVia: 'dialog' | 'prompt' | '' = !args.schema ? '' : config.schema === 'dialog' ? 'dialog' : 'prompt';
  // Search can become disabled when Structured outputs is enabled. Turn it
  // off first so a disabled but still checked switch never passes as off.
  if (strict) await settleTools(run.tabId, false, false, log, notes);
  let searchApplied = await settleTools(run.tabId, args.search, schemaVia === 'dialog', log, notes);
  if (strict && !await until(async () => (await act(run.tabId, { op: 'box-text', box: 'schema-box' })).ok, Boolean, 800))
    await nativeState(run.tabId, args, args.thinking, 'schema-edit');
  timings.lap('settings');
  // A picture request (plan 3 item 2): its settings, each read back. An image model without a Thinking control is not drift.
  if (args.mode === 'image' && notes.includes('thinking:absent')) { notes.splice(notes.indexOf('thinking:absent'), 1); log.push('thinking:none'); }
  const image = args.mode === 'image' ? await settleImage(driver(run.tabId), args, log, notes) : null;
  if (image) timings.lap('image');
  stopIfGone(lease, args.requestId);
  let systemInField = strict ? false : await settleSystem(run.tabId, args.system, await state(run.tabId), log, notes, config.system);
  timings.lap('system');
  if (args.schema && schemaVia === 'dialog') {
    stopIfGone(lease, args.requestId);
    try { await settleSchema(run.tabId, args.schema, structuredWasOn, log, strict); } catch (error) {
      if (strict) throw error;
      // A schema the dialog will not set and confirm does not fail the job: Structured outputs off, the schema in the prompt.
      if (!(error instanceof SiteError) || (error.code !== 'bad_schema' && error.code !== 'selector_drift')) throw error;
      log.push(`schema:dialog-failed(${error.code})`);
      await escape(run.tabId);
      schemaVia = 'prompt';
      searchApplied = await settleTools(run.tabId, args.search, false, log, notes);
    }
    timings.lap('schema');
  }
  if (strict) {
    stopIfGone(lease, args.requestId);
    await nativeState(run.tabId, args, args.thinking, 'schema-readback');
    systemInField = await nativeSystem(run.tabId, args.system, log);
  }
  if (schemaVia === 'prompt') notes.push('schema:in-prompt');
  // System instructions that could not be set go in front of the prompt, as the stateless flattening does; a schema
  // not in the dialog goes after it, and the answer's first JSON object is read (the bridge checks it).
  const withSystem = args.system && !systemInField ? `${args.system}\n\n${args.prompt}` : args.prompt;
  const asked = args.schema && schemaVia === 'prompt' ? `${withSystem}\n\n${schemaInPrompt(args.schema)}` : withSystem;
  // A page with no Aspect ratio control is asked in words (as Gemini web is).
  const prompt = image?.aspectInPrompt ? `${asked}\n\nAspect ratio ${args.aspect}.` : asked;
  // Input pictures (plan 3 item 3), before anything is typed.
  if (args.images.length) { stopIfGone(lease, args.requestId); await attachImages(driver(run.tabId), args.images, log, args.mode === 'text'); timings.lap('attach'); }
  now = strict ? await nativeState(run.tabId, args, args.thinking, 'system-box') : await state(run.tabId);
  stopIfGone(lease, args.requestId);
  if (!await R.onSite(run.tabId)) throw new TabLeft();
  reportProgress(args.requestId, 'typing');
  lease.stage = 'typing';
  facts.stage = 'typing';
  facts.promptChars = prompt.length;
  facts.typeVia = 'script';
  const via = await typePrompt(run.tabId, prompt, log, facts);
  facts.typeVia = via;
  timings.via(via);
  timings.lap('type');
  stopIfGone(lease, args.requestId);
  if (!await R.onSite(run.tabId)) throw new TabLeft();
  if (strict) {
    now = await nativeState(run.tabId, args, args.thinking);
    if (!systemInField || schemaVia !== 'dialog' || searchApplied || !now.runEnabled ||
        !composerHolds((await act(run.tabId, { op: 'composer-text' })).text, args.prompt))
      throw new SiteError('settings_unverified', 'Settings changed before sending.');
    stopIfGone(lease, args.requestId);
  }
  const nativeHighDeadline = strict && args.thinking === 'high' && run.deadlineAt > 0;
  const answerDeadline = run.deadlineAt - DEADLINE_MARGIN_MS;
  if (nativeHighDeadline && Date.now() >= answerDeadline)
    throw new SiteError('timeout', 'No answer time remained after setup.', { sent: false });
  facts.stage = 'sending';
  const probeHash = probeHashOf(prompt);
  await sendPrompt(run.tabId, now.turns, prompt, log, facts);
  timings.lap('send');
  const sentAt = Date.now();
  facts.sentAt = sentAt;
  facts.stage = 'answering';
  lease.stage = 'answering';
  await R.markInFlight(args.requestId, 'sent', { owner: run.owner, user: args.user, probe: probeHash, tabId: run.tabId, temp });
  reportProgress(args.requestId, 'sent');
  let made: Made = null;
  /** A prompt id in the tab: registered at once, so a failure (or a restart) still deletes it. After a "temporary" send it is a leak. */
  const register = async (id: string) => {
    if (!id || made) return;
    made = { id, user: args.user };
    await R.changeRegistry(registry => noteLive(registry, { id, user: args.user, owner: run.owner, requestId: args.requestId, probeHash }, Date.now()));
    await R.markInFlight(args.requestId, 'sent', { chatId: id });
    if (temp) { notes.push('temp:leaked'); console.warn(`[aistudio] a Temporary chat got a prompt id (${id}): registered, and deleted like any other`); }
  };
  let kept = false;
  try {
    const stopAt = nativeHighDeadline ? answerDeadline
      : Math.max(Date.now() + 30_000, (run.deadlineAt || Date.now() + 240_000) - DEADLINE_MARGIN_MS);
    const outcome = await watchAnswer({ tabId: run.tabId, baseline: now.turns, stopAt, requestId: args.requestId, lease, sentAt, high: args.thinking === 'high', log, facts, seenId: register, picture: args.mode === 'image', nativeHighDeadline });
    facts.stage = 'reading';
    if (outcome.stalledMs) timings.stalled(outcome.stalledMs);
    timings.lap('answer');
    timings.firstText(outcome.firstTextAt, sentAt);
    await register((await sample(run.tabId).catch(() => null))?.promptId ?? '');
    if (outcome.reason === 'login') throw new SiteError('not_logged_in', 'AI Studio asked to sign in.', { sent: true });
    if (outcome.reason === 'blocked') throw R.captchaError();
    if (outcome.reason === 'timeout') throw new SiteError('timeout', `AI Studio did not finish answering in time${outcome.sample.notice ? `: ${outcome.sample.notice}` : ''}.`, { sent: true });
    if (outcome.reason === 'notice' || outcome.reason === 'empty') {
      const found = classifyAiNotice(outcome.sample.notice);
      if (found) throw new SiteError(found.code, found.message, { sent: true, ...(found.retryAt ? { retryAt: found.retryAt } : {}) });
      throw new SiteError('empty', 'AI Studio answered with nothing.', { sent: true });
    }
    if (outcome.footerAbsent) notes.push('footer:absent');
    const answer = await readAnswer(run.tabId, log, notes, (!args.schema || schemaVia === 'prompt') && args.mode !== 'image');
    const structured = args.schema ? await readJson(run.tabId, answer, log, notes) : null;
    const refusal = classifyAiNotice(outcome.sample.notice, answer.text);
    const refused = (found: NonNullable<typeof refusal>) => new SiteError(found.code, found.message, { sent: true, ...(found.retryAt ? { retryAt: found.retryAt } : {}) });
    /** The prompt id, waited for up to CHAT_ID_MS after the send (a kept chat needs it at once). */
    const idSoon = async () => (await until(() => sample(run.tabId).catch(() => null), read => !!read?.promptId, Math.max(0, sentAt + CHAT_ID_MS - Date.now()), 300).catch(() => null))?.promptId ?? '';
    // A picture request (plan 3 items 4, 5, 9): the picture read in the page, or through its Download, or why there is none.
    let picture: Extract<PictureRead, { ok: true }> | null = null;
    if (args.mode === 'image') {
      if (outcome.reason === 'no_picture' || outcome.reason === 'words') log.push(outcome.reason === 'words' ? 'picture:words' : outcome.markAt ? 'picture:mark-gone' : 'picture:no-mark');
      if (outcome.sample.pictures > 0) reportProgress(args.requestId, 'picture-seen');
      reportProgress(args.requestId, 'fetching');
      const read = await readPicture(driver(run.tabId), image?.resolutionWanted ?? args.resolution, log, notes);
      if (!read.ok && read.none) {
        if (refusal) throw refused(refusal);
        // Nothing said and nothing drawn: the picture is most likely in elements Comma does not know (the page changed).
        if (!answer.text.trim() && !outcome.sample.notice) { log.push('picture:none-seen'); throw driftError('picture'); }
        throw new SiteError('no_image', outcome.reason === 'words' ? 'AI Studio answered in words instead of drawing.' : 'AI Studio made no picture.', { sent: true, detail: answer.text || outcome.sample.notice });
      }
      if (!read.ok) {
        // Drawn but not read: a saved chat is kept 7 days so the picture can be opened (1.3); a Temporary chat has nothing to keep.
        if (!temp && !made) await register(await idSoon());
        const chat = made as Made;
        if (chat) {
          await R.changeRegistry(registry => keepRecord(registry, chat.id, 'image', Date.now()));
          kept = true;
          throw new SiteError('image_unreadable', `AI Studio drew the picture, but Comma could not read it: ${read.reason}. The chat is kept 7 days: open it in AI Studio.`, { sent: true, chatUrl: chatUrlOf(chat.user, chat.id), detail: read.reason });
        }
        log.push('picture:unread-temporary');
        throw new SiteError('image_unreadable', `AI Studio drew the picture, but Comma could not read it: ${read.reason}. It ran in Temporary chat, so there is no chat to keep or open again; ask again.`, { sent: true, detail: read.reason });
      }
      picture = read;
    }
    if (refusal && !picture) throw refused(refusal);
    if (!answer.text && !structured && !picture) throw new SiteError('empty', 'AI Studio answered with nothing.', { sent: true });
    timings.lap('read');
    // A kept chat needs its id now; any other may get it after the answer is returned (the cleanup waits for it).
    if (args.keepChat && !made) await register(await idSoon());
    const chat = made as Made;
    let chatId = '';
    if (strict && (chat || !(await state(run.tabId)).temp)) throw new SiteError('temporary_required', 'Temporary mode did not hold.', { sent: true });
    let chatUrl = '';
    if (chat && args.keepChat) { await R.changeRegistry(registry => keepRecord(registry, chat.id, 'caller', Date.now())); kept = true; chatId = chat.id; chatUrl = chatUrlOf(chat.user, chat.id); }
    const late = !temp && !chat;
    if (late) lateIds.set(run.tabId, { user: args.user, owner: run.owner, requestId: args.requestId, probeHash, until: sentAt + CHAT_ID_MS });
    const result = ok({
      text: structured ? structured.text : answer.text, ...(structured ? { json: structured.json } : {}), sources: answer.sources, model: args.model, model_label: now.model.label,
      thinking_asked: thinking.asked, thinking_applied: thinking.applied, search_applied: searchApplied,
      system_applied: !args.system ? 'none' : systemInField ? 'field' : 'in-prompt', schema_applied: !!args.schema, ...(schemaVia ? { schema_via: schemaVia } : {}),
      ui_seconds: answer.seconds, finish: outcome.stalledMs ? 'stalled' : 'stop', chat_id: chatId, chat_url: chatUrl,
      temporary: temp && !chat, chat_cleanup: temp && !chat ? 'temporary' : kept ? 'kept' : chat || late ? 'after' : 'none',
      ...(strict ? { settings_verified: true, tools_disabled: true } : { account: args.user }),
      request_id: publicId(args.requestId), queued_ms: run.queuedMs, page_loads: log.filter(item => item.startsWith('load:')).length,
      // The picture: how it was read and its real size (0 when it came as a file), the settings as asked and as shown.
      // Its bytes ride beside the text (`images`, data URLs) or, after a Download, as a file in `downloads` the bridge moves.
      ...(picture ? {
        picture: { via: picture.via, width: picture.size[0], height: picture.size[1], count: picture.count, ...(picture.preview ? { preview: picture.preview } : {}) },
        ...(picture.size[0] ? { sizes: [picture.size] } : {}), downloads: picture.downloads,
        aspect_asked: args.aspect, aspect_applied: image?.aspect ?? '', resolution_asked: args.resolution, resolution_applied: image?.resolution ?? '',
        background_asked: args.background, background_applied: image?.background ?? '', output_applied: image?.output ?? '',
      } : {}),
      notes: notesOf(log, notes), paths: log, timings: timings.report(),
    });
    return picture?.images.length ? { ...result, images: picture.images } : result;
  } catch (error) {
    const chat = made as Made;
    // Cancelled while it answers: the run is stopped on the page too (its Stop), so it does not run on unseen.
    if (error instanceof SiteError && error.code === 'cancelled' && await R.onSite(run.tabId).catch(() => false)) {
      const stopped = await act(run.tabId, { op: 'click', kind: 'stop' }).catch(() => null);
      log.push(stopped?.ok ? 'stop:script' : 'stop:absent');
    }
    if (chat && !kept && args.keepChat && error instanceof SiteError) {
      await R.changeRegistry(registry => keepRecord(registry, chat.id, 'caller', Date.now()));
      kept = true;
      throw new SiteError(error.code, `${error.message} (chat kept)`, { ...error.extra, chatUrl: chatUrlOf(chat.user, chat.id) });
    }
    // The tab left the site after the send: the answer is read again by the prompt's address when it has one.
    if (error instanceof TabLeft) {
      await R.handBack(run.tabId, run.owner, run.lane, log);
      if (strict || !chat) throw lostError();
      const tabId = await R.slotTab(run.owner, args.user, 'AI Studio', log, run.lane, chatUrlOf(chat.user, chat.id));
      run.tabId = tabId;
      return await recoverInTab(tabId, { id: args.requestId, phase: 'sent', at: Date.now(), chatId: chat.id, owner: run.owner, user: args.user, probe: probeHash }, log, notes, args);
    }
    throw error;
  } finally {
    const chat = made as Made;
    if (chat && !kept) await R.changeRegistry(registry => markDone(registry, chat.id, Date.now())).catch(() => undefined);
  }
}

/**
 * A request sent before this worker restarted (or before its tab was taken over): its answer is read where it is, the
 * lane's own tab still on that chat (the same prompt id, or a Temporary chat whose first turn is the prompt), else the
 * prompt opened by its address. Nothing is typed. With neither, it is lost.
 */
async function recoverInTab(tabId: number, entry: StoredRequest, log: string[], notes: string[], args: Partial<AiChatArgs> = {}): Promise<Result> {
  // A picture is not read again after a restart (its frame and Download are not watched here): it is lost, never redrawn.
  if (args.mode === 'image') throw lostError();
  const user = entry.user ?? args.user ?? 1;
  const url = (await browser.tabs.get(tabId)).url ?? '';
  const inPlace = entry.chatId ? promptIdOf(url) === entry.chatId : urlKind(url) === 'new-chat' && entry.tabId === tabId;
  if (!inPlace) {
    if (!entry.chatId) throw lostError();
    await go(tabId, chatUrlOf(user, entry.chatId), log);
  }
  const look = await until(() => state(tabId).catch(() => null), read => !!read && read.userTurns > 0, 10_000);
  if (!look || look.userTurns === 0) throw lostError();
  const first = (await act(tabId, { op: 'first-turn' })).text;
  if (entry.probe && first && !probeMatches(first, entry.probe)) throw lostError();
  if (entry.chatId && promptIdOf((await browser.tabs.get(tabId)).url ?? '') !== entry.chatId) throw lostError();
  // The last model turn: waited for when it is still being written (baseline one below what shows, or none yet).
  const baseline = Math.max(0, look.turns > 0 && look.turns >= look.userTurns ? look.turns - 1 : look.turns);
  const outcome = await watchAnswer({ tabId, baseline, stopAt: Date.now() + 120_000, requestId: entry.id, lease: null, sentAt: entry.at, high: false, log, facts: null, seenId: async () => undefined });
  if (outcome.reason !== 'done') throw lostError();
  if (outcome.footerAbsent) notes.push('footer:absent');
  const answer = await readAnswer(tabId, log, notes);
  if (!answer.text) throw lostError();
  notes.push('recovered');
  if (entry.chatId) {
    const id = entry.chatId;
    await R.changeRegistry(registry => markDone(noteLive(registry, { id, user, owner: entry.owner ?? '', requestId: entry.id, probeHash: entry.probe ?? '' }, Date.now()), id, Date.now()));
  }
  return ok({
    text: answer.text, sources: answer.sources, model: args.model ?? '', model_label: '', thinking_asked: args.thinking ?? '', thinking_applied: '', search_applied: false,
    ui_seconds: answer.seconds, finish: 'stop', chat_id: '', chat_url: '', temporary: !entry.chatId, chat_cleanup: entry.chatId ? 'after' : 'temporary',
    account: user, request_id: entry.id, notes: notesOf(log, notes), paths: log,
  });
}

/** The request's notes: the ones said on purpose, and the degraded-page marks of its path log. */
const notesOf = (log: string[], notes: string[]) => [...new Set([...notes, ...log.filter(item => AI_DEGRADED_NOTES.has(item))])];

/** A request's hard end: its deadline, else the bridge's wait, plus a little; after it the lane is taken back. */
const requestHoldMs = (deadlineAt: number, arrived: number) => Math.max(30_000, (deadlineAt || arrived + 240_000) - Date.now()) + 20_000;

/**
 * `aistudio_chat` (6.1), text or one picture: one AI Studio run on a lane, the result stored before cleanup starts and returned
 * before the first delete click. A repeat of a request id is answered from its first run; one sent before a restart is
 * read again where it is (never typed twice).
 */
export async function aistudioChat(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const args = parseAiChatArgs(raw);
  if ('code' in args) return fail(new SiteError(args.code, args.message));
  // The bridge grants caller:vider only after receiving all three opt-ins.
  // No other route, caller or extension-wide preference can enable this profile.
  if (context.runId === VIDER_CALLER) {
    if (!/^vider-[\w.-]{1,74}$/.test(args.requestId) || raw.mode !== 'text' || !studioTextModel(raw.model) ||
        !['low', 'medium', 'high'].includes(raw.thinking as string) || raw.search !== false || raw.keep_chat !== false || !args.system ||
        !args.schema || String(args.schema.type).toLowerCase() !== 'object' || !args.schema.properties || args.images.length)
      return fail(new SiteError('bad_args', 'Vider requires an isolated native text request with schema and system instructions.'));
    args.requestId = nativeId(args.requestId);
    args.priority = 'background';
  } else if (!AISTUDIO_CALLERS.has(context.runId)) {
    return fail(new SiteError('forbidden_caller', 'This caller may not use AI Studio chat.'));
  }
  const arrived = Date.now();
  const deadlineAt = args.deadlineMs ? arrived + args.deadlineMs : 0;
  if (args.requestId && !requests.has(args.requestId)) {
    const earlier = (await R.readInFlight().catch(() => [] as StoredRequest[])).find(item => item.id === args.requestId);
    const verdict = interruptedVerdict(earlier);
    if (verdict === 'replay' && earlier?.result) return earlier.result;
    if (verdict === 'lost' && earlier) {
      if (isNative(args.requestId)) return fail(lostError());
      if (earlier.phase !== 'sent') { await R.markInFlight(args.requestId, 'lost'); return fail(lostError()); }
      const { result } = requests.run(args.requestId, () => recoverSent(context, args, earlier));
      return result;
    }
  }
  const { result, repeat } = requests.run(args.requestId, () => chatOnce(context, args, deadlineAt, arrived));
  if (repeat) console.info(`[aistudio] request ${args.requestId} asked again: answered from the first run, not typed again`);
  return result;
}

/** A request this worker found `sent` after a restart: read again on a lane, or `lost_after_send`. */
async function recoverSent(context: Context, args: AiChatArgs, entry: StoredRequest): Promise<Result> {
  const log: string[] = [];
  const notes: string[] = [];
  let lease: Lease;
  try { lease = await R.takeLane({ id: args.requestId, kind: 'request', cls: classOf(context.runId, args.priority), label: context.runId, deadlineAt: 0, holdMs: 180_000 }); }
  catch (error) { return fail(error); }
  const owner = R.site.owner(lease.lane);
  const idle = R.markBusy(owner);
  try {
    await gate(context, owner, entry.user ?? args.user);
    // Only this lane's own tab is read in place; another lane's may be busy with someone else's request.
    if (entry.owner && entry.owner !== owner && !entry.chatId) throw lostError();
    const tabId = await R.slotTab(owner, entry.user ?? args.user, 'AI Studio', log, lease.lane, entry.chatId ? chatUrlOf(entry.user ?? args.user, entry.chatId) : R.site.homeUrl(args.user));
    const result = await recoverInTab(tabId, entry, log, notes, args);
    await R.markInFlight(args.requestId, 'done', { result });
    return result;
  } catch (error) {
    const known = error instanceof SiteError ? error : lostError();
    const result = fail(known);
    await R.markInFlight(args.requestId, known.code === 'lost_after_send' ? 'lost' : 'done', known.code === 'lost_after_send' ? {} : { result });
    return result;
  } finally { idle(); R.freeLane(lease); }
}

async function chatOnce(context: Context, args: AiChatArgs, deadlineAt: number, arrived: number): Promise<Result> {
  const strict = isNative(args.requestId);
  const path = strict ? 'native:vider' : `chat:${args.model}`;
  if (requests.cancelled(args.requestId)) return fail(cancelledError());
  if (lockedModels.has(args.model)) return fail(new SiteError('model_locked', `${args.model} showed AI Studio's Unlock dialog: it is out until the models are read again (aistudio_models refresh).`, { sent: false }));
  const refused = await R.refuseWhileWaiting(path);
  if (refused) return fail(refused);
  const id = args.requestId || R.jobId('req');
  if (R.queue.running >= 2 || R.queue.queued > 0) reportProgress(args.requestId, 'queued', { ahead: R.queue.queued, running: R.queue.running });
  const timings = new Timings<Steps>(arrived);
  const log: string[] = [];
  const facts = newFacts(log, timings);
  let lease: Lease;
  try { lease = await R.takeLane({ id, kind: 'request', cls: classOf(context.runId, args.priority), label: context.runId, deadlineAt, holdMs: requestHoldMs(deadlineAt, arrived) }); }
  catch (error) { return fail(error, facts); }
  const owner = strict ? 'aistudio:vider:' + lease.lane : R.site.owner(lease.lane);
  const idle = R.markBusy(owner);
  log.push(`lane:${lease.lane === 0 ? 'A' : 'B'}`);
  const notes: string[] = [];
  const run: Run = { tabId: -1, owner, lane: lease.lane, lease, args, log, notes, timings, facts, queuedMs: 0, deadlineAt };
  let debt = false;
  await R.markInFlight(args.requestId, 'started');
  try {
    reportProgress(args.requestId, 'opening');
    lease.stage = 'opening';
    const waited = await R.pacer.waitTurn();
    if (waited > 0) log.push(`paced:${waited}ms`);
    run.queuedMs = Date.now() - arrived;
    timings.lap('queued');
    const stopped = await R.refuseWhileWaiting(path);
    if (stopped) throw stopped;
    stopIfGone(lease, args.requestId);
    await gate(context, owner, args.user, strict ? new Set([VIDER_CALLER]) : AISTUDIO_CALLERS);
    if (strict) {
      // Use the same queue and tab budget, but never adopt or navigate a previous
      // client's warm tab. Only this request's newly created tab can be retired.
      const entry = await openTab(owner, newChatUrl(args.user, args.model), PURPOSE, 'AI Studio (Vider)');
      if (entry.tabId === null) throw new SiteError('failed', 'Could not open a dedicated AI Studio tab.');
      run.tabId = entry.tabId;
      await R.keepTab(run.tabId);
      await R.loaded(run.tabId);
      if (!await R.onSite(run.tabId)) throw new SiteError('settings_unverified', 'Dedicated tab unavailable.');
    } else {
      run.tabId = await R.slotTab(owner, args.user, `AI Studio (${context.runId.replace(/^caller:/, '')})`, log, lease.lane, newChatUrl(args.user, args.model));
    }
    stopIfGone(lease, args.requestId);
    let result: Result;
    try { result = await attempt(run); } catch (error) {
      // The tab left the site before the send: his now; the request starts over in a new tab (nothing was typed there).
      if (strict || !(error instanceof TabLeft) || facts.sent) throw error;
      await R.handBack(run.tabId, owner, lease.lane, log);
      run.tabId = await R.slotTab(owner, args.user, 'AI Studio', log, lease.lane, newChatUrl(args.user, args.model));
      result = await attempt(run);
    }
    R.backoff.succeeded(path);
    // The result is stored before any cleanup starts, and returned before the first delete click (a picture's bytes are
    // not: up to 20 MB does not belong in session storage; a repeat in this worker's life is answered from memory).
    await R.markInFlight(args.requestId, 'done', strict ? {} : { result: result.images ? { ok: result.ok, text: result.text } : result });
    debt = true;
    return result;
  } catch (error) {
    const raw = error instanceof TabLeft ? lostError() : error;
    const known = lease.state === 'revoked' ? new SiteError('cancelled', `AI Studio took this request's tab back (${lease.why}).`) : await R.settle(raw, run.tabId >= 0 ? run.tabId : null, owner, path, async tabId => (await sample(tabId)).blocked);
    await R.onStuck(known, run.tabId >= 0 ? run.tabId : null, lease.lane, log);
    const result = strict
      ? fail(new SiteError(known.code, 'Native AI Studio request failed.', {
          ...(known.extra.retryAt ? { retryAt: known.extra.retryAt } : {}),
          ...(known.extra.sent ? { sent: true } : {}),
          ...(known.extra.detail && /^(schema-(input|commit|save|readback|edit|box)|tool-switch|system-box)$/.test(known.extra.detail) ? { detail: known.extra.detail } : {}),
        }), { ...facts, paths: [] })
      : fail(known, facts);
    await R.markInFlight(args.requestId, 'done', { result });
    debt = known.code !== 'captcha' && known.code !== 'captcha_paused' && known.code !== 'tab_unresponsive';
    return result;
  } finally {
    if (run.tabId >= 0) drift.observe(notesOf(log, notes));
    lease.stage = debt ? 'cleanup' : 'done';
    if (strict) {
      if (run.tabId >= 0 && R.notTaken(lease) && !await R.pause.isPaused().catch(() => true) && await R.onSite(run.tabId)) {
        schemaOnTab.delete(run.tabId);
        systemEntryOnTab.delete(run.tabId);
        await closeWhenDone(owner, run.tabId).catch(() => false);
      }
      idle(); R.freeLane(lease);
    } else if (debt && run.tabId >= 0 && R.notTaken(lease)) void afterAnswer(run.tabId, owner, lease, log, idle, args.user);
    else { idle(); R.freeLane(lease); }
  }
}

// ---- cleanup: deleting the prompts this tool made (1.3) ----
type DeleteOutcome = { ok: true } | { ok: false; step: DeleteStep; suspect?: boolean };
/**
 * Deletes one prompt of the registry, only when every check holds; else nothing is clicked. The checks: the id is in
 * the registry and due; after loading it the tab really is on `/u/N/prompts/<id>`; the first prompt on the page
 * matches the one Comma typed (when it can be read); the confirm dialog says it deletes a prompt, and only its Delete
 * button is pressed (the dialog's text is UNVERIFIED, so any other dialog is left with Escape).
 */
async function deleteChat(tabId: number, chat: ChatRecord, log: string[], alive: () => boolean = () => true): Promise<DeleteOutcome> {
  const going = () => { if (!alive()) throw new SiteError('cancelled', 'The lane was taken back.'); };
  prewarmed.delete(tabId);
  try {
    if (!deletable((await R.readRegistry())[chat.id], Date.now()) || R.isRegistryCorrupt()) return { ok: false, step: 'entry', suspect: false };
    if (!await R.onSite(tabId)) return { ok: false, step: 'load' };
    if (promptIdOf((await browser.tabs.get(tabId)).url ?? '') !== chat.id) {
      await go(tabId, chatUrlOf(chat.user, chat.id), log);
      log.push('load:delete-chat');
    }
    await until(() => state(tabId).catch(() => null), read => !!read && read.userTurns > 0, 6_000, 200);
    const url = (await browser.tabs.get(tabId)).url ?? '';
    if (promptIdOf(url) !== chat.id || !onAccount(url, chat.user)) { log.push('delete:url-mismatch'); return { ok: false, step: 'url', suspect: true }; }
    if (chat.probeHash) {
      const first = (await act(tabId, { op: 'first-turn' })).text;
      if (first && !probeMatches(first, chat.probeHash)) { log.push('delete:probe-mismatch'); return { ok: false, step: 'probe', suspect: true }; }
      if (!first) log.push('delete:probe-unread');
    }
    going();
    const gone = async () => promptIdOf((await browser.tabs.get(tabId)).url ?? '') !== chat.id;
    if (!await press(tabId, 'more-actions', undefined, async () => (await act(tabId, { op: 'point', kind: 'delete' })).ok, log)) { await escape(tabId); return { ok: false, step: 'more' }; }
    going();
    if (!await press(tabId, 'delete', undefined, async () => (await act(tabId, { op: 'point', kind: 'delete-confirm' })).ok, log)) {
      await escape(tabId);
      console.warn(`[aistudio] delete of ${chat.id}: no dialog that says it deletes a prompt appeared; nothing confirmed`);
      return { ok: false, step: 'dialog' };
    }
    going();
    await press(tabId, 'delete-confirm', undefined, gone, log);
    return await until(gone, Boolean, 8_000, 400) ? { ok: true } : { ok: false, step: 'gone' };
  } catch (error) {
    if (error instanceof SiteError && error.code === 'cancelled') { await escape(tabId); return { ok: false, step: 'entry', suspect: false }; }
    if (error instanceof SiteError && error.code === 'tab_unresponsive') return { ok: false, step: 'load' };
    return { ok: false, step: 'error' };
  }
}

/** Records how a delete ended: a success is a tombstone; a failure is tried again later, never forgotten. */
async function recordDelete(chat: ChatRecord, outcome: DeleteOutcome, log: string[]) {
  const now = Date.now();
  if (outcome.ok) { await R.changeRegistry(registry => afterDeleted(registry, chat.id, now)); log.push('chat:deleted'); return; }
  if (outcome.step === 'entry' && outcome.suspect === false) return;
  const next = await R.changeRegistry(registry => afterDeleteFailed(registry, chat.id, outcome.step, now, outcome.suspect === true));
  log.push(`delete:failed:${outcome.step}`);
  if (next[chat.id]?.state === 'delete_failed') console.warn(`[aistudio] prompt ${chat.id} could not be deleted (${next[chat.id]!.reason || outcome.step}); it is on the list for the owner (aistudio_status.cleanup.failed)`);
}

export const CLEANUP_PER_PASS = 3;
const CLEANUP_HOLD_MS = 90_000;
/** Pays a lane's cleanup debt; stops as soon as the lane is wanted (a waiting job comes first). */
async function cleanup(tabId: number, owner: string, lease: Lease | null, log: string[]): Promise<number> {
  if (await R.pause.isPaused() || R.isRegistryCorrupt()) return 0;
  const drifted = deleteDrift(await R.readRegistry()) !== '';
  const mine = () => (!lease || R.notTaken(lease)) && R.queue.queued === 0;
  let deleted = 0;
  for (const chat of dueFor(await R.readRegistry(), owner, Date.now()).slice(0, drifted ? 1 : CLEANUP_PER_PASS)) {
    if (!mine()) { log.push('cleanup:yielded'); break; }
    const outcome = await deleteChat(tabId, chat, log, mine);
    await recordDelete(chat, outcome, log);
    if (outcome.ok) deleted += 1;
    if (!outcome.ok && outcome.step === 'load') break;
  }
  return deleted;
}

/** The lane's cleanup after an answer was returned (a late id first), lane A parked on a new chat, then the lane is given back. */
async function afterAnswer(tabId: number, owner: string, lease: Lease, log: string[], idle: () => void, user: number) {
  try {
    await sleep(0);
    const late = lateIds.get(tabId);
    lateIds.delete(tabId);
    if (late && R.notTaken(lease)) {
      const seen = await until(() => sample(tabId).catch(() => null), read => !!read?.promptId, Math.max(0, late.until - Date.now()), 300).catch(() => null);
      const id = seen?.promptId ?? '';
      if (id) { await R.changeRegistry(registry => markDone(noteLive(registry, { id, user: late.user, owner: late.owner, requestId: late.requestId, probeHash: late.probeHash }, Date.now()), id, Date.now())); log.push('chat-id:late'); }
    }
    if (lease.state === 'held') lease.expiresAt = Math.max(lease.expiresAt, Date.now() + CLEANUP_HOLD_MS);
    await cleanup(tabId, owner, lease, log);
    await prewarm(tabId, lease, user, log);
  } catch { /* the chats stay due; the next cleanup tries them again */ } finally { idle(); R.freeLane(lease); }
}

/** Lane A parks on a new chat of the default model (1.2), so the next request starts on a loaded page. Yields to a waiting job. */
async function prewarm(tabId: number, lease: Lease, user: number, log: string[]) {
  if (lease.lane !== 0 || lease.state !== 'held' || R.queue.queued > 0 || await R.pause.isPaused() || !await R.onSite(tabId)) return;
  lease.stage = 'prewarm';
  try {
    const url = newChatUrl(user, AI_DEFAULT_MODEL);
    await go(tabId, url, log);
    prewarmed.set(tabId, { url, at: Date.now() });
    log.push('prewarm:new-chat');
  } catch { /* not warm: the next request loads the page itself */ }
}

/** Every 15 s while lane A is free: due prompts are deleted (registry ids only, the same checks as any delete). */
R.onIdle(async () => {
  if (R.isRegistryCorrupt() || await R.pause.isPaused()) return;
  const due = dueFor(await R.changeRegistry(current => current), '', Date.now());
  if (!due.length) return;
  const lease = R.background('cleanup', 'cleanup');
  if (!lease) return;
  const owner = R.site.owner(lease.lane);
  const idle = R.markBusy(owner);
  try {
    if (!await canActOn(newChatUrl(due[0]!.user, AI_DEFAULT_MODEL))) return;
    const tabId = await R.slotTab(owner, due[0]!.user, 'AI Studio (cleanup)', [], lease.lane);
    await cleanup(tabId, owner, lease, []);
  } catch (error) { await R.onStuck(error, R.laneTab[lease.lane] ?? null, lease.lane, []); } finally { idle(); R.freeLane(lease); }
});

// ---- cancel, status, forget, reset ----
/** `aistudio_cancel`: a queued request leaves the queue at once (nothing typed); a running one stops at its next step. */
export async function aistudioCancel(raw: Record<string, unknown>, caller?: string): Promise<Result> {
  const refused = aistudioArgsRefusal('aistudio_cancel', raw);
  if (refused) return fail(new SiteError('bad_args', refused));
  const id = caller === VIDER_CALLER ? nativeId(raw.request_id as string) : raw.request_id as string;
  const known = requests.cancel(id);
  const inQueue = R.queue.cancel(id);
  return ok({ request_id: publicId(id), known: known || inQueue });
}

// Only the local maintenance caller gets this signal. Use the last completed
// native request's existing failure record. Never read a success body, expose
// an id, return a message or persist a separate request history.
async function nativeWatchFailure() {
  const latest = (await R.readInFlight()).reverse().find(item =>
    typeof item.id === 'string' && isNative(item.id) && item.phase === 'done');
  if (!latest || latest.result?.ok !== false) return null;
  const failed = JSON.parse(latest.result.text);
  const allowed = ['stalled', 'tab_unresponsive', 'timeout', 'cancelled', 'failed', 'lost_after_send', 'empty', 'captcha', 'not_logged_in'];
  if (failed?.stage !== 'answering' || !allowed.includes(failed.error)) return null;
  const duration = (ms: unknown) => typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0 && ms <= 3_600_000 ? ms : null;
  return {
    code: failed.error, age_ms: duration(Date.now() - latest.at), total_ms: duration(failed.timings?.total),
    since_send_ms: duration(failed.since_send_ms), stop_seen: failed.streaming === true, thinking_seen: failed.thinking === true,
  };
}

/** `aistudio_status`: lanes, pause, drift, the last health read, cleanup (reads no page). */
export async function aistudioStatus(caller?: string): Promise<Result> {
  const pause = await R.pause.state();
  R.queue.expire();
  const registry = await R.readRegistry().catch(() => ({} as Registry));
  const cleanupState = cleanupSummary(registry, chatUrlOf);
  const selectorDrift = [...drift.drift(), ...(cleanupState.drift ? [{ note: `cleanup:${cleanupState.drift}`, count: 3 }] : [])];
  return ok({
    paused: pause.paused, reason: pause.reason, since: pause.since ? new Date(pause.since).toISOString() : '', message: pause.paused ? NEEDS_YOU : '',
    selector_drift: selectorDrift, health: lastHealth.result, lanes: R.queue.snapshot(), lane_b_place: R.laneBReady(),
    lane_a_warm: R.laneTab[0] !== null && prewarmed.has(R.laneTab[0]!), cleanup: { ...cleanupState, ...(R.isRegistryCorrupt() ? { registry_reset: true } : {}) },
    locked_models: [...lockedModels], capabilities: { native_settings_v1: true, native_text_models_v1: true, native_high_watch_v2: true, native_worker_poll: true },
    ...(caller === 'caller:asterick' ? { last_native_watch_failure: await nativeWatchFailure().catch(() => null) } : {}),
  });
}

/** `aistudio_forget`: takes a kept prompt (or one whose delete failed) off its list and deletes it, now or in the next cleanup. Only registry ids. */
export async function aistudioForget(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const refused = aistudioArgsRefusal('aistudio_forget', raw);
  if (refused) return fail(new SiteError('bad_args', refused));
  if (!AISTUDIO_CALLERS.has(context.runId)) return fail(new SiteError('forbidden_caller', 'aistudio_forget is only for Asterick and Relay.'));
  const id = raw.chat_id as string;
  const entry = (await R.readRegistry())[id];
  if (!entry || (entry.state !== 'kept' && entry.state !== 'delete_failed' && entry.state !== 'done')) return ok({ chat_id: id, known: false, deleted: false });
  const record = (await R.changeRegistry(registry => requeue(registry, id, Date.now())))[id] ?? entry;
  if (await R.pause.isPaused()) return ok({ chat_id: id, known: true, deleted: false, later: true });
  const lease = R.background('forget', context.runId);
  if (!lease) return ok({ chat_id: id, known: true, deleted: false, later: true });
  const owner = R.site.owner(lease.lane);
  const idle = R.markBusy(owner);
  try {
    await gate(context, owner, record.user, AISTUDIO_CALLERS, 'aistudio_forget');
    const log: string[] = [];
    const tabId = await R.slotTab(owner, record.user, 'AI Studio', log, lease.lane, chatUrlOf(record.user, id));
    const outcome = await deleteChat(tabId, record, log, () => R.notTaken(lease));
    await recordDelete(record, outcome, log);
    return ok({ chat_id: id, known: true, deleted: outcome.ok, later: !outcome.ok, ...(outcome.ok ? {} : { step: outcome.step }) });
  } catch (error) {
    await R.onStuck(error, R.laneTab[lease.lane] ?? null, lease.lane, []);
    return ok({ chat_id: id, known: true, deleted: false, later: true, error: error instanceof Error ? error.message : String(error) });
  } finally { idle(); R.freeLane(lease); }
}

/** `aistudio_reset` (the bridge's laptop-only POST /v1/comma/aistudio-reset): frees every lane and lease at once. */
export async function aistudioReset(context: Context): Promise<Result> {
  if (context.runId !== 'system') return fail(new SiteError('forbidden_caller', 'aistudio_reset is only for the laptop (POST /v1/comma/aistudio-reset).'));
  prewarmed.clear();
  const done = await R.reset(`reset by ${context.runId}`);
  return ok({ reset: true, ...done });
}

/** Every minute while paused: the paused tab is looked at (never reloaded); once the prompt box is back, the pause ends. */
export const aistudioCaptchaTick = () => R.captchaTick(async tabId => { const read = await sample(tabId); return { composer: read.composer, blocked: read.blocked }; });
/** On a service-worker start: the watchdog runs, and a pause still set is watched until it ends. */
export const aistudioResumeWatch = () => R.resumeWatch();

// ---- the read-only tools of phase 0 (they now take lane A like any background job) ----
const userOf = (raw: Record<string, unknown>) => (typeof raw.user === 'number' && Number.isInteger(raw.user) && raw.user >= 0 && raw.user < 10 ? raw.user : 1);
const health = (tabId: number) => R.inPage<AiHealth>(tabId, aiHealth, [SEL, [...AI_IDLE_CONTROLS], [...AI_REQUIRED_CONTROLS]]);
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

/** Runs a read-only tool on lane A, waiting behind requests (it gives up before the bridge's wait does). */
async function onLaneA<T>(context: Context, kind: 'health' | 'snapshot' | 'models', tool: string, user: number, waitMs: number, work: (tabId: number, log: string[]) => Promise<T>): Promise<T | Result> {
  if (!AISTUDIO_READ_CALLERS.has(context.runId)) return fail(new SiteError('forbidden_caller', `${tool} is only for Asterick, Relay and the aistudio-probe shell client.`));
  if (await R.pause.isPaused()) return fail(R.pausedError());
  let lease: Lease;
  try { lease = await R.takeLane({ id: R.jobId(kind), kind, cls: 2, label: context.runId, deadlineAt: Date.now() + waitMs, holdMs: 150_000, laneAOnly: true }); }
  catch (error) { return fail(error); }
  const owner = R.site.owner(lease.lane);
  const idle = R.markBusy(owner);
  const log: string[] = [];
  let tabId: number | null = null;
  try {
    await gate(context, owner, user, AISTUDIO_READ_CALLERS, tool);
    tabId = await R.slotTab(owner, user, 'AI Studio', log, lease.lane, newChatUrl(user, AI_DEFAULT_MODEL));
    prewarmed.delete(tabId);
    return await work(tabId, log);
  } catch (error) {
    const known = error instanceof SiteError ? error : new SiteError('failed', error instanceof Error ? error.message : String(error));
    if (known.code === 'captcha') await R.onCaptcha(tabId, owner);
    await R.onStuck(known, tabId, lease.lane, log);
    return fail(known);
  } finally { idle(); R.freeLane(lease); }
}

/**
 * `aistudio_health`: on lane A's tab, a new chat on the default model is read (nothing typed or run): per control which
 * candidate matched or `missing`, the sign-in and CAPTCHA signs, the Temporary chat marker, the model read back and the
 * Thinking level. Cached for 6 hours unless `refresh`.
 */
export async function aistudioHealthTool(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const refused = aistudioArgsRefusal('aistudio_health', raw);
  if (refused) return fail(new SiteError('bad_args', refused));
  if (raw.refresh !== true && lastHealth.result && !healthDue(lastHealth.at, Date.now()) && AISTUDIO_READ_CALLERS.has(context.runId)) {
    return ok({ ...lastHealth.result, drift: drift.drift(), cached: true, stale: Date.now() - lastHealth.at >= HEALTH_EVERY_MS });
  }
  const user = userOf(raw);
  return onLaneA(context, 'health', 'aistudio_health', user, 50_000, async (tabId, log) => {
    const url = newChatUrl(user, AI_DEFAULT_MODEL);
    if (urlKind((await browser.tabs.get(tabId)).url ?? '') !== 'new-chat') await go(tabId, url, log);
    const read = await settled(tabId, look => look.controls.composer !== 'missing' && look.controls['model-label'] !== 'missing');
    lastHealth.at = Date.now();
    lastHealth.result = { ...read, checked_at: new Date(lastHealth.at).toISOString() };
    if (read.missing.length) console.warn(`[aistudio] health: missing ${read.missing.join(', ')}`);
    return ok({ ...lastHealth.result, drift: drift.drift(), cached: false, paths: log });
  });
}

/**
 * `aistudio_snapshot`: lane A's page as a fixture, personal parts blanked (aiSnapshot). `url` (an aistudio.google.com
 * address) is opened first; with none, the tab's current page. `open` presses one opener of the table first, then Escape.
 */
export async function aistudioSnapshotTool(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const refused = aistudioArgsRefusal('aistudio_snapshot', raw);
  if (refused) return fail(new SiteError('bad_args', refused));
  const user = userOf(raw);
  // With neither `url` nor `open` nothing is pressed or loaded, so a lane busy with a request is read as it is, without
  // waiting for it (the in-flight page: a turn being written, Stop, the footer), with the watch's own sample.
  if (!raw.url && !raw.open && AISTUDIO_READ_CALLERS.has(context.runId)) {
    const lane = ([0, 1] as const).find(index => { const held = R.queue.holder(index); return !!held && held.kind === 'request' && R.laneTab[index] !== null; });
    const tabId = lane === undefined ? null : R.laneTab[lane]!;
    if (tabId !== null && await R.onSite(tabId)) {
      try {
        const [shot, now] = await Promise.all([R.inPage<AiSnapshot>(tabId, aiSnapshot, [SEL, '', [...SNAPSHOT_OPENERS]], undefined, 30_000), sample(tabId).catch(() => null)]);
        if (shot) return ok({ html: shot.html, url: now?.url ?? '', url_kind: urlKind(now?.url ?? ''), opened: '', pressed: false, closed: true, in_flight: true, lane: lane === 0 ? 'A' : 'B', sample: now, paths: ['snapshot:in-flight'] });
      } catch { /* read it the usual way below */ }
    }
  }
  return onLaneA(context, 'snapshot', 'aistudio_snapshot', user, 50_000, async (tabId, log) => {
    const url = typeof raw.url === 'string' && raw.url ? raw.url : '';
    if (url && (await browser.tabs.get(tabId)).url !== url) await go(tabId, url, log);
    // Run settings (the model card, the Thinking level) draws after the prompt box: a new chat is read once both show.
    const look = await settled(tabId, read => read.url_kind !== 'new-chat' || (read.controls.composer !== 'missing' && read.controls['model-label'] !== 'missing'));
    const open = typeof raw.open === 'string' ? raw.open : '';
    const shot = await R.inPage<AiSnapshot>(tabId, aiSnapshot, [SEL, open, [...SNAPSHOT_OPENERS]], undefined, 30_000);
    if (!shot) throw new SiteError('failed', 'The page could not be read.');
    if (open && !shot.pressed) log.push(`open:${open}:absent`);
    if (shot.pressed && !shot.closed) log.push(`open:${open}:still-open`);
    const now = await sample(tabId).catch(() => null);
    return ok({ html: shot.html, url: look.url, url_kind: look.url_kind, opened: shot.opened, pressed: shot.pressed, closed: shot.closed, sample: now, paths: log });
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
 * `aistudio_models`: for each known id, opens a new chat on it by URL and reads the model's label, the id read back and
 * its Thinking control. No prompt is spent. Cached 6 hours in storage (`commaAiStudioModels`); `refresh` reads again
 * (and puts models marked locked back in).
 */
export async function aistudioModels(context: Context, raw: Record<string, unknown>): Promise<Result> {
  const refused = aistudioArgsRefusal('aistudio_models', raw);
  if (refused) return fail(new SiteError('bad_args', refused));
  const user = userOf(raw);
  if (!AISTUDIO_READ_CALLERS.has(context.runId)) return fail(new SiteError('forbidden_caller', 'aistudio_models is only for Asterick, Relay and the aistudio-probe shell client.'));
  const cached = (await browser.storage.local.get(MODELS_KEY))[MODELS_KEY] as ModelCache | undefined;
  if (raw.refresh !== true && cached?.models.length && cached.user === user && Date.now() - cached.at < MODELS_TTL_MS) return ok({ models: cached.models, cached: true, read_at: new Date(cached.at).toISOString() });
  const started = Date.now();
  // The wait must be over the queue's MIN_LEFT_MS (30 s), else the lane is refused at once (live 2026-12-15: `timeout`).
  return onLaneA(context, 'models', 'aistudio_models', user, 40_000, async (tabId, log) => {
    const models: AiModelRow[] = [];
    const skipped: string[] = [];
    for (const id of AI_KNOWN_MODELS) {
      if (Date.now() - started > MODELS_BUDGET_MS) { skipped.push(id); continue; }
      await go(tabId, newChatUrl(user, id), log);
      const read = await settled(tabId, look => !!look.model.id);
      if (read.login) throw new SiteError('not_logged_in', 'Not signed in to AI Studio.');
      if (read.captcha) throw new SiteError('captcha', 'Google is asking for a CAPTCHA (unusual traffic): tick the check in the AI Studio tab.');
      const before = await state(tabId).catch(() => null);
      const ready = before && onAccount(before.url, user) && !before.locked && !before.login && !before.dialog &&
        !before.blocked && before.model.id === id && read.model.id === id;
      const thinking = ready ? await R.inPage<AiThinkingRead>(tabId, aiThinking, [SEL]).catch(() => null) ?? null : null;
      const after = ready ? await state(tabId).catch(() => null) : null;
      const available = !!after && onAccount(after.url, user) && !after.login && !after.locked && !after.blocked &&
        !after.dialog && after.model.id === id && after.model.label === read.model.label;
      models.push({ id, label: read.model.label, id_read: read.model.id, available, thinking });
    }
    await go(tabId, newChatUrl(user, AI_DEFAULT_MODEL), log).catch(() => undefined);
    if (!models.some(model => model.id_read)) throw new SiteError('selector_drift', 'No model could be read back from Run settings.');
    lockedModels.clear();
    if (!skipped.length) await browser.storage.local.set({ [MODELS_KEY]: { at: Date.now(), user, models } satisfies ModelCache });
    return ok({ models, cached: false, ...(skipped.length ? { skipped } : {}), paths: log });
  });
}

/** The aistudio tools that are in `KNOWN` but not built yet: they answer at once and touch nothing. */
export const AISTUDIO_NOT_BUILT: ReadonlySet<string> = new Set(['aistudio_build', 'aistudio_build_status', 'aistudio_export']);
/** Built and wired in tools.ts (none of them queues behind the owner's tab). */
export const AISTUDIO_BUILT: readonly string[] = ['aistudio_health', 'aistudio_snapshot', 'aistudio_models', 'aistudio_chat', 'aistudio_cancel', 'aistudio_status', 'aistudio_forget', 'aistudio_reset'];
export const notBuilt = (tool: string): Result => ({ ok: false, text: `not_built: ${tool} is not built yet (AI Studio phase 1 has health, snapshot, models, chat, cancel, status, forget and reset).` });
