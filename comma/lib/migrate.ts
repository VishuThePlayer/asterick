import { browser } from 'wxt/browser';

/**
 * Before version 0.5.0 the extension kept its settings under the old product name. These are the
 * stored keys that moved, and the keys that were dropped. The tabs the agent works in and the sites
 * you allowed are kept; nothing is asked of you.
 */
const MOVED_KEYS: Record<string, string> = {
  applyerAgentTabs: 'commaAgentTabs',
  applyerAllowedSites: 'commaAllowedSites',
};
const DROPPED_KEYS = ['applyerActionLog'];
const OLD_SESSION_KEY = 'applyerBridge';
const OLD_ALARM = 'applyer-bridge';

let done: Promise<void> | null = null;

/** Moves the old keys to the new ones, once per start. Safe to call from every reader: later calls wait for the first. */
export function migrateOldKeys(): Promise<void> {
  done ??= move();
  return done;
}

async function move(): Promise<void> {
  const oldKeys = [...Object.keys(MOVED_KEYS), ...DROPPED_KEYS];
  const old = await browser.storage.local.get(oldKeys);
  const present = Object.keys(old);
  if (present.length > 0) {
    const existing = await browser.storage.local.get(Object.values(MOVED_KEYS));
    // A value already saved under the new key is newer, so it wins.
    const copy = Object.fromEntries(
      Object.entries(MOVED_KEYS).flatMap(([from, to]) => (from in old && !(to in existing) ? [[to, old[from]]] : [])),
    );
    if (Object.keys(copy).length > 0) await browser.storage.local.set(copy);
    await browser.storage.local.remove(present);
  }
  // Only the connection state lived in session storage, and it is rewritten at once. The alarm
  // outlives the browser, so the old one is cleared and the background script makes the new one.
  await browser.storage.session.remove(OLD_SESSION_KEY);
  await browser.alarms.clear(OLD_ALARM);
}
