/** Minimal fetch contract so every source can be tested with a fake. */
export type HttpResponse = { ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> };
export type Http = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<HttpResponse>;

export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const defaultHttp: Http = async (url, init) => {
  const response = await fetch(url, { ...init, headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json, text/html;q=0.9', ...(init?.headers ?? {}) } });
  return response;
};

export type UnknownRecord = Record<string, unknown>;
export const asRecord = (value: unknown): UnknownRecord => typeof value === 'object' && value !== null ? value as UnknownRecord : {};
export const asString = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
export const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const toIso = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? new Date(value) : new Date(asString(value));
  return Number.isNaN(parsed.valueOf()) ? null : parsed.toISOString();
};
export const canonicalUrl = (value: string): string | null => {
  try {
    const url = new URL(value);
    // Feed URLs end up as <a href> in the web app: never accept javascript:/data: etc.
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|gh_src|source|ref|lever-source)/i.test(key)) url.searchParams.delete(key);
    url.hash = '';
    return url.toString();
  } catch { return null; }
};
export const stripHtml = (value: string): string => value
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/(p|li|div|h\d)>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

/** Run async work with bounded concurrency (be polite to public endpoints). */
export async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await worker(items[index] as T); }
  }));
  return results;
}
