import { BROWSER_UA } from './http.js';
import type { FetchLike } from './public-feeds.js';

export type SearchHit = { title: string; url: string; snippet: string; engine: string };
export type SearchOptions = { searxngUrl?: string; braveApiKey?: string; freshness?: 'day' | 'week' | 'month'; country?: string };

const decode = (value: string) => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const text = (value: string) => decode(value.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** Free: DuckDuckGo's HTML endpoint. Needs a real browser UA; keep volume low. */
export async function searchDuckDuckGo(query: string, request: FetchLike = fetch, options: SearchOptions = {}): Promise<SearchHit[]> {
  const params = new URLSearchParams({ q: query });
  if (options.freshness) params.set('df', options.freshness[0] ?? 'w');
  // English results: India's English region for Indian searches, else us-en (no region lets other languages in).
  params.set('kl', options.country?.toLowerCase() === 'in' ? 'in-en' : 'us-en');
  const response = await request(`https://html.duckduckgo.com/html/?${params}`, { headers: { 'User-Agent': BROWSER_UA } });
  if (response.status === 202) throw new Error('DuckDuckGo challenge blocked direct fetch (HTTP 202)');
  if (!response.ok) throw new Error(`DuckDuckGo HTTP ${response.status ?? '?'}`);
  const html = await response.text();
  if (/anomaly-modal|cc=botnet|captcha/i.test(html) && !html.includes('class="result__body"')) {
    throw new Error('DuckDuckGo challenge blocked direct fetch');
  }
  const hits: SearchHit[] = [];
  const blocks = html.split('class="result__body"').slice(1);
  for (const block of blocks) {
    const link = block.match(/class="result__a" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link?.[1]) continue;
    let url = decode(link[1]);
    if (url.startsWith('//')) url = `https:${url}`;
    try { const parsed = new URL(url); url = parsed.searchParams.get('uddg') ?? url; } catch { continue; }
    if (url.includes('duckduckgo.com/y.js')) continue; // ads
    const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? '';
    hits.push({ title: text(link[2] ?? ''), url, snippet: text(snippet), engine: 'duckduckgo' });
  }
  return hits;
}

/** Free if self-hosted: SearXNG JSON API (enable `json` in settings.yml formats). */
export async function searchSearxng(query: string, baseUrl: string, request: FetchLike = fetch, options: SearchOptions = {}): Promise<SearchHit[]> {
  const params = new URLSearchParams({ q: query, format: 'json', language: 'en' });
  if (options.freshness) params.set('time_range', options.freshness);
  const response = await request(`${baseUrl.replace(/\/$/, '')}/search?${params}`);
  if (!response.ok) throw new Error(`SearXNG HTTP ${response.status ?? '?'}`);
  const data = await response.json() as { results?: Array<{ title?: string; url?: string; content?: string; engine?: string }> };
  return (data.results ?? []).filter(item => item.url).map(item => ({ title: item.title ?? '', url: item.url ?? '', snippet: item.content ?? '', engine: `searxng:${item.engine ?? ''}` }));
}

/** Paid (has a small monthly free credit): Brave Search API. */
export async function searchBrave(query: string, apiKey: string, request: FetchLike = fetch, options: SearchOptions = {}): Promise<SearchHit[]> {
  const params = new URLSearchParams({ q: query, count: '20' });
  if (options.freshness) params.set('freshness', { day: 'pd', week: 'pw', month: 'pm' }[options.freshness]);
  if (options.country) params.set('country', options.country.toLowerCase());
  const response = await request(`https://api.search.brave.com/res/v1/web/search?${params}`, { headers: { 'X-Subscription-Token': apiKey, Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Brave HTTP ${response.status ?? '?'}`);
  const data = await response.json() as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
  return (data.web?.results ?? []).map(item => ({ title: text(item.title ?? ''), url: item.url ?? '', snippet: text(item.description ?? ''), engine: 'brave' }));
}

/** Try free engines first, then paid ones; never throw if at least one engine answers. */
export async function webSearch(query: string, request: FetchLike = fetch, options: SearchOptions = {}): Promise<SearchHit[]> {
  const errors: string[] = [];
  const engines: Array<() => Promise<SearchHit[]>> = [];
  if (options.searxngUrl) engines.push(() => searchSearxng(query, options.searxngUrl as string, request, options));
  engines.push(() => searchDuckDuckGo(query, request, options));
  if (options.braveApiKey) engines.push(() => searchBrave(query, options.braveApiKey as string, request, options));
  for (const engine of engines) {
    try {
      const hits = await engine();
      if (hits.length) return hits;
    } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
  }
  if (errors.length === engines.length) throw new Error(`All search engines failed: ${errors.join('; ')}`);
  return [];
}

/** Plain-HTTP page fetch → readable text. Free; no JS rendering (use the extension for SPAs). */
export async function fetchPageText(url: string, request: FetchLike = fetch, maxChars = 12_000): Promise<string> {
  const response = await request(url, { headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status ?? '?'} for ${url}`);
  const raw = await response.text();
  const body = raw.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|li|h\d|tr|br)>/gi, '\n').replace(/<[^>]+>/g, ' ');
  return decode(body).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, maxChars);
}
