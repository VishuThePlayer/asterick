'use client';
import { useEffect, useMemo, useState } from 'react';
import { ago, api, type Job } from './api';
import { Icon, Pill, Spinner, errorText, pillClass, useToast } from './ui';

export const isSearchUrl = (url: string) => /^https?:\/\/(www\.)?google\.[a-z.]+\/search/i.test(url);

const APPLY_GOAL = 'Apply to this job using my profile. Fill everything, upload my resume, stop for approval before submitting.';

/** Jobs already fetched in this session; null = the API does not know that id. */
const cache = new Map<string, Job | null>();

/** Ids from a ```jobs fence: one per line, tolerating bullets, quotes and stray punctuation. */
export const parseJobIds = (source: string) => [...new Set(source.split(/[\n,]/)
  .map(line => line.replace(/^[\s\-*•\d.)]*\s+(?=\S)/, '').replace(/[`'"\s]/g, ''))
  .filter(id => /^[\w.:-]{1,80}$/.test(id)))];

function JobCard({ id, job, loading }: { id: string; job: Job | null | undefined; loading: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!job) return <li className="jc missing">
    {loading ? <span className="jc-loading"><Spinner />Loading job…</span> : <><b>Job not found</b><span className="jc-id">{id}</span></>}
  </li>;
  const apply = async () => {
    setBusy(true);
    try {
      await api('/v1/agent/runs', { method: 'POST', body: JSON.stringify({ goal: APPLY_GOAL, jobId: job.id }) });
      toast('success', `Agent started on “${job.title}”. Follow it in Agent runs.`);
    } catch (error) { toast('error', `Could not start the agent: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  return <li className="jc">
    <div className="jc-top">
      <h4 className="jc-title" title={job.title}>{job.title}</h4>
      {job.fit && <span className={pillClass(job.fit.verdict, 'nodot')} title={job.fit.reasons.join(' · ') || undefined}><b>{job.fit.score}</b>{job.fit.verdict}</span>}
    </div>
    <p className="jc-meta">{[job.companyName, job.location, job.workMode].filter(Boolean).join(' · ')}</p>
    <div className="jc-tags">
      <Pill status={job.status} />
      <span className="jc-posted">
        {[
          job.postedAt ? `Posted ${ago(job.postedAt)}` : 'Post date unknown',
          job.source,
          job.applicationNumber ? `#${job.applicationNumber}` : '',
          job.applicantCount ?? '',
          job.easyApply ? 'Easy Apply' : '',
        ].filter(Boolean).join(' · ')}
      </span>
    </div>
    <div className="jc-actions">
      {job.canonicalUrl && !isSearchUrl(job.canonicalUrl) && <a className="btn secondary sm" href={job.canonicalUrl} target="_blank" rel="noreferrer noopener">Open<Icon name="external" size={12} /></a>}
      <button type="button" className="btn primary sm" disabled={busy} onClick={() => void apply()}>{busy ? 'Starting…' : 'Apply with agent'}</button>
    </div>
  </li>;
}

/** Rich cards for a ```jobs fenced block (one job id per line). */
export function JobCards({ source }: { source: string }) {
  const ids = useMemo(() => parseJobIds(source), [source]);
  const key = ids.join(',');
  const [, bump] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const missing = ids.filter(id => !cache.has(id));
    if (!missing.length) return;
    let cancelled = false;
    setLoading(true); setFailed(null);
    api<{ jobs: Job[] }>(`/v1/jobs?ids=${missing.map(encodeURIComponent).join(',')}`)
      .then(({ jobs }) => {
        const found = new Map(jobs.map(job => [job.id, job]));
        for (const id of missing) cache.set(id, found.get(id) ?? null);
      })
      .catch(error => { if (!cancelled) setFailed(errorText(error)); })
      .finally(() => { if (!cancelled) { setLoading(false); bump(value => value + 1); } });
    return () => { cancelled = true; };
  }, [key]);

  if (!ids.length) return null;
  return <div className={ids.length > 2 ? 'jobcards md-wide' : 'jobcards'}>
    {failed && <p className="jobcards-error" role="status">Could not load job details: {failed}</p>}
    <ul className="jobcards-grid" aria-label="Jobs">
      {ids.map(id => <JobCard key={id} id={id} job={cache.get(id)} loading={loading && !cache.has(id)} />)}
    </ul>
  </div>;
}
