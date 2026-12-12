/**
 * Downloads started while a click runs, reported with the saved path. The browser API is passed in so a
 * test can drive it; the real one is chrome.downloads.
 */
type Item = { id: number; filename: string; state: string; totalBytes?: number; fileSize?: number; error?: string };
type Api = {
  onCreated: { addListener(fn: (item: Item) => void): void; removeListener(fn: (item: Item) => void): void };
  onChanged: { addListener(fn: (delta: { id: number; state?: { current?: string } }) => void): void; removeListener(fn: (delta: { id: number; state?: { current?: string } }) => void): void };
  search(query: { id: number }): Promise<Item[]>;
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const describe = (item: Item) => `Downloaded ${item.filename} (${item.fileSize ?? item.totalBytes ?? 0} bytes)`;

/** Start watching; `report` waits for a download to start (up to `startMs`), then to finish (up to `finishMs`). */
export function watchDownloads(api: Api = chrome.downloads as unknown as Api) {
  const started: number[] = [];
  const finished = new Set<number>();
  const onCreated = (item: Item) => { started.push(item.id); };
  const onChanged = (delta: { id: number; state?: { current?: string } }) => { if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') finished.add(delta.id); };
  api.onCreated.addListener(onCreated);
  api.onChanged.addListener(onChanged);
  const stop = () => { api.onCreated.removeListener(onCreated); api.onChanged.removeListener(onChanged); };
  return {
    stop,
    /** Text for the click's result, or '' when nothing started and `always` is off. */
    async report(startMs: number, finishMs: number, always = false): Promise<string> {
      for (const until = Date.now() + startMs; started.length === 0 && Date.now() < until;) await sleep(100);
      if (started.length === 0) return always ? 'No download started.' : '';
      for (const until = Date.now() + finishMs; Date.now() < until && !started.every(id => finished.has(id));) await sleep(100);
      const lines: string[] = [];
      for (const id of started) {
        const [item] = await api.search({ id });
        if (!item) continue;
        lines.push(item.state === 'complete' ? describe(item) : item.state === 'interrupted' ? `Download failed (${item.error ?? 'interrupted'}): ${item.filename || 'unnamed'}` : `Download still running: ${item.filename || 'unnamed'}`);
      }
      return lines.join('\n');
    },
  };
}

/** A file name for Downloads/comma/<client>/, from the URL's last path part. */
export function downloadName(url: string, client: string): string {
  const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '') || 'download';
  const safe = last.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 100);
  return `comma/${client.replace(/[^a-z0-9-]/gi, '_').slice(0, 40) || 'run'}/${safe}`;
}

/** Download an http(s) URL with the browser's own session and report where it landed. */
export async function downloadUrl(url: string, client: string): Promise<{ ok: boolean; text: string }> {
  if (!/^https?:\/\//i.test(url)) return { ok: false, text: 'Only http(s) URLs can be downloaded.' };
  const watch = watchDownloads();
  try {
    await chrome.downloads.download({ url, filename: downloadName(url, client), conflictAction: 'uniquify' });
    const text = await watch.report(5_000, 45_000, true);
    return { ok: text.startsWith('Downloaded'), text };
  } catch (error) {
    return { ok: false, text: `Download failed: ${error instanceof Error ? error.message : String(error)}` };
  } finally { watch.stop(); }
}

/** Per-host "download multiple files" permission, switched on from the side panel. */
const AUTO_KEY = 'commaAutoDownloads';
type Storage = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };

export async function autoDownloadHosts(storage: Storage): Promise<string[]> {
  return ((await storage.get(AUTO_KEY))[AUTO_KEY] as string[] | undefined) ?? [];
}

export async function setAutoDownloads(storage: Storage, host: string, on: boolean) {
  const hosts = (await autoDownloadHosts(storage)).filter(item => item !== host);
  await chrome.contentSettings.automaticDownloads.set({ primaryPattern: `https://${host}/*`, setting: on ? 'allow' : 'ask' });
  await storage.set({ [AUTO_KEY]: on ? [...hosts, host] : hosts });
}

/** Drop the permission of every host that is no longer allowed (removed, or its hour ran out). */
export async function syncAutoDownloads(storage: Storage, allowedHosts: string[]) {
  for (const host of await autoDownloadHosts(storage)) if (!allowedHosts.includes(host)) await setAutoDownloads(storage, host, false);
}
