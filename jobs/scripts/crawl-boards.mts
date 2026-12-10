/**
 * Free company discovery from Common Crawl's public URL index: every board URL it has
 * crawled on Greenhouse/Lever/Ashby. Writes data/datasets/cc.json, which
 * import-boards.mts then probes for India jobs. Run: pnpm tsx scripts/crawl-boards.mts
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const hosts: Array<{ host: string; ats: 'greenhouse' | 'lever' | 'ashby' | 'keka' }> = [
  { host: '*.keka.com', ats: 'keka' },
  { host: 'jobs.ashbyhq.com', ats: 'ashby' },
  { host: 'jobs.lever.co', ats: 'lever' },
  { host: 'job-boards.greenhouse.io', ats: 'greenhouse' },
  { host: 'boards.greenhouse.io', ats: 'greenhouse' },
];
const SKIP = new Set(['embed', 'api', 'v1', 'robots.txt', 'favicon.ico', 'sitemap.xml', 'static', 'assets']);
const collections = await (await fetch('https://index.commoncrawl.org/collinfo.json')).json() as Array<{ id: string }>;
const found = new Map<string, { ats: string; slug: string; company: string }>();

for (const crawl of collections.slice(0, 2).map(item => item.id)) {
  for (const { host, ats } of hosts) {
    const base = host.startsWith('*.')
      ? `https://index.commoncrawl.org/${crawl}-index?url=${host.slice(2)}&matchType=domain&output=json&fl=url`
      : `https://index.commoncrawl.org/${crawl}-index?url=${host}/*&output=json&fl=url`;
    let pages = 1;
    try { pages = ((await (await fetch(`${base}&showNumPages=true`)).json()) as { pages: number }).pages; } catch { continue; }
    for (let page = 0; page < Math.min(pages, 40); page++) {
      let text = '';
      for (let attempt = 0; attempt < 3 && !text; attempt++) {
        try { const response = await fetch(`${base}&page=${page}`); if (response.ok) text = await response.text(); else await new Promise(r => setTimeout(r, 5000)); }
        catch { await new Promise(r => setTimeout(r, 5000)); }
      }
      for (const line of text.split('\n')) {
        try {
          const url = new URL((JSON.parse(line) as { url: string }).url);
          const slug = ats === 'keka'
            ? (url.pathname.startsWith('/careers') ? url.hostname.split('.')[0] ?? '' : '')
            : decodeURIComponent(url.pathname.split('/')[1] ?? '').toLowerCase();
          if (!slug || SKIP.has(slug) || (ats === 'keka' && ['app', 'www', 'help', 'blog', 'cdn'].includes(slug)) || !/^[a-z0-9][a-z0-9._-]{1,60}$/.test(slug)) continue;
          found.set(`${ats}:${slug}`, { ats, slug, company: slug });
        } catch { /* skip */ }
      }
      console.log(`${crawl} ${host} page ${page + 1}/${pages}: ${found.size} unique boards so far`);
      await new Promise(r => setTimeout(r, 800)); // be polite to the index server
    }
  }
}
const dir = resolve(import.meta.dirname, '..', 'data', 'datasets');
await mkdir(dir, { recursive: true });
await writeFile(resolve(dir, 'cc.json'), JSON.stringify([...found.values()], null, 1));
console.log(`wrote ${found.size} boards to data/datasets/cc.json`);
