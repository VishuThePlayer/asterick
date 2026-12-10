/** Path segments of a pathname, without the empty ones. */
const segments = (path: string) => path.split('/').filter(Boolean);

const endsWithHost = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** True only for a posting on a known applicant-tracking host. URL only; no page read, no permission. */
export function looksLikeJobPage(url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;
  if (endsWithHost(host, 'greenhouse.io')) return path.includes('/jobs/');
  if (host === 'jobs.lever.co' || host === 'jobs.ashbyhq.com' || host === 'jobs.smartrecruiters.com') return segments(path).length >= 2;
  if (endsWithHost(host, 'myworkdayjobs.com')) return path.includes('/job/');
  if (endsWithHost(host, 'icims.com')) return /\/jobs\/\d+/.test(path);
  if (endsWithHost(host, 'jobvite.com')) return path.includes('/job/');
  if (host === 'apply.workable.com') return path.includes('/j/');
  if (host === 'www.linkedin.com') return path.startsWith('/jobs/view/') || (path.startsWith('/jobs/') && parsed.searchParams.has('currentJobId'));
  return false;
}
