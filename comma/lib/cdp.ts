/**
 * Trusted input via the Chrome DevTools Protocol (chrome.debugger), like Claude in Chrome.
 * Some widgets (React-Select, custom dropdowns, file pickers) ignore synthetic DOM events
 * and only react to real (isTrusted) input. While attached, the browser shows a
 * "started debugging this browser" bar; we detach after a short idle period.
 * Everything is per tab (attach state, idle timer), so parallel runs in separate tabs never
 * share it. CDP works on background tabs, so agent tabs never need to be brought to the front.
 */
import { parseStroke, type Stroke } from './keys';
import type { Clip } from './shots';

const attached = new Set<number>();
const idleTimers = new Map<number, ReturnType<typeof setTimeout>>();
const IDLE_DETACH_MS = 90_000;

chrome.debugger.onDetach.addListener(source => {
  if (source.tabId === undefined) return;
  attached.delete(source.tabId);
  const timer = idleTimers.get(source.tabId);
  if (timer) clearTimeout(timer);
  idleTimers.delete(source.tabId);
});

async function ensureAttached(tabId: number) {
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, '1.3');
    attached.add(tabId);
    // A background tab would otherwise think it is not focused and pause timers/animations.
    await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
    // Needed to be told when the page asks to open a window (see windowOpenRequests).
    await chrome.debugger.sendCommand({ tabId }, 'Page.enable', {}).catch(() => undefined);
  }
  const previous = idleTimers.get(tabId);
  if (previous) clearTimeout(previous);
  idleTimers.set(tabId, setTimeout(() => { void chrome.debugger.detach({ tabId }).catch(() => undefined); attached.delete(tabId); idleTimers.delete(tabId); }, IDLE_DETACH_MS));
}

export const isAttached = (tabId: number) => attached.has(tabId);

/**
 * Chrome freezes pages in background tabs after a few minutes, and script injection into a frozen
 * page waits until it thaws. Mark the page active so reads of a background tab return promptly.
 */
export async function wakePage(tabId: number) {
  if (!cdpAvailable()) return;
  await ensureAttached(tabId);
  await chrome.debugger.sendCommand({ tabId }, 'Page.setWebLifecycleState', { state: 'active' }).catch(() => undefined);
}

/**
 * Addresses a tab's page asked to open in a new window or tab, newest last. The browser blocks
 * these requests for background tabs, so the click handler opens the address itself.
 */
const windowOpenRequests = new Map<number, Array<{ url: string; at: number }>>();
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method !== 'Page.windowOpen' || source.tabId === undefined) return;
  const url = String((params as { url?: string } | undefined)?.url ?? '');
  if (!/^https?:/i.test(url)) return;
  const list = windowOpenRequests.get(source.tabId) ?? [];
  list.push({ url, at: Date.now() });
  windowOpenRequests.set(source.tabId, list.slice(-5));
});
/** The address the page asked to open since `sinceMs` (a timestamp), if any. */
export const requestedWindowSince = (tabId: number, sinceMs: number) => windowOpenRequests.get(tabId)?.filter(item => item.at >= sinceMs).at(-1)?.url ?? null;

/**
 * Attach BEFORE measuring where to click. Attaching makes the browser show its "debugging this
 * browser" bar, which shrinks the page: anything pinned to the bottom (a chat Send button, a
 * sticky Submit) moves, and a position measured earlier would miss it.
 */
export async function prepareTrustedInput(tabId: number) {
  const wasAttached = attached.has(tabId);
  await ensureAttached(tabId);
  if (!wasAttached) await new Promise(resolve => setTimeout(resolve, 400));
}

const send = (tabId: number, method: string, params: Record<string, unknown>) => chrome.debugger.sendCommand({ tabId }, method, params);

/** Real mouse click at CSS-pixel viewport coordinates. */
export async function trustedClick(tabId: number, x: number, y: number) {
  await ensureAttached(tabId);
  await send(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

/** Real text input into the focused element (fires the events frameworks expect). */
export async function trustedType(tabId: number, text: string) {
  await ensureAttached(tabId);
  await send(tabId, 'Input.insertText', { text });
}

/** Real key press (with modifiers and the text it types) in the focused element. */
export async function trustedKey(tabId: number, key: string | Stroke) {
  await ensureAttached(tabId);
  const stroke = typeof key === 'string' ? parseStroke(key) : key;
  if (typeof stroke === 'string') throw new Error(stroke);
  const base = { modifiers: stroke.modifiers, key: stroke.key, code: stroke.code, windowsVirtualKeyCode: stroke.keyCode, nativeVirtualKeyCode: stroke.keyCode };
  await send(tabId, 'Input.dispatchKeyEvent', { type: stroke.text ? 'keyDown' : 'rawKeyDown', ...base, ...(stroke.text ? { text: stroke.text, unmodifiedText: stroke.text } : {}), ...(stroke.commands ? { commands: stroke.commands } : {}) });
  await send(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

/** Real mouse wheel at CSS-pixel viewport coordinates: scrolls whatever scrollable pane is under the point. */
export async function trustedWheel(tabId: number, x: number, y: number, deltaY: number, deltaX = 0) {
  await ensureAttached(tabId);
  await send(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send(tabId, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY });
}

/** Detach at once (after a one-off screenshot or video capture), unless the page needs the debugger for more. */
export async function detachNow(tabId: number) {
  const timer = idleTimers.get(tabId);
  if (timer) clearTimeout(timer);
  idleTimers.delete(tabId);
  attached.delete(tabId);
  await chrome.debugger.detach({ tabId }).catch(() => undefined);
}

/**
 * Closes a tab even when its page asks "Leave site?" (a composer holding a post does). Closing waits
 * for the user's answer to that prompt, so the debugger answers it: the tab is being thrown away.
 */
export async function closeTab(tabId: number) {
  await ensureAttached(tabId);
  const leave = (source: chrome.debugger.Debuggee, method: string) => {
    if (source.tabId === tabId && method === 'Page.javascriptDialogOpening') void send(tabId, 'Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined);
  };
  chrome.debugger.onEvent.addListener(leave);
  try { await chrome.tabs.remove(tabId); } finally { chrome.debugger.onEvent.removeListener(leave); }
}

export function cdpAvailable() { return typeof chrome !== 'undefined' && Boolean(chrome.debugger); }

/**
 * JPEG screenshot of a tab's viewport as a data URL. Unlike tabs.captureVisibleTab this works
 * for background tabs. With `extendIdle: false` it never attaches or resets the detach timer
 * (used by the passive live view, which must not keep the debugging bar alive).
 */
export async function captureScreenshot(tabId: number, extendIdle = true, clip?: Clip): Promise<string> {
  if (extendIdle) await ensureAttached(tabId);
  const result = await send(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: clip ? 80 : 60, ...(clip ? { clip } : {}) }) as { data: string };
  return `data:image/jpeg;base64,${result.data}`;
}
