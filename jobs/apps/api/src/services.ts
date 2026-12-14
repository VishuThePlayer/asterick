import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  MemoryStore, ModelRouter, SkillLibrary, groqBrowserSearch, parseResumeText, runBrowserAgent, scoreWithLlm,
  type GroqMessage, type LoopEvent, type ToolDef,
} from '@asterick/ai';
import { enrichBoardPosting, enrichWebPosting, fetchFundingNews, hiringPostQueries, hitToPosting, linkedinCardsToPostings, mapLimit, webJobQueries, type LinkedInCard, detectBoard, discoverJobs, fetchPageText, webSearch, detectBoardFromUrl, fetchBoard, publicOnlyFetch, ruleFit } from '@asterick/adapters';
import { BOARD_SOURCES, DiscoveryQuerySchema, JobSourceSchema, type CompanyBoard, type DiscoveryQuery, type Job, type JobStatus, type RawPosting } from '@asterick/shared';
import type { ExtensionBridge } from './bridge.js';
import { RunQueue } from './run-queue.js';
import { DATA_DIR, MEMORY_DIR, RESUME_DIR, SKILLS_DIR } from './paths.js';
import { extractResumeText } from './resume-extract.js';
import { ResourceWatchdog } from './watchdog.js';
import { RemoteAccess } from './remote.js';
import { LOCAL_PRESETS, startLocal, stopLocal } from './local-llm.js';
import type { Run, RunManager } from './runs.js';
import type { SettingsStore } from './settings.js';
import type { JsonStore } from './store.js';
import type { CredentialVault } from './vault.js';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
const daysAgo = (iso: string | null | undefined) => iso ? Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000)) : null;
/** Compact one-line job summary for the LLM (tokens matter on Groq's 8K TPM). */
const jobLine = (job: Job) => {
  const url = job.canonicalUrl.includes('google.com/search') ? '' : ` | ${job.canonicalUrl}`;
  const fit = job.fit ? ` | fit ${job.fit.score} ${job.fit.verdict}` : '';
  const age = job.status === 'APPLIED' ? ` | applied ${daysAgo(job.firstSeenAt)}d ago` : ` | posted ${job.postedAt?.slice(0, 10) ?? '?'}`;
  const ref = job.applicationNumber ? ` | #${job.applicationNumber}` : '';
  const apps = job.applicantCount ? ` | ${job.applicantCount}` : '';
  return `[${job.id}] ${job.title} — ${job.companyName} (${(job.location || '?').slice(0, 30)})${age}${fit}${ref}${apps} | ${job.status}${url}`;
};

/** Fetcher for URLs chosen by the LLM / a web page: refuses localhost & private networks. */
const publicFetch = publicOnlyFetch();
const ago = (iso: string) => { const hours = Math.round((Date.now() - Date.parse(iso)) / 3_600_000); return hours < 1 ? 'just now' : hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`; };

export class Services {
  readonly memory = new MemoryStore(MEMORY_DIR);
  readonly skills = new SkillLibrary(SKILLS_DIR);
  readonly remote = new RemoteAccess(join(DATA_DIR, 'remote.json'), Number(process.env.ASTERICK_PORT ?? 8790));
  private lastViews = new Map<string, { at: number; image: string }>();
  /** A fresh screenshot of a specific run's tab (or the most recent agent tab) for live view. Not sent to any model: zero tokens. */
  async agentView(runId?: string): Promise<{ image: string; at: number } | null> {
    const key = runId?.trim() || 'default';
    const cached = this.lastViews.get(key) ?? null;
    if (cached && Date.now() - cached.at < 1500) return cached;
    if (!this.bridge.connected) return null;
    const shot = await this.bridge.call('view', 'screenshot', { passive: true, ...(runId?.trim() ? { runId: runId.trim() } : {}) }, 15_000);
    if (shot.isError || !shot.image) return cached;
    const next = { at: Date.now(), image: shot.image };
    this.lastViews.set(key, next);
    if (this.lastViews.size > 20) {
      const oldest = this.lastViews.keys().next().value;
      if (oldest) this.lastViews.delete(oldest);
    }
    return next;
  }
  /** Kills the local model and stops agent runs if the PC is about to run out of memory. */
  readonly watchdog = new ResourceWatchdog({
    killLocalModel: () => stopLocal(),
    stopAgentRuns: reason => { for (const summary of this.runs.list()) if (['running', 'waiting'].includes(summary.status)) { const run = this.runs.get(summary.id); run?.emit({ type: 'error', message: reason }); run?.stop(); } },
    log: message => this.log(message),
  });
  private routerCache: { key: string; router: ModelRouter } | null = null;
  /** Board fetch cache: repeat searches within the TTL cost no network calls. */
  private boardCache = new Map<string, { at: number; postings: import('@asterick/shared').RawPosting[] }>();
  private boardErrors = new Map<string, { at: number; error: string }>();
  private readonly boardTtlMs = 45 * 60_000;
  private readonly boardStaleMs = 24 * 60 * 60_000;
  private readonly boardErrorTtlMs = 15 * 60_000;
  private readonly boardCacheFile = join(DATA_DIR, 'board-cache.json');
  private staleServed = false;
  private refreshing = false;
  private cacheDirty: ReturnType<typeof setTimeout> | null = null;
  private trimCached(postings: import('@asterick/shared').RawPosting[]) {
    // Trim in RAM as well as on disk so warm-ups do not hold gigabytes of raw JD HTML.
    return postings.map(item => ({ ...item, description: item.description.slice(0, 2500), raw: undefined }));
  }
  /**
   * Stale-while-revalidate: anything younger than 24 h is served at once; if it is older than
   * 45 min a background refresh starts, so the NEXT search is fresh and no search ever waits.
   */
  readonly cache = {
    get: (key: string) => {
      const hit = this.boardCache.get(key);
      if (!hit || Date.now() - hit.at > this.boardStaleMs) return undefined;
      if (Date.now() - hit.at > this.boardTtlMs) this.staleServed = true;
      return hit.postings;
    },
    set: (key: string, postings: import('@asterick/shared').RawPosting[]) => {
      this.boardErrors.delete(key);
      this.boardCache.set(key, { at: Date.now(), postings: this.trimCached(postings) });
      this.scheduleCacheSave();
    },
    getError: (key: string) => {
      const hit = this.boardErrors.get(key);
      if (!hit || Date.now() - hit.at >= this.boardErrorTtlMs) return undefined;
      return hit.error;
    },
    setError: (key: string, error: string) => {
      this.boardErrors.set(key, { at: Date.now(), error });
      this.scheduleCacheSave();
    },
  };
  /** Used by the background refresh: always fetch, never read. */
  private readonly writeOnlyCache = { get: () => undefined, set: this.cache.set, getError: () => undefined, setError: this.cache.setError };
  cacheAgeMinutes(): number | null {
    let oldest = 0;
    for (const entry of this.boardCache.values()) oldest = Math.max(oldest, Date.now() - entry.at);
    return this.boardCache.size ? Math.round(oldest / 60_000) : null;
  }
  private scheduleCacheSave() {
    if (this.cacheDirty) return;
    this.cacheDirty = setTimeout(() => { this.cacheDirty = null; void this.saveBoardCache(); }, 15_000);
    this.cacheDirty.unref();
  }
  private async saveBoardCache() {
    // Disk copy keeps only what a search can use after a restart: postings from the last 45 days.
    const cutoff = Date.now() - 45 * 24 * 60 * 60_000;
    const errorCutoff = Date.now() - this.boardErrorTtlMs;
    const entries: Array<[string, { at: number; postings: import('@asterick/shared').RawPosting[]; error?: string }]> = [
      ...[...this.boardCache.entries()].map(([key, value]): [string, { at: number; postings: import('@asterick/shared').RawPosting[] }] => [
        key,
        { at: value.at, postings: this.trimCached(value.postings.filter(item => !item.postedAt || Date.parse(item.postedAt) > cutoff)) },
      ]),
      ...[...this.boardErrors.entries()]
        .filter(([key, value]) => value.at > errorCutoff && !this.boardCache.has(key))
        .map(([key, value]): [string, { at: number; postings: import('@asterick/shared').RawPosting[]; error: string }] => [key, { at: value.at, postings: [], error: value.error }]),
    ];
    const tmp = `${this.boardCacheFile}.tmp`;
    try { await writeFile(tmp, JSON.stringify(entries)); await rename(tmp, this.boardCacheFile); } catch { /* best effort */ }
  }
  async loadBoardCache(): Promise<number> {
    try {
      const entries = JSON.parse(await readFile(this.boardCacheFile, 'utf8')) as Array<[string, { at: number; postings: import('@asterick/shared').RawPosting[]; error?: string }]>;
      const now = Date.now();
      for (const [key, value] of entries) {
        if (value.error) {
          if (now - value.at < this.boardErrorTtlMs && !this.boardErrors.has(key)) this.boardErrors.set(key, { at: value.at, error: value.error });
        } else if (now - value.at < this.boardStaleMs && !this.boardCache.has(key)) {
          this.boardCache.set(key, { at: value.at, postings: value.postings });
        }
      }
    } catch { /* no cache yet */ }
    return this.boardCache.size;
  }

  /** Warm the cache for all boards (run at startup and every ~40 min) so chat searches are instant. */
  async refreshBoards(): Promise<{ boards: number; postings: number }> {
    if (this.watchdog.busy) { this.log('[refresh] skipped: memory pressure'); return { boards: 0, postings: 0 }; }
    if (this.refreshing) return { boards: 0, postings: 0 };
    this.refreshing = true;
    try {
      // The old entries stay readable while new ones are fetched (no cold window for searches).
      const result = await this.discover({ query: '', location: '', maxResults: 1 }, message => this.log(`[refresh] ${message}`), true);
      await this.saveBoardCache();
      return { boards: result.stats.boardsScanned, postings: result.stats.postingsSeen };
    } finally { this.refreshing = false; }
  }

  constructor(
    readonly store: JsonStore,
    readonly settings: SettingsStore,
    readonly vault: CredentialVault,
    readonly bridge: ExtensionBridge,
    readonly runs: RunManager,
    private readonly log: (message: string) => void = message => console.log(message),
  ) {}

  /** Router is rebuilt whenever LLM settings change (Groq key, local model, routing). */
  async router(): Promise<ModelRouter> {
    const llm = await this.settings.llm();
    const key = JSON.stringify(llm);
    if (this.routerCache?.key !== key) this.routerCache = { key, router: new ModelRouter(llm, { log: this.log }) };
    return this.routerCache.router;
  }

  // ---------- discovery ----------
  async discover(input: Partial<DiscoveryQuery>, progress?: (message: string) => void, forceFresh = false) {
    this.staleServed = false;
    const query = DiscoveryQuerySchema.parse(input);
    const data = await this.store.load();
    const settings = await this.settings.get();
    const searxngUrl = await this.settings.searxngUrl();
    const wantedSources = new Set(query.sources);
    const hasBoardSource = BOARD_SOURCES.some(source => wantedSources.has(source));
    const result = (hasBoardSource || query.useWebSearch)
      ? await discoverJobs(query, data.companies, data.profile, {
          cache: forceFresh ? this.writeOnlyCache : this.cache,
          workdayRetries: forceFresh ? 2 : 0,
          search: { ...(searxngUrl ? { searxngUrl } : {}), ...(settings.search.braveApiKey ? { braveApiKey: settings.search.braveApiKey } : {}) },
          searchFn: (q, opts) => this.webSearch(q, 'discover', opts?.freshness),
          ...(progress ? { onProgress: progress } : {}),
        })
      : { jobs: [], newBoards: [], scannedBoards: [], errors: [], stats: { boardsScanned: 0, postingsSeen: 0, afterFilters: 0, searchQueries: 0 } };
    // Paid fallback: Groq browser_search only harvests board URLs, which are then verified via ATS APIs.
    if (query.useWebSearch && settings.search.allowGroqBrowserSearch && result.newBoards.length === 0) {
      try {
        progress?.('Free search found no new boards; trying Groq browser search');
        const router = await this.router();
        const { urls } = await groqBrowserSearch(router.forRole('web_research'), `Find careers pages or job postings for "${query.query || 'software engineer'}" in ${query.location || 'India'} on Greenhouse, Lever, Ashby or Workday.`);
        for (const url of urls) { const board = detectBoardFromUrl(url); if (board?.token) result.newBoards.push({ name: board.token, tags: ['groq-search'], ...board }); }
      } catch (error) { result.errors.push({ board: 'groq-search', error: error instanceof Error ? error.message : String(error) }); }
    }
    // Only keep boards that actually answered (verified), so the registry never fills with junk.
    const failed = new Set(result.errors.map(item => item.board));
    const scanned = new Set(result.scannedBoards ?? []);
    const verified = result.newBoards.filter(board => scanned.has(board.name) && !failed.has(board.name));
    const late = result.newBoards.filter(board => !scanned.has(board.name));
    await Promise.all(late.slice(0, 20).map(async board => { try { await fetchBoard(board, fetch, { workdayPages: 1 }); verified.push(board); } catch { /* skip */ } }));
    const added = verified.length ? await this.store.addCompanies(verified) : 0;

    // Enrich shortlisted sparse matches (e.g. Workday, SmartRecruiters) so they carry full descriptions & req IDs.
    if (!forceFresh && result.jobs.length) {
      const boardByName = new Map<string, CompanyBoard>(data.companies.map(board => [board.name, board]));
      const sparse = result.jobs.filter(job => job.fit?.verdict !== 'skip' && job.description.length < 250).slice(0, 15);
      if (sparse.length) {
        progress?.(`Fetching full job descriptions for ${sparse.length} shortlisted roles`);
        const timed: typeof fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(6_000) });
        await mapLimit(sparse, 5, async posting => {
          const enriched = await enrichBoardPosting(posting, boardByName.get(posting.companyName), timed).catch(() => posting);
          Object.assign(posting, enriched, { fit: ruleFit(enriched, data.profile, query.maxExperienceYears) });
        });
      }
    }

    const jobs = await this.store.upsertJobs(result.jobs);
    const runWebJobs = !forceFresh && (wantedSources.has('web_search') || query.useWebSearch);
    const runLinkedIn = !forceFresh && (wantedSources.has('linkedin') || (query.useWebSearch && !input.sources));
    const extra: Record<string, number | string> = {};
    if (runWebJobs || runLinkedIn) {
      const role = query.query.split(/\s+OR\s+|,|\|/i)[0]?.trim() || 'software engineer';
      const hours = query.since ? Math.max(0.1, (Date.now() - Date.parse(query.since)) / 3_600_000) : 72;
      const freshness: 'day' | 'week' | 'month' = hours <= 24 ? 'day' : hours <= 168 ? 'week' : 'month';
      progress?.(`Searching ${[runWebJobs ? 'the web' : '', runLinkedIn ? 'LinkedIn' : ''].filter(Boolean).join(' and ')} for postings`);
      const tasks: Array<Promise<['web' | 'linkedin', Job[]]>> = [];
      if (runWebJobs) {
        tasks.push(this.webJobSearch(role, query.location, { freshness, ...(query.since ? { since: query.since } : {}) }).then(list => ['web', list] as ['web', Job[]]));
      }
      if (runLinkedIn) {
        tasks.push(this.linkedinSearch(role, query.location, hours).then(list => ['linkedin', list] as ['linkedin', Job[]]));
      }
      const outcomes = await Promise.allSettled(tasks);
      const have = new Set(jobs.map(job => job.id));
      for (const outcome of outcomes) {
        if (outcome.status === 'fulfilled') {
          const [name, list] = outcome.value;
          extra[name] = list.length;
          for (const job of list) if (!have.has(job.id)) { have.add(job.id); jobs.push(job); }
        } else {
          extra[runWebJobs && !runLinkedIn ? 'web' : !runWebJobs && runLinkedIn ? 'linkedin' : 'extra'] =
            outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        }
      }
    }
    // Served from data older than 45 min: answer now, refresh behind the scenes for the next search.
    const stale = !forceFresh && this.staleServed;
    if (stale && !this.refreshing) void this.refreshBoards().catch(() => undefined);
    return { jobs, stats: result.stats, errors: result.errors.slice(0, 20), companiesAdded: added, extra, cache: { ageMinutes: this.cacheAgeMinutes(), refreshing: stale || this.refreshing } };
  }

  /**
   * Free web search chain: SearXNG (if configured) -> DuckDuckGo direct -> Brave (if key)
   * -> DuckDuckGo in a background tab of the user's own Chrome via the extension.
   */
  async webSearch(query: string, runId = 'search', freshness?: 'day' | 'week' | 'month'): Promise<Array<{ title: string; url: string; snippet: string; engine: string }>> {
    const settings = await this.settings.get();
    const searxngUrl = await this.settings.searxngUrl();
    try {
      const hits = await webSearch(query, fetch, { ...(searxngUrl ? { searxngUrl } : {}), ...(settings.search.braveApiKey ? { braveApiKey: settings.search.braveApiKey } : {}), ...(freshness ? { freshness } : {}), country: 'IN' });
      if (hits.length) return hits;
    } catch { /* fall through to the browser */ }
    if (!this.bridge.connected) return [];
    // Job searches are for India: the browser search keeps English results for that region (its default is us-en).
    const result = await this.bridge.call(runId, 'web_search', { query, region: 'in-en', ...(freshness ? { freshness } : {}) }, 30_000);
    try {
      if (result.isError) return [];
      const rows = JSON.parse(result.text) as Array<{ title: string; url: string; snippet: string; engine?: string }>;
      return rows.map(row => ({ ...row, engine: row.engine ?? 'browser' }));
    } catch { return []; }
  }

  /** Jobs taken from web-search results, enriched with full descriptions, dates, and req numbers. */
  async webJobSearch(role: string, location: string, options: 'day' | 'week' | 'month' | { freshness?: 'day' | 'week' | 'month'; since?: string } = 'week') {
    const opts = typeof options === 'string' ? { freshness: options } : options;
    const freshness = opts.freshness ?? 'week';
    const hits = (await Promise.all(webJobQueries(role, location).map(query => this.webSearch(query, 'search', freshness).catch(() => [])))).flat();
    const seen = new Set<string>();
    const rawPostings = hits.map(hit => hitToPosting(hit)).filter((item): item is NonNullable<typeof item> => item !== null && !seen.has(item.canonicalUrl) && Boolean(seen.add(item.canonicalUrl)));
    const timed: typeof fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(6_000) });
    const enriched = await mapLimit(rawPostings.slice(0, 14), 4, async posting => enrichWebPosting(posting, timed).catch(() => posting));
    const postings = [...enriched, ...rawPostings.slice(14)]
      .filter(item => !opts.since || !item.postedAt || item.postedAt >= opts.since);
    const data = await this.store.load();
    return this.store.upsertJobs(postings.map(job => ({ ...job, location: job.location || location, fit: ruleFit(job, data.profile) })));
  }

  /** LinkedIn job search, read by the extension from the user's own signed-in browser (cards + descriptions + applicants). */
  async linkedinSearch(keywords: string, location: string, hours = 24) {
    if (!this.bridge.connected) throw new Error('The browser extension is not connected.');
    const result = await this.bridge.call('search', 'linkedin_search', { keywords, location, hours }, 75_000);
    if (result.isError) throw new Error(result.text);
    const cards = JSON.parse(result.text) as LinkedInCard[];
    const since = hours > 0 ? new Date(Date.now() - hours * 3_600_000).toISOString() : undefined;
    const postings = linkedinCardsToPostings(cards)
      .filter(item => !since || !item.postedAt || item.postedAt >= since);
    const data = await this.store.load();
    return this.store.upsertJobs(postings.map(job => ({ ...job, fit: ruleFit(job, data.profile) })));
  }

  /** Fetch full job description, application number, and metadata for one stored job. */
  async enrichJob(id: string): Promise<Job | null> {
    const data = await this.store.load();
    const target = data.jobs.find(item => item.id === id);
    if (!target) return null;
    const board = data.companies.find(item => item.ats === target.source && (item.name === target.companyName || target.canonicalUrl.toLowerCase().includes(item.token.toLowerCase())));
    const timed: typeof fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8_000) });
    const enriched = await enrichBoardPosting(target, board, timed);
    await this.store.update(state => {
      const current = state.jobs.find(item => item.id === id);
      if (!current) return;
      Object.assign(current, {
        description: enriched.description.length > current.description.length ? enriched.description : current.description,
        applicationNumber: enriched.applicationNumber ?? current.applicationNumber ?? null,
        applicantCount: enriched.applicantCount ?? current.applicantCount ?? null,
        workMode: enriched.workMode ?? current.workMode ?? null,
        employmentType: enriched.employmentType ?? current.employmentType ?? null,
        experienceLevel: enriched.experienceLevel ?? current.experienceLevel ?? null,
        applyUrl: enriched.applyUrl ?? current.applyUrl ?? null,
        salaryMin: enriched.salaryMin ?? current.salaryMin ?? null,
        salaryMax: enriched.salaryMax ?? current.salaryMax ?? null,
        postedAt: current.postedAt ?? enriched.postedAt ?? null,
        fit: ruleFit({ ...current, ...enriched }, state.profile),
      });
    });
    return (await this.store.load()).jobs.find(item => item.id === id) ?? null;
  }

  async scoreJobs(ids: string[]) {
    const data = await this.store.load();
    const jobs = data.jobs.filter(job => ids.includes(job.id)).slice(0, 25);
    if (!jobs.length) return [];
    const router = await this.router();
    const fits = await scoreWithLlm(router.forRole('match_score_rubric'), data.profile, jobs);
    await this.store.update(state => { jobs.forEach((job, index) => { const target = state.jobs.find(item => item.id === job.id); const fit = fits[index]; if (target && fit) target.fit = fit; }); });
    return jobs.map((job, index) => ({ id: job.id, title: job.title, company: job.companyName, fit: fits[index] }));
  }

  /** Recompute rule-based fits after the profile changes (LLM scores are left alone). */
  async rescoreRules(): Promise<number> {
    let count = 0;
    await this.store.update(state => {
      for (const job of state.jobs) {
        if (job.fit && job.fit.scoredBy !== 'rules') continue;
        if (job.source === 'excel-tracker' || job.source === 'import') continue;
        job.fit = ruleFit(job, state.profile);
        count++;
      }
    });
    return count;
  }

  async updateJob(id: string, patch: { status?: JobStatus; notes?: string }) {
    let found: Job | undefined;
    await this.store.update(state => { found = state.jobs.find(job => job.id === id); if (found) Object.assign(found, patch); });
    return found;
  }

  // ---------- resume ----------
  async uploadResume(bytes: Uint8Array, fileName: string, mime: string) {
    const safeName = fileName.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-80) || 'resume.pdf';
    await mkdir(RESUME_DIR, { recursive: true });
    const path = join(RESUME_DIR, safeName);
    await writeFile(path, bytes);
    const text = await extractResumeText(bytes, safeName, mime);
    if (text.length < 80) throw new Error('Could not read text from this resume. Try a text-based PDF or DOCX.');
    const router = await this.router();
    const parsed = await parseResumeText(router.forRole('resume_parse'), text);
    await this.store.update(state => {
      state.resume = { fileName: safeName, mime, path, text, uploadedAt: new Date().toISOString() };
      // Keep user-edited answers; refresh everything extracted from the resume.
      state.profile = { ...state.profile, ...parsed, answers: state.profile.answers };
    });
    await this.rescoreRules();
    return (await this.store.load()).profile;
  }

  async resumeFile(): Promise<{ bytes: Buffer; fileName: string; mime: string } | null> {
    const resume = (await this.store.load()).resume;
    if (!resume) return null;
    return { bytes: await readFile(resume.path), fileName: resume.fileName, mime: resume.mime };
  }

  // ---------- browser agent ----------
  async startBrowserAgent(goal: string, options: { jobId?: string; mode?: 'ASSISTED' | 'SUPERVISED' | 'AUTONOMOUS'; maxSteps?: number } = {}): Promise<Run> {
    const settings = await this.settings.get();
    const data = await this.store.load();
    const job = options.jobId ? data.jobs.find(item => item.id === options.jobId) : undefined;
    const targetUrl = job?.canonicalUrl ?? goal.match(/https?:\/\/[^\s"'<>]+/i)?.[0];
    const fullGoal = job
      ? `${goal}\n\nJob: ${job.title} at ${job.companyName}\nURL: ${job.canonicalUrl}\nA new tab for this run is opening at that URL — call read_page first (on LinkedIn: load_skill linkedin-easy-apply and follow it; it covers both Easy Apply and the external Apply link).`
      : goal;
    const run = this.runs.create('browser_agent', job ? `Apply: ${job.title} @ ${job.companyName}` : goal.slice(0, 80), job ? { jobId: job.id } : {});
    const mode = options.mode ?? settings.agent.mode;
    // Up to `agent.parallelRuns` runs work at once, each in its own tab; the rest wait in a FIFO queue (persisted).
    this.bridge.setRunTitle(run.id, run.title);
    run.setStatus('queued');
    const start = async () => {
      run.setStatus('running');
      try {
        // Pre-open the target job URL in this run's own background tab so it never starts on a leftover local/test tab.
        if (targetUrl && this.bridge.connected) {
          run.emit({ type: 'log', message: `Opening ${targetUrl}` });
          await this.bridge.call(run.id, 'open_tab', { url: targetUrl, purpose: run.title }, 20_000).catch(() => undefined);
        }
        // Inside the try: a missing key / bad settings must fail the run, not leave it "running" forever.
        const llm = (await this.router()).forRole('browser_agent');
        if (job) await this.updateJob(job.id, { status: 'APPLYING' });
        const result = await runBrowserAgent(fullGoal, {
          llm, skills: this.skills, profile: data.profile, mode,
          memory: await this.memory.readGlobal(),
          bridge: (tool, args) => this.bridge.call(run.id, tool, args),
          onEvent: event => run.emit(event),
          onApproval: async (_id, action, detail) => { await this.showRunTab(run.id); return (await run.interact('approval', `${action}: ${detail}`)).ok; },
          askUser: async question => (await run.interact('question', question)).value,
          waitForHuman: async reason => { await this.showRunTab(run.id); return (await run.interact('human', reason)).ok; },
          credentials: {
            get: host => this.vault.get(host),
            save: (host, username, password) => this.vault.save(host, username, password),
            askSecret: async (prompt, kind) => (await run.interact('secret', prompt, kind)).value,
          },
          signal: run.controller.signal,
        }, options.maxSteps ?? settings.agent.maxSteps);
        run.result = result.finalText;
        if (job && /status:\s*submitted/i.test(result.finalText)) await this.updateJob(job.id, { status: 'APPLIED' });
        run.setStatus(result.stopped === 'aborted' ? 'stopped' : 'done');
      } catch (error) {
        if (run.controller.signal.aborted) {
          run.setStatus('stopped');
        } else {
          run.emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
          run.setStatus('failed');
        }
      }
    };
    // No per-site lane: the user wants LinkedIn runs in parallel like any other, capped by `agent.parallelRuns` (default 2).
    this.browserQueue.add({ run, goal, options, jobId: job?.id, start });
    await this.saveQueue();
    void this.pumpQueue();
    return run;
  }

  /** A human is needed (CAPTCHA, approval, login): the only time a run brings its own tab to the front. */
  private async showRunTab(runId: string) {
    await this.bridge.call(runId, 'focus_tab', {}, 5_000).catch(() => undefined);
  }

  // ---------- browser-agent queue ----------
  private parallelRuns = 2;
  private readonly browserQueue = new RunQueue<Run, { jobId?: string; mode?: 'ASSISTED' | 'SUPERVISED' | 'AUTONOMOUS'; maxSteps?: number }>(() => this.parallelRuns);
  private readonly queueFile = join(DATA_DIR, 'queue.json');

  /** Start queued runs while fewer than `agent.parallelRuns` are active. Runs on the server, so switching views never pauses it. */
  private async pumpQueue() {
    this.parallelRuns = (await this.settings.get()).agent.parallelRuns;
    // No browser connected yet (e.g. just after a restart): wait instead of failing every queued run.
    if (!this.bridge.connected && this.browserQueue.queued().length) { setTimeout(() => void this.pumpQueue(), 5_000); return; }
    this.browserQueue.pump();
    void this.saveQueue();
  }

  private async saveQueue() {
    const items = this.browserQueue.queued().map(item => ({ goal: item.goal, options: item.options }));
    await writeFile(this.queueFile, JSON.stringify(items, null, 2)).catch(() => undefined);
  }

  /** After a restart, re-queue what was waiting (the run that was mid-flight is not resumed; it would redo steps). */
  async restoreQueue(): Promise<number> {
    let items: Array<{ goal: string; options: { jobId?: string; mode?: 'ASSISTED' | 'SUPERVISED' | 'AUTONOMOUS'; maxSteps?: number } }> = [];
    try { items = JSON.parse(await readFile(this.queueFile, 'utf8')) as typeof items; } catch { return 0; }
    for (const item of items) await this.startBrowserAgent(item.goal, item.options);
    return items.length;
  }

  /** `active` lists every run working now (up to agent.parallelRuns); `queued` the ones waiting. */
  queueState() {
    return {
      active: this.browserQueue.active().map(run => run.summary()),
      queued: this.browserQueue.queued().map((item, index) => ({ position: index + 1, ...item.run.summary() })),
    };
  }

  /** Queue several tracked jobs for the browser agent in one go. */
  /** The ids that are not stored jobs, so a queue request cannot start a run for nothing. */
  async unknownJobIds(jobIds: string[]): Promise<string[]> {
    const data = await this.store.load();
    const known = new Set(data.jobs.map(job => job.id));
    return [...new Set(jobIds)].filter(id => !known.has(id));
  }

  async enqueueJobs(jobIds: string[], mode?: 'ASSISTED' | 'SUPERVISED' | 'AUTONOMOUS') {
    const runs: Run[] = [];
    for (const jobId of jobIds.slice(0, 25)) runs.push(await this.startBrowserAgent('Apply to this job with my profile and resume. Ask before submitting.', { jobId, ...(mode ? { mode } : {}) }));
    return runs.map(run => run.summary());
  }

  async deleteJob(id: string) {
    let removed = false;
    await this.store.update(state => { const before = state.jobs.length; state.jobs = state.jobs.filter(job => job.id !== id); removed = state.jobs.length < before; });
    return removed;
  }
}
