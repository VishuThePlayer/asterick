import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  MemoryStore, ModelRouter, SkillLibrary, TrajectoryLog, groqBrowserSearch, parseResumeText, runBrowserAgent, runChatTurn, scoreWithLlm, summarizeIntoMemory,
  type GroqMessage, type LoopEvent, type ToolDef,
} from '@asterick/ai';
import { enrichBoardPosting, enrichWebPosting, fetchFundingNews, hiringPostQueries, hitToPosting, linkedinCardsToPostings, mapLimit, webJobQueries, type LinkedInCard, detectBoard, discoverJobs, fetchPageText, webSearch, detectBoardFromUrl, fetchBoard, publicOnlyFetch, ruleFit } from '@asterick/adapters';
import { BOARD_SOURCES, DiscoveryQuerySchema, JobSourceSchema, type CompanyBoard, type DiscoveryQuery, type Job, type JobStatus, type RawPosting } from '@asterick/shared';
import type { ExtensionBridge } from './bridge.js';
import { RunQueue } from './run-queue.js';
import { DATA_DIR, MEMORY_DIR, RESUME_DIR, SKILLS_DIR } from './paths.js';
import { extractResumeText } from './resume-extract.js';
import { fetchAlertJobs } from './email-alerts.js';
import { ResourceWatchdog } from './watchdog.js';
import { RemoteAccess } from './remote.js';
import { appendUserMessage, contextWindow, forModel, forView, markInternal, type StoredMessage, type ViewMessage } from './chat-transcript.js';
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

/** `contextFrom`: index in messages.json where the model's window starts (older turns are summarised in MEMORY.md). */
type ChatMeta = { id: string; title: string; createdAt: string; updatedAt: string; contextFrom?: number };

/** Chat ids are directory names under data/memory/chats — same rule as MemoryStore. */
export const isValidChatId = (id: string) => /^[a-zA-Z0-9_-]{1,64}$/.test(id);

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
  readonly trajectories = new TrajectoryLog(join(DATA_DIR, 'trajectories.jsonl'));
  /** Kills the local model and stops agent runs if the PC is about to run out of memory. */
  readonly watchdog = new ResourceWatchdog({
    killLocalModel: () => stopLocal(),
    stopAgentRuns: reason => { for (const summary of this.runs.list()) if (['running', 'waiting'].includes(summary.status)) { const run = this.runs.get(summary.id); run?.emit({ type: 'error', message: reason }); run?.stop(); } },
    log: message => this.log(message),
  });
  private routerCache: { key: string; router: ModelRouter } | null = null;
  /** Per-chat turn queue: two quick messages must not both read the same history and overwrite each other. */
  private chatQueues = new Map<string, Promise<unknown>>();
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
    const result = await this.bridge.call(runId, 'web_search', { query, ...(freshness ? { freshness } : {}) }, 30_000);
    try {
      if (result.isError) return [];
      const rows = JSON.parse(result.text) as Array<{ title: string; url: string; snippet: string; engine?: string }>;
      return rows.map(row => ({ ...row, engine: row.engine ?? 'browser' }));
    } catch { return []; }
  }

  /** Vault key for the mailbox password (kept apart from website logins). */
  private mailKey(host: string) { return `imap:${host.toLowerCase()}`; }

  async saveMailPassword(user: string, password: string) {
    const settings = await this.settings.get();
    await this.vault.save(this.mailKey(settings.email.host), user, password);
    await this.settings.update({ email: { user, enabled: true } });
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

  async syncJobAlerts(sinceDays?: number) {
    const settings = await this.settings.get();
    const creds = await this.vault.get(this.mailKey(settings.email.host));
    if (!settings.email.enabled || !creds) throw new Error('Job-alert mailbox not set up. In Settings → Job alerts, enter your Gmail address and a Google App Password.');
    const result = await fetchAlertJobs({ host: settings.email.host, port: settings.email.port, user: creds.username, password: creds.password }, sinceDays ?? settings.email.sinceDays);
    const data = await this.store.load();
    const scored = result.jobs.map(job => ({ ...job, fit: ruleFit(job, data.profile) }));
    const stored = await this.store.upsertJobs(scored);
    return { added: stored.length, messages: result.messages, bySource: result.bySource };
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
        await this.trajectories.record({ id: run.id, kind: 'browser_agent', outcome: /submitted|ready_for_review/i.test(result.finalText) ? 'success' : 'unknown', model: llm.lastProvider() ?? 'unknown', system: result.system, messages: result.messages, tools: result.tools }).catch(() => undefined);
        run.setStatus(result.stopped === 'aborted' ? 'stopped' : 'done');
      } catch (error) {
        if (run.controller.signal.aborted) {
          await this.trajectories.record({ id: run.id, kind: 'browser_agent', outcome: 'unknown', model: 'unknown', system: '', messages: [], tools: [] }).catch(() => undefined);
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

  async deleteChat(chatId: string) {
    if (this.chatQueues.has(chatId)) throw new Error('This chat is still answering. Stop it first.');
    this.waitingMessages.delete(chatId);
    await rm(this.chatDir(chatId), { recursive: true, force: true });
  }

  // ---------- chat (Claude Code-style, with per-chat MEMORY.md) ----------
  private chatDir(chatId: string) {
    if (!isValidChatId(chatId)) throw new Error('Invalid chat id.');
    return join(MEMORY_DIR, 'chats', chatId);
  }

  async listChats(): Promise<ChatMeta[]> {
    const ids = await this.memory.listChats();
    const metas = await Promise.all(ids.map(async id => { try { return JSON.parse(await readFile(join(this.chatDir(id), 'meta.json'), 'utf8')) as ChatMeta; } catch { return null; } }));
    return metas.filter((item): item is ChatMeta => item !== null).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createChat(title = 'New chat'): Promise<ChatMeta> {
    const meta: ChatMeta = { id: randomUUID().replace(/-/g, '').slice(0, 16), title, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    await mkdir(this.chatDir(meta.id), { recursive: true });
    await writeFile(join(this.chatDir(meta.id), 'meta.json'), JSON.stringify(meta, null, 2));
    await writeFile(join(this.chatDir(meta.id), 'messages.json'), '[]');
    return meta;
  }

  /** The complete transcript on disk, including the agent's internal nudges. */
  async chatMessages(chatId: string): Promise<StoredMessage[]> {
    const file = join(this.chatDir(chatId), 'messages.json');
    try { return JSON.parse(await readFile(file, 'utf8')) as StoredMessage[]; } catch { return []; }
  }

  private async chatMeta(chatId: string): Promise<ChatMeta> {
    try { return JSON.parse(await readFile(join(this.chatDir(chatId), 'meta.json'), 'utf8')) as ChatMeta; }
    catch { return { id: chatId, title: 'Chat', createdAt: new Date().toISOString(), updatedAt: '' }; }
  }

  private async saveChat(chatId: string, messages: StoredMessage[], titleHint?: string, contextFrom?: number) {
    await mkdir(this.chatDir(chatId), { recursive: true });
    // Write to a temporary file and rename, so a crash mid-write cannot leave a half transcript.
    const target = join(this.chatDir(chatId), 'messages.json');
    await writeFile(`${target}.tmp`, JSON.stringify(messages));
    await rename(`${target}.tmp`, target);
    const meta = await this.chatMeta(chatId);
    if (meta.title === 'New chat' && titleHint) meta.title = titleHint.slice(0, 60);
    if (contextFrom !== undefined) meta.contextFrom = contextFrom;
    meta.updatedAt = new Date().toISOString();
    await writeFile(join(this.chatDir(chatId), 'meta.json'), JSON.stringify(meta, null, 2));
  }

  private chatTools(run: Run): ToolDef[] {
    return [
      {
        name: 'search_jobs',
        description: 'Find fresh jobs from selected providers (company APIs, web search, LinkedIn).',
        parameters: obj({
          query: { type: 'string', description: 'Role keywords; alternatives with OR' },
          location: { type: 'string', description: 'City, country or Remote' },
          since_days: { type: 'number', description: 'Last N days' },
          since_hours: { type: 'number', description: 'Last N hours (overrides since_days; may be fractional, e.g. 0.25 for 15m)' },
          max_experience_years: { type: 'number' },
          use_web_search: { type: 'boolean' },
          sources: { type: 'array', items: { type: 'string', enum: [...JobSourceSchema.options] }, description: 'Specific providers, or omit for all ATS boards' },
          companies: { type: 'array', items: { type: 'string' } },
        }),
        run: async args => {
          const sinceMs = typeof args.since_hours === 'number' ? args.since_hours * 3_600_000 : Number(args.since_days ?? 3) * 86_400_000;
          const result = await this.discover({
            query: String(args.query ?? ''), location: String(args.location ?? ''),
            since: new Date(Date.now() - sinceMs).toISOString(),
            useWebSearch: Boolean(args.use_web_search), companies: Array.isArray(args.companies) ? args.companies.map(String) : [],
            ...(Array.isArray(args.sources) ? { sources: args.sources.map(String) as DiscoveryQuery['sources'] } : {}),
            ...(typeof args.max_experience_years === 'number' ? { maxExperienceYears: args.max_experience_years } : {}),
            maxResults: 60,
          }, message => run.emit({ type: 'log', message }));
          const top = result.jobs.filter(job => job.fit?.verdict !== 'skip').slice(0, 15);
          return { text: `Scanned ${result.stats.boardsScanned} boards, ${result.stats.postingsSeen} postings → ${result.jobs.length} matches (${top.length} shown, skips hidden). New companies added: ${result.companiesAdded}.\n${top.map(jobLine).join('\n')}${result.errors.length ? `\n(${result.errors.length} boards failed)` : ''}` };
        },
      },
      {
        name: 'list_jobs', description: 'List tracked jobs, optionally by status.',
        parameters: obj({ status: { type: 'string', enum: ['NEW', 'SAVED', 'APPLYING', 'APPLIED', 'SKIPPED', 'REJECTED', 'INTERVIEW', 'OFFER'] }, limit: { type: 'number' } }),
        run: async args => {
          const all = (await this.store.load()).jobs.filter(job => !args.status || job.status === args.status);
          const jobs = all.sort((a, b) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0)).slice(0, Math.min(25, Number(args.limit ?? 15)));
          return { text: `${all.length} jobs${args.status ? ` with status ${String(args.status)}` : ''}; showing ${jobs.length}:\n${jobs.map(jobLine).join('\n')}` };
        },
      },
      {
        name: 'sync_job_alerts', description: "Import jobs from the user's job-alert emails (LinkedIn, Naukri, Indeed...).",
        parameters: obj({ since_days: { type: 'number' } }),
        run: async args => {
          const result = await this.syncJobAlerts(typeof args.since_days === 'number' ? args.since_days : undefined);
          return { text: `Read ${result.messages} alert emails → ${result.added} jobs (${Object.entries(result.bySource).map(([name, count]) => `${name}: ${count}`).join(', ') || 'none'}). Use list_jobs or search to see them.` };
        },
      },
      {
        name: 'local_model',
        description: 'Start, stop or check the local AI model (glm = fast text, glm long = 32K context, gemma = vision). Only when asked.',
        parameters: obj({ action: { type: 'string', enum: ['status', 'start', 'stop'] }, preset: { type: 'string', enum: LOCAL_PRESETS.map(preset => preset.id) } }, ['action']),
        needsApproval: args => args.action === 'start' ? `Start local model "${String(args.preset ?? 'glm')}" (uses ~9–12 GB RAM and most of the GPU)` : null,
        run: async args => {
          if (args.action === 'stop') { await stopLocal(); return { text: 'Local model stopped; GPU and RAM are free.' }; }
          if (args.action === 'start') {
            const result = await startLocal(String(args.preset ?? 'glm'), DATA_DIR, need => this.watchdog.canStart(need));
            await this.settings.update({ llm: { local: { enabled: true } } });
            return { text: `Starting ${result.started}. It takes 2–3 minutes to load from the D: drive; it will be used automatically once ready.` };
          }
          const router = await this.router();
          await router.probeLocal(true);
          return { text: JSON.stringify({ ...router.status(), memory: this.watchdog.last }) };
        },
      },
      {
        name: 'follow_ups', description: 'Applied jobs with no response after N days (default 5), oldest first.',
        parameters: obj({ min_days: { type: 'number' } }),
        run: async args => {
          const min = Number(args.min_days ?? 5);
          const due = (await this.store.load()).jobs
            .filter(job => job.status === 'APPLIED' && (daysAgo(job.firstSeenAt) ?? 0) >= min)
            .sort((a, b) => (daysAgo(b.firstSeenAt) ?? 0) - (daysAgo(a.firstSeenAt) ?? 0));
          const window = due.filter(job => (daysAgo(job.firstSeenAt) ?? 0) <= 12).length;
          const stale = due.filter(job => (daysAgo(job.firstSeenAt) ?? 0) > 30).length;
          return { text: `${due.length} applied ${min}+ days ago with no response (${window} in the 5–12 day follow-up window, ${stale} older than 30 days — likely closed).\n${due.slice(0, 20).map(jobLine).join('\n')}` };
        },
      },
      {
        name: 'update_job', description: 'Change a tracked job status and/or notes.',
        parameters: obj({ id: { type: 'string' }, status: { type: 'string', enum: ['NEW', 'SAVED', 'APPLYING', 'APPLIED', 'SKIPPED', 'REJECTED', 'INTERVIEW', 'OFFER'] }, notes: { type: 'string' } }, ['id']),
        run: async args => {
          const job = await this.updateJob(String(args.id), { ...(args.status ? { status: args.status as JobStatus } : {}), ...(args.notes ? { notes: String(args.notes) } : {}) });
          return job ? { text: `Updated: ${jobLine(job)}` } : { text: 'No job with that id.', isError: true };
        },
      },
      {
        name: 'score_jobs', description: 'LLM fit scoring for specific job ids (costs tokens: shortlist only).',
        parameters: obj({ ids: { type: 'array', items: { type: 'string' } } }, ['ids']),
        run: async args => ({ text: JSON.stringify(await this.scoreJobs((args.ids as unknown[]).map(String)), null, 1) }),
      },
      {
        name: 'linkedin_jobs', description: "Search LinkedIn jobs via the user's signed-in browser (one results page, max one search per 45 s). Adds them to the tracker. To apply to one, use apply_with_browser with its job id (Easy Apply is supported; the user approves before Submit).",
        parameters: obj({ keywords: { type: 'string' }, location: { type: 'string' }, since_hours: { type: 'number' } }, ['keywords']),
        run: async args => {
          try {
            const jobs = await this.linkedinSearch(String(args.keywords), String(args.location ?? 'India'), Number(args.since_hours ?? 24));
            return { text: `${jobs.length} LinkedIn jobs:\n${jobs.slice(0, 20).map(jobLine).join('\n')}` };
          } catch (error) { return { text: error instanceof Error ? error.message : String(error), isError: true }; }
        },
      },
      {
        name: 'web_job_search', description: 'Find postings via free web search (Naukri, Wellfound, career pages). Unverified, dates unknown.',
        parameters: obj({ role: { type: 'string' }, location: { type: 'string' }, freshness: { type: 'string', enum: ['day', 'week', 'month'] } }, ['role']),
        run: async args => {
          const jobs = await this.webJobSearch(String(args.role), String(args.location ?? 'India'), (args.freshness as 'day' | 'week' | 'month') ?? 'week');
          return { text: jobs.length ? `${jobs.length} postings from web search (unverified):\n${jobs.slice(0, 20).map(jobLine).join('\n')}` : 'Web search returned no job postings (is SearXNG running, or the extension connected?).' };
        },
      },
      {
        name: 'funding_news', description: 'Startups that just raised money (RSS), newest first. They hire fast: use for outreach targets, then check their careers page.',
        parameters: obj({ since_hours: { type: 'number' }, region: { type: 'string', enum: ['india', 'global', 'all'] } }),
        run: async args => {
          const { items, errors } = await fetchFundingNews(publicFetch, { sinceHours: Number(args.since_hours ?? 72), region: (args.region as 'india' | 'global' | 'all') ?? 'all' });
          const lines = items.slice(0, 25).map((item, index) => `${index + 1}. ${item.company}${item.amount ? ` · ${item.amount}` : ''}${item.round ? ` · ${item.round}` : ''} (${item.source}, ${item.publishedAt ? ago(item.publishedAt) : 'date ?'})\n   ${item.url}`);
          return { text: `${lines.join('\n') || 'No funding rounds in that window.'}${errors.length ? `\n(feeds failed: ${errors.join('; ')})` : ''}
Next: for a promising one, fetch_page its site/careers, add_company if it has an ATS board, and draft a short honest email for the user to approve.` };
        },
      },
      {
        name: 'hiring_posts', description: 'Fresh "we\'re hiring" posts (LinkedIn/X) for a role, newest first. Returns links.',
        parameters: obj({ role: { type: 'string' }, location: { type: 'string' }, freshness: { type: 'string', enum: ['day', 'week'] } }, ['role']),
        run: async args => {
          const freshness = args.freshness === 'week' ? 'week' : 'day';
          const seen = new Set<string>();
          const hits = (await Promise.all(hiringPostQueries(String(args.role), String(args.location ?? '')).map(query => this.webSearch(query, run.id, freshness).catch(() => []))))
            .flat().filter(hit => /linkedin\.com\/(posts|feed)|x\.com\/|twitter\.com\//.test(hit.url) && !seen.has(hit.url) && seen.add(hit.url));
          return { text: hits.slice(0, 15).map((hit, index) => `${index + 1}. ${hit.title.slice(0, 90)}\n   ${hit.url}\n   ${hit.snippet.slice(0, 160)}`).join('\n') || `No fresh posts found (search engines index social posts slowly; try freshness "week", or LinkedIn search sorted by Latest in the browser).` };
        },
      },
      {
        name: 'web_search', description: 'Free web search: titles, URLs, snippets. Verify with fetch_page.',
        parameters: obj({ query: { type: 'string' } }, ['query']),
        run: async args => {
          const hits = await this.webSearch(String(args.query), run.id);
          return { text: hits.slice(0, 8).map((hit, index) => `${index + 1}. ${hit.title}\n   ${hit.url}\n   ${hit.snippet.slice(0, 200)}`).join('\n') || 'No results from any free engine (open the Asterick side panel to enable browser search). Try search_jobs instead.' };
        },
      },
      {
        name: 'draft_cover_letter', description: 'Honest 150–250 word cover letter for a tracked job id or job URL (human-writing skill). Never invent facts.',
        parameters: obj({ id: { type: 'string' }, url: { type: 'string' }, hook: { type: 'string', description: 'Verified company fact to open with.' } }),
        run: async args => {
          const data = await this.store.load();
          const job = args.id ? data.jobs.find(item => item.id === String(args.id)) : undefined;
          const posting = job ? `${job.title} at ${job.companyName}\n${job.description}` : args.url ? await fetchPageText(String(args.url), publicFetch, 5000) : '';
          if (!posting) return { text: 'Give a tracked job id or a job URL.', isError: true };
          const skill = (await this.skills.get('human-writing'))?.body ?? '';
          const profile = data.profile;
          const facts = [`Name: ${profile.fullName}`, `Experience: ${profile.yearsExperience} years`, `Skills: ${profile.skills.join(', ')}`,
            ...profile.experience.map(item => `${item.title} @ ${item.company} (${item.start}–${item.end}): ${item.bullets.join(' ')}`)].join('\n').slice(0, 5000);
          const llm = (await this.router()).forRole('answer_drafting');
          const BANNED = /\b(excited|thrilled|delighted to apply|writing to express|delve|tapestry|realm|intricate|pivotal|showcas\w*|leverag\w*|spearhead\w*|robust|seamless\w*|cutting-edge|passionate|testament|synergy|proven track record|perfect fit|fast-paced)\b|—/gi;
          const ask = async (extra: string) => (await llm.chat({ temperature: 0.7, max_completion_tokens: 900, messages: [
            { role: 'system', content: `${skill}\n\nWrite ONE cover letter following the playbook above. Use ONLY the candidate facts; numbers only if they appear in the facts. Output the letter text only, no subject line, no placeholders like [Company].` },
            { role: 'user', content: `CANDIDATE FACTS\n${facts}\n\nJOB POSTING\n${posting.slice(0, 5000)}${args.hook ? `\n\nVERIFIED HOOK: ${String(args.hook)}` : '\n\nNo verified company fact: describe what the role involves instead of praising the company.'}${extra}` },
          ] })).choices[0]?.message.content?.trim() ?? '';
          let letter = await ask('');
          const hits = [...new Set(letter.match(BANNED) ?? [])];
          // Self-check pass: one rewrite if banned AI-tells slipped in.
          if (hits.length) letter = await ask(`\n\nYour previous draft used banned words: ${hits.join(', ')}. Rewrite without them and without em dashes.\nPREVIOUS DRAFT:\n${letter}`);
          const words = letter.split(/\s+/).filter(Boolean).length;
          return { text: `${letter}\n\n(${words} words${hits.length ? `; rewrote once to remove: ${hits.join(', ')}` : ''}. Check every claim before using it.)` };
        },
      },
      {
        name: 'fetch_page', description: 'Fetch a URL as readable text (no JavaScript).',
        parameters: obj({ url: { type: 'string' } }, ['url']),
        run: async args => ({ text: await fetchPageText(String(args.url), publicFetch, 5000) }),
      },
      {
        name: 'add_company', description: "Add a careers board by URL (ATS auto-detected).",
        parameters: obj({ url: { type: 'string' }, name: { type: 'string' } }, ['url']),
        run: async args => {
          const found = await detectBoard(String(args.url), publicFetch);
          if (!found) return { text: 'Could not detect a supported ATS (Greenhouse/Lever/Ashby/Workday/SmartRecruiters/Recruitee) on that page.', isError: true };
          const added = await this.store.addCompanies([{ name: String(args.name ?? found.token), tags: ['manual'], ...found }]);
          return { text: added ? `Added ${found.ats} board "${found.token}".` : 'Already tracked.' };
        },
      },
      {
        name: 'apply_with_browser', description: "Start the browser agent on an application in the user's Chrome (asks before submitting). Returns a run id.",
        parameters: obj({ job_id: { type: 'string' }, url: { type: 'string' }, instructions: { type: 'string' } }),
        needsApproval: args => `Start the browser agent for ${String(args.job_id ?? args.url ?? 'this task')}`,
        run: async args => {
          if (!this.bridge.connected) return { text: 'The Chrome extension is not connected. Ask the user to open the Asterick side panel.', isError: true };
          const goal = String(args.instructions ?? 'Fill and submit the job application for this role using my profile.') + (args.url ? `\nURL: ${String(args.url)}` : '');
          const agentRun = await this.startBrowserAgent(goal, args.job_id ? { jobId: String(args.job_id) } : {});
          const position = this.queueState().queued.findIndex(item => item.id === agentRun.id) + 1;
          return { text: position ? `Queued as #${position} (run ${agentRun.id}); the browser agent works on a limited number of applications at once. Questions and the submit approval appear in the Agent panel and the side panel.` : `Browser agent started (run ${agentRun.id}). It will ask in the Agent panel / side panel before submitting.` };
        },
      },
      {
        name: 'queue_applications', description: 'Queue tracked jobs (ids from list_jobs) for the browser agent; each still asks before submitting.',
        parameters: obj({ job_ids: { type: 'array', items: { type: 'string' } } }, ['job_ids']),
        needsApproval: args => `Queue ${Array.isArray(args.job_ids) ? args.job_ids.length : 0} applications for the browser agent`,
        run: async args => {
          const ids = Array.isArray(args.job_ids) ? args.job_ids.map(String) : [];
          const runs = await this.enqueueJobs(ids);
          return { text: `Queued ${runs.length}: ${runs.map(item => item.title).join('; ')}. Watch them in the Agent panel.` };
        },
      },
      {
        name: 'queue_status', description: 'What the browser agent is doing and what is queued.',
        parameters: obj({}),
        run: async () => {
          const state = this.queueState();
          return { text: `${state.active.length ? state.active.map(item => `Now: ${item.title} (${item.status})`).join('\n') : 'Browser agent idle.'}\n${state.queued.map(item => `#${item.position} ${item.title}`).join('\n') || 'Queue empty.'}` };
        },
      },
      {
        name: 'llm_status', description: 'LLM providers available and token usage.',
        parameters: obj({}),
        run: async () => ({ text: JSON.stringify((await this.router()).status()) }),
      },
    ];
  }

  /** Messages sent while an earlier turn of the same chat is still running: shown at once, saved when their turn starts. */
  private waitingMessages = new Map<string, Array<{ runId: string; text: string }>>();

  /** The transcript as the chat screen should show it right now (saved messages plus any still waiting their turn). */
  async chatView(chatId: string): Promise<ViewMessage[]> {
    const saved = forView(await this.chatMessages(chatId));
    const waiting: ViewMessage[] = (this.waitingMessages.get(chatId) ?? []).map(item => ({ role: 'user', content: item.text, queued: true, runId: item.runId }));
    return [...saved, ...waiting];
  }

  async chatTurn(chatId: string, userText: string): Promise<Run> {
    if (!isValidChatId(chatId)) throw new Error('Invalid chat id.');
    const run = this.runs.create('chat', userText.slice(0, 80), { chatId });
    const previous = this.chatQueues.get(chatId);
    // Nothing running for this chat: save the message before answering the request, so a reload,
    // a tab switch or an API restart can never lose it.
    if (!previous) await this.saveChat(chatId, appendUserMessage(await this.chatMessages(chatId), userText), userText);
    else this.waitingMessages.set(chatId, [...(this.waitingMessages.get(chatId) ?? []), { runId: run.id, text: userText }]);
    const turn = (previous ?? Promise.resolve()).catch(() => undefined).then(() => this.runChatTurnNow(run, chatId, userText));
    this.chatQueues.set(chatId, turn);
    void turn.finally(() => { if (this.chatQueues.get(chatId) === turn) this.chatQueues.delete(chatId); });
    return run;
  }

  private async runChatTurnNow(run: Run, chatId: string, userText: string): Promise<void> {
    // The message is written to disk first, whatever happens next (stopped, no model, crash).
    let transcript = appendUserMessage(await this.chatMessages(chatId), userText);
    await this.saveChat(chatId, transcript, userText);
    const waiting = (this.waitingMessages.get(chatId) ?? []).filter(item => item.runId !== run.id);
    if (waiting.length) this.waitingMessages.set(chatId, waiting); else this.waitingMessages.delete(chatId);
    if (run.controller.signal.aborted) return; // stopped while queued behind another turn

    try {
      const router = await this.router();
      const llm = router.forRole('chat');
      // Long chats: the model gets a recent window plus a summary in MEMORY.md. The file keeps everything.
      const meta = await this.chatMeta(chatId);
      const window = contextWindow(transcript, meta.contextFrom ?? 0);
      if (window.toSummarise.length) {
        const summary = await summarizeIntoMemory(router.forRole('memory_summarize'), forModel(window.toSummarise)).catch(() => '');
        if (summary) await this.memory.remember(`Earlier in this chat:\n${summary}`, 'chat', chatId);
        await this.saveChat(chatId, transcript, userText, window.start);
      }
      const context = forModel(transcript.slice(window.start));
      const data = await this.store.load();
      const result = await runChatTurn(context, {
        llm, chatId, memory: this.memory, skills: this.skills, profile: data.profile, tools: this.chatTools(run),
        ...(data.resume ? { resumeFileName: data.resume.fileName } : {}),
        onEvent: event => run.emit(event),
        onApproval: async (_id, action, detail) => (await run.interact('approval', `${action}: ${detail}`)).ok,
        signal: run.controller.signal,
      });
      run.result = result.finalText;
      // Only what this turn added is appended; earlier history on disk is left untouched.
      transcript = [...transcript, ...markInternal(result.messages.slice(context.length))];
      await this.saveChat(chatId, transcript, userText);
      // Record the trajectory before emitting the terminal status so rating a just-stopped run never returns 404.
      await this.trajectories.record({ id: run.id, kind: 'chat', outcome: 'unknown', model: llm.lastProvider() ?? 'unknown', system: result.system, messages: result.messages, tools: result.tools }).catch(() => undefined);
      run.setStatus(result.stopped === 'aborted' ? 'stopped' : 'done');
    } catch (error) {
      if (run.controller.signal.aborted) {
        await this.trajectories.record({ id: run.id, kind: 'chat', outcome: 'unknown', model: 'unknown', system: '', messages: [], tools: [] }).catch(() => undefined);
        run.setStatus('stopped');
      } else {
        run.emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
        run.setStatus('failed');
      }
    }
  }
}
