import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import type { RawPosting } from '@asterick/shared';

/**
 * Job-alert ingestion from the user's own mailbox (IMAP, e.g. Gmail with an App Password).
 * This is how LinkedIn jobs get in without touching LinkedIn: LinkedIn already emails the
 * user fresh matches; we read those emails. Same for Naukri / Indeed / Glassdoor / Jobgether.
 */
export type AlertSource = { name: string; from: RegExp; link: RegExp; canonical: (match: RegExpMatchArray) => string; source: 'linkedin' | 'email_alert' };

export const ALERT_SOURCES: AlertSource[] = [
  { name: 'LinkedIn', from: /linkedin\.com/i, link: /https?:\/\/(?:[a-z]+\.)?linkedin\.com\/(?:comm\/)?jobs\/view\/(\d{6,})/gi, canonical: m => `https://www.linkedin.com/jobs/view/${m[1]}/`, source: 'linkedin' },
  { name: 'Naukri', from: /naukri\.com/i, link: /https?:\/\/(?:www\.)?naukri\.com\/job-listings-([a-z0-9-]+)/gi, canonical: m => `https://www.naukri.com/job-listings-${m[1]}`, source: 'email_alert' },
  { name: 'Indeed', from: /indeed\.com/i, link: /https?:\/\/(?:[a-z]+\.)?indeed\.com\/(?:rc\/clk|viewjob|pagead\/clk)\?[^"'\s<>]*jk=([a-f0-9]{16})/gi, canonical: m => `https://in.indeed.com/viewjob?jk=${m[1]}`, source: 'email_alert' },
  { name: 'Glassdoor', from: /glassdoor/i, link: /https?:\/\/(?:www\.)?glassdoor\.[a-z.]+\/(?:job-listing|partner\/jobListing\.htm)[^"'\s<>]*?(?:jobListingId|jl)=(\d+)/gi, canonical: m => `https://www.glassdoor.co.in/job-listing/?jl=${m[1]}`, source: 'email_alert' },
  { name: 'Wellfound', from: /wellfound|angel\.co/i, link: /https?:\/\/(?:www\.)?wellfound\.com\/jobs\/(\d+)[^"'\s<>]*/gi, canonical: m => `https://wellfound.com/jobs/${m[1]}`, source: 'email_alert' },
];

const clean = (value: string) => value.replace(/\s+/g, ' ').trim();

/**
 * Pull job cards out of an alert email's HTML: each job link plus the text of the
 * anchor / its surrounding block, which in LinkedIn alerts reads "Title · Company · Location".
 */
export function parseAlertHtml(html: string, source: AlertSource, receivedAt: Date): RawPosting[] {
  const out = new Map<string, RawPosting>();
  const anchors = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  for (const [, rawHref = '', inner = ''] of anchors) {
    const href = rawHref.replace(/&amp;/g, '&');
    source.link.lastIndex = 0;
    const match = source.link.exec(href);
    if (!match) continue;
    const url = source.canonical(match);
    const text = clean(inner.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&nbsp;/g, ' '));
    const existing = out.get(url);
    // The longest anchor text for a job is usually "Title Company · Location"; short ones are buttons ("View job").
    if (existing && existing.title.length >= text.length) continue;
    if (!text || /^(view|apply|see|easy apply|save|more)\b/i.test(text)) { if (!existing) out.set(url, base(url, match[1] ?? url, 'Job from alert', source, receivedAt)); continue; }
    const parts = text.split(/\s[·•|–-]\s|\s{2,}/).map(clean).filter(Boolean);
    const posting = base(url, match[1] ?? url, parts[0] ?? text, source, receivedAt);
    posting.companyName = parts[1] ?? source.name;
    posting.location = parts.slice(2).join(', ');
    out.set(url, posting);
  }
  return [...out.values()];
}

function base(url: string, id: string, title: string, source: AlertSource, receivedAt: Date): RawPosting {
  return {
    source: source.source, sourceId: id, canonicalUrl: url, companyName: source.name, title: title.slice(0, 160),
    description: `From a ${source.name} job-alert email received ${receivedAt.toISOString()}.`, location: '',
    // The alert's arrival time is the best freshness signal we have (alerts are sent within hours of posting).
    postedAt: receivedAt.toISOString(), employmentType: null, salaryMin: null, salaryMax: null,
  };
}

export type ImapConfig = { host: string; port: number; user: string; password: string };

export async function fetchAlertJobs(config: ImapConfig, sinceDays = 3, maxMessages = 150): Promise<{ jobs: RawPosting[]; messages: number; bySource: Record<string, number> }> {
  const client = new ImapFlow({ host: config.host, port: config.port, secure: true, auth: { user: config.user, pass: config.password }, logger: false });
  await client.connect();
  const jobs = new Map<string, RawPosting>();
  const bySource: Record<string, number> = {};
  let messages = 0;
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const since = new Date(Date.now() - sinceDays * 86_400_000);
      const uids = await client.search({ since }, { uid: true });
      const recent = (Array.isArray(uids) ? uids : []).slice(-1500);
      // Only fetch envelopes first; download bodies just for alert senders.
      const candidates: number[] = [];
      for await (const message of client.fetch(recent, { envelope: true, uid: true }, { uid: true })) {
        const from = message.envelope?.from?.map(addr => addr.address ?? '').join(' ') ?? '';
        if (ALERT_SOURCES.some(src => src.from.test(from)) && /job|alert|hiring|opening|role|match/i.test(message.envelope?.subject ?? '')) candidates.push(message.uid);
      }
      for await (const message of client.fetch(candidates.slice(-maxMessages), { source: true, envelope: true, uid: true }, { uid: true })) {
        if (!message.source) continue;
        messages++;
        const parsed = await simpleParser(message.source);
        const from = parsed.from?.text ?? '';
        const source = ALERT_SOURCES.find(src => src.from.test(from));
        if (!source) continue;
        const html = typeof parsed.html === 'string' ? parsed.html : parsed.textAsHtml ?? '';
        for (const job of parseAlertHtml(html, source, parsed.date ?? new Date())) {
          if (!jobs.has(job.canonicalUrl)) { jobs.set(job.canonicalUrl, job); bySource[source.name] = (bySource[source.name] ?? 0) + 1; }
        }
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => undefined); }
  return { jobs: [...jobs.values()], messages, bySource };
}
