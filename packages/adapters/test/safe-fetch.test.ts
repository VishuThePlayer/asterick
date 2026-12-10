import { describe, expect, it } from 'vitest';
import { assertPublicUrl, isPrivateAddress, publicOnlyFetch } from '../src/index.js';

const resolver = (map: Record<string, string[]>) => async (host: string) => map[host] ?? ['93.184.216.34'];

describe('SSRF guard', () => {
  it('classifies private and loopback addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.16.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', '::ffff:127.0.0.1', '100.64.0.1']) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('blocks localhost, numeric loopback forms and private DNS answers', async () => {
    const resolve = resolver({ 'internal.corp.com': ['10.0.0.5'] });
    await expect(assertPublicUrl('http://localhost:8787/v1/vault', resolve)).rejects.toThrow();
    await expect(assertPublicUrl('http://2130706433/', resolve)).rejects.toThrow();
    await expect(assertPublicUrl('http://[::1]:11434/', resolve)).rejects.toThrow();
    await expect(assertPublicUrl('file:///etc/passwd', resolve)).rejects.toThrow();
    await expect(assertPublicUrl('https://internal.corp.com/', resolve)).rejects.toThrow();
    await expect(assertPublicUrl('https://careers.example.com/', resolve)).resolves.toBeInstanceOf(URL);
  });

  it('re-checks redirect targets', async () => {
    const base = (async (url: string) => url.startsWith('https://public.example.com')
      ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8787/v1/settings' } })
      : new Response('secret')) as unknown as typeof fetch;
    const guarded = publicOnlyFetch(base, resolver({}));
    await expect(guarded('https://public.example.com/jobs')).rejects.toThrow(/private|loopback|Blocked/);
  });
});

describe('canonicalUrl', () => {
  it('rejects non-http(s) schemes from feeds (they become <a href> in the UI)', async () => {
    const { canonicalUrl } = await import('../src/index.js');
    expect(canonicalUrl('javascript:alert(document.domain)')).toBeNull();
    expect(canonicalUrl('data:text/html,<script>1</script>')).toBeNull();
    expect(canonicalUrl('https://boards.greenhouse.io/acme/jobs/1?gh_src=x')).toBe('https://boards.greenhouse.io/acme/jobs/1');
  });
});
