import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { HISTORY_KEY, NOW_KEY, readHistory, readLive, readSeen, SEEN_KEY } from '../../lib/activity';
import { listTabs, STORE_KEY } from '../../lib/agent-tabs';
import { listAllowedSites, SITES_KEY } from '../../lib/allowed-sites';
import { BRIDGE_KEY, readBridge } from '../../lib/bridge-state';
import { CALLERS_KEY, readCallers } from '../../lib/callers';
import { CONTROL_KEY, readControl } from '../../lib/control';
import { fetchInteractions, fetchRuns, type Interaction, type RunSummary } from '../../lib/engine';
import { readRequests, REQUESTS_KEY } from '../../lib/requests';
import { readRunLabels, readRunMode, RUN_LABELS_KEY, RUN_MODE_KEY } from '../../lib/run-start';
import { watchStorage } from '../../lib/watch';

/** A value kept in extension storage: undefined until the first read, then re-read whenever those keys change. */
function useStored<T>(read: () => Promise<T>, keys: string[]): T | undefined {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    const refresh = () => void read().then(setValue);
    refresh();
    return watchStorage(keys, refresh);
  }, []);
  return value;
}

export const useBridge = () => useStored(readBridge, [BRIDGE_KEY]);
export const useControl = () => useStored(readControl, [CONTROL_KEY]);
export const useCallers = () => useStored(readCallers, [CALLERS_KEY]);
export const useRequests = () => useStored(readRequests, [REQUESTS_KEY]);
export const useRunLabels = () => useStored(readRunLabels, [RUN_LABELS_KEY]);
export const useRunMode = () => useStored(readRunMode, [RUN_MODE_KEY]);
export const useAllowedSites = () => useStored(listAllowedSites, [SITES_KEY]);
export const useActivity = () => useStored(async () => ({ live: await readLive(), history: await readHistory(), seen: await readSeen() }), [NOW_KEY, HISTORY_KEY, SEEN_KEY]);

export function useAgentTabs() {
  const [tabs, setTabs] = useState<Awaited<ReturnType<typeof listTabs>>>([]);
  useEffect(() => {
    const refresh = () => void listTabs().then(setTabs);
    refresh();
    browser.tabs.onCreated.addListener(refresh);
    browser.tabs.onRemoved.addListener(refresh);
    const stop = watchStorage([STORE_KEY], refresh);
    return () => { browser.tabs.onCreated.removeListener(refresh); browser.tabs.onRemoved.removeListener(refresh); stop(); };
  }, []);
  return tabs;
}

/** The clock, once a second: ages, countdowns and the 60 s linger all read from it. */
export function useNow() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  return now;
}

/** What the engine knows: questions waiting for the user and the runs it started. Silent while the bridge is not connected. */
export function useEngine(connected: boolean) {
  const [interactions, setInteractions] = useState<Interaction[]>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  useEffect(() => {
    if (!connected) { setInteractions([]); setRuns([]); return; }
    const poll = <T,>(fetch: () => Promise<T>, set: (value: T) => void, every: number) => {
      const tick = () => void fetch().then(set).catch(() => undefined);
      tick();
      const id = setInterval(tick, every);
      return () => clearInterval(id);
    };
    const stops = [poll(fetchInteractions, setInteractions, 1500), poll(fetchRuns, setRuns, 5000)];
    return () => stops.forEach(stop => stop());
  }, [connected]);
  return {
    interactions, runs,
    answered: (id: string) => setInteractions(list => list.filter(item => item.id !== id)),
    /** Show a run the user just started without waiting for the next poll. */
    started: (run: RunSummary) => setRuns(list => [run, ...list.filter(item => item.id !== run.id)]),
  };
}

export type ActiveTab = { id?: number; url: string };

/** The active tab of the focused window, kept current by tab events. */
export function useActiveTab(): ActiveTab {
  const [tab, setTab] = useState<ActiveTab>({ url: '' });
  useEffect(() => {
    const refresh = () => void browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([active]) => setTab({ ...(active?.id === undefined ? {} : { id: active.id }), url: active?.url ?? '' }));
    refresh();
    browser.tabs.onActivated.addListener(refresh);
    browser.tabs.onUpdated.addListener(refresh);
    browser.windows.onFocusChanged.addListener(refresh);
    return () => { browser.tabs.onActivated.removeListener(refresh); browser.tabs.onUpdated.removeListener(refresh); browser.windows.onFocusChanged.removeListener(refresh); };
  }, []);
  return tab;
}

/** Has the user granted Comma access to every site? Needed to read pages. */
export function useSiteAccess() {
  const [granted, setGranted] = useState(true);
  useEffect(() => {
    const refresh = () => void browser.permissions.contains({ origins: ['<all_urls>'] }).then(setGranted);
    refresh();
    browser.permissions.onAdded.addListener(refresh);
    browser.permissions.onRemoved.addListener(refresh);
    return () => { browser.permissions.onAdded.removeListener(refresh); browser.permissions.onRemoved.removeListener(refresh); };
  }, []);
  return granted;
}

/** Is the panel on screen? A hidden panel should not refresh previews. */
export function usePageVisible() {
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}
