import type { RawPosting } from '@asterick/shared';
import { detectBoardFromUrl } from './detect.js';
import { asArray, asRecord, asString, BROWSER_UA, stripHtml } from './http.js';
import type { FetchLike } from './public-feeds.js';
import type { SearchHit } from './search.js';

/**
 * Jobs straight from web-search results (Naukri, Instahyre, Wellfound, company career pages…).
 * Snippet metadata + optional page/JSON-LD fetch give real descriptions, posting dates, and IDs.
 */
export function webJobQueries(role: string, location: string): string[] {
  const where = location ? ` ${location}` : ' India';
  return [
    `${role} jobs${where} apply`,
    `${role}${where} (site:naukri.com OR site:instahyre.com OR site:wellfound.com OR site:cutshort.io OR site:foundit.in)`,
    `"${role}"${where} careers "apply now"`,
  ];
}

export function inferWorkMode(text: string): string | null {
  if (/\bremote\b|\bwork from home\b|\bwfh\b/i.test(text)) return 'Remote';
  if (/\bhybrid\b/i.test(text)) return 'Hybrid';
  if (/\bon[- ]?site\b|\bin[- ]?office\b/i.test(text)) return 'On-site';
  return null;
}

/** Parse ISO timestamps or relative labels ("15 minutes ago", "2 hours ago", "Today", "Dec 2, 2026"). */
export function parseRelativeOrIsoDate(raw: string, now = new Date()): string | null {
  const value = raw.replace(/\s+/g, ' ').trim();
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  const lower = value.toLowerCase();
  if (/\b(just now|moments? ago|few seconds ago)\b/.test(lower)) return now.toISOString();
  if (/\btoday\b/.test(lower)) return now.toISOString();
  if (/\byesterday\b/.test(lower)) return new Date(now.getTime() - 86_400_000).toISOString();
  const rel = lower.match(/\b(\d+)\+?\s*(second|sec|s|minute|min|m|hour|hr|h|day|d|week|wk|w|month|mo)s?\s*ago\b/);
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2]!;
    const mult = unit === 's' || unit.startsWith('sec') ? 1_000
      : unit === 'm' || unit.startsWith('min') ? 60_000
        : unit === 'h' || unit.startsWith('hr') || unit.startsWith('hour') ? 3_600_000
          : unit === 'd' || unit.startsWith('day') ? 86_400_000
            : unit === 'w' || unit.startsWith('wk') || unit.startsWith('week') ? 7 * 86_400_000
              : 30 * 86_400_000;
    return new Date(now.getTime() - amount * mult).toISOString();
  }
  const monthDate = value.match(/\b(?:Posted\s+(?:on\s+)?)?((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4})\b/i);
  if (monthDate?.[1] && !Number.isNaN(Date.parse(monthDate[1]))) return new Date(monthDate[1]).toISOString();
  return null;
}

export function extractApplicationNumber(text: string, url = ''): string | null {
  const fromText = text.match(/\b(?:req(?:uisition)?|job|application|ref(?:erence)?)\s*(?:id|no\.?|number|code|#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9_-]{2,28})/i)?.[1];
  if (fromText && !/^(?:description|title|location|type|posted|details)$/i.test(fromText)) return fromText;
  const fromUrl = url.match(/(?:\/jobs?\/(?:view\/)?(?:[^/?#]*-)?|\/positions?\/|\/requisitions?\/)(\d{5,})(?:[/?#]|$)/i)?.[1]
    ?? url.match(/job-listings-.*-(\d{6,})(?:[/?#]|$)/i)?.[1];
  return fromUrl ?? null;
}

export function extractApplicantCount(text: string): string | null {
  const hit = text.match(/\b(Be among the first \d+\s+applicants?|Be an early applicant|Over \d+\+?\s+applicants?|\d[\d,]*\+?\s+(?:people clicked apply|applicants?))\b/i)?.[1];
  return hit ? hit.replace(/\s+/g, ' ').trim() : null;
}

const JOB_PATH = [
  /naukri\.com\/job-listings-/i, /linkedin\.com\/jobs\/view\//i, /indeed\.com\/(viewjob|rc\/clk|pagead)/i, /instahyre\.com\/job-/i,
  /wellfound\.com\/(jobs\/\d|l\/)/i, /cutshort\.io\/job\//i, /foundit\.in\/job\//i, /glassdoor\.[a-z.]+\/job-listing\//i, /hirist\.tech\/j\//i,
  // Generic single-posting shapes on company sites: /jobs/<slug>, /careers/<slug>, /job/<id>, /positions/<slug>
  /\/(jobs?|careers?|positions?|openings?|vacanc(y|ies)|opportunit(y|ies))\/[^/?#]*[a-z][^/?#]*[-_/][^?#]{3,}/i,
  /\/(jobs?|positions?|requisitions?)\/\d{3,}/i,
];
const LIST_PAGE = new RegExp([
  '-jobs(-in-[a-z-]+)?(\\.(html?)|\\?|$|\\/$)',
  '-jobs-[a-z0-9-]+(\\.html?|\\/?)$',
  '\\/(jobs?|careers?|openings?|positions?)\\/?(\\?|$)',
  '\\/search\\b',
  '[?&](q|query|keywords?|k|location|loc|city|page|sort|filter|category|department)=',
  '\\/jobs\\/search',
  '_SRCH_|SRCH_IL',
  '\\/(category|categories|tag|tags|topic|topics|team|teams|department|departments|location|locations|city|cities|state|country|filter|browse|explore|discover|about|culture|benefits|perks|faq|life-at-[^/]+|campus|students|university|graduates|early-careers|saved|alerts|login|signup|register|company|companies|salaries?|reviews?|interviews?|articles?|news|blog|guides?)(\\/|$)',
  '[-\\/](all-jobs|all-openings|open-positions|open-roles|current-openings|job-openings|job-vacancies|vacancies|search-jobs|find-jobs|jobs-by-[^/?#]+)(\\.[a-z]+)?(\\?|$|\\/$)',
].join('|'), 'i');
const GENERIC_CATEGORY_TAIL = /\/(jobs?|careers?|openings?|positions?)\/(software-engineering|engineering|backend|frontend|fullstack|full-stack|product|design|marketing|sales|operations|finance|hr|people|india|bengaluru|bangalore|mumbai|delhi|hyderabad|pune|chennai|remote|hybrid)\/?$/i;
const NON_JOB_HOST = /(^|\.)(reddit\.com|quora\.com|medium\.com|youtube\.com|wikipedia\.org|ambitionbox\.com|levels\.fyi)$/i;
const NON_POSTING_TITLE = /^[\d,.+]+\+?\s|\b(\d[\d,.]*\+?\s+)?(jobs?|roles?|positions?|openings?|vacancies|careers?)\s+(in|at|for|near|around)\b|\b(all|current|latest|fresh|new|top|best|\d+)\s+(open\s+)?(jobs?|roles?|positions?|openings?|vacancies)\b|\bjob\s+(vacancies|openings|alerts?|search|listings?|opportunities)\b|\bjobs?,?\s+employment\b|^(join\s+(our|the)\s+|explore\s+|life\s+at\s+|work\s+(at|with)\s+|careers?\s+at\s+|open\s+(roles|positions)\s+at\s+)/i;
const SITE_SUFFIX = /\s*[|\-–—:]\s*(naukri\.com|linkedin|indeed(\.com)?|glassdoor|instahyre|wellfound( \(formerly angellist talent\))?|cutshort|foundit|hirist|careers?|jobs?)\s*$/i;

/** "Backend Engineer - Acme - Bengaluru" / "Acme hiring Backend Engineer in Bengaluru" / "Backend Engineer at Acme". */
export function splitJobTitle(raw: string): { title: string; company: string; location: string } {
  let text = raw.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 2; i++) text = text.replace(SITE_SUFFIX, '').trim();
  const hiring = /^(.{2,60}?)\s+(?:is\s+)?hiring\s+(?:for\s+)?(.{3,90}?)(?:\s+in\s+(.{2,60}))?$/i.exec(text);
  if (hiring) return { company: hiring[1]!.trim(), title: hiring[2]!.trim(), location: (hiring[3] ?? '').trim() };
  const at = /^(.{3,90}?)\s+(?:at|@)\s+(.{2,60}?)(?:\s+in\s+(.{2,60}))?$/i.exec(text);
  if (at) return { title: at[1]!.trim(), company: at[2]!.trim(), location: (at[3] ?? '').trim() };
  const parts = text.split(/\s+[-–—|]\s+/).map(part => part.trim()).filter(Boolean);
  if (parts.length >= 2) return { title: parts[0]!, company: parts[1]!, location: parts[2] ?? '' };
  return { title: text, company: '', location: '' };
}

export function hitToPosting(hit: Pick<SearchHit, 'title' | 'url' | 'snippet'>, now = new Date()): RawPosting | null {
  let url: URL;
  try { url = new URL(hit.url); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.replace(/^www\./, '');
  if (NON_JOB_HOST.test(host)) return null;
  // Postings on a supported ATS come through the verified board feeds instead.
  if (detectBoardFromUrl(hit.url)) return null;
  const full = url.href;
  const pathAndQuery = url.pathname + url.search;
  if (LIST_PAGE.test(pathAndQuery) || GENERIC_CATEGORY_TAIL.test(url.pathname) || !JOB_PATH.some(pattern => pattern.test(full))) return null;
  const parsed = splitJobTitle(hit.title);
  // Filter out search results pages, category hubs, and career marketing pages.
  if (NON_POSTING_TITLE.test(hit.title)) return null;
  if (parsed.title.length < 2 || /^(jobs?|careers?|home|openings?)$/i.test(parsed.title)) return null;
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|ref|src|source|trk|position|pageNum)/i.test(key)) url.searchParams.delete(key);
  const combined = `${hit.title} ${hit.snippet}`;
  return {
    source: /linkedin\.com$/.test(host) ? 'linkedin' : 'web_search',
    sourceId: url.href,
    canonicalUrl: url.href,
    companyName: parsed.company || host,
    title: parsed.title.slice(0, 140),
    description: hit.snippet.slice(0, 1500),
    location: parsed.location,
    postedAt: parseRelativeOrIsoDate(combined, now),
    employmentType: null,
    salaryMin: null,
    salaryMax: null,
    applicationNumber: extractApplicationNumber(combined, url.href),
    applicantCount: extractApplicantCount(combined),
    workMode: inferWorkMode(`${combined} ${url.href}`),
    experienceLevel: null,
    applyUrl: null,
  };
}

function findJobPostingJsonLd(node: unknown): Record<string, unknown> | null {
  if (Array.isArray(node)) {
    for (const item of node) { const found = findJobPostingJsonLd(item); if (found) return found; }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const obj = node as Record<string, unknown>;
  const type = obj['@type'];
  if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) return obj;
  if (obj['@graph']) return findJobPostingJsonLd(obj['@graph']);
  return null;
}

/** Extract full JD, posting date, application number, salary, and work metadata from a job HTML page. */
export function parseJobHtmlDetails(html: string, url: string, now = new Date()): Partial<RawPosting> {
  const out: Partial<RawPosting> = {};
  for (const script of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const ld = findJobPostingJsonLd(JSON.parse(script[1] ?? ''));
      if (!ld) continue;
      const desc = stripHtml(asString(ld.description));
      if (desc.length > 40) out.description = desc.slice(0, 12_000);
      const posted = parseRelativeOrIsoDate(asString(ld.datePosted), now);
      if (posted) out.postedAt = posted;
      const emp = Array.isArray(ld.employmentType) ? asArray(ld.employmentType).map(asString).filter(Boolean).join(', ') : asString(ld.employmentType);
      if (emp) out.employmentType = emp;
      const locType = asString(ld.jobLocationType);
      if (/TELECOMMUTE/i.test(locType)) out.workMode = 'Remote';
      const ident = asRecord(ld.identifier);
      const appNo = asString(ident.value) || asString(ld.identifier);
      if (appNo) out.applicationNumber = appNo;
      const sal = asRecord(ld.baseSalary);
      const val = asRecord(sal.value);
      const min = typeof val.minValue === 'number' ? val.minValue : typeof val.value === 'number' ? val.value : null;
      const max = typeof val.maxValue === 'number' ? val.maxValue : min;
      if (min !== null) out.salaryMin = min;
      if (max !== null) out.salaryMax = max;
      const exp = asRecord(ld.experienceRequirements);
      const months = typeof exp.monthsOfExperience === 'number' ? exp.monthsOfExperience : null;
      if (months !== null) out.experienceLevel = `${Math.round(months / 12)} yrs`;
      else if (asString(ld.experienceRequirements)) out.experienceLevel = asString(ld.experienceRequirements);
      break;
    } catch { /* ignore malformed JSON-LD */ }
  }

  const cleanText = stripHtml(html.replace(/<(script|style|noscript|svg|nav|footer)[\s\S]*?<\/\1>/gi, ' ')).slice(0, 12_000);
  if (!out.description && cleanText.length > 80) out.description = cleanText;
  const full = `${out.description ?? ''}\n${cleanText}`;
  out.postedAt ??= parseRelativeOrIsoDate(cleanText.slice(0, 2000), now);
  out.applicationNumber ??= extractApplicationNumber(full, url);
  out.applicantCount ??= extractApplicantCount(cleanText);
  out.workMode ??= inferWorkMode(cleanText.slice(0, 2500));
  return out;
}

/** Fetch a job's web page and fill missing description, date, application number, and applicant count. */
export async function enrichWebPosting(posting: RawPosting, request: FetchLike = fetch, now = new Date()): Promise<RawPosting> {
  const response = await request(posting.canonicalUrl, { headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' } });
  if (!response.ok) return posting;
  const html = await response.text();
  const extra = parseJobHtmlDetails(html, posting.canonicalUrl, now);
  return {
    ...posting,
    description: (extra.description && extra.description.length > posting.description.length) ? extra.description : posting.description,
    postedAt: posting.postedAt ?? extra.postedAt ?? null,
    employmentType: posting.employmentType ?? extra.employmentType ?? null,
    salaryMin: posting.salaryMin ?? extra.salaryMin ?? null,
    salaryMax: posting.salaryMax ?? extra.salaryMax ?? null,
    applicationNumber: posting.applicationNumber ?? extra.applicationNumber ?? null,
    applicantCount: posting.applicantCount ?? extra.applicantCount ?? null,
    workMode: posting.workMode ?? extra.workMode ?? null,
    experienceLevel: posting.experienceLevel ?? extra.experienceLevel ?? null,
  };
}

export type LinkedInCard = {
  id: string;
  title: string;
  company: string;
  location: string;
  postedAt: string;
  url: string;
  description?: string;
  applicantCount?: string;
  applicationNumber?: string;
  workMode?: string;
  employmentType?: string;
  experienceLevel?: string;
  easyApply?: boolean;
  applyUrl?: string;
};

/** Labels of LinkedIn's card buttons ("Share negative feedback", "Dismiss job", "Save"…). They are never a job title. */
const LINKEDIN_BUTTON_LABEL = /\b(feedback|dismiss|save|share|hide|report|undo|easy apply|promoted)\b/i;

const LINKEDIN_NOISE = /\b(promoted|easy apply|actively reviewing applicants|be an early applicant|reposted|viewed|saved)\b/gi;

function cleanLinkedInTitle(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/\s+with verification$/i, '')
    .replace(/^Verified\s*[·:-]?\s*/i, '')
    .replace(/^(.{4,}?)\s+\1$/, '$1')
    .trim();
}

function cleanLinkedInCompanyAndLocation(rawCompany: string, rawLocation: string): { company: string; location: string } {
  let company = rawCompany.replace(/\s+/g, ' ').trim();
  let location = rawLocation.replace(/\s+/g, ' ').replace(LINKEDIN_NOISE, '').replace(/\s*·\s*$/g, '').replace(/^\s*·\s*/g, '').trim();
  // Some LinkedIn cards put "Acme · Bengaluru (Hybrid)" inside the subtitle element.
  if (company.includes(' · ')) {
    const [head, ...rest] = company.split(/\s+·\s+/).map(part => part.trim()).filter(Boolean);
    if (head) company = head;
    if (!location && rest.length) location = rest.join(' · ').replace(LINKEDIN_NOISE, '').trim();
  }
  return { company: company || 'Unknown (LinkedIn)', location };
}

/** Cards the extension read from a LinkedIn job-search page in the user's own browser. */
export function linkedinCardsToPostings(cards: LinkedInCard[], now = new Date()): RawPosting[] {
  const seen = new Set<string>();
  const out: RawPosting[] = [];
  for (const card of cards) {
    if (!/^\d{6,}$/.test(card.id) || seen.has(card.id)) continue;
    const title = cleanLinkedInTitle(card.title);
    if (!title || LINKEDIN_BUTTON_LABEL.test(title)) continue;
    seen.add(card.id);
    const { company, location } = cleanLinkedInCompanyAndLocation(card.company, card.location);
    const desc = (card.description ?? '').trim();
    const applicant = card.applicantCount?.trim() || extractApplicantCount(`${card.location} ${desc}`) || null;
    const workMode = card.workMode?.trim() || inferWorkMode(`${location} ${desc.slice(0, 600)}`) || null;
    const appNo = card.applicationNumber?.trim() || (desc ? extractApplicationNumber(desc) : null) || card.id;
    let applyUrl: string | null = null;
    if (card.applyUrl) { try { applyUrl = new URL(card.applyUrl).href; } catch { applyUrl = null; } }
    out.push({
      source: 'linkedin',
      sourceId: card.id,
      canonicalUrl: `https://www.linkedin.com/jobs/view/${card.id}/`,
      companyName: company,
      title: title.slice(0, 140),
      description: desc.slice(0, 12_000),
      location,
      postedAt: parseRelativeOrIsoDate(card.postedAt, now),
      employmentType: card.employmentType?.trim() || null,
      salaryMin: null,
      salaryMax: null,
      applicationNumber: appNo,
      applicantCount: applicant,
      workMode,
      experienceLevel: card.experienceLevel?.trim() || null,
      applyUrl,
      ...(card.easyApply !== undefined ? { easyApply: card.easyApply } : {}),
    });
  }
  return out;
}
