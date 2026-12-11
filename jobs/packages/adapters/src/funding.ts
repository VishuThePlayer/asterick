import type { FetchLike } from './public-feeds.js';

/**
 * Fresh startup funding news from free RSS feeds. Newly funded startups hire fast and founders
 * often read their own inbox, which makes them good targets for short, honest outreach.
 * Feeds verified 2026-12-02 (Entrackr's /feed/ returned 404, so it is left out).
 */
export const FUNDING_FEEDS = [
  { name: 'Inc42', url: 'https://inc42.com/feed/', region: 'india' },
  { name: 'YourStory', url: 'https://yourstory.com/feed', region: 'india' },
  { name: 'TechCrunch Venture', url: 'https://techcrunch.com/category/venture/feed/', region: 'global' },
  { name: 'Crunchbase News', url: 'https://news.crunchbase.com/feed/', region: 'global' },
] as const;

export type FundingItem = { company: string; amount: string; round: string; title: string; url: string; source: string; region: string; publishedAt: string | null };

const decode = (value: string) => value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&#8217;|&#039;|&#39;/g, "'").replace(/&#8216;/g, "'").replace(/&quot;|&#8220;|&#8221;/g, '"').replace(/&#8211;|&#8212;/g, '-').replace(/<[^>]+>/g, '').trim();
const FUNDING = /\b(raises?|raised|secures?|bags?|lands?|closes?|nets?|picks up|funding|pre-seed|seed round|series [a-d])\b/i;
const NOT_A_ROUND = /\b(funding winter|layoffs?|ipo|shuts? down|acquires?|acquisition|weekly funding|funding roundup|this week|report)\b/i;

/** "Acme raises $5M seed round led by X" → company/amount/round. */
export function parseFundingTitle(title: string): Pick<FundingItem, 'company' | 'amount' | 'round'> | null {
  if (!FUNDING.test(title) || NOT_A_ROUND.test(title)) return null;
  const company = title.split(/\s+(?:raises?|raised|secures?|bags?|lands?|closes?|nets?|picks up)\b/i)[0]?.replace(/^(exclusive|funding alert)\s*[:|-]\s*/i, '').replace(/^[A-Z][\w-]*-backed\s+/i, '').trim() ?? '';
  if (!company || company.length > 60 || company.split(' ').length > 7) return null;
  // VC funds raising their own fund, industry bodies, filings: not hiring startups.
  if (/\b(ventures|capital|partners|fund|body|association|council)\b/i.test(company) || /files? to raise/i.test(title)) return null;
  const amount = title.match(/(?:\$|USD\s?|₹|INR\s?|Rs\.?\s?|€|£)\s?[\d.,]+\s?(?:k|m|mn|million|bn|billion|cr|crore|lakh)?/i)?.[0]?.trim() ?? '';
  const round = title.match(/\b(pre-seed|seed|pre-series [a-d]|series [a-d]|bridge|growth)\b/i)?.[0]?.toLowerCase() ?? '';
  return { company, amount, round };
}

export function parseRss(xml: string): Array<{ title: string; url: string; publishedAt: string | null }> {
  return [...xml.matchAll(/<item\b[\s\S]*?<\/item>/g)].map(match => {
    const item = match[0];
    const pick = (tag: string) => decode(item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? '');
    const date = pick('pubDate');
    return { title: pick('title'), url: pick('link'), publishedAt: date && !Number.isNaN(Date.parse(date)) ? new Date(date).toISOString() : null };
  }).filter(item => item.title && item.url);
}

export async function fetchFundingNews(request: FetchLike = fetch, options: { sinceHours?: number; region?: 'india' | 'global' | 'all' } = {}): Promise<{ items: FundingItem[]; errors: string[] }> {
  const since = Date.now() - (options.sinceHours ?? 72) * 3_600_000;
  const feeds = FUNDING_FEEDS.filter(feed => !options.region || options.region === 'all' || feed.region === options.region);
  const errors: string[] = [];
  const lists = await Promise.all(feeds.map(async feed => {
    try {
      const response = await request(feed.url, { headers: { 'user-agent': 'Mozilla/5.0 (Asterick job assistant)', accept: 'application/rss+xml, application/xml, text/xml' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parseRss(await response.text()).flatMap(item => {
        const parsed = parseFundingTitle(item.title);
        if (!parsed || (item.publishedAt && Date.parse(item.publishedAt) < since)) return [];
        return [{ ...parsed, title: item.title, url: item.url, source: feed.name, region: feed.region, publishedAt: item.publishedAt }];
      });
    } catch (error) { errors.push(`${feed.name}: ${error instanceof Error ? error.message : String(error)}`); return []; }
  }));
  const seen = new Set<string>();
  const items = lists.flat().filter(item => { const key = item.company.toLowerCase().replace(/[^a-z0-9]/g, ''); if (seen.has(key)) return false; seen.add(key); return true; })
    .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
  return { items, errors };
}

/** Search queries for fresh "we're hiring" social posts (used with a day/week time filter). */
export function hiringPostQueries(role: string, location: string): string[] {
  const where = location ? ` "${location}"` : '';
  return [
    `site:linkedin.com/posts "we're hiring" ${role}${where}`,
    `site:linkedin.com/posts "hiring" "${role}"${where} DM OR email`,
    `site:x.com "we're hiring" ${role}${where}`,
  ];
}
