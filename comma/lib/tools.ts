import { autocompleteQueries, diffPageRead, isPageRef, loadingNote, REF_SOURCE, pickSuggestion, valueWasRejected, type BridgeRequest, type BridgeResponse } from '@asterick/shared';
import { browser } from 'wxt/browser';
import { pageBusy, pageClick, pageFocusRef, pageMessageBox, pageScrollerAt, pageFileInputFor, pageFind, pageReviveRef, pageSnapshot, pageKey, pageReadPage, pageScroll, pageSearchResults, engineSearchUrl, searchResultRelevant, SEARCH_ENGINES, type SearchEngine, pageSetValue, pageText, pageChat, pageChatList, pageUpload, type PageResult } from './page-scripts';
import { apiFetch } from './api';
import { closeOwned, closeWhenDone, currentUrl, createTab, focusRunTab, isExtensionMade, isInternalTestOrUiUrl, keepTabs, listTabs, markBusy, openTab, ownerOf, ownsTab, rememberTab, reopen, runLiveTab, runTab, takeReopenNote, touchTab, CALLER_IDLE_MS, RUN_IDLE_MS } from './agent-tabs';
import { pageJob } from './page-job';
import { looksLikeJobPage } from './job-page';
import { pageArticle, pageClickSequence, pageInspectDesign, pageNewTabLink, pageLinkedInJobs, pageXTimeline, pageXArticle, pageFieldStates, pageFillMany, pageFocusAndClear, pageLocate, pagePickOption, pageShowCursor, pageSuggestions, pageVideo, pageHasArticle } from './page-scripts-extra';
import { parseClickSequence, SEQUENCE_BUDGET_MS, sequenceApprovalLabel } from './click-sequence';
import { fastOnlyFailure, fastPathMiss, readTimelineViaHtml } from './x-html';
import { SearchFailure, searchViaWeb } from './x-search';
import { begin, finish, start, waiting, type Refusal } from './activity';
import { canActOn, hostOf } from './allowed-sites';
import { isPaused, PAUSED_TEXT, readControl } from './control';
import { approveSubmit as awaitSubmitApproval, raise } from './requests';
import { closeTab, requestedWindowSince, captureScreenshot, detachNow, isAttached, prepareTrustedInput, trustedClick, trustedKey, trustedType, trustedWheel, wakePage } from './cdp';
import { isEnter, parseKeys } from './keys';
import { clipOfRect, regionToClip } from './shots';
import { frameTimes, captureFrames } from './video-frames';
import { isOwnWorkbench, messageBoxAllowed, unknownArgs } from './message-box';
import { downloadUrl, watchDownloads } from './downloads';
import { formatXPost, statusIdOf } from './x-post';
import { grantFor, isComposerUrl, parseComposeArgs } from './x-compose-rules';
import { fillComposer, type ComposeOutcome } from './x-compose';
import { geminiCancel, geminiForget, geminiHealthTool, geminiModels, geminiReset, geminiSnapshotTool, geminiStatus, geminiWeb } from './gemini-web';
import { AISTUDIO_BUILT, AISTUDIO_NOT_BUILT, aistudioCancel, aistudioChat, aistudioForget, aistudioHealthTool, aistudioModels, aistudioReset, aistudioSnapshotTool, aistudioStatus, notBuilt } from './aistudio-web';
import { pageIdOf, pageRefFor, pageRoleOf, pageSubmitLike, pageEnterSubmits, pageSensitiveField } from './page-scripts';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Who is calling: every action runs in that run's own tab. */
type RunContext = { runId: string; runTitle: string };

/** The run's own tab, from the persistent registry (created in the background, or reopened if it was closed). */
const ensureTab = (context: RunContext) => runTab(context.runId, context.runTitle);

/** After tabs.update the tab can still report "complete" for the OLD page; wait for the switch first. */
async function waitForChange(tabId: number, previousUrl: string | undefined, timeoutMs = 5_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await browser.tabs.get(tabId);
    if (tab.status === 'loading' || (tab.url && tab.url !== previousUrl)) return;
    await sleep(100);
  }
}

/** Screenshot pixels → page (CSS) pixels for the last screenshot of each tab, so x/y clicks land right at 125%/150% zoom. */
const lastShotToCss = new Map<number, number>();
/** Previous read_page text per tab, to send only what changed when the same page is read again. */
const lastPageRead = new Map<number, { url: string; filter: string; text: string }>();
/** Runs whose last action was a click/navigation: a `wait` straight after one is pointless (they already wait). */
const justActed = new Set<string>();
/** LinkedIn's rate limit is about the user's account, so it stays global across runs. */
let lastLinkedIn = 0;
/** X reads are rate-limited to protect the user's account (read-only, no bursts). */
const X_READ_SPACING_MS = 30_000;
/** Beyond this many waiting reads, a new one is refused instead of queued (its caller would time out anyway). */
const X_READ_MAX_WAITING = 3;
let lastXRead = 0;
let xReadsWaiting = 0;
let xReadQueue: Promise<void> = Promise.resolve();
/** Wait until this X read may start (one every 30 s). False when too many are already waiting. */
function xReadTurn(callId: string): Promise<boolean> {
  if (xReadsWaiting >= X_READ_MAX_WAITING) return Promise.resolve(false);
  xReadsWaiting += 1;
  const turn = xReadQueue.then(async () => {
    const wait = lastXRead + X_READ_SPACING_MS - Date.now();
    if (wait > 0) { void quietly(waiting(callId, Date.now() + wait)); await sleep(wait); }
    lastXRead = Date.now();
    xReadsWaiting -= 1;
  });
  xReadQueue = turn;
  return turn.then(() => true);
}
browser.tabs.onRemoved.addListener(tabId => { lastShotToCss.delete(tabId); lastPageRead.delete(tabId); });

async function waitForLoad(tabId: number, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await browser.tabs.get(tabId);
    if (tab.status === 'complete') { await sleep(600); return; } // let SPA frameworks render
    await sleep(250);
  }
}

/**
 * Opens `url` in a new tab and closes the run's current one. A composer holding a post asks "Leave site?"
 * when navigated away, and that prompt would hang every call, so such a tab is replaced, never reused.
 */
async function replaceTab(context: RunContext, url: string, purpose: string): Promise<number | null> {
  const stale = (await listTabs(context.runId)).find(tab => tab.current && tab.open)?.tabId;
  const { tabId } = await openTab(context.runId, url, purpose, context.runTitle);
  if (stale !== undefined && stale !== null && stale !== tabId) await closeTab(stale).catch(() => undefined);
  return tabId;
}

/** Opens X's composer in the front with the post written in it; see fillComposer. */
async function composeOnX(context: RunContext, raw: Record<string, unknown>): Promise<ComposeOutcome> {
  const args = parseComposeArgs(raw);
  if (typeof args === 'string') return { ok: false, gif_attached: false, note: args };
  // Pressing Schedule or Reply is for Asterick's autopilot alone, and only with what grantFor checks.
  const grant = grantFor(args, context.runId, Date.now());
  if (typeof grant === 'string') return { ok: false, gif_attached: false, note: grant };
  const tabId = await replaceTab(context, args.url, 'X composer');
  if (tabId === null) return { ok: false, gif_attached: false, note: 'Could not open a tab.' };
  await waitForLoad(tabId, 20_000);
  if (!await focusRunTab(context.runId)) return { ok: false, gif_attached: false, note: 'The composer tab could not be brought to the front.' };
  return fillComposer(tabId, args, grant);
}

async function inPage<A extends unknown[]>(context: RunContext, func: (...args: A) => PageResult, args: A): Promise<PageResult> {
  const tabId = await ensureTab(context);
  try {
    const [result] = await browser.scripting.executeScript({ target: { tabId }, func: func as (...args: unknown[]) => PageResult, args: args as unknown[] });
    return (result?.result as PageResult | undefined) ?? { ok: false, text: 'Page script returned nothing.' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Cannot access|permission/i.test(message)) return { ok: false, text: 'No permission for this site. Ask the user to click "Allow on all sites" in the Comma side panel.' };
    return { ok: false, text: `Page script failed: ${message}` };
  }
}

/**
 * Viewport screenshot, downscaled to ~1100px wide JPEG to keep vision tokens low. With `region` (in the last
 * screenshot's pixels) a zoomed capture of just that part, at full detail. A one-off shot detaches the debugger
 * again unless something else had it attached.
 */
async function screenshot(context: RunContext, passive = false, targetRunId = '', region: unknown = null): Promise<{ text: string; image?: string; ok: boolean }> {
  // Live view: inspect the requested run's tab (or the most recent agent tab), never the user's own tabs.
  const tabId = passive ? await runLiveTab(targetRunId || undefined) : await ensureTab(context);
  if (tabId === null) return { ok: false, text: 'No agent tab is open.' };
  const tab = await browser.tabs.get(tabId);
  let dataUrl: string;
  const wasAttached = isAttached(tabId);
  if (passive) {
    // Never steal focus or attach the debugger just for a preview: use CDP only if an action already attached it.
    if (wasAttached) dataUrl = await captureScreenshot(tabId, false);
    else if (tab.active) dataUrl = await browser.tabs.captureVisibleTab(tab.windowId ?? browser.windows.WINDOW_ID_CURRENT, { format: 'jpeg', quality: 60 });
    else return { ok: false, text: 'The agent tab is in the background right now.' };
  } else {
    if (region !== null && region !== undefined) {
      const scale = lastShotToCss.get(tabId);
      if (scale === undefined) return { ok: false, text: 'Take a full screenshot first: region is given in its pixels.' };
      const clip = regionToClip(region, scale);
      if (typeof clip === 'string') return { ok: false, text: clip };
      await prepareTrustedInput(tabId).catch(() => undefined);
      try { dataUrl = await captureScreenshot(tabId, true, clip); } finally { if (!wasAttached) await detachNow(tabId); }
      return { ok: true, text: `Zoomed region ${Math.round(clip.width)}x${Math.round(clip.height)} page pixels at ${clip.scale.toFixed(1)}x.`, image: dataUrl };
    }
    // CDP captures a background tab too, so the run never has to bring its tab to the front.
    await prepareTrustedInput(tabId).catch(() => undefined);
    try { dataUrl = await captureScreenshot(tabId); } finally { if (!wasAttached) await detachNow(tabId); }
  }
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  // captureVisibleTab is in device pixels; clicks use CSS pixels. Read the page's CSS width.
  const [viewport] = await browser.scripting.executeScript({ target: { tabId }, func: () => window.innerWidth }).catch(() => [undefined]);
  const cssWidth = (viewport?.result as number | undefined) ?? bitmap.width;
  const scale = Math.min(1, 1100 / bitmap.width);
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.6 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  // A preview must not change how the agent's own x/y clicks are scaled.
  if (!passive) lastShotToCss.set(tabId, cssWidth / canvas.width);
  return { ok: true, text: `Screenshot ${canvas.width}x${canvas.height}. Give click x/y in THIS image's pixels; they are converted to page coordinates automatically. For detail, call screenshot again with region [x0, y0, x1, y1] in these pixels.`, image: `data:image/jpeg;base64,${btoa(binary)}` };
}

type FormField = { selector?: string; ref?: string; value: string | boolean; kind?: 'text' | 'select' | 'check' | 'file' };

const refSelector = (ref: string) => `[data-asterick-ref="${ref}"]`;

type FieldState = { plainText: boolean; value: string };
/** Is each selector a plain text input, and what does it show? With `blur`, the field first loses focus (autocompletes react to that). */
async function fieldStates(context: RunContext, selectors: string[], blur = false): Promise<FieldState[]> {
  const result = await inPage(context, pageFieldStates, [selectors, blur]);
  try { return JSON.parse(result.text) as FieldState[]; } catch { return selectors.map(() => ({ plainText: false, value: '' })); }
}

/** Which text inputs refused the value just set (cleared or changed it) once they lost focus and the page reacted? */
async function rejectedByField(context: RunContext, items: Array<{ selector: string; value: string }>): Promise<boolean[]> {
  const selectors = items.map(item => item.selector);
  await fieldStates(context, selectors, true);
  await sleep(300);
  const states = await fieldStates(context, selectors);
  return items.map((item, index) => states[index]?.plainText === true && valueWasRejected(item.value, states[index]!.value));
}

/** Poll up to maxMs for the suggestion list an autocomplete shows under its input. */
async function waitForSuggestions(context: RunContext, ref: string, maxMs = 2_500): Promise<Array<{ ref: string; text: string }>> {
  const startedAt = Date.now();
  let previous = '';
  while (Date.now() - startedAt < maxMs) {
    const found = await inPage(context, pageSuggestions, [ref]);
    // The first rows are often a "loading" placeholder: return once the list is non-empty and unchanged for one more look.
    if (found.ok && found.text === previous) { try { return JSON.parse(found.text) as Array<{ ref: string; text: string }>; } catch { /* keep waiting */ } }
    previous = found.ok ? found.text : '';
    await sleep(300);
  }
  return [];
}

/** Where to click for a ref, measured after the page has settled from any scrolling. */
async function settledPoint(context: RunContext, ref: string): Promise<(PageResult & { x?: number; y?: number })> {
  await inPage(context, pageLocate, [ref, null]);
  await sleep(150);
  return await inPage(context, pageLocate, [ref, null]) as PageResult & { x?: number; y?: number };
}

/**
 * Autocomplete inputs only accept a value picked from their own suggestions and throw typed or
 * programmatically set text away. Type like a person (real keystrokes), wait for the suggestions,
 * pick the best match, and say truthfully what happened.
 */
async function typeAndPick(context: RunContext, ref: string, text: string): Promise<PageResult> {
  const tabId = await ensureTab(context);
  await prepareTrustedInput(tabId).catch(() => undefined);
  let suggestionsSeen: string[] = [];
  for (const query of autocompleteQueries(text)) {
    const point = await settledPoint(context, ref);
    if (!point.ok || point.x === undefined || point.y === undefined) return point;
    await inPage(context, pageShowCursor, [point.x, point.y, `type ${query}`.slice(0, 30), true]);
    try { await trustedClick(tabId, point.x, point.y); } catch { /* focusing below still works */ }
    const focused = await inPage(context, pageFocusAndClear, [ref]);
    if (!focused.ok) return { ok: false, text: `Could not focus ${ref} to type into it. Click it first.` };
    try { await trustedType(tabId, query); }
    catch (error) { return { ok: false, text: `Typing into ${ref} failed: ${error instanceof Error ? error.message : String(error)}` }; }
    const suggestions = await waitForSuggestions(context, ref);
    if (suggestions.length) {
      suggestionsSeen = suggestions.map(suggestion => suggestion.text);
      const chosen = suggestions[pickSuggestion(query, suggestionsSeen)]!;
      const target = await settledPoint(context, chosen.ref);
      if (target.ok && target.x !== undefined && target.y !== undefined) {
        try { await trustedClick(tabId, target.x, target.y); }
        catch { await inPage(context, pageClick, [chosen.ref, target.x, target.y]); }
      }
      // Let the field lose focus and the page react; the field may show a shorter form of the suggestion, so only "not empty" counts.
      await fieldStates(context, [refSelector(ref)], true);
      await sleep(300);
      const [after] = await fieldStates(context, [refSelector(ref)]);
      if (after && after.value.trim() !== '') return { ok: true, text: `Typed "${query}" and picked the suggestion "${chosen.text}".` };
      continue;
    }
    const [rejected] = await rejectedByField(context, [{ selector: refSelector(ref), value: query }]);
    if (!rejected) return { ok: true, text: `Typed "${query}" with real keystrokes; no suggestion list appeared and the field kept the text.` };
  }
  if (suggestionsSeen.length) return { ok: false, text: `Typed "${text}" into ${ref}; suggestions appeared (${suggestionsSeen.slice(0, 5).join(' | ')}) but picking one did not stay in the field. Try select_option with one of those exactly, or ask_user.` };
  return { ok: false, text: `${ref} cleared the text "${text.slice(0, 60)}": it only accepts a value picked from its own suggestions, and none appeared for that text. Try a shorter text (for a location: the city only), or ask_user.` };
}

/** After text was set programmatically: if the input threw it away, type it for real instead (see typeAndPick). */
async function retryIfRejected(context: RunContext, ref: string, text: string, firstTry: PageResult): Promise<PageResult> {
  if (!isPageRef(ref) || text.trim() === '') return firstTry;
  const [rejected] = await rejectedByField(context, [{ selector: refSelector(ref), value: text }]);
  return rejected ? typeAndPick(context, ref, text) : firstTry;
}

async function selectOption(context: RunContext, ref: string | null, selector: string | null, value: string): Promise<PageResult> {
  // A plain text input (not a dropdown widget) with suggestions: type and pick, do not click around.
  const target = ref ?? (selector ? (await inPage(context, pageRefFor, [selector])).text : '');
  if (target && (await fieldStates(context, [refSelector(target)]))[0]?.plainText) return typeAndPick(context, target, value);
  const tabId = await ensureTab(context);
  await prepareTrustedInput(tabId).catch(() => undefined);
  // Measure twice: the first call scrolls; the second reads the settled position.
  await inPage(context, pageLocate, [ref, selector]);
  await sleep(150);
  const point = await inPage(context, pageLocate, [ref, selector]) as PageResult & { x?: number; y?: number };
  if (!point.ok || point.x === undefined || point.y === undefined) return point;
  await inPage(context, pageShowCursor, [point.x, point.y, `select ${value}`.slice(0, 30), true]);
  try { await trustedClick(tabId, point.x, point.y); }
  catch { await inPage(context, pageClick, [ref, point.x, point.y]); }
  await sleep(250);
  const id = selector?.startsWith('#') ? selector.slice(1) : (await inPage(context, pageIdOf, [ref ?? ''])).text;
  const picked = await inPage(context, pagePickOption, [id, value]);
  if (!picked.ok) { try { await trustedKey(tabId, 'Escape'); } catch { /* ignore */ } }
  return picked;
}

/** One round trip for plain fields, then dropdowns/files one by one. */
async function fillForm(context: RunContext, fields: FormField[]): Promise<PageResult> {
  const lines: string[] = [];
  let ok = true;
  // Fields may come by CSS selector or by read_page ref ("r12"): refs become [data-asterick-ref] selectors.
  const toSelector = (field: FormField) => field.selector ?? (field.ref ? `[data-asterick-ref="${field.ref}"]` : '');
  const plain = fields.filter(field => (field.kind ?? 'text') === 'text' || field.kind === 'check').filter(field => toSelector(field));
  if (plain.length) {
    const batch = await inPage(context, pageFillMany, [plain.map(field => ({ selector: toSelector(field), value: field.value }))]);
    const batchLines = batch.text.split('\n');
    // Text inputs that threw the value away (autocompletes) get it typed for real instead.
    const texts = plain.map((field, index) => ({ index, field })).filter(item => typeof item.field.value === 'string' && item.field.value.trim() !== '' && batchLines.length === plain.length);
    const rejected = texts.length ? await rejectedByField(context, texts.map(item => ({ selector: toSelector(item.field), value: item.field.value as string }))) : [];
    for (const [position, item] of texts.entries()) {
      if (!rejected[position]) continue;
      const ref = item.field.ref ?? (await inPage(context, pageRefFor, [toSelector(item.field)])).text;
      const retried = await typeAndPick(context, ref, item.field.value as string);
      batchLines[item.index] = `${retried.ok ? '✓' : '✗'} ${item.field.selector ?? item.field.ref}: ${retried.text}`;
    }
    lines.push(batchLines.join('\n'));
    if (batchLines.some(line => line.startsWith('✗'))) ok = false;
  }
  for (const field of fields.filter(item => item.kind === 'select')) {
    const res = await selectOption(context, field.ref ?? null, field.selector ?? null, String(field.value));
    lines.push(`${res.ok ? '✓' : '✗'} ${field.selector ?? field.ref}: ${res.text}`); if (!res.ok) ok = false;
  }
  for (const field of fields.filter(item => item.kind === 'file')) {
    const res = await uploadResume(context, field.ref ?? '', field.selector ?? '');
    lines.push(`${res.ok ? '✓' : '✗'} ${field.selector ?? field.ref}: ${res.text}`); if (!res.ok) ok = false;
  }
  // Honest summary: one failed field must not make the whole call look failed.
  const fieldLines = lines.join('\n').split('\n').filter(line => /^[✓✗]/.test(line));
  const failed = fieldLines.filter(line => line.startsWith('✗'));
  const summary = failed.length && failed.length < fieldLines.length ? `${fieldLines.length - failed.length} of ${fieldLines.length} fields set. Not set: ${failed.map(line => line.slice(2)).join('; ')}\n` : '';
  return { ok: fieldLines.length === 0 ? ok : failed.length < fieldLines.length, text: summary + (lines.join('\n') || 'No fields given.') };
}

/** What is loading on the page, if anything. (A page that cannot be inspected, e.g. mid-navigation, counts as idle.) */
async function loadingKind(context: RunContext): Promise<'dialog' | 'overlay' | null> {
  const state = await inPage(context, pageBusy, []);
  return state.ok && (state.text === 'dialog' || state.text === 'overlay') ? state.text : null;
}
const pageIsBusy = async (context: RunContext) => (await loadingKind(context)) !== null;

/** Poll until nothing has been loading for two checks in a row (every 250 ms, at most maxMs). Returns true if still busy. */
async function waitUntilSettled(context: RunContext, maxMs = 8_000): Promise<boolean> {
  const startedAt = Date.now();
  let idleChecks = 0;
  while (Date.now() - startedAt < maxMs) {
    idleChecks = (await pageIsBusy(context)) ? 0 : idleChecks + 1;
    if (idleChecks >= 2) return false;
    await sleep(250);
  }
  return true;
}

type PageSnapshot = { url: string; dialog: boolean; heading: string };
async function snapshotPage(context: RunContext): Promise<PageSnapshot | null> {
  const result = await inPage(context, pageSnapshot, []);
  try { return result.ok ? JSON.parse(result.text) as PageSnapshot : null; } catch { return null; }
}

/** One short clause on what a click changed, so the model does not need to re-read to find out. */
function describeChange(before: PageSnapshot | null, after: PageSnapshot | null): string {
  if (!before || !after) return '';
  if (!before.dialog && after.dialog) return `A dialog opened: "${after.heading}".`;
  if (before.dialog && !after.dialog) return 'The dialog closed.';
  if (before.url !== after.url) return `Page changed to ${after.url}.`;
  return '';
}

type OpenedTab = import('wxt/browser').Browser.tabs.Tab;
/** A tab created with no opener id still counts as opened by the click when it appears this soon after it. */
const NEW_TAB_WINDOW_MS = 3_000;

/**
 * Collect tabs that appear while an action runs. Only the ones the page itself opened are adopted later (see
 * adoptOpenedTab): tabs Comma made, and opener-less tabs the page never asked for, are ignored. Call stop() when done.
 */
function watchForNewTabs(opener: { id: number; windowId?: number }) {
  const startedAt = Date.now();
  const opened: OpenedTab[] = [];
  const onCreated = (tab: OpenedTab) => {
    const openedByThisTab = tab.openerTabId === opener.id;
    const createdRightAfterInSameWindow = tab.openerTabId === undefined && tab.windowId === opener.windowId && Date.now() - startedAt <= NEW_TAB_WINDOW_MS;
    if (openedByThisTab || createdRightAfterInSameWindow) opened.push(tab);
  };
  browser.tabs.onCreated.addListener(onCreated);
  return { opened, openerId: opener.id, startedAt, stop: () => browser.tabs.onCreated.removeListener(onCreated) };
}

/** A fresh tab shows about:blank or nothing until its real page arrives: wait for the real page. */
async function waitForOpenedPage(tabId: number, timeoutMs = 15_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    if (tab.status === 'complete' && tab.url && tab.url !== 'about:blank') { await sleep(600); return; }
    await sleep(250);
  }
}

/** Open an address in a new background tab that belongs to this run, make it the run's current tab, and say so. */
async function openForRun(context: RunContext, openerTabId: number, url: string): Promise<string> {
  const created = { id: await createTab(url, { openerTabId }) };
  await rememberTab(created.id, 'opened by click', context.runId, context.runTitle);
  await waitForOpenedPage(created.id);
  await touchTab(created.id);
  const tab = await browser.tabs.get(created.id);
  return `A new tab opened and is now your current tab: ${tab.url} — "${(tab.title ?? '').slice(0, 80)}". Call read_page. (The previous tab is still in tabs_list.)`;
}

/** If the action opened a tab, make it this run's current tab (the old one stays remembered) and say so. Empty text if none opened. */
async function adoptOpenedTab(context: RunContext, watch: { opened: OpenedTab[]; openerId: number; startedAt: number }, waitMs = 0): Promise<string> {
  for (const startedAt = Date.now(); watch.opened.length === 0 && Date.now() - startedAt < waitMs;) await sleep(100);
  // Another run's own tabs are created in the same window too: never take those.
  const ownedByOthers = new Set((await listTabs()).filter(tab => tab.runId !== ownerOf(context.runId)).map(tab => tab.tabId));
  // A tab Comma made (a search's temp tab) is never the page's. An opener-less tab counts only when the page asked for a window.
  const pageAsked = requestedWindowSince(watch.openerId, watch.startedAt) !== null;
  const opened = watch.opened.find(tab => tab.id !== undefined && !isExtensionMade(tab.id) && !ownedByOthers.has(tab.id) && (tab.openerTabId === watch.openerId || pageAsked) && !/^(chrome|edge|chrome-extension|moz-extension):/i.test(tab.pendingUrl ?? tab.url ?? ''));
  if (opened?.id === undefined) return '';
  await rememberTab(opened.id, 'opened by click', context.runId, context.runTitle);
  await waitForOpenedPage(opened.id);
  await touchTab(opened.id);
  const tab = await browser.tabs.get(opened.id);
  return `A new tab opened and is now your current tab: ${tab.url} — "${tab.title}". Call read_page.`;
}

/**
 * If the ref stands for a file input (or an upload/attach button for one), attach the saved resume to it
 * instead of letting a click open the OS file picker. Returns null when the ref is not a file control.
 */
async function uploadInsteadOfPicker(context: RunContext, ref: string, replace: boolean): Promise<PageResult | null> {
  if (!isPageRef(ref)) return null;
  const found = await inPage(context, pageFileInputFor, [ref]) as PageResult & { selectedName?: string };
  if (!found.ok) return null;
  if (found.selectedName && !replace) return { ok: true, text: `A resume is already selected ("${found.selectedName}"); keeping it. Click Next. (If it may be outdated, ask_user whether to keep it or replace it with the resume saved in the Job Manager profile; replace means calling again with replace: true.)` };
  return uploadResume(context, found.text);
}

async function uploadResume(context: RunContext, ref: string, selector = ''): Promise<PageResult> {
  if (selector) ref = (await inPage(context, pageRefFor, [selector])).text || ref;
  // The ref may be an "Upload resume" button or label: attach to the file input behind it.
  const behind = ref ? await inPage(context, pageFileInputFor, [ref]) : { ok: false, text: '' };
  if (behind.ok) ref = behind.text;
  const response = await apiFetch('/v1/profile/resume/file');
  if (!response.ok) return { ok: false, text: 'No resume uploaded in Job Manager. Ask the user to upload one in Profile.' };
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const fileName = response.headers.get('x-file-name') ?? 'resume.pdf';
  return inPage(context, pageUpload, [ref, btoa(binary), fileName, response.headers.get('content-type') ?? 'application/pdf']);
}

/** Open an address in the run's current tab and wait for it. */
async function goTo(context: RunContext, url: string) {
  const tabId = await ensureTab(context);
  const before = (await browser.tabs.get(tabId)).url;
  await browser.tabs.update(tabId, { url });
  await waitForChange(tabId, before);
  await waitForLoad(tabId);
  await touchTab(tabId);
}

/** X fills its feed lazily: after a navigation the page has no posts for a moment. Wait for the first one, scrolling once if it does not come. */
async function waitForFeed(context: RunContext) {
  const tabId = await ensureTab(context);
  const url = (await browser.tabs.get(tabId)).url ?? '';
  if (!/^https:\/\/(www\.)?(x|twitter)\.com\//.test(url) || /^https:\/\/(www\.)?(x|twitter)\.com\/(compose|settings|i\/|intent)/.test(url)) return;
  const arrived = async (ms: number) => { for (const until = Date.now() + ms; Date.now() < until; await sleep(300)) if ((await inPage(context, pageHasArticle, [])).ok) return true; return false; };
  if (await arrived(6_000)) return;
  await inPage(context, pageScroll, ['down', 0.3]);
  await arrived(3_000);
}

/** Type like a person: a real click to place the caret, then real keystrokes. Falls back to setting the value when real input is unavailable. */
async function typeTrusted(context: RunContext, ref: string, text: string, clear: boolean): Promise<PageResult> {
  const legacy = async () => {
    const set = await inPage(context, pageSetValue, [ref, text, 'type', false, clear, '', '']);
    return clear ? retryIfRejected(context, ref, text, set) : set;
  };
  const tabId = await ensureTab(context);
  const editable = await inPage(context, pageFocusRef, [ref]);
  if (!editable.ok) return editable.text === 'not-editable' ? legacy() : editable;
  try {
    await prepareTrustedInput(tabId);
    const point = await settledPoint(context, ref);
    if (!point.ok || point.x === undefined || point.y === undefined) return point;
    await inPage(context, pageShowCursor, [point.x, point.y, `type ${text}`.slice(0, 30), true]);
    await trustedClick(tabId, point.x, point.y);
    await inPage(context, pageFocusRef, [ref]);
    if (clear) await trustedKey(tabId, 'ctrl+a'); else await trustedKey(tabId, 'ctrl+End');
    if (text === '') { if (clear) await trustedKey(tabId, 'Delete'); } else await trustedType(tabId, text);
    return { ok: true, text: clear && text === '' ? `Cleared ${ref}.` : `Typed ${text.length} characters into ${ref} with real keystrokes.` };
  } catch { return legacy(); }
}

/** Press keys for real; falls back to synthetic events when the debugger cannot attach. */
async function keyTrusted(context: RunContext, keys: string): Promise<PageResult> {
  const strokes = parseKeys(keys);
  if (typeof strokes === 'string') return { ok: false, text: strokes };
  const tabId = await ensureTab(context);
  try {
    await prepareTrustedInput(tabId);
    for (const stroke of strokes) { await trustedKey(tabId, stroke); await sleep(40); }
    return { ok: true, text: `Pressed ${keys} (real keys).` };
  } catch { return inPage(context, pageKey, [keys]); }
}

/** Scroll with a real wheel at a point (a ref, x/y of the last screenshot, or the middle), and say where the pane that moved now stands. */
async function scrollTrusted(context: RunContext, a: Record<string, unknown>): Promise<PageResult> {
  const tabId = await ensureTab(context);
  const direction = a.direction === 'up' ? 'up' : 'down';
  const amount = typeof a.amount === 'number' ? a.amount : 1;
  try { await prepareTrustedInput(tabId); } catch { return inPage(context, pageScroll, [direction, amount]); }
  let x: number | null = null; let y: number | null = null;
  if (typeof a.ref === 'string' && a.ref) {
    const point = await settledPoint(context, a.ref);
    if (!point.ok) return point;
    x = point.x ?? null; y = point.y ?? null;
  } else if (typeof a.x === 'number' && typeof a.y === 'number') {
    const scale = lastShotToCss.get(tabId) ?? 1;
    x = Math.round(a.x * scale); y = Math.round(a.y * scale);
  }
  type Scroller = { x: number; y: number; label: string; top: number; max: number; view: number };
  const probe = async (): Promise<Scroller | null> => {
    const found = await inPage(context, pageScrollerAt, [x, y]);
    try { return found.ok ? JSON.parse(found.text) as Scroller : null; } catch { return null; }
  };
  const before = await probe();
  if (!before) return { ok: false, text: 'Could not find anything to scroll there.' };
  await trustedWheel(tabId, before.x, before.y, (direction === 'down' ? 1 : -1) * amount * before.view * 0.8);
  // The pane may glide: look until it stops.
  let after = before;
  for (let i = 0; i < 6; i += 1) {
    await sleep(200);
    const now = await probe();
    if (!now) break;
    const settled = now.top === after.top && i > 0;
    after = now;
    if (settled) break;
  }
  const where = `Now at ${after.top}/${after.max}px in ${after.label}.`;
  return after.top === before.top
    ? { ok: true, text: `Scrolled ${direction} but ${after.label} did not move (${after.top}/${after.max}px${direction === 'down' && after.top >= after.max ? ', already at the bottom' : direction === 'up' && after.top === 0 ? ', already at the top' : ''}). Try x/y or a ref inside the pane that should scroll.` }
    : { ok: true, text: `Scrolled ${direction}. ${where}` };
}

const ACTING_TOOLS = new Set(['click', 'type', 'key', 'form_input', 'click_sequence']);
/** Element lines of a read_page result start with a ref ("k3x-12 "). */
const REF_LINE = new RegExp(`^\\s*${REF_SOURCE} `);
/** Tools that never touch the owner's tab (own temporary tab, passive look, extension itself): no need to queue. */
const UNQUEUED_TOOLS = new Set(['web_search', 'linkedin_search', 'reload_extension', 'tabs_list', 'gemini_web', 'gemini_models', 'gemini_status', 'gemini_cancel', 'gemini_health', 'gemini_forget', 'gemini_snapshot', 'gemini_reset',
  ...AISTUDIO_BUILT, ...AISTUDIO_NOT_BUILT]);

/**
 * One call at a time per owner. Two calls in one tab trip over each other (a navigate while a
 * read is scrolling), so they wait their turn; different owners keep running side by side.
 */
const ownerQueues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(owner: string, work: () => Promise<T>): Promise<T> {
  const result = (ownerQueues.get(owner) ?? Promise.resolve()).then(work, work);
  const tail = result.catch(() => undefined);
  ownerQueues.set(owner, tail);
  void tail.then(() => { if (ownerQueues.get(owner) === tail) ownerQueues.delete(owner); });
  return result;
}

/** Keeping the activity log is never a reason for a tool call to fail. */
const quietly = (work: Promise<unknown>) => work.catch(() => undefined);

/** The key tool's argument: `keys`, or `key` as models often write it. */
const keysOf = (args: Record<string, unknown>) => typeof args.keys === 'string' ? args.keys : typeof args.key === 'string' ? args.key : '';

/** Execute one bridge request: an agent run's, or an outside caller's ("caller:<name>"). */
export async function executeTool(request: BridgeRequest): Promise<BridgeResponse> {
  if (request.runId === 'caller:vider' && (!['aistudio_chat', 'aistudio_cancel'].includes(request.tool) ||
      ['tab', 'keep', 'ref'].some(key => key in request.args))) {
    return { kind: 'result', id: request.id, ok: false, text: 'Vider is limited to AI Studio chat and cancellation.' };
  }
  const owner = ownerOf(request.runId);
  // The live view polls this; it is the user looking, not an agent acting.
  if (request.tool === 'screenshot' && request.args.passive === true) return (await gateAndRun(request)).response;
  void quietly(begin(request));
  if (request.tool !== 'reload_extension' && isPaused(await readControl(), owner)) {
    const response: BridgeResponse = { kind: 'result', id: request.id, ok: false, text: PAUSED_TEXT };
    void quietly(finish(request.id, response, 'paused'));
    return response;
  }
  // While a call runs, its owner's tabs are never pruned, closed or adopted by the tab cleanup.
  const run = async () => { void quietly(start(request.id)); const idle = markBusy(request.runId); try { return await gateAndRun(request); } finally { idle(); } };
  const { response, refused } = UNQUEUED_TOOLS.has(request.tool) ? await run() : await oneAtATime(owner, run);
  void quietly(finish(request.id, response, refused));
  return response;
}

type Gated = { response: BridgeResponse; refused?: Refusal };

const notApproved = (label: string): PageResult => ({ ok: false, text: `Refused: the user has not approved pressing "${label}". Ask them to approve it in the Comma panel, then try once more.` });

/** Outside callers may click and type only on sites you allowed, and never in password or card fields. */
async function gateAndRun(request: BridgeRequest): Promise<Gated> {
  const fromCaller = request.runId.startsWith('caller:');
  if (!fromCaller || !ACTING_TOOLS.has(request.tool)) return { response: await runTool(request) };
  const context: RunContext = { runId: request.runId, runTitle: request.runTitle ?? '' };
  const owner = ownerOf(request.runId);
  const url = (await browser.tabs.get(await ensureTab(context))).url ?? '';
  const host = hostOf(url);
  // The owner's own Asterick chat (approved 2026-12-14): its composer may be typed into and sent
  // without asking. Every other site keeps both guards.
  const ownWorkbench = isOwnWorkbench(url);
  const refuse = (text: string, refused?: Refusal): Gated => ({ response: { kind: 'result', id: request.id, ok: false, text }, ...(refused ? { refused } : {}) });
  if (!await canActOn(url)) {
    if (host) await quietly(raise('site', owner, host));
    return refuse(`Refused: clicking and typing are not allowed on ${host || url}. The user can allow it: open that page, then in the Comma side panel use "This site".`, 'site');
  }
  if (request.args.secret) return refuse('Refused: secrets cannot be filled through this bridge.');
  // click_sequence never types and only clicks buttons/menu items, so like click it needs no field check.
  if (request.tool !== 'click' && request.tool !== 'click_sequence') {
    const ref = typeof request.args.ref === 'string' ? request.args.ref : null;
    const field = await inPage(context, pageSensitiveField, [ref]);
    if (!field.ok) {
      if (host) await quietly(raise('protected', owner, host));
      return refuse('Refused: this is a password or card field, or the field could not be checked. Ask the user to fill it.', 'protected');
    }
  }
  // Message boxes (a chat composer, a reply or comment box) are for x_compose alone, which leaves the sending to the user.
  if (request.tool === 'type' || request.tool === 'key' || request.tool === 'form_input') {
    const ref = typeof request.args.ref === 'string' ? request.args.ref : null;
    const box = await inPage(context, pageMessageBox, [ref]);
    if (box.ok && !ownWorkbench) {
      const strokes = request.tool === 'key' ? parseKeys(keysOf(request.args)) : null;
      if (Array.isArray(strokes) && strokes.some(isEnter)) {
        return refuse('Refused: Enter in a message box sends the message. Only the user presses send; use x_compose to write a post.', 'submit');
      }
      if (!messageBoxAllowed(url, owner)) return refuse(`Refused: "${box.text || 'this box'}" is a message box. Outside callers do not type into chats, replies or comments; use x_compose for an X post.`, 'protected');
    }
  }
  // A caller can send intent "submit" itself, so only the user's own answer in the panel lets a submit through.
  let denied = false;
  const approveSubmit = async (label: string) => {
    if (ownWorkbench) return true;
    const allowed = await awaitSubmitApproval(owner, host, label);
    denied = !allowed;
    return allowed;
  };
  // An outside caller's call in flight keeps its tabs: the idle sweep never closes them mid-call.
  const release = request.runId.startsWith('caller:') ? markBusy(request.runId) : () => undefined;
  const response = await runTool(request, approveSubmit).finally(release);
  return { response, ...(denied ? { refused: 'submit' as const } : {}) };
}

/** A passive look at the owner's current tab for the side panel; never stored and never given to an agent. */
export async function peek(owner: string): Promise<{ state: 'ok' | 'no-tab' | 'background'; image?: string }> {
  const shot = await screenshot({ runId: 'view', runTitle: '' }, true, owner).catch(() => null);
  if (shot?.ok && shot.image) return { state: 'ok', image: shot.image };
  return { state: shot && /No agent tab/.test(shot.text) ? 'no-tab' : 'background' };
}

/** `approveSubmit` is given for outside callers: they never get past a submit on their own say-so (see gateAndRun). */
async function runTool(request: BridgeRequest, approveSubmit?: (label: string) => Promise<boolean>): Promise<BridgeResponse> {
  const a = request.args;
  const context: RunContext = { runId: request.runId, runTitle: request.runTitle ?? '' };
  const str = (key: string) => (typeof a[key] === 'string' ? a[key] as string : '');
  const num = (key: string) => (typeof a[key] === 'number' ? a[key] as number : null);
  let result: { ok: boolean; text: string; image?: string; images?: string[] };
  const calledAt = Date.now();
  try {
    // `keep` on any call: an outside caller's tabs stay open RUN_IDLE_MS after its last call by default; `keep: false`
    // lets them close after CALLER_IDLE_MS. Read and taken out before the tool's own arguments are checked, so every tool takes it.
    if (typeof a.keep === 'boolean') keepTabs(context.runId, a.keep);
    delete a.keep;
    const wrong = unknownArgs(request.tool, a);
    if (wrong) return { kind: 'result', id: request.id, ok: false, text: wrong };
    // `tab` on any call: work in that one of your own tabs (switch_tab and close_tab read it themselves).
    if (typeof a.tab === 'string' && a.tab && request.tool !== 'switch_tab' && request.tool !== 'close_tab' && request.tool !== 'tabs_list') {
      if (!await ownsTab(a.tab, context.runId)) return { kind: 'result', id: request.id, ok: false, text: `Refused: tab "${a.tab}" is not one of your tabs. Use tabs_list.` };
      await reopen(a.tab, { runId: context.runId });
    }
    // Models sometimes pass an element id/selector ("#question_123", "question_123-label") as ref.
    if (typeof a.ref === 'string' && a.ref && !isPageRef(a.ref)) {
      const raw = a.ref.replace(/-label$/, '');
      const sel = /^[#.\[]/.test(raw) || /[\s>\[]/.test(raw) ? raw : `#${CSS.escape(raw)}`;
      const found = await inPage(context, pageRefFor, [sel]).catch(() => ({ ok: false, text: '' }));
      if (found.ok && found.text) a.ref = found.text;
    }
    // Pages re-render between a read and the next action: bring a vanished ref back if one element still fits.
    if (typeof a.ref === 'string' && isPageRef(a.ref)) {
      const revived = await inPage(context, pageReviveRef, [a.ref]);
      // A ref from an earlier page load: refuse instead of acting on whatever element has that number now.
      if (!revived.ok && revived.text === 'old-page') {
        return { kind: 'result', id: request.id, ok: false, text: `${a.ref} is stale: it comes from an earlier page load (refs change after every navigation or reload). Re-read the page (read_page) and use the new refs.` };
      }
      if (!revived.ok && revived.text === 'stale') {
        return { kind: 'result', id: request.id, ok: false, text: `${a.ref} no longer exists (the page re-rendered). read_page again and use the new refs.` };
      }
    }
    switch (request.tool) {
      case 'reload_extension': setTimeout(() => browser.runtime.reload(), 300); result = { ok: true, text: `Reloading extension ${browser.runtime.getManifest().version}.` }; break;
      case 'tabs_list': {
        // Only this run's own tabs: other runs' tabs are none of its business.
        const remembered = await listTabs(context.runId);
        // Oldest first, each with a short id, how it was opened and how long ago, so the model can tell them apart.
        const ago = (iso?: string) => { if (!iso) return ''; const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)); return seconds < 90 ? `${seconds}s ago` : `${Math.round(seconds / 60)}m ago`; };
        const ordered = [...remembered].sort((a, b) => (a.openedAt ?? a.lastUsed).localeCompare(b.openedAt ?? b.lastUsed));
        // A closed tab says when and why Comma closed it (none: closed by hand or by the browser).
        const why = (tab: (typeof ordered)[number]) => tab.open ? '' : tab.closed ? `closed by Comma ${ago(new Date(tab.closed.at).toISOString())}: ${tab.closed.reason}` : 'closed outside Comma';
        const lines = ordered.map(tab => `${tab.current ? '*' : ' '} ${tab.key} ${tab.open ? 'open  ' : 'closed'} ${tab.title.slice(0, 50)} — ${tab.url.slice(0, 90)} [${[tab.purpose, tab.openedAt ? `opened ${ago(tab.openedAt)}` : '', why(tab)].filter(Boolean).join(', ')}]`);
        const rule = `Your tabs stay open ${RUN_IDLE_MS / 60_000} minutes after your last call; pass keep: false on a call to let them close after ${CALLER_IDLE_MS / 60_000}.`;
        result = { ok: true, text: lines.length ? `Agent tabs (* = current; closed ones can be reopened with switch_tab):\n${lines.join('\n')}\n${rule}` : `No agent tabs yet. Use open_tab or navigate. ${rule}` };
        break;
      }
      case 'open_tab': {
        const url = str('url');
        if (!/^https?:\/\//i.test(url)) { result = { ok: false, text: 'Only http(s) URLs are allowed.' }; break; }
        if (context.runTitle.startsWith('Apply:') && isInternalTestOrUiUrl(url)) {
          result = { ok: false, text: 'Refused: application runs cannot open local test or Asterick UI pages. Stay on the target job URL.' };
          break;
        }
        const entry = await openTab(context.runId, url, str('purpose'), context.runTitle);
        if (entry.tabId !== null) { await waitForLoad(entry.tabId); await touchTab(entry.tabId); }
        result = { ok: true, text: `Opened ${url} as agent tab ${entry.key}. Call read_page.` };
        break;
      }
      case 'switch_tab': {
        const entry = await reopen(str('tab'), { runId: context.runId });
        if (entry.tabId !== null) await waitForLoad(entry.tabId);
        result = { ok: true, text: `Now working in tab ${entry.key}: ${entry.title} — ${entry.url}. Call read_page.` };
        break;
      }
      case 'close_tab': {
        const entry = await closeOwned(str('tab'), context.runId);
        result = { ok: true, text: `Closed tab ${entry.key} (${entry.title || entry.url}). tabs_list shows what is left.` };
        break;
      }
      case 'navigate': {
        let tabId = await ensureTab(context);
        const url = str('url');
        if (url === 'back') await browser.tabs.goBack(tabId);
        else if (url === 'forward') await browser.tabs.goForward(tabId);
        else {
          if (!/^https?:\/\//i.test(url)) { result = { ok: false, text: 'Only http(s) URLs are allowed.' }; break; }
          if (context.runTitle.startsWith('Apply:') && isInternalTestOrUiUrl(url)) {
            result = { ok: false, text: 'Refused: application runs cannot navigate to local test or Asterick UI pages. Stay on the target job URL.' };
            break;
          }
          const before = (await browser.tabs.get(tabId)).url;
          if (isComposerUrl(before ?? '')) tabId = await replaceTab(context, url, 'navigated') ?? tabId;
          else {
            await browser.tabs.update(tabId, { url });
            await waitForChange(tabId, before);
          }
        }
        await waitForLoad(tabId);
        await touchTab(tabId);
        const tab = await browser.tabs.get(tabId);
        justActed.add(context.runId);
        result = { ok: true, text: `Now at ${tab.url} — "${tab.title}". Call read_page.` };
        break;
      }
      case 'read_page': {
        // SPAs (Workday, SuccessFactors…) paint the shell first and the job/form a few seconds later.
        // Re-read until the element count stops growing (max ~8 s), so the agent never sees a half page.
        // auto = the page script picks "form" for pages with 5+ form controls, else "interactive".
        const requested = str('filter');
        const filter = requested === 'all' || requested === 'form' || requested === 'auto' ? requested : 'interactive';
        await waitForFeed(context);
        const count = (text: string) => text.split('\n').filter(line => REF_LINE.test(line)).length;
        result = await inPage(context, pageReadPage, [filter]);
        // Also keep waiting (up to ~8 s) while the page or its dialog is loading (only strong evidence counts, see pageBusy).
        let loadingNow = await loadingKind(context);
        let busy = loadingNow !== null;
        for (let i = 0, startedAt = Date.now(); Date.now() - startedAt < 8_000; i++) {
          const loading = busy || /^Title:\s*$/m.test(result.text) || /aria-busy="true"|Loading/i.test(result.text) || count(result.text) < 12;
          if (!loading) break;
          await sleep(busy ? 400 : 1000);
          loadingNow = await loadingKind(context);
          busy = loadingNow !== null;
          const next = await inPage(context, pageReadPage, [filter]);
          const grew = count(next.text) > count(result.text) || next.text.length > result.text.length + 40;
          result = next;
          if (!grew && !busy && i >= 2) break;
        }
        // Same URL read again: send only what changed. `peek` (server-internal reads) and `full: true` skip
        // the diff; a peek also leaves the baseline alone, because the model never saw that text.
        // Outside callers (scripts) get the full page unless they ask for full: false; Asterick's own loop
        // relies on the diff (PAGE_DIFF_PREFIX), so its runs keep it.
        const full = a.full === true || (context.runId.startsWith('caller:') && a.full !== false);
        if (result.ok && a.peek !== true) {
          const tabId = await ensureTab(context);
          const url = result.text.match(/^URL: (\S+)/m)?.[1] ?? '';
          const before = lastPageRead.get(tabId);
          const comparable = before && before.url === url && before.filter === filter ? before.text : null;
          lastPageRead.set(tabId, { url, filter, text: result.text });
          result = { ...result, text: diffPageRead(comparable, result.text, { full }).text };
        }
        if (loadingNow) result = { ...result, text: `${loadingNote(loadingNow)}\n${result.text}` };
        break;
      }
      case 'find': result = await inPage(context, pageFind, [str('query'), a.exact === true, str('role'), str('scope')]); break;
      case 'inspect_design': result = await inPage(context, pageInspectDesign, []); break;
      case 'get_page_text': {
        if (a.chat === true || a.chatList === true) { result = await inPage(context, (a.chat === true ? pageChat : pageChatList) as unknown as () => PageResult, []); break; }
        await waitForFeed(context);
        result = await inPage(context, pageText, [Math.min(40_000, Math.max(1_000, num('max_chars') ?? 9_000)), Math.max(0, Math.floor(num('from') ?? 0))]);
        break;
      }   // an async page script is awaited by executeScript
      case 'read_article': {
        // Just the readable body (title, byline, paragraphs), capped: far fewer tokens than get_page_text on a news page.
        const url = str('url');
        // An X post has no paragraphs for the article reader: read it as a post, at the pace of the other X reads.
        const statusId = statusIdOf(url || await currentUrl(context.runId));
        if (statusId) {
          if (!await xReadTurn(request.id)) { result = { ok: false, text: 'Too many X reads are waiting; try again in a minute.' }; break; }
          if (url) await goTo(context, url);
          await wakePage(await ensureTab(context)).catch(() => undefined);
          await waitForFeed(context);
          const read = await inPage(context, pageXTimeline, [false]);
          let posts = read.ok ? (JSON.parse(read.text) as { posts: Parameters<typeof formatXPost>[0] }).posts : [];
          // An X Article keeps its body outside the tweet text: read it, else fall back to the page text.
          const main = posts.find(post => post.id === statusId);
          if (main && !main.text) {
            const limit = Math.min(20_000, Math.max(1_000, num('max_chars') ?? 6_000));
            const article = await inPage(context, pageXArticle, [limit]);
            const body = article.ok ? article : await inPage(context, pageText, [limit, 0]);
            if (body.ok && body.text) posts = posts.map(post => post === main ? { ...post, text: body.text } : post);
          }
          const text = read.ok ? formatXPost(posts, statusId) : read.text;
          result = text ? { ok: read.ok, text } : { ok: false, text: `The post ${statusId} was not found on this page (it may be deleted, or X showed a login wall).` };
          break;
        }
        if (url) {
          if (!/^https?:\/\//i.test(url)) { result = { ok: false, text: 'Only http(s) URLs are allowed.' }; break; }
          const tabId = await ensureTab(context);
          const before = (await browser.tabs.get(tabId)).url;
          await browser.tabs.update(tabId, { url });
          await waitForChange(tabId, before);
          await waitForLoad(tabId);
          await touchTab(tabId);
        }
        const limit = Math.min(20_000, Math.max(1_000, num('max_chars') ?? 6_000));
        // A posting on a known ATS host is not an article: the article reader would pick one block ("Logistics",
        // a cookie notice). Read it as a job; fall back to the article reader if no posting is found.
        const here = (await browser.tabs.get(await ensureTab(context))).url ?? '';
        const job = looksLikeJobPage(here) ? await inPage(context, pageJob, [limit]) : null;
        result = job?.ok ? job : await inPage(context, pageArticle, [limit]);
        break;
      }
      case 'read_job': result = await inPage(context, pageJob, [Math.min(12_000, Math.max(1_000, num('max_chars') ?? 4_000))]); break;
      case 'screenshot': result = await screenshot(context, a.passive === true, str('runId'), a.region ?? null); break;
      case 'click': {
        const x = num('x'); const y = num('y');
        // An upload/attach button would open the OS file picker, which the agent cannot operate: attach directly.
        if (x === null && y === null && str('ref')) {
          const attached = await uploadInsteadOfPicker(context, str('ref'), a.replace === true);
          if (attached) {
            result = attached.ok && !/already selected/.test(attached.text) ? { ...attached, text: `Used upload_resume instead of opening the file picker: ${attached.text}` } : attached;
            break;
          }
        }
        const tabId = await ensureTab(context);
        const snapshotBefore = await snapshotPage(context);
        const shotScale = lastShotToCss.get(tabId) ?? 1;
        // Locate → show the cursor gliding there → real (trusted) click; DOM click as fallback.
        await prepareTrustedInput(tabId).catch(() => undefined);
        const locate = async (): Promise<PageResult & { x?: number; y?: number }> => x !== null && y !== null
          ? { ok: true, text: '', x: Math.round(x * shotScale), y: Math.round(y * shotScale) }
          : await inPage(context, pageLocate, [str('ref') || null, null]) as PageResult & { x?: number; y?: number };
        // Outside callers (approveSubmit given) also need approval for destructive labels (Delete, Remove…).
        const submitCheck = (at: { x?: number; y?: number }) => inPage(context, pageSubmitLike, [str('ref') || null, at.x ?? null, at.y ?? null, Boolean(approveSubmit)]);
        let point = await locate();
        // Safety: the model's "intent" is not trusted. If the real target is a submit-type control,
        // only intent "submit" (which the server gates behind user approval) may click it.
        let guard = await submitCheck(point);
        if (guard.ok && !approveSubmit && str('intent') !== 'submit') { result = { ok: false, text: `Refused: "${guard.text}" submits/sends something. Call click again with intent "submit" so the user can approve it.` }; break; }
        if (guard.ok && approveSubmit) {
          const label = guard.text || 'submit';
          if (!await approveSubmit(label)) { result = notApproved(label); break; }
          // The page may have moved while the user decided: press only what they approved.
          point = await locate();
          guard = await submitCheck(point);
          if (!guard.ok || (guard.text || 'submit') !== label) { result = notApproved(label); break; }
        }
        // A link meant for a new tab: open its address ourselves. The browser does not let a page in a
        // background tab open tabs, so clicking it there silently does nothing.
        const newTabLink = str('ref') ? await inPage(context, pageNewTabLink, [str('ref')]) : { ok: false, text: '' };
        if (newTabLink.ok) {
          result = { ok: true, text: `Clicked "${point.text}". ${await openForRun(context, tabId, newTabLink.text)}` };
          justActed.add(context.runId);
          break;
        }
        const clickedAt = Date.now();
        const watch = watchForNewTabs({ id: tabId, windowId: (await browser.tabs.get(tabId)).windowId });
        const downloads = typeof chrome !== 'undefined' && chrome.downloads ? watchDownloads() : null;
        try {
          if (point.ok && point.x !== undefined && point.y !== undefined) {
            await inPage(context, pageShowCursor, [point.x, point.y, 'click', false]); await sleep(380);
            await inPage(context, pageShowCursor, [point.x, point.y, 'click', true]);
            try { await trustedClick(tabId, point.x, point.y); result = { ok: true, text: `Clicked "${point.text}" (real click).` }; }
            catch {
              const synthetic = await inPage(context, pageClick, [str('ref') || null, point.x, point.y]);
              result = synthetic.ok ? { ...synthetic, text: `${synthetic.text} (synthetic click: real input was not available)` } : synthetic;
            }
          } else { const synthetic = await inPage(context, pageClick, [str('ref') || null, x, y]); result = synthetic.ok ? { ...synthetic, text: `${synthetic.text} (synthetic click: no position found)` } : synthetic; }
          // Let the click start its work, then wait for navigation and for spinners to go away.
          await sleep(400); await waitForLoad(tabId, 8000); await waitUntilSettled(context); await touchTab(tabId);
          justActed.add(context.runId);
          if (result.ok) {
            const change = describeChange(snapshotBefore, await snapshotPage(context));
            // A click that visibly changed nothing may have opened a tab a moment later (LinkedIn's "Apply on company website").
            let newTab = await adoptOpenedTab(context, watch, change ? 0 : 1_500);
            // The page asked for a new window (a button calling window.open) but the browser blocked it: open it for the run.
            const requested = newTab ? null : requestedWindowSince(tabId, clickedAt);
            if (requested) newTab = await openForRun(context, tabId, requested);
            // A download the click started is reported with where it was saved; expect_download waits longer for one.
            const saved = await downloads?.report(a.expect_download === true ? 5_000 : change || newTab ? 0 : 300, 30_000, a.expect_download === true) ?? '';
            const notes = [change, newTab, saved].filter(Boolean).join(' ');
            if (notes) result = { ...result, text: `${result.text} ${notes}` };
          }
        } finally { watch.stop(); downloads?.stop(); }
        break;
      }
      case 'click_sequence': {
        // One approval for the whole batch, then one injected call that clicks fast: no cursor, no settle waits.
        const sequence = parseClickSequence(a);
        if (typeof sequence === 'string') { result = { ok: false, text: sequence }; break; }
        if (!approveSubmit) { result = { ok: false, text: 'click_sequence is only available to outside callers (it needs the user\'s approval in the Comma panel).' }; break; }
        const tabId = await ensureTab(context);
        // Timers in a background tab are throttled; mark the page active so the 100 ms polling keeps up.
        await wakePage(tabId).catch(() => undefined);
        const run = (max: number, budgetMs: number) => inPage(context, pageClickSequence as unknown as (...args: unknown[]) => PageResult, [sequence.steps, sequence.repeatUntilGone, max, sequence.waitMs, budgetMs]);
        const before = await run(0, 0);
        const firstCount = (() => { try { return (JSON.parse(before.text) as { remaining: number }).remaining; } catch { return -1; } })();
        if (firstCount === 0) { result = { ok: false, text: `Nothing on the page matches step 1 "${sequence.steps[0]!.label}" (${sequence.steps[0]!.match}). Use find with exact: true to see the labels as the page writes them.` }; break; }
        if (firstCount < 0) { result = before; break; }
        const label = sequenceApprovalLabel(sequence, hostOf((await browser.tabs.get(tabId)).url ?? ''));
        if (!await approveSubmit(label)) { result = notApproved(label); break; }
        // The approval may have taken a while: stay inside the bridge's 45 s.
        result = await run(sequence.max, Math.max(2_000, SEQUENCE_BUDGET_MS - (Date.now() - calledAt)));
        justActed.add(context.runId);
        break;
      }
      case 'select_option': {
        // Custom dropdowns (React-Select): open with a trusted click on the control, then pick.
        result = await selectOption(context, str('ref') || null, str('selector') || null, str('value'));
        break;
      }
      case 'fill_form': {
        result = await fillForm(context, Array.isArray(a.fields) ? a.fields as FormField[] : []);
        break;
      }
      case 'type': {
        if (!str('ref')) { result = { ok: false, text: 'type needs a ref (from read_page) of the field to type into.' }; break; }
        result = await typeTrusted(context, str('ref'), str('text'), a.clear !== false);
        break;
      }
      case 'form_input': {
        // Typing into a React-Select/combobox only searches; it never selects. Route to select_option.
        const role = (await inPage(context, pageRoleOf, [str('ref')])).text;
        if (role === 'combobox' && typeof a.value === 'string') { result = await selectOption(context, str('ref'), null, a.value); break; }
        result = await inPage(context, pageSetValue, [str('ref'), typeof a.value === 'boolean' ? a.value : String(a.value ?? ''), 'form', a.secret === true, true, str('expectHost'), str('secretKind')]);
        if (typeof a.value === 'string' && a.secret !== true) result = await retryIfRejected(context, str('ref'), a.value, result);
        break;
      }
      case 'key': {
        const keys = keysOf(a);
        const strokes = parseKeys(keys);
        if (typeof strokes === 'string') { result = { ok: false, text: strokes }; break; }
        const enter = strokes.some(isEnter);
        // Enter inside a form field submits the form, and in a message box it sends: same approval rule as a submit click.
        if (enter && ((await inPage(context, pageEnterSubmits, [])).ok || (await inPage(context, pageMessageBox, [null])).ok)) {
          if (!approveSubmit) { result = { ok: false, text: 'Refused: Enter here would submit the form. Click the submit button with intent "submit" instead.' }; break; }
          if (!await approveSubmit('Enter')) { result = notApproved('Enter'); break; }
        }
        const tabId = await ensureTab(context);
        const watch = watchForNewTabs({ id: tabId, windowId: (await browser.tabs.get(tabId)).windowId });
        try {
          result = await keyTrusted(context, keys);
          // Enter on a link or button can open a tab like a click does.
          if (result.ok && enter) {
            const newTab = await adoptOpenedTab(context, watch, 1_000);
            if (newTab) result = { ...result, text: `${result.text} ${newTab}` };
          }
        } finally { watch.stop(); }
        break;
      }
      case 'scroll': result = await scrollTrusted(context, a); break;
      case 'upload_resume': {
        const attached = await uploadInsteadOfPicker(context, str('ref'), a.replace === true);
        result = attached ?? await uploadResume(context, str('ref'));
        break;
      }
      case 'web_search': {
        // Background tab per engine (closed right after), so the user's current page is untouched.
        // DuckDuckGo, then Bing, then Brave: next when one gives under 3 results, a CAPTCHA page (never solved) or only off-topic ones.
        const query = str('query');
        const tried: string[] = [];
        let best: { engine: SearchEngine; results: { title: string; url: string; snippet: string }[] } | null = null;
        for (const engine of SEARCH_ENGINES) {
          tried.push(engine);
          const tabId = await createTab(engineSearchUrl(engine, query, str('freshness'), str('region')), { temp: true }).catch(() => null);
          if (tabId === null) continue;
          let parsed: { blocked: boolean; results: { title: string; url: string; snippet: string }[] } = { blocked: false, results: [] };
          try {
            await waitForLoad(tabId, 15_000);
            const [res] = await browser.scripting.executeScript({ target: { tabId }, func: pageSearchResults, args: [engine] });
            const text = (res?.result as PageResult | undefined)?.text;
            if (text) parsed = JSON.parse(text) as typeof parsed;
          } catch { /* this engine failed; try the next */ } finally { await browser.tabs.remove(tabId).catch(() => undefined); }
          if (parsed.blocked) { tried[tried.length - 1] = `${engine} (blocked)`; continue; }
          const relevant = parsed.results.filter(row => searchResultRelevant(query, row));
          if (relevant.length >= 3) { best = { engine, results: relevant }; break; }
          if (relevant.length > (best?.results.length ?? 0)) best = { engine, results: relevant };
        }
        result = best
          ? { ok: true, text: JSON.stringify(best.results.map(row => ({ ...row, engine: best!.engine }))) }
          : { ok: false, text: `No relevant results for "${query}" (engines tried: ${tried.join(', ')})` };
        break;
      }
      case 'x_read_timeline': {
        // Read-only, in the run's own tab: optionally navigate, then scroll and parse posts.
        // At most one read starts every 30 s, across all callers: a read that comes early waits its turn.
        if (!await xReadTurn(request.id)) { result = { ok: false, text: 'Too many X reads are waiting; try again in a minute.' }; break; }
        const url = str('url');
        if (url && !/^https:\/\/(www\.)?(x|twitter)\.com\//.test(url)) { result = { ok: false, text: 'x_read_timeline only opens x.com URLs.' }; break; }
        // One HTML fetch gives the newest few posts, no tab; asking for more depth (scrolls > 1) uses the tab.
        const scrolls = Math.floor(num('scrolls') ?? 4);
        // `fast_only` is for callers that must never cost the user a tab: a miss is an error, not a fallback.
        const fastOnly = a.fast_only === true;
        const fast = url && (scrolls <= 1 || fastOnly) ? await readTimelineViaHtml(url, scrolls) : null;
        if (fast) { result = { ok: true, text: JSON.stringify({ ...fast, via: 'html' }) }; break; }
        if (fastOnly) { result = { ok: false, text: fastOnlyFailure(url ? fastPathMiss() : 'no url to read') }; break; }
        // The reader's tab closes once it is read (never the user's own, a chosen or the focused tab): see closeWhenDone.
        const readTab = await ensureTab(context);
        try {
          if (url) {
            const tabId = await ensureTab(context);
            await browser.tabs.update(tabId, { url });
            await waitForLoad(tabId, 20_000);
            await sleep(3000);
          }
          await wakePage(await ensureTab(context)).catch(() => undefined);
          await waitForFeed(context);
          // Scroll, wait and collect from here: timers inside a background tab's page are throttled.
          // His home timeline is read deeper, for the format library: up to 30 scrolls, 200 posts or 3 minutes.
          const home = /^https:\/\/(www\.)?(x|twitter)\.com\/home\/?$/.test(url);
          // `max` asks for that many posts (up to 500): scroll as far as that takes, still one read at a time and within the time limit.
          const wanted = num('max') === null ? null : Math.min(500, Math.max(1, Math.floor(num('max')!)));
          const rounds = wanted !== null ? Math.min(60, Math.max(Math.floor(num('scrolls') ?? 0), Math.ceil(wanted / 4))) : Math.min(home ? 30 : 10, Math.max(0, Math.floor(num('scrolls') ?? 4)));
          const readUntil = Date.now() + (home ? 180_000 : 600_000);
          const maxPosts = wanted ?? (home ? 200 : Number.POSITIVE_INFINITY);
          type XRead = { page: string; captured_at: string; profile_followers: number | null; stopped_by_wall: boolean };
          type XPostRef = { id: string; views: number | null };
          const posts = new Map<string, XPostRef>();
          let last: XRead | null = null;
          let stale = 0;
          let failure: PageResult | null = null;
          for (let round = 0; round <= rounds && stale < 2 && posts.size < maxPosts && Date.now() < readUntil; round += 1) {
            const read = await inPage(context, pageXTimeline, [round > 0]);
            if (!read.ok) { failure = read; break; }
            const payload = JSON.parse(read.text) as XRead & { posts: XPostRef[] };
            last = payload;
            const before = posts.size;
            for (const post of payload.posts) {
              const previous = posts.get(post.id);
              if (!previous || (post.views ?? -1) >= (previous.views ?? -1)) posts.set(post.id, post);
            }
            if (payload.stopped_by_wall) break;
            stale = posts.size === before ? stale + 1 : 0;
            if (round < rounds) await sleep(1800 + Math.random() * 1200);
          }
          result = failure ?? (last
            ? { ok: true, text: JSON.stringify({ ...last, via: 'page', ...(url && fastPathMiss() ? { fast_path_miss: fastPathMiss() } : {}), posts: [...posts.values()].slice(0, wanted ?? undefined) }) }
            : { ok: false, text: 'Nothing could be read from this page.' });
        } finally { await closeWhenDone(context.runId, readTab).catch(() => false); }
        break;
      }
      case 'x_search': {
        // Read-only, no tab: one credentialed request to the search endpoint the x.com app itself uses (see x-search.ts).
        // It takes a turn in the same 30 s queue as every other X read.
        const query = str('query').trim();
        if (!query) { result = { ok: false, text: 'x_search needs a query.' }; break; }
        if (!await xReadTurn(request.id)) { result = { ok: false, text: 'Too many X reads are waiting; try again in a minute.' }; break; }
        const max = Math.min(200, Math.max(1, Math.floor(num('max') ?? 40)));
        try {
          result = { ok: true, text: JSON.stringify(await searchViaWeb(query, a.mode === 'top' ? 'top' : 'latest', max)) };
        } catch (error) {
          result = { ok: false, text: error instanceof SearchFailure ? `X search failed: ${error.message}` : `X search failed: ${error instanceof Error ? error.message : String(error)}` };
        }
        break;
      }
      case 'x_compose': {
        // Not routed through click/type, so it needs no allowed-sites grant or Allow once: it is the user's own
        // Post press, it only fills X's composer (never pressing a send control, which the page script refuses)
        // and leaves the tab in front, so the user reads the post and presses Post themselves. The one exception
        // is Asterick's autopilot (see grantFor): it may press Schedule 60+ minutes ahead, or Reply.
        const outcome = await composeOnX(context, a);
        result = { ok: true, text: JSON.stringify(outcome) };
        break;
      }
      case 'linkedin_search': {
        // One results page, in a background tab of the user's own browser, at most once every 45 s.
        const since = Date.now() - lastLinkedIn;
        if (since < 45_000) { result = { ok: false, text: `LinkedIn search is limited to one every 45 s (wait ${Math.ceil((45_000 - since) / 1000)} s).` }; break; }
        lastLinkedIn = Date.now();
        const hours = Math.min(720, Math.max(0.1, num('hours') ?? 24));
        const url = `https://www.linkedin.com/jobs/search/?${new URLSearchParams({ keywords: str('keywords'), location: str('location') || 'India', f_TPR: `r${Math.round(hours * 3600)}`, sortBy: 'DD' })}`;
        const tab = { id: await createTab(url, { temp: true }) };
        try {
          await waitForLoad(tab.id, 20_000);
          await sleep(2500);
          const [res] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: pageLinkedInJobs });
          result = (res?.result as PageResult | undefined) ?? { ok: false, text: 'Could not read the LinkedIn page (site access for linkedin.com may not be granted to the extension).' };
        } finally { await browser.tabs.remove(tab.id).catch(() => undefined); }
        break;
      }
      case 'download': {
        const url = str('url');
        // Outside callers may fetch only from sites the user allowed.
        if (context.runId.startsWith('caller:') && !await canActOn(url)) { result = { ok: false, text: `Refused: downloads are only allowed from sites you allowed in the Comma panel (not ${hostOf(url) || url}).` }; break; }
        result = await downloadUrl(url, context.runId.replace(/^caller:/, ''));
        break;
      }
      case 'video_frames': {
        const tabId = await ensureTab(context);
        const wasAttached = isAttached(tabId);
        type Seen = PageResult & { rect?: { x: number; y: number; width: number; height: number }; duration?: number };
        const look = (t: number | null) => inPage(context, pageVideo as unknown as (...args: unknown[]) => PageResult, [str('ref') || null, t]) as Promise<Seen>;
        try {
          await prepareTrustedInput(tabId);
          await wakePage(tabId).catch(() => undefined);
          const first = await look(null);
          if (!first.ok || !first.duration) { result = { ok: false, text: first.ok ? 'The video has no known length (a live stream?).' : first.text }; break; }
          const times = frameTimes({ count: num('count'), from: num('from'), to: num('to'), at: Array.isArray(a.at) ? a.at.filter((t): t is number => typeof t === 'number') : null }, first.duration);
          const [view] = await browser.scripting.executeScript({ target: { tabId }, func: () => ({ width: window.innerWidth, height: window.innerHeight }) });
          const viewport = view?.result as { width: number; height: number };
          let seen: Seen = first;
          const { images, at } = await captureFrames(times, async t => { seen = await look(t); return seen.ok; }, async () => {
            const clip = clipOfRect(seen.rect!, viewport);
            if (!clip) throw new Error('The video is not on screen.');
            return captureScreenshot(tabId, true, clip);
          });
          result = { ok: images.length > 0, text: JSON.stringify({ duration: Math.round(first.duration * 100) / 100, times: at }), images };
        } finally { if (!wasAttached) await detachNow(tabId); }
        break;
      }
      case 'gemini_web': result = await geminiWeb(context, a); break;
      case 'gemini_models': result = await geminiModels(context, a); break;
      case 'gemini_status': result = await geminiStatus(); break;
      case 'gemini_cancel': result = await geminiCancel(a); break;
      case 'gemini_health': result = await geminiHealthTool(context, a); break;
      case 'gemini_forget': result = await geminiForget(context, a); break;
      case 'gemini_snapshot': result = await geminiSnapshotTool(context); break;
      case 'gemini_reset': result = await geminiReset(context); break;
      case 'aistudio_health': result = await aistudioHealthTool(context, a); break;
      case 'aistudio_snapshot': result = await aistudioSnapshotTool(context, a); break;
      case 'aistudio_models': result = await aistudioModels(context, a); break;
      case 'aistudio_chat': result = await aistudioChat(context, a); break;
      case 'aistudio_cancel': result = await aistudioCancel(a, context.runId); break;
      case 'aistudio_status': result = await aistudioStatus(context.runId); break;
      case 'aistudio_forget': result = await aistudioForget(context, a); break;
      case 'aistudio_reset': result = await aistudioReset(context); break;
      case 'aistudio_build': case 'aistudio_build_status': case 'aistudio_export': result = notBuilt(request.tool); break;
      case 'focus_tab': {
        // Only when a human is needed (CAPTCHA, approval, login): bring this run's tab to the front.
        result = (await focusRunTab(context.runId)) ? { ok: true, text: 'Tab is in front.' } : { ok: false, text: 'No tab to show.' };
        break;
      }
      case 'wait': {
        const seconds = Math.min(10, Math.max(0, num('seconds') ?? 1));
        // Right after a click/navigation with nothing loading, waiting achieves nothing: say so, and cap the sleep.
        const pointless = justActed.delete(context.runId) && !(await pageIsBusy(context));
        await sleep((pointless ? Math.min(1, seconds) : seconds) * 1000);
        result = { ok: true, text: pointless ? 'Not needed: clicks and read_page already wait for loading.' : 'Waited.' };
        break;
      }
      default: result = { ok: false, text: `Tool ${request.tool} is not supported by this extension version.` };
    }
  } catch (error) {
    result = { ok: false, text: `Extension error: ${error instanceof Error ? error.message : String(error)}` };
  }
  // A tab of the caller's that was found gone and opened again is said once, in words (never inside a JSON reply).
  if (!/^\s*[[{]/.test(result.text)) { const note = takeReopenNote(context.runId); if (note) result = { ...result, text: `${result.text}\n${note}` }; }
  return { kind: 'result', id: request.id, ok: result.ok, text: result.text, ...(result.image ? { image: result.image } : {}), ...(result.images ? { images: result.images } : {}) };
}
