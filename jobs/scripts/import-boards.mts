/**
 * Grow the company registry for free: merge public ATS board datasets, fetch every board
 * live, keep only boards that currently list jobs in India. Run: pnpm tsx scripts/import-boards.mts
 * Sources (see data/datasets): datakit457/ats-company-slugs, 7bshiup/ats-career-boards (CC BY 4.0),
 * gilmetdinov/ats-job-boards (MIT).
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CompanyBoard } from '../packages/shared/src/index.ts';
import { detectBoardFromUrl } from '../packages/adapters/src/detect.ts';
import { fetchBoard } from '../packages/adapters/src/public-feeds.ts';
import { matchesLocation } from '../packages/adapters/src/filters.ts';
import { mapLimit } from '../packages/adapters/src/http.ts';
import { seedCompanies } from '../packages/adapters/src/companies.ts';

const dir = resolve(import.meta.dirname, '..', 'data', 'datasets');
const SUPPORTED = new Set(['greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'recruitee', 'keka']);
const boards = new Map<string, CompanyBoard>();
const key = (b: CompanyBoard) => `${b.ats}:${b.token.toLowerCase()}:${b.site ?? ''}`;
const add = (b: CompanyBoard | null) => { if (b && SUPPORTED.has(b.ats) && b.token && !boards.has(key(b))) boards.set(key(b), b); };
const fromSlug = (ats: string, slug: string, name: string, url?: string): CompanyBoard | null => {
  if (url) { const found = detectBoardFromUrl(url); if (found?.token) return { name, tags: ['dataset'], ...found }; }
  if (!slug || ats === 'workday') return null;
  return { name, ats: ats as CompanyBoard['ats'], token: slug, tags: ['dataset'] };
};

const a = JSON.parse(await readFile(resolve(dir, 'a.json'), 'utf8')) as Array<{ company: string; ats: string; slug: string }>;
const b = JSON.parse(await readFile(resolve(dir, 'b.json'), 'utf8')) as Array<{ company: string; ats: string; slug: string; board_url?: string }>;
const c = (await readFile(resolve(dir, 'c.csv'), 'utf8')).split(/\r?\n/).slice(1).filter(Boolean).map(line => { const [platform, token, , board_url] = line.split(','); return { platform: platform ?? '', token: token ?? '', board_url: board_url ?? '' }; });
for (const row of a) add(fromSlug(row.ats, row.slug, row.company));
for (const row of b) add(fromSlug(row.ats, row.slug, row.company, row.board_url));
for (const row of c) add(fromSlug(row.platform, row.token, row.token, row.board_url));
try {
  const cc = JSON.parse(await readFile(resolve(dir, 'cc.json'), 'utf8')) as Array<{ ats: string; slug: string; company: string }>;
  for (const row of cc) add(fromSlug(row.ats, row.slug, row.company));
} catch { /* run scripts/crawl-boards.mts to add Common Crawl boards */ }
const known = new Set(seedCompanies.map(key));
const candidates = [...boards.values()].filter(item => !known.has(key(item)));
console.log(`datasets: ${boards.size} unique boards, ${candidates.length} not yet in the registry`);

let done = 0;
const kept: Array<CompanyBoard & { indiaJobs: number }> = [];
const out = resolve(import.meta.dirname, '..', 'packages', 'adapters', 'src', 'companies.india.json');
const save = () => writeFile(out, JSON.stringify([...kept].sort((x, y) => y.indiaJobs - x.indiaJobs).map(({ indiaJobs: _n, ...rest }) => rest), null, 1));
// Workday boards are serialized (shared rate limit), so probe them last.
candidates.sort((x, y) => Number(x.ats === 'workday') - Number(y.ats === 'workday'));
const errors = new Map<string, number>();
const politeFetch: typeof fetch = async (input, init) => {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(input, init);
    if (response.status !== 429 || attempt >= 3) return response;
    await new Promise(resolve => setTimeout(resolve, 3000 * 2 ** attempt));
  }
};
await mapLimit(candidates, 3, async board => {
  try {
    const postings = await fetchBoard(board, politeFetch as never, { workdayPages: 2 });
    const india = postings.filter(posting => matchesLocation(posting, 'India')).length;
    if (india > 0) kept.push({ ...board, name: board.name.charAt(0).toUpperCase() + board.name.slice(1), tags: ['dataset', 'india'], indiaJobs: india });
  } catch (error) { const kind = String(error).match(/HTTP \d+|failed: .{0,30}/)?.[0] ?? String(error).slice(0, 40); errors.set(kind, (errors.get(kind) ?? 0) + 1); }
  if (++done % 50 === 0) { console.log(`  probed ${done}/${candidates.length}, kept ${kept.length}, errors ${JSON.stringify(Object.fromEntries(errors))}`); await save(); }
});
kept.sort((x, y) => y.indiaJobs - x.indiaJobs);
await save();
console.log(`kept ${kept.length} boards with India jobs -> ${out}`);
console.log(kept.slice(0, 25).map(item => `${item.name} (${item.ats}) ${item.indiaJobs}`).join('\n'));
