'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ago, api, type Job } from './api';
import { ConfirmAction, EmptyState, FilterTabs, Icon, Pill, Spinner, errorText, pillClass, useToast, type Intent } from './ui';

const STATUSES = ['NEW', 'SAVED', 'APPLYING', 'APPLIED', 'SKIPPED', 'REJECTED', 'INTERVIEW', 'OFFER'];
const label = (status: string) => status.charAt(0) + status.slice(1).toLowerCase();

/** Exact timestamps come from Greenhouse/Lever/Ashby/SmartRecruiters/Keka; Workday & Amazon are day-level. */
const WINDOWS: Array<[number, string]> = [
  [15, '15 min'], [30, '30 min'], [60, '1 hour'], [180, '3 hours'], [360, '6 hours'],
  [600, '10 hours'], [720, '12 hours'], [1440, '24 hours'], [2880, '2 days'],
  [4320, '3 days'], [10080, '7 days'], [20160, '14 days'], [43200, '30 days'],
];

const PROVIDERS: Array<{ id: string; label: string; group: 'board' | 'live' }> = [
  { id: 'greenhouse', label: 'Greenhouse', group: 'board' },
  { id: 'lever', label: 'Lever', group: 'board' },
  { id: 'ashby', label: 'Ashby', group: 'board' },
  { id: 'workday', label: 'Workday', group: 'board' },
  { id: 'smartrecruiters', label: 'SmartRecruiters', group: 'board' },
  { id: 'recruitee', label: 'Recruitee', group: 'board' },
  { id: 'amazon', label: 'Amazon', group: 'board' },
  { id: 'keka', label: 'Keka', group: 'board' },
  { id: 'web_search', label: 'Web Search', group: 'live' },
  { id: 'linkedin', label: 'LinkedIn', group: 'live' },
];
const BOARD_IDS = PROVIDERS.filter(item => item.group === 'board').map(item => item.id);
const ALL_PROVIDER_IDS = PROVIDERS.map(item => item.id);

export function Jobs({ intent, onIntent }: { intent: Intent; onIntent: () => void }) {
  const toast = useToast();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [query, setQuery] = useState('software engineer OR backend engineer OR full stack');
  const [location, setLocation] = useState('Bengaluru');
  const [minutes, setMinutes] = useState(3 * 1440);
  const [maxYears, setMaxYears] = useState<string>('');
  const [sources, setSources] = useState<string[]>(BOARD_IDS);
  const [web, setWeb] = useState(false);
  const [busy, setBusy] = useState('');
  const [stats, setStats] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [hideSkips, setHideSkips] = useState(true);
  const [selected, setSelected] = useState<Job | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const closeRef = useRef<HTMLButtonElement>(null);
  const handledIntent = useRef(0);

  const load = async () => setJobs((await api<{ jobs: Job[] }>('/v1/jobs')).jobs);
  useEffect(() => { void load().catch(() => undefined); }, []);

  const openJob = async (job: Job) => {
    setSelected(job);
    try {
      const full = await api<{ job: Job }>(`/v1/jobs/${job.id}`);
      setSelected(current => current?.id === job.id ? full.job : current);
    } catch { /* keep summary view */ }
  };

  const enrichSelected = async () => {
    if (!selected) return;
    setEnriching(true);
    try {
      const res = await api<{ job: Job }>(`/v1/jobs/${selected.id}/enrich`, { method: 'POST', body: '{}' });
      setSelected(res.job);
      setJobs(list => list.map(item => item.id === res.job.id ? res.job : item));
      toast('success', 'Fetched full job details.');
    } catch (error) { toast('error', `Could not fetch details: ${errorText(error)}`); }
    setEnriching(false);
  };

  const toggleSource = (id: string) => setSources(list => list.includes(id) ? list.filter(item => item !== id) : [...list, id]);

  const discover = async () => {
    if (!sources.length) { toast('error', 'Select at least one provider.'); return; }
    setBusy('Scanning selected job providers…');
    try {
      const result = await api<{ stats: { boardsScanned: number; postingsSeen: number; afterFilters: number }; errors: unknown[]; companiesAdded: number; extra?: Record<string, number | string> }>('/v1/discover', {
        method: 'POST',
        body: JSON.stringify({
          query,
          location,
          since: new Date(Date.now() - minutes * 60_000).toISOString(),
          sources,
          useWebSearch: web,
          ...(maxYears ? { maxExperienceYears: Number(maxYears) } : {}),
          maxResults: 200,
        }),
      });
      const extraBits = Object.entries(result.extra ?? {}).map(([k, v]) => `${k}: ${v}`);
      setStats([
        `${result.stats.boardsScanned} boards`,
        `${result.stats.postingsSeen.toLocaleString()} postings`,
        `${result.stats.afterFilters} board matches`,
        ...extraBits,
        `${result.errors.length} boards failed`,
        `${result.companiesAdded} new companies`,
      ].join(' · '));
      toast('success', `Scan finished across ${sources.length} provider${sources.length === 1 ? '' : 's'}.`);
      await load();
    } catch (error) { toast('error', `Discovery failed: ${errorText(error)}`); }
    setBusy('');
  };

  // "Find jobs" from the command palette.
  useEffect(() => {
    if (intent?.name !== 'find-jobs' || handledIntent.current === intent.n) return;
    handledIntent.current = intent.n;
    onIntent();
    if (!busy) void discover();
  }, [intent]);

  const visible = useMemo(() => jobs.filter(job => !hideSkips || job.fit?.verdict !== 'skip'), [jobs, hideSkips]);
  const shown = useMemo(() => jobs
    .filter(job => filter === 'ALL' || job.status === filter)
    .filter(job => !hideSkips || job.fit?.verdict !== 'skip')
    .sort((a, b) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0) || (b.postedAt ?? '').localeCompare(a.postedAt ?? '')), [jobs, filter, hideSkips]);
  const tabs = useMemo(() => [
    { value: 'ALL', label: 'All', count: visible.length },
    ...STATUSES.map(status => ({ value: status, label: label(status), count: visible.filter(job => job.status === status).length })),
  ], [visible]);

  const setStatus = async (job: Job, status: string) => {
    try { await api(`/v1/jobs/${job.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }); await load(); }
    catch (error) { toast('error', `Status not updated: ${errorText(error)}`); }
  };
  const remove = async (job: Job) => {
    try {
      await api(`/v1/jobs/${job.id}`, { method: 'DELETE' });
      setJobs(list => list.filter(item => item.id !== job.id));
      setChecked(set => { const next = new Set(set); next.delete(job.id); return next; });
      setSelected(current => current?.id === job.id ? null : current);
    } catch (error) { toast('error', `Not removed: ${errorText(error)}`); }
  };
  const toggle = (id: string) => setChecked(set => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const queueChecked = async () => {
    const ids = [...checked];
    try {
      await api('/v1/queue', { method: 'POST', body: JSON.stringify({ jobIds: ids }) });
      toast('success', `Queued ${ids.length} — see Agent panel`);
      setChecked(new Set());
    } catch (error) { toast('error', `Not queued: ${errorText(error)}`); }
  };
  const removeChecked = async () => {
    const ids = [...checked];
    const results = await Promise.allSettled(ids.map(id => api(`/v1/jobs/${id}`, { method: 'DELETE' })));
    const gone = new Set(ids.filter((_, index) => results[index]!.status === 'fulfilled'));
    setJobs(list => list.filter(item => !gone.has(item.id)));
    setChecked(new Set(ids.filter(id => !gone.has(id))));
    setSelected(current => current && gone.has(current.id) ? null : current);
    if (gone.size < ids.length) toast('error', `${ids.length - gone.size} not removed.`);
  };
  const score = async () => {
    setBusy('Scoring top 15 with the LLM…');
    try { await api('/v1/jobs/score', { method: 'POST', body: JSON.stringify({ ids: shown.slice(0, 15).map(job => job.id) }) }); await load(); toast('success', 'Fit scores updated.'); }
    catch (error) { toast('error', `Scoring failed: ${errorText(error)}`); }
    setBusy('');
  };
  const apply = async (job: Job) => {
    setBusy('Starting browser agent — watch the Chrome side panel');
    try {
      await api('/v1/agent/runs', { method: 'POST', body: JSON.stringify({ goal: 'Apply to this job using my profile. Fill everything, upload my resume, stop for approval before submitting.', jobId: job.id }) });
      toast('success', `Agent started for ${job.title}. Watch the Chrome side panel.`);
    } catch (error) { toast('error', `Agent not started: ${errorText(error)}`); }
    setTimeout(() => setBusy(''), 2500);
  };

  useEffect(() => {
    if (!selected) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  return <div className="jobs">
    <form className="panel discover" aria-label="Discover jobs" onSubmit={event => { event.preventDefault(); if (!busy) void discover(); }}>
      <label>Roles<input value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label>Location<input value={location} onChange={event => setLocation(event.target.value)} /></label>
      <label>Posted within<select value={minutes} onChange={event => setMinutes(Number(event.target.value))}>{WINDOWS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
      <label>Max yrs asked<input value={maxYears} placeholder="any" inputMode="numeric" onChange={event => setMaxYears(event.target.value.replace(/\D/g, ''))} /></label>
      <label className="check"><input type="checkbox" checked={web} onChange={event => setWeb(event.target.checked)} />Discover new company boards</label>
      <button type="submit" className="btn primary lg" disabled={Boolean(busy) || !sources.length}><Icon name="search" size={14} />Find jobs</button>
      <div className="providers" role="group" aria-label="Job providers">
        <div className="providers-head">
          <span className="eyebrow">Providers ({sources.length}/{PROVIDERS.length})</span>
          <div className="row">
            <button type="button" className="btn ghost sm" onClick={() => setSources(ALL_PROVIDER_IDS)}>All providers</button>
            <button type="button" className="btn ghost sm" onClick={() => setSources(BOARD_IDS)}>Company boards</button>
            <button type="button" className="btn ghost sm" onClick={() => setSources([])}>None</button>
          </div>
        </div>
        <div className="provider-chips">
          {PROVIDERS.map(provider => {
            const active = sources.includes(provider.id);
            return (
              <button
                key={provider.id}
                type="button"
                className={active ? 'chip active' : 'chip'}
                aria-pressed={active}
                onClick={() => toggleSource(provider.id)}
              >
                {provider.label}
              </button>
            );
          })}
        </div>
      </div>
    </form>
    {(busy || stats) && <p className={busy ? 'progress busy' : 'progress'} role="status">{busy ? <><Spinner />{busy}</> : <><span className="progress-label">Last scan</span>{stats}</>}</p>}
    <div className="toolbar">
      <FilterTabs label="Filter by status" value={filter} onChange={setFilter} options={tabs} />
      <div className="toolbar-end">
        <label className="check"><input type="checkbox" checked={hideSkips} onChange={event => setHideSkips(event.target.checked)} />Hide poor fits</label>
        <span className="muted count-text">{shown.length} jobs</span>
        <button type="button" className="btn secondary" onClick={() => void score()} disabled={Boolean(busy) || !shown.length}>LLM-score top 15</button>
      </div>
    </div>
    {shown.length > 0 && <div className="table-wrap">
      <table className="data">
        <thead><tr><th className="col-check"><input type="checkbox" aria-label="Select all shown" checked={shown.length > 0 && shown.slice(0, 300).every(job => checked.has(job.id))} onChange={event => setChecked(event.target.checked ? new Set(shown.slice(0, 300).map(job => job.id)) : new Set())} /></th><th>Role</th><th className="col-sm-hide">Posted</th><th>Fit</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{shown.slice(0, 300).map(job => <tr key={job.id} className={selected?.id === job.id ? 'selected' : ''} onClick={() => void openJob(job)}>
          <td className="col-check" onClick={event => event.stopPropagation()}><input type="checkbox" aria-label={`Select ${job.title}`} checked={checked.has(job.id)} onChange={() => toggle(job.id)} /></td>
          <td className="cell-main">
            <button type="button" className="row-title" onClick={event => { event.stopPropagation(); void openJob(job); }}>{job.title}</button>
            <span className="cell-sub">{[job.companyName, job.location || '—', job.workMode, job.source, job.applicationNumber ? `#${job.applicationNumber}` : '', job.applicantCount, job.easyApply ? 'Easy Apply' : ''].filter(Boolean).join(' · ')}</span>
          </td>
          <td className="col-sm-hide num">{ago(job.postedAt)}</td>
          <td>{job.fit ? <span className={pillClass(job.fit.verdict, 'nodot')}><b>{job.fit.score}</b>{job.fit.verdict}</span> : <span className="muted">—</span>}</td>
          <td onClick={event => event.stopPropagation()}>
            <span className={pillClass(job.status, 'pill-select')}>
              <select aria-label={`Status of ${job.title}`} value={job.status} onChange={event => void setStatus(job, event.target.value)}>{STATUSES.map(status => <option key={status}>{status}</option>)}</select>
            </span>
          </td>
          <td onClick={event => event.stopPropagation()}>
            <div className="actions">
              <a className="btn ghost sm" href={job.canonicalUrl} target="_blank" rel="noreferrer">Open<Icon name="external" size={12} /></a>
              <button type="button" className="btn secondary sm" onClick={() => void apply(job)}>Apply with agent</button>
              <ConfirmAction label="Remove" aria={`Remove ${job.title}`} onConfirm={() => remove(job)} />
            </div>
          </td>
        </tr>)}</tbody>
      </table>
    </div>}
    {checked.size > 0 && <div className="bulkbar" role="region" aria-label="Bulk actions">
      <span className="num">{checked.size} selected</span>
      <button type="button" className="btn primary sm" onClick={() => void queueChecked()}>Queue {checked.size} for agent</button>
      <ConfirmAction label={`Remove ${checked.size}`} aria={`Remove ${checked.size} selected jobs`} onConfirm={removeChecked} />
      <button type="button" className="btn ghost sm" onClick={() => setChecked(new Set())}>Clear</button>
    </div>}
    {!shown.length && (jobs.length
      ? <EmptyState icon="inbox" title="No jobs match these filters" action={<button type="button" className="btn secondary" onClick={() => { setFilter('ALL'); setHideSkips(false); }}>Clear filters</button>}>
        {jobs.length} job{jobs.length === 1 ? '' : 's'} saved locally, none in this view.
      </EmptyState>
      : <EmptyState icon="jobs" title="No jobs yet" action={<button type="button" className="btn primary" disabled={Boolean(busy)} onClick={() => void discover()}>Find jobs</button>}>
        Scan company career APIs with the filters above. Matches are stored locally and scored against your profile.
      </EmptyState>)}
    {selected && <div className="drawer" onClick={() => setSelected(null)}>
      <div className="drawer-body" role="dialog" aria-modal="true" aria-label={selected.title} onClick={event => event.stopPropagation()}>
        <header className="drawer-head">
          <div>
            <p className="eyebrow">{selected.companyName} · {selected.location} · posted {ago(selected.postedAt)}</p>
            <h2>{selected.title}</h2>
            <div className="row">
              <Pill status={selected.status} />
              {selected.fit && <span className={pillClass(selected.fit.verdict, 'nodot')}><b>{selected.fit.score}</b>{selected.fit.verdict}</span>}
            </div>
          </div>
          <button type="button" ref={closeRef} className="icon-btn" aria-label="Close job details" onClick={() => setSelected(null)}><Icon name="close" /></button>
        </header>
        <div className="drawer-scroll">
          <dl className="job-meta-list">
            <div><dt>Source</dt><dd>{selected.source}{selected.easyApply ? ' · Easy Apply' : ''}</dd></div>
            {selected.applicationNumber && <div><dt>Application / Req #</dt><dd className="num">{selected.applicationNumber}</dd></div>}
            {selected.applicantCount && <div><dt>Applicants</dt><dd>{selected.applicantCount}</dd></div>}
            {selected.workMode && <div><dt>Work mode</dt><dd>{selected.workMode}</dd></div>}
            {selected.employmentType && <div><dt>Type</dt><dd>{selected.employmentType}</dd></div>}
            {selected.experienceLevel && <div><dt>Level</dt><dd>{selected.experienceLevel}</dd></div>}
            {(selected.salaryMin || selected.salaryMax) && <div><dt>Salary</dt><dd className="num">{[selected.salaryMin, selected.salaryMax].filter(Boolean).join(' – ')}</dd></div>}
          </dl>
          {selected.fit && selected.fit.reasons.length > 0 && <section className="reasons"><p className="eyebrow">Fit reasons</p><ul>{selected.fit.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul></section>}
          {selected.description
            ? <pre className="jd">{selected.description}</pre>
            : <p className="muted">No description captured yet for this listing.</p>}
        </div>
        <footer className="drawer-foot">
          {selected.description.length < 250 && selected.source !== 'linkedin' && (
            <button type="button" className="btn ghost" disabled={enriching} onClick={() => void enrichSelected()}>{enriching ? 'Fetching…' : 'Fetch full details'}</button>
          )}
          {selected.applyUrl && selected.applyUrl !== selected.canonicalUrl && (
            <a className="btn ghost" href={selected.applyUrl} target="_blank" rel="noreferrer">Direct apply<Icon name="external" size={12} /></a>
          )}
          <a className="btn secondary" href={selected.canonicalUrl} target="_blank" rel="noreferrer">Open posting<Icon name="external" size={12} /></a>
          <button type="button" className="btn primary" onClick={() => void apply(selected)}>Apply with agent</button>
        </footer>
      </div>
    </div>}
  </div>;
}
