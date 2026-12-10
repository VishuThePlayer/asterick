'use client';
import { useEffect, useMemo, useState } from 'react';
import { ago, api, type Job } from './api';
import { ConfirmAction, EmptyState, errorText, pillClass, toneOf, useToast } from './ui';

const COLUMNS: Array<{ status: string; label: string }> = [
  { status: 'SAVED', label: 'Saved' },
  { status: 'APPLYING', label: 'Applying' },
  { status: 'APPLIED', label: 'Applied' },
  { status: 'INTERVIEW', label: 'Interview' },
  { status: 'OFFER', label: 'Offer' },
  { status: 'REJECTED', label: 'Rejected' },
];

/** Days since the job entered its current status isn't stored, so use firstSeen/posted as a floor. */
const daysSince = (iso: string | null | undefined) => iso ? Math.floor((Date.now() - Date.parse(iso)) / 86_400_000) : 0;

export function Tracker() {
  const toast = useToast();
  const [jobs, setJobs] = useState<Array<Job & { firstSeenAt?: string }>>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const load = async () => setJobs((await api<{ jobs: Array<Job & { firstSeenAt?: string }> }>('/v1/jobs')).jobs);
  useEffect(() => { void load().catch(() => undefined); }, []);

  const byStatus = useMemo(() => Object.fromEntries(COLUMNS.map(column => [column.status, jobs.filter(job => job.status === column.status)])), [jobs]);
  const followUps = useMemo(() => jobs.filter(job => job.status === 'APPLIED' && daysSince(job.firstSeenAt) >= 5).sort((a, b) => daysSince(b.firstSeenAt) - daysSince(a.firstSeenAt)), [jobs]);
  const counts = { applied: jobs.filter(job => ['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'].includes(job.status)).length, interview: byStatus.INTERVIEW?.length ?? 0, offer: byStatus.OFFER?.length ?? 0, rejected: byStatus.REJECTED?.length ?? 0 };
  const callRate = counts.applied ? Math.round(((counts.interview + counts.offer) / counts.applied) * 100) : 0;
  const onBoard = COLUMNS.reduce((total, column) => total + (byStatus[column.status]?.length ?? 0), 0);

  const move = async (id: string, status: string) => {
    setJobs(list => list.map(job => job.id === id ? { ...job, status } : job));
    try { await api(`/v1/jobs/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }); }
    catch (error) { toast('error', `Move not saved: ${errorText(error)}`); void load().catch(() => undefined); }
  };

  const remove = async (id: string) => {
    try { await api(`/v1/jobs/${id}`, { method: 'DELETE' }); setJobs(list => list.filter(job => job.id !== id)); }
    catch (error) { toast('error', `Not removed: ${errorText(error)}`); }
  };

  return <div className="tracker">
    <section className="kpis" aria-label="Pipeline summary">
      <div><span>Applied</span><b>{counts.applied}</b></div>
      <div><span>Interviews</span><b>{counts.interview}</b></div>
      <div><span>Offers</span><b>{counts.offer}</b></div>
      <div><span>Rejected</span><b>{counts.rejected}</b></div>
      <div><span>Call rate</span><b>{callRate}%</b></div>
      <div className={followUps.length ? 'attention' : ''}><span>Follow-ups due</span><b>{followUps.length}</b></div>
    </section>
    {followUps.length > 0 && <section className="panel followups">
      <div className="card-head"><h3>Follow up</h3><p>Applied 5+ days ago, no response yet.</p></div>
      <ul className="list">
        {followUps.slice(0, 8).map(job => <li key={job.id}><a href={job.canonicalUrl} target="_blank" rel="noreferrer">{job.title}</a><span className="muted">{job.companyName}</span><span className="pill tone-warning nodot">{daysSince(job.firstSeenAt)}d</span></li>)}
      </ul>
    </section>}
    {!onBoard && <EmptyState compact icon="tracker" title="Nothing in your pipeline yet" action={<a className="btn primary" href="#jobs">Go to Jobs</a>}>
      Set a job to Saved in the Jobs view and it appears here. Drag cards between columns as applications progress.
    </EmptyState>}
    <div className="board" role="list" aria-label="Pipeline board">
      {COLUMNS.map(column => <div key={column.status} role="listitem" className={`column${over === column.status && dragging ? ' over' : ''}`}
        onDragOver={event => { event.preventDefault(); if (over !== column.status) setOver(column.status); }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(current => current === column.status ? null : current); }}
        onDrop={event => { event.preventDefault(); if (dragging) void move(dragging, column.status); setDragging(null); setOver(null); }}>
        <div className="column-head"><span className={`column-title tone-${toneOf(column.status)}`}>{column.label}</span><span className="count">{byStatus[column.status]?.length ?? 0}</span></div>
        {(byStatus[column.status] ?? []).map(job => <article key={job.id} className={dragging === job.id ? 'job-card dragging' : 'job-card'} draggable
          onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', job.id); setDragging(job.id); }}
          onDragEnd={() => { setDragging(null); setOver(null); }}>
          <b>{job.title}</b>
          <span>{job.companyName}</span>
          <div className="row between"><span className="muted">{ago(job.postedAt)}</span>{job.fit && <span className={pillClass(job.fit.verdict, 'nodot')}><b>{job.fit.score}</b></span>}</div>
          {job.notes && <p className="muted">{job.notes.slice(0, 90)}</p>}
          <label className="move"><span className="sr-only">Move {job.title} to</span>
            <select value={job.status} onChange={event => void move(job.id, event.target.value)}>{COLUMNS.map(target => <option key={target.status} value={target.status}>{target.label}</option>)}</select>
          </label>
          <ConfirmAction label="Remove" aria={`Remove ${job.title}`} onConfirm={() => remove(job.id)} />
        </article>)}
        {!(byStatus[column.status]?.length) && <p className="muted empty-col">Drag jobs here</p>}
      </div>)}
    </div>
  </div>;
}
