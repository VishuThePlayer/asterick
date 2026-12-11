import type { CompanyBoard, RawPosting } from '@asterick/shared';
import { asArray, asRecord, asString, canonicalUrl, stripHtml, toIso, type UnknownRecord } from './http.js';
import { enrichWebPosting, inferWorkMode } from './web-jobs.js';

/**
 * Free, unauthenticated job feeds. These are the same JSON endpoints the companies'
 * own careers pages call, so discovery costs zero LLM tokens.
 */
export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; json(): Promise<unknown>; text(): Promise<string>; status?: number }>;
export type PublicBoard = { source: 'greenhouse' | 'lever' | 'ashby'; token: string };

type Mapper = (board: CompanyBoard, job: UnknownRecord) => RawPosting | null;

const posting = (fields: Omit<RawPosting, 'employmentType' | 'salaryMin' | 'salaryMax'> & Partial<RawPosting>): RawPosting => ({
  employmentType: null, salaryMin: null, salaryMax: null, ...fields,
});

const greenhouse: Mapper = (board, job) => {
  const url = canonicalUrl(asString(job.absolute_url));
  if (!url || !asString(job.id) || !asString(job.title)) return null;
  const location = asString(asRecord(job.location).name);
  return posting({
    source: 'greenhouse', sourceId: asString(job.id), canonicalUrl: url, companyName: board.name, title: asString(job.title),
    description: stripHtml(asString(job.content)), location,
    // first_published is the real posting date; updated_at moves on every edit.
    postedAt: toIso(job.first_published) ?? toIso(job.updated_at),
    applicationNumber: asString(job.requisition_id) || asString(job.internal_job_id) || asString(job.id) || null,
    workMode: inferWorkMode(`${location} ${asString(job.title)}`),
  });
};

const lever: Mapper = (board, job) => {
  const url = canonicalUrl(asString(job.hostedUrl));
  if (!url || !asString(job.id) || !asString(job.text)) return null;
  const categories = asRecord(job.categories);
  const locations = [asString(categories.location), ...asArray(categories.allLocations).map(asString)].filter(Boolean);
  const locText = [...new Set(locations)].join(', ');
  const salary = asRecord(job.salaryRange);
  return posting({
    source: 'lever', sourceId: asString(job.id), canonicalUrl: url, companyName: board.name, title: asString(job.text),
    description: asString(job.descriptionPlain) || stripHtml(asString(job.description)), location: locText,
    postedAt: toIso(job.createdAt), employmentType: asString(categories.commitment) || null,
    salaryMin: typeof salary.min === 'number' ? salary.min : null,
    salaryMax: typeof salary.max === 'number' ? salary.max : null,
    applicationNumber: asString(job.id) || null,
    workMode: asString(job.workplaceType) || inferWorkMode(locText),
    experienceLevel: asString(categories.level) || null,
    applyUrl: canonicalUrl(asString(job.applyUrl)),
  });
};

const ashby: Mapper = (board, job) => {
  const url = canonicalUrl(asString(job.jobUrl));
  if (!url || !asString(job.id) || !asString(job.title) || job.isListed === false) return null;
  const secondary = asArray(job.secondaryLocations).map(item => asString(asRecord(item).location)).filter(Boolean);
  const locText = [asString(job.location), ...secondary, job.isRemote ? 'Remote' : ''].filter(Boolean).join(', ');
  return posting({
    source: 'ashby', sourceId: asString(job.id), canonicalUrl: url, companyName: board.name, title: asString(job.title),
    description: asString(job.descriptionPlain), location: locText,
    postedAt: toIso(job.publishedAt), employmentType: asString(job.employmentType) || null,
    applicationNumber: asString(job.id) || null,
    workMode: asString(job.workplaceType) || (job.isRemote ? 'Remote' : inferWorkMode(locText)),
    applyUrl: canonicalUrl(asString(job.applyUrl)),
  });
};

const smartrecruiters: Mapper = (board, job) => {
  const id = asString(job.id);
  if (!id || !asString(job.name)) return null;
  const location = asRecord(job.location);
  const locText = [asString(location.city), asString(location.region), asString(location.country), location.remote ? 'Remote' : ''].filter(Boolean).join(', ');
  return posting({
    source: 'smartrecruiters', sourceId: id, canonicalUrl: `https://jobs.smartrecruiters.com/${encodeURIComponent(board.token)}/${encodeURIComponent(id)}`,
    companyName: board.name, title: asString(job.name), description: '',
    location: locText,
    postedAt: toIso(job.releasedDate), employmentType: asString(asRecord(job.typeOfEmployment).label) || null,
    applicationNumber: asString(job.refNumber) || id,
    workMode: location.remote ? 'Remote' : inferWorkMode(locText),
    experienceLevel: asString(asRecord(job.experienceLevel).label) || null,
  });
};

const recruitee: Mapper = (board, job) => {
  const url = canonicalUrl(asString(job.careers_url));
  if (!url || !asString(job.id) || !asString(job.title)) return null;
  const locText = asString(job.location) || [asString(job.city), asString(job.country)].filter(Boolean).join(', ');
  return posting({
    source: 'recruitee', sourceId: asString(job.id), canonicalUrl: url, companyName: board.name, title: asString(job.title),
    description: stripHtml(asString(job.description)), location: locText,
    postedAt: toIso(job.published_at) ?? toIso(job.created_at), employmentType: asString(job.employment_type_code) || null,
    applicationNumber: asString(job.job_code) || asString(job.requisition_id) || asString(job.id),
    workMode: job.remote === true ? 'Remote' : job.hybrid === true ? 'Hybrid' : inferWorkMode(locText),
    experienceLevel: asString(job.min_hours) || asString(job.experience_code) || null,
  });
};

/** Workday only returns relative text ("Posted 3 Days Ago"). Convert it to an approximate date. */
export function parseWorkdayPostedOn(text: string, now = new Date()): string | null {
  const value = text.toLowerCase();
  const day = 24 * 60 * 60 * 1000;
  if (value.includes('today')) return new Date(now).toISOString();
  if (value.includes('yesterday')) return new Date(now.getTime() - day).toISOString();
  const match = value.match(/(\d+)\+?\s*days?/);
  if (match) return new Date(now.getTime() - Number(match[1]) * day).toISOString();
  return null;
}

/**
 * Workday tenants share one rate limiter (HTTP 429 across all companies when hit in
 * parallel), so every Workday call goes through this single-file queue with spacing
 * and backoff. Slower, but it completes instead of failing 20 boards at once.
 */
const workdayChains = new Map<string, Promise<unknown>>();
const WORKDAY_SPACING_MS = 1_200;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function workdayQueued<T>(host: string, task: () => Promise<T>): Promise<T> {
  const chain = workdayChains.get(host) ?? Promise.resolve();
  const next = chain.then(async () => { try { return await task(); } finally { await pause(WORKDAY_SPACING_MS); } });
  workdayChains.set(host, next.catch(() => undefined));
  return next;
}
async function workdayPost(url: string, body: string, request: FetchLike, maxRetries = 3) {
  for (let attempt = 0; ; attempt++) {
    const response = await workdayQueued(new URL(url).host, () => request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body }));
    if (response.status !== 429 || attempt >= maxRetries) return response;
    await pause(4_000 * 2 ** attempt);
  }
}

async function workdayJobs(board: CompanyBoard, request: FetchLike, maxPages: number, searchText: string, maxRetries = 3): Promise<RawPosting[]> {
  if (!board.host || !board.site) throw new Error(`Workday board ${board.name} needs host and site.`);
  const base = `https://${board.host}/wday/cxs/${encodeURIComponent(board.token)}/${encodeURIComponent(board.site)}`;
  const out: RawPosting[] = [];
  for (let page = 0; page < maxPages; page++) {
    const response = await workdayPost(`${base}/jobs`, JSON.stringify({ appliedFacets: {}, limit: 20, offset: page * 20, searchText }), request, maxRetries);
    if (!response.ok) throw new Error(`Workday ${board.name} returned HTTP ${response.status ?? '?'}`);
    const data = asRecord(await response.json());
    const items = asArray(data.jobPostings).map(asRecord);
    for (const job of items) {
      const path = asString(job.externalPath);
      if (!path || !asString(job.title)) continue;
      const url = canonicalUrl(`https://${board.host}/en-US/${board.site}${path}`);
      if (!url) continue;
      const bullets = asArray(job.bulletFields).map(asString).filter(Boolean);
      const reqId = bullets.find(item => /^(?:JR|REQ|R-|J-)[A-Z0-9_-]*$/i.test(item.trim()) || /^\d{5,}$/.test(item.trim()))
        ?? path.split('/').filter(Boolean).pop()
        ?? path;
      const locText = asString(job.locationsText);
      out.push(posting({
        source: 'workday', sourceId: path, canonicalUrl: url, companyName: board.name, title: asString(job.title),
        description: bullets.join(' · '), location: locText,
        postedAt: parseWorkdayPostedOn(asString(job.postedOn)),
        applicationNumber: reqId,
        workMode: inferWorkMode(`${bullets.join(' ')} ${locText}`),
      }));
    }
    // Results come newest-first; stop paging once past ~30 days or out of results.
    const last = items.at(-1);
    if (items.length < 20 || (last && /30\+/.test(asString(last.postedOn)))) break;
  }
  return out;
}

async function amazonJobs(board: CompanyBoard, request: FetchLike, searchText: string): Promise<RawPosting[]> {
  const params = new URLSearchParams({ sort: 'recent', result_limit: '100', offset: '0', country: board.token, base_query: searchText });
  const response = await request(`https://www.amazon.jobs/en/search.json?${params}`);
  if (!response.ok) throw new Error(`amazon.jobs returned HTTP ${response.status ?? '?'}`);
  return asArray(asRecord(await response.json()).jobs).map(asRecord).flatMap(job => {
    const url = canonicalUrl(`https://www.amazon.jobs${asString(job.job_path)}`);
    if (!url || !asString(job.title)) return [];
    const locText = [asString(job.city), asString(job.country_code)].filter(Boolean).join(', ');
    const descParts = [asString(job.basic_qualifications), asString(job.preferred_qualifications), asString(job.description_short), asString(job.description)].filter(Boolean);
    return [posting({
      source: 'amazon', sourceId: asString(job.id_icims) || asString(job.id), canonicalUrl: url, companyName: board.name, title: asString(job.title),
      description: stripHtml(descParts.join('\n')),
      location: locText, postedAt: toIso(job.posted_date),
      applicationNumber: asString(job.id_icims) || asString(job.id) || null,
      employmentType: asString(job.job_schedule_type) || null,
      workMode: inferWorkMode(`${asString(job.title)} ${locText} ${asString(job.description_short)}`),
    })];
  });
}

/**
 * Keka career portals (common with Indian startups): the SPA loads
 * /careers/api/embedjobs/default/active/{orgId}; orgId is a GUID in the careers HTML.
 * Gives exact publishedOn timestamps and the experience range.
 */
async function kekaJobs(board: CompanyBoard, request: FetchLike): Promise<RawPosting[]> {
  const base = `https://${encodeURIComponent(board.token)}.keka.com/careers`;
  const page = await request(`${base}/`);
  if (!page.ok) throw new Error(`Keka ${board.token} careers page HTTP ${page.status ?? '?'}`);
  const orgId = (await page.text()).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
  if (!orgId) throw new Error(`Keka ${board.token}: no portal id found`);
  const response = await request(`${base}/api/embedjobs/default/active/${orgId}`);
  if (!response.ok) throw new Error(`Keka ${board.token} jobs HTTP ${response.status ?? '?'}`);
  return asArray(await response.json()).map(asRecord).flatMap(job => {
    const id = asString(job.id);
    if (!id || !asString(job.title)) return [];
    const locations = asArray(job.jobLocations).map(asRecord).map(loc => [asString(loc.city) || asString(loc.name), asString(loc.countryName)].filter(Boolean).join(', '));
    const experience = asString(job.experience);
    const locText = [...new Set(locations)].join('; ');
    return [posting({
      source: 'keka', sourceId: id, canonicalUrl: `${base}/jobdetails/${id}`, companyName: board.name, title: asString(job.title),
      // Put the stated experience range first so the years parser sees it.
      description: `${experience ? `Experience: ${experience} of experience
` : ''}Skills: ${asArray(job.skillNames).map(asString).join(', ')}
${stripHtml(asString(job.description))}`,
      location: locText, postedAt: toIso(job.publishedOn),
      applicationNumber: asString(job.jobCode) || asString(job.requisitionId) || id,
      experienceLevel: experience || null,
      workMode: inferWorkMode(`${locText} ${asString(job.title)}`),
    })];
  });
}

export type BoardOptions = { workdayPages?: number; searchText?: string; workdayRetries?: number };

/** Fetch every posting on one company board, normalised to RawPosting. */
export async function fetchBoard(board: CompanyBoard, request: FetchLike = fetch, options: BoardOptions = {}): Promise<RawPosting[]> {
  const token = encodeURIComponent(board.token);
  const searchText = options.searchText ?? '';
  if (board.ats === 'workday') return workdayJobs(board, request, options.workdayPages ?? 3, searchText, options.workdayRetries ?? 3);
  if (board.ats === 'amazon') return amazonJobs(board, request, searchText);
  if (board.ats === 'keka') return kekaJobs(board, request);
  const endpoints = {
    greenhouse: `https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=true`,
    lever: `https://api.lever.co/v0/postings/${token}?mode=json`,
    ashby: `https://api.ashbyhq.com/posting-api/job-board/${token}?includeCompensation=true`,
    smartrecruiters: `https://api.smartrecruiters.com/v1/companies/${token}/postings?limit=100`,
    recruitee: `https://${token}.recruitee.com/api/offers/`,
  } as const;
  const response = await request(endpoints[board.ats]);
  if (!response.ok) throw new Error(`${board.ats} board "${board.token}" failed: ${(await response.text()).slice(0, 200)}`);
  const payload = await response.json();
  const rows = board.ats === 'lever' ? asArray(payload)
    : board.ats === 'smartrecruiters' ? asArray(asRecord(payload).content)
      : board.ats === 'recruitee' ? asArray(asRecord(payload).offers)
        : asArray(asRecord(payload).jobs);
  const mapper = { greenhouse, lever, ashby, smartrecruiters, recruitee }[board.ats];
  return rows.map(asRecord).map(job => mapper(board, job)).filter((item): item is RawPosting => item !== null);
}

/** Back-compat helpers used by earlier code and tests. */
export async function discoverBoard(board: PublicBoard, request: FetchLike = fetch): Promise<RawPosting[]> {
  return fetchBoard({ name: board.token, ats: board.source, token: board.token, tags: [] }, request);
}

export async function discoverPublicBoards(boards: PublicBoard[], query: string, request: FetchLike = fetch): Promise<RawPosting[]> {
  const normalizedQuery = query.trim().toLowerCase();
  const batches = await Promise.all(boards.map(board => discoverBoard(board, request)));
  const unique = new Map<string, RawPosting>();
  for (const item of batches.flat()) {
    const haystack = [item.title, item.companyName, item.location, item.description].join(' ').toLowerCase();
    if ((!normalizedQuery || haystack.includes(normalizedQuery)) && !unique.has(item.canonicalUrl)) unique.set(item.canonicalUrl, item);
  }
  return [...unique.values()];
}

/**
 * Fetch the full job description, application number, and extra metadata for sparse ATS
 * list items (`smartrecruiters`, `workday`) or arbitrary job posting pages (`web_search`).
 */
export async function enrichBoardPosting(
  item: RawPosting,
  board: Pick<CompanyBoard, 'ats' | 'token' | 'host' | 'site' | 'name'> | null | undefined,
  request: FetchLike = fetch,
): Promise<RawPosting> {
  if (item.source === 'smartrecruiters' && board) {
    const response = await request(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(board.token)}/postings/${encodeURIComponent(item.sourceId)}`);
    if (response.ok) {
      const detail = asRecord(await response.json());
      const sections = asRecord(asRecord(detail.jobAd).sections);
      const parts = ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation']
        .map(key => stripHtml(asString(asRecord(sections[key]).text)))
        .filter(Boolean);
      const description = parts.join('\n\n');
      return {
        ...item,
        description: description || item.description,
        applicationNumber: asString(detail.refNumber) || item.applicationNumber || item.sourceId,
        employmentType: asString(asRecord(detail.typeOfEmployment).label) || item.employmentType,
        experienceLevel: asString(asRecord(detail.experienceLevel).label) || item.experienceLevel,
        applyUrl: canonicalUrl(asString(detail.applyUrl) || asString(detail.postingUrl)) ?? item.applyUrl ?? null,
      };
    }
  }
  if (item.source === 'workday' && board?.host && board?.site) {
    const path = item.sourceId.startsWith('/') ? item.sourceId : `/${item.sourceId}`;
    const url = `https://${board.host}/wday/cxs/${encodeURIComponent(board.token)}/${encodeURIComponent(board.site)}${path}`;
    const response = await request(url);
    if (response.ok) {
      const detail = asRecord(await response.json());
      const info = asRecord(detail.jobPostingInfo);
      const description = stripHtml(asString(info.jobDescription));
      return {
        ...item,
        description: description || item.description,
        applicationNumber: asString(info.jobReqId) || item.applicationNumber || null,
        employmentType: asString(info.timeType) || item.employmentType,
        workMode: asString(info.remoteType) || inferWorkMode(description) || item.workMode || null,
        applyUrl: canonicalUrl(asString(info.externalUrl)) ?? item.applyUrl ?? null,
        postedAt: item.postedAt ?? toIso(info.startDate) ?? null,
      };
    }
  }
  if (item.description.length < 250 && item.source !== 'linkedin') {
    return enrichWebPosting(item, request).catch(() => item);
  }
  return item;
}
