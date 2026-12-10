import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { FetchLike } from './public-feeds.js';

/**
 * SSRF guard for URLs the LLM (or a web page it read) can choose: fetch_page / add_company.
 * The API runs on the user's machine, so an unguarded fetch could read 127.0.0.1 services
 * (this API, Ollama, router admin pages, cloud metadata at 169.254.169.254, ...).
 * Note: resolve-then-fetch still has a DNS-rebinding window; this blocks the direct cases.
 */
export type HostResolver = (host: string) => Promise<string[]>;
const dnsResolve: HostResolver = async host => (await lookup(host, { all: true, verbatim: true })).map(item => item.address);

export function isPrivateAddress(ip: string): boolean {
  let address = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1]) address = mapped[1];
  if (isIP(address) === 4) {
    const [a = 0, b = 0] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (isIP(address) === 6) {
    return address === '::' || address === '::1' || /^f[cd]/.test(address) || /^fe[89ab]/.test(address) || /^ff/.test(address)
      || address.startsWith('::ffff:') || address.startsWith('64:ff9b:');
  }
  return true; // not an IP at all: refuse
}

export async function assertPublicUrl(value: string, resolveHost: HostResolver = dnsResolve): Promise<URL> {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`Invalid URL: ${value.slice(0, 100)}`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http(s) URLs can be fetched.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host)) throw new Error(`Blocked private host: ${host}`);
  const addresses = isIP(host) ? [host] : await resolveHost(host);
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new Error(`Blocked: ${host} points to a private/loopback address.`);
  return url;
}

/** fetch() that refuses private/loopback targets, re-checking every redirect hop. */
export function publicOnlyFetch(base: typeof fetch = fetch, resolveHost: HostResolver = dnsResolve, maxRedirects = 5): FetchLike {
  return async (input, init) => {
    let current = input;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      await assertPublicUrl(current, resolveHost);
      const response = await base(current, { ...init, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (!location) return response;
      current = new URL(location, current).toString();
    }
    throw new Error('Too many redirects.');
  };
}
