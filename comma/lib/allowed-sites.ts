import { browser } from 'wxt/browser';
import { isInternalTestOrUiUrl } from './agent-tabs';
import { isOwnWorkbench } from './message-box';
import { autoDownloadHosts, setAutoDownloads } from './downloads';
import { closeSiteRequests } from './requests';

// Sites where an outside caller (Asterick or another AI, through /v1/comma/call) may click and type. Only the side panel writes this list,
// and it is kept in extension storage, so nothing that talks to the API can grant itself access.

/** host -> expiry time in ms, or null for no expiry. */
export type AllowedSites = Record<string, number | null>;

export const SITES_KEY = 'commaAllowedSites';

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
  await closeSiteRequests(host);
}

export async function removeSite(host: string) {
  const sites = await listAllowedSites();
  delete sites[host];
  await browser.storage.local.set({ [SITES_KEY]: sites });
  // The "download several files" permission goes with the site.
  if ((await autoDownloadHosts(browser.storage.local)).includes(host)) await setAutoDownloads(browser.storage.local, host, false).catch(() => undefined);
}

export async function canActOn(url: string): Promise<boolean> {
  if (isInternalTestOrUiUrl(url) || isOwnWorkbench(url)) return true;
  const host = hostOf(url);
  return host !== '' && host in await listAllowedSites();
}
