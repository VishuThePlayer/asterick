import { browser } from 'wxt/browser';
import { isInternalTestOrUiUrl } from './agent-tabs';

// Sites where an outside caller (Asterick or another AI, through /v1/comma/call) may click and type. Only the side panel writes this list,
// and it is kept in extension storage, so nothing that talks to the API can grant itself access.

/** host -> expiry time in ms, or null for no expiry. */
export type AllowedSites = Record<string, number | null>;
export type ActionLogEntry = { at: number; tool: string; host: string; ok: boolean; text: string };

const SITES_KEY = 'applyerAllowedSites';
const LOG_KEY = 'applyerActionLog';
const LOG_SIZE = 200;

/** The host of an https URL, or '' for anything that can't be allowed. */
export function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.host : '';
  } catch { return ''; }
}

export async function listAllowedSites(): Promise<AllowedSites> {
  const sites = ((await browser.storage.local.get(SITES_KEY))[SITES_KEY] ?? {}) as AllowedSites;
  return Object.fromEntries(Object.entries(sites).filter(([, until]) => until === null || until > Date.now()));
}

export async function allowSite(host: string, minutes: number | null) {
  const until = minutes === null ? null : Date.now() + minutes * 60_000;
  await browser.storage.local.set({ [SITES_KEY]: { ...await listAllowedSites(), [host]: until } });
}

export async function removeSite(host: string) {
  const sites = await listAllowedSites();
  delete sites[host];
  await browser.storage.local.set({ [SITES_KEY]: sites });
}

export async function canActOn(url: string): Promise<boolean> {
  if (isInternalTestOrUiUrl(url)) return true;
  const host = hostOf(url);
  return host !== '' && host in await listAllowedSites();
}

export async function readActionLog(): Promise<ActionLogEntry[]> {
  return ((await browser.storage.local.get(LOG_KEY))[LOG_KEY] ?? []) as ActionLogEntry[];
}

export async function logAction(entry: ActionLogEntry) {
  await browser.storage.local.set({ [LOG_KEY]: [entry, ...await readActionLog()].slice(0, LOG_SIZE) });
}
