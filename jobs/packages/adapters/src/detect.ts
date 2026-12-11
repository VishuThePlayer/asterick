import type { CompanyBoard } from '@asterick/shared';
import type { FetchLike } from './public-feeds.js';

type Detected = Omit<CompanyBoard, 'name' | 'tags'>;

/** Recognise an ATS board from any URL that points at it (job link, careers page, embed src). */
export function detectBoardFromUrl(value: string): Detected | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  const first = parts[0] ?? '';

  if (/(^|\.)greenhouse\.io$/.test(host)) {
    const embedFor = url.searchParams.get('for');
    if (embedFor) return { ats: 'greenhouse', token: embedFor, careersUrl: value };
    if (first && first !== 'embed') return { ats: 'greenhouse', token: first, careersUrl: value };
  }
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') return first ? { ats: 'lever', token: first, careersUrl: value } : null;
  if (host === 'jobs.ashbyhq.com') return first ? { ats: 'ashby', token: first, careersUrl: value } : null;
  if (host.endsWith('.recruitee.com')) return { ats: 'recruitee', token: host.split('.')[0] ?? '', careersUrl: value };
  if (host === 'jobs.smartrecruiters.com' || host === 'careers.smartrecruiters.com') return first ? { ats: 'smartrecruiters', token: first, careersUrl: value } : null;
  const workday = host.match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/);
  if (workday) {
    // Paths look like /en-US/<site>/job/... or /<site>/...
    const site = /^[a-z]{2}-[A-Z]{2}$/.test(first) ? parts[1] : first;
    if (site) return { ats: 'workday', token: workday[1] ?? '', host, site, careersUrl: value };
  }
  const keka = host.match(/^([a-z0-9-]+)\.keka\.com$/);
  if (keka?.[1] && keka[1] !== 'app' && keka[1] !== 'www') return { ats: 'keka', token: keka[1], careersUrl: value };
  if (host === 'www.amazon.jobs' || host === 'amazon.jobs') return { ats: 'amazon', token: 'IND', careersUrl: value };
  return null;
}

const EMBED_PATTERNS = [
  /https?:\/\/(?:boards|job-boards)\.greenhouse\.io\/[^"'\s<>]+/gi,
  /https?:\/\/boards\.greenhouse\.io\/embed\/job_board[^"'\s<>]*/gi,
  /https?:\/\/jobs\.(?:eu\.)?lever\.co\/[^"'\s<>]+/gi,
  /https?:\/\/jobs\.ashbyhq\.com\/[^"'\s<>]+/gi,
  /https?:\/\/[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com\/[^"'\s<>]+/gi,
  /https?:\/\/[a-z0-9-]+\.recruitee\.com[^"'\s<>]*/gi,
  /https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/[^"'\s<>]+/gi,
  /https?:\/\/[a-z0-9-]+\.keka\.com\/careers[^"'\s<>]*/gi,
];

/**
 * Find a company's ATS from its careers page: first the final URL after redirects,
 * then any ATS links/iframes/scripts embedded in the HTML. Zero LLM tokens.
 */
export async function detectBoard(careersUrl: string, request: FetchLike = fetch): Promise<Detected | null> {
  const direct = detectBoardFromUrl(careersUrl);
  if (direct) return direct;
  const response = await request(careersUrl);
  if (!response.ok) return null;
  const html = await response.text();
  const ghFor = html.match(/greenhouse\.io\/embed\/job_board(?:\/js)?\?for=([a-z0-9_-]+)/i);
  if (ghFor?.[1]) return { ats: 'greenhouse', token: ghFor[1], careersUrl };
  for (const pattern of EMBED_PATTERNS) {
    for (const match of html.match(pattern) ?? []) {
      const found = detectBoardFromUrl(match.replace(/&amp;/g, '&'));
      if (found) return { ...found, careersUrl };
    }
  }
  return null;
}
