import type { CandidateProfile, CompanyBoard, DiscoveryQuery, Fit, RawPosting } from '@asterick/shared';
import { detectBoardFromUrl } from './detect.js';
import { isAfter, matchesLocation, matchesQuery, minYearsRequired, ruleFit } from './filters.js';
import { mapLimit } from './http.js';
import { fetchBoard, type FetchLike } from './public-feeds.js';
import { webSearch, type SearchHit, type SearchOptions } from './search.js';

export type ScoredPosting = RawPosting & { fit: Fit };
export type DiscoveryResult = {
  jobs: ScoredPosting[];
  newBoards: CompanyBoard[];
  /** Names of boards fetched in this scan (used to verify newly discovered boards for free). */
  scannedBoards?: string[];
  errors: Array<{ board: string; error: string }>;
  stats: { boardsScanned: number; postingsSeen: number; afterFilters: number; searchQueries: number };
};
/** Cache of board fetches (board key -> postings). Lets repeat searches skip the network. */
export type BoardCache = {
  get(key: string): RawPosting[] | undefined;
  set(key: string, postings: RawPosting[]): void;
  getError?: (key: string) => string | undefined;
  setError?: (key: string, error: string) => void;
};
export const boardKey = (board: Pick<CompanyBoard, 'ats' | 'token' | 'site'>) => `${board.ats}:${board.token.toLowerCase()}:${board.site ?? ''}`;

const DEFAULT_ERROR_COOLDOWN_MS = 15 * 60_000;
const failedByCache = new WeakMap<BoardCache, Map<string, { at: number; error: string }>>();

function readRecentError(cache: BoardCache | undefined, keys: string[], cooldownMs: number): string | undefined {
  if (!cache || cooldownMs <= 0) return undefined;
  for (const key of keys) {
    const custom = cache.getError?.(key);
    if (custom) return custom;
    const entry = failedByCache.get(cache)?.get(key);
    if (entry && Date.now() - entry.at < cooldownMs) return entry.error;
  }
  return undefined;
}

function noteBoardError(cache: BoardCache | undefined, keys: string[], error: string): void {
  if (!cache) return;
  let bucket = failedByCache.get(cache);
  if (!bucket) { bucket = new Map(); failedByCache.set(cache, bucket); }
  const at = Date.now();
  for (const key of keys) {
    cache.setError?.(key, error);
    bucket.set(key, { at, error });
  }
}

export type DiscoveryDeps = {
  request?: FetchLike;
  cache?: BoardCache;
  concurrency?: number;
  boardTimeoutMs?: number;
  workdayRetries?: number;
  errorCooldownMs?: number;
  search?: SearchOptions;
  /** Optional custom web search runner (e.g. API chain with browser extension fallback). */
  searchFn?: (query: string, options?: SearchOptions) => Promise<SearchHit[]>;
  onProgress?: (message: string) => void;
};

const ATS_SITES = ['boards.greenhouse.io', 'job-boards.greenhouse.io', 'jobs.lever.co', 'jobs.ashbyhq.com', 'myworkdayjobs.com', 'jobs.smartrecruiters.com'];

/** Several phrasings beat one query (role synonyms × ATS sites × location). */
export function buildSearchQueries(query: string, location: string, now = new Date()): string[] {
  const roles = query.split(/\s+OR\s+|,|\|/i).map(item => item.trim()).filter(Boolean);
  const roleList = roles.length ? roles : ['software engineer'];
  const place = location.trim() || 'India';
  const month = now.toLocaleString('en-US', { month: 'long' });
  const out: string[] = [];
  for (const site of ATS_SITES) out.push(`site:${site} "${roleList[0]}" ${place}`);
  for (const role of roleList.slice(1, 3)) out.push(`site:jobs.lever.co OR site:jobs.ashbyhq.com "${role}" ${place}`);
  out.push(`"${roleList[0]}" ${place} hiring ${month} ${now.getFullYear()} careers`);
  return [...new Set(out)];
}

/** first_published never changes, so cache it forever (per process). */
const firstPublishedCache = new Map<string, string | null>();
export async function greenhouseFirstPublished(token: string, jobId: string, request: FetchLike = fetch): Promise<string | null> {
  const key = `${token}/${jobId}`;
  if (firstPublishedCache.has(key)) return firstPublishedCache.get(key) ?? null;
  try {
    const response = await request(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs/${encodeURIComponent(jobId)}`);
    if (!response.ok) return null;
    const body = await response.json() as { first_published?: string };
    const value = body.first_published ? new Date(body.first_published).toISOString() : null;
    firstPublishedCache.set(key, value);
    return value;
  } catch { return null; }
}

function keyFor(board: Pick<CompanyBoard, 'ats' | 'token' | 'site'>) { return `${board.ats}:${board.token.toLowerCase()}:${board.site ?? ''}`; }

/** canonicalUrl → real first-published date ('' = could not be read). Survives across searches. */
const firstPublished = new Map<string, string>();

export async function discoverJobs(
  input: DiscoveryQuery,
  registry: CompanyBoard[],
  profile: Pick<CandidateProfile, 'skills' | 'yearsExperience' | 'targetRoles'>,
  deps: DiscoveryDeps = {},
): Promise<DiscoveryResult> {
  const request = deps.request ?? fetch;
  const progress = deps.onProgress ?? (() => {});
  const wanted = new Set(input.sources);
  const companyFilter = input.companies.map(item => item.toLowerCase());
  let boards = registry.filter(board => wanted.has(board.ats) && (!companyFilter.length || companyFilter.some(name => board.name.toLowerCase().includes(name) || board.token.toLowerCase() === name)));

  const errors: DiscoveryResult['errors'] = [];
  const newBoards: CompanyBoard[] = [];
  let searchQueries = 0;

  // Web search finds *boards*, never trusted postings: every job still comes from the ATS API.
  if (input.useWebSearch) {
    const known = new Set(registry.map(keyFor));
    for (const query of buildSearchQueries(input.query, input.location)) {
      searchQueries++;
      try {
        progress(`Searching the web: ${query}`);
        const opts: SearchOptions = { ...deps.search, freshness: 'month', country: 'IN' };
        const hits = deps.searchFn ? await deps.searchFn(query, opts) : await webSearch(query, request, opts);
        for (const hit of hits) {
          const found = detectBoardFromUrl(hit.url);
          if (!found || !found.token) continue;
          const board: CompanyBoard = { name: found.token, tags: ['web-search'], ...found };
          if (known.has(keyFor(board))) continue;
          known.add(keyFor(board));
          newBoards.push(board);
        }
      } catch (error) { errors.push({ board: `search: ${query}`, error: error instanceof Error ? error.message : String(error) }); }
    }
    boards = [...boards, ...newBoards.filter(board => wanted.has(board.ats))];
  }

  progress(`Scanning ${boards.length} company boards`);
  const searchText = input.query.split(/\s+OR\s+|,|\|/i)[0]?.trim() ?? '';
  const cooldownMs = deps.errorCooldownMs ?? DEFAULT_ERROR_COOLDOWN_MS;
  const workdayRetries = deps.workdayRetries ?? (deps.cache ? 0 : 1);
  let cacheHits = 0;
  // A hung board must not stall the whole search: every call gets a deadline.
  const timed: FetchLike = (url, init) => request(url, { ...init, signal: AbortSignal.timeout(deps.boardTimeoutMs ?? 12_000) });
  const batches = await mapLimit(boards, deps.concurrency ?? 14, async board => {
    const serverSearch = board.ats === 'workday' || board.ats === 'amazon';
    const baseKey = `${boardKey(board)}|`;
    const key = `${baseKey}${serverSearch ? searchText.toLowerCase() : ''}`;
    // Fall back to the unfiltered warm-up copy for server-search boards (newest postings, any role).
    const cached = deps.cache?.get(key) ?? (serverSearch ? deps.cache?.get(baseKey) : undefined);
    if (cached) { cacheHits++; return cached; }
    const errorKeys = serverSearch && key !== baseKey ? [key, baseKey] : [key];
    const recentError = readRecentError(deps.cache, errorKeys, cooldownMs);
    if (recentError) { errors.push({ board: board.name, error: recentError }); return []; }
    try {
      // Workday/Amazon support server-side search; the rest return the full board.
      const postings = await fetchBoard(board, timed, { searchText: serverSearch ? searchText : '', workdayRetries });
      deps.cache?.set(key, postings);
      return postings;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push({ board: board.name, error: message });
      noteBoardError(deps.cache, [key], message);
      return [];
    }
  });

  const seen = new Map<string, RawPosting>();
  const boardOf = new Map<string, CompanyBoard>();
  let postingsSeen = 0;
  batches.forEach((batch, index) => {
    for (const posting of batch) {
      postingsSeen++;
      if (!seen.has(posting.canonicalUrl)) { seen.set(posting.canonicalUrl, posting); const board = boards[index]; if (board) boardOf.set(posting.canonicalUrl, board); }
    }
  });

  const matches = (posting: RawPosting) => isAfter(posting, input.since) && matchesLocation(posting, input.location) && matchesQuery(posting, input.query)
    && (input.maxExperienceYears === undefined || (minYearsRequired(posting.description) ?? 0) <= input.maxExperienceYears);
  let filtered = [...seen.values()].filter(matches);

  // Greenhouse's list API only has updated_at (moves on every edit), so a September posting can
  // look fresh. For the shortlist, read the real first_published from the job detail endpoint.
  if (input.since) {
    // Each posting is checked once and remembered: its first-published date never changes.
    const greenhouse = filtered.filter(posting => posting.source === 'greenhouse').slice(0, 150);
    await mapLimit(greenhouse, 12, async posting => {
      const known = firstPublished.get(posting.canonicalUrl);
      if (known !== undefined) { if (known) posting.postedAt = known; return; }
      const board = boardOf.get(posting.canonicalUrl);
      if (!board) return;
      const published = await greenhouseFirstPublished(board.token, posting.sourceId, timed).catch(() => null);
      firstPublished.set(posting.canonicalUrl, published ?? '');
      if (published) posting.postedAt = published;
    });
    filtered = filtered.filter(matches);
  }

  const jobs = filtered
    .map(posting => ({ ...posting, fit: ruleFit(posting, profile, input.maxExperienceYears) }))
    .sort((a, b) => b.fit.score - a.fit.score || (b.postedAt ?? '').localeCompare(a.postedAt ?? ''))
    .slice(0, input.maxResults);

  progress(`Found ${jobs.length} matching jobs from ${postingsSeen} postings (${cacheHits}/${boards.length} boards from cache)`);
  return { jobs, newBoards, scannedBoards: boards.map(board => board.name), errors, stats: { boardsScanned: boards.length, postingsSeen, afterFilters: filtered.length, searchQueries } };
}
