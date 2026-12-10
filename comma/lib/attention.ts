import { browser } from 'wxt/browser';
import { readCallers, lookOf } from './callers';
import { fetchInteractions, type Interaction } from './engine';
import { describeRequest, readRequests, REQUESTS_KEY, waitingOnUser } from './requests';

/** The toolbar badge and the OS notification: what needs the user while the panel is closed. */
const ENGINE_POLL_MS = 5_000;
const NOTIFIED_KEY = 'commaNotified';
const NOTIFIED_KEEP = 100;

let engineItems: Interaction[] = [];
let polledAt = 0;

const panelIsOpen = async () => (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).length > 0;

/** Update the badge, and notify about anything new when no panel is open. Asks the engine at most every 5 s. */
export async function refreshAttention() {
  if (Date.now() - polledAt >= ENGINE_POLL_MS) {
    polledAt = Date.now();
    engineItems = await fetchInteractions().catch(() => []);
  }
  const requests = waitingOnUser(await readRequests(), Date.now());
  const total = requests.length + engineItems.length;
  await browser.action.setBadgeText({ text: total ? String(total) : '' });
  await browser.action.setBadgeBackgroundColor({ color: '#f59e0b' });

  const notified = ((await browser.storage.session.get(NOTIFIED_KEY))[NOTIFIED_KEY] ?? []) as string[];
  const items: Array<{ id: string; owner: string; prompt: (name: string) => string }> = [
    ...requests.map(request => ({ id: request.id, owner: request.owner, prompt: (name: string) => describeRequest(request, name).prompt })),
    ...engineItems.map(item => ({ id: item.id, owner: item.runId, prompt: () => item.prompt })),
  ];
  const fresh = items.filter(item => !notified.includes(item.id));
  if (!fresh.length) return;
  await browser.storage.session.set({ [NOTIFIED_KEY]: [...notified, ...fresh.map(item => item.id)].slice(-NOTIFIED_KEEP) });
  if (await panelIsOpen()) return;
  const callers = await readCallers();
  for (const item of fresh) {
    const name = lookOf(item.owner, callers[item.owner]).name;
    await browser.notifications.create(item.id, { type: 'basic', iconUrl: chrome.runtime.getURL('icon-128.png'), title: 'Comma needs you', message: `${name}: ${item.prompt(name).slice(0, 100)}` });
  }
}

/** Keep the badge right when a request appears or is answered, without asking the engine again. */
export function watchRequests() {
  browser.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[REQUESTS_KEY]) void refreshAttention().catch(() => undefined); });
}
