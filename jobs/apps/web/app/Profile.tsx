'use client';
import { useEffect, useState } from 'react';
import { api } from './api';
import { EmptyState, Icon, Spinner, errorText, useToast } from './ui';

type Profile = {
  fullName: string; email: string; phone: string; location: string; headline: string; summary: string; yearsExperience: number;
  skills: string[]; links: string[]; targetRoles: string[]; answers: Record<string, string>;
  experience: Array<{ company: string; title: string; start: string; end: string; bullets: string[] }>;
  education: Array<{ school: string; degree: string; end: string }>;
};

/** Standard application questions the agent should answer from here, never guess. */
const ANSWER_KEYS = ['Current CTC', 'Expected CTC', 'Notice period', 'Work authorization (India)', 'Needs visa sponsorship', 'Willing to relocate', 'Preferred work mode', 'Gender (EEO)', 'Disability (EEO)', 'Veteran status (EEO)', 'How did you hear about us', 'Address line 1', 'City', 'State', 'PIN code'];
const FIELD_LABELS = { fullName: 'Full name', email: 'Email', phone: 'Phone', location: 'Location', headline: 'Headline' } as const;

export function ProfileView() {
  const toast = useToast();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [resume, setResume] = useState<{ fileName: string; uploadedAt: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [globalMemory, setGlobalMemory] = useState('');

  const load = async () => {
    const data = await api<{ profile: Profile; resume: typeof resume }>('/v1/profile');
    setProfile(data.profile); setResume(data.resume);
    setGlobalMemory((await api<{ content: string }>('/v1/memory/global')).content);
  };
  useEffect(() => { void load().catch(() => undefined); }, []);

  const upload = async (file: File) => {
    setBusy('Reading resume and extracting your profile…');
    const form = new FormData(); form.append('resume', file);
    try { await api('/v1/profile/resume', { method: 'POST', body: form }); await load(); toast('success', 'Profile extracted. Review it below.'); }
    catch (error) { toast('error', `Resume upload failed: ${errorText(error)}`); }
    setBusy('');
  };
  const save = async () => {
    if (!profile) return;
    try { await api('/v1/profile', { method: 'PUT', body: JSON.stringify(profile) }); toast('success', 'Profile saved.'); }
    catch (error) { toast('error', `Profile not saved: ${errorText(error)}`); }
  };
  const saveMemory = () => void api('/v1/memory/global', { method: 'PUT', body: JSON.stringify({ content: globalMemory }) })
    .then(() => toast('success', 'Global memory saved.'))
    .catch(error => toast('error', `Memory not saved: ${errorText(error)}`));
  const set = <K extends keyof Profile>(key: K, value: Profile[K]) => setProfile(current => current && { ...current, [key]: value });

  if (!profile) return <EmptyState icon="profile" title="Profile unavailable" action={<button type="button" className="btn primary" onClick={() => void load().catch(error => toast('error', `Still unreachable: ${errorText(error)}`))}>Retry</button>}>
    Start the API (<code>pnpm dev</code>) to load your profile.
  </EmptyState>;
  return <div className="profile stack">
    <section className="panel">
      <div className="card-head"><h3>Resume</h3><p>The agent attaches this exact file to applications.</p></div>
      <div className="resume-row">
        <span className="file-chip"><Icon name="memory" />{resume ? <span><b>{resume.fileName}</b><small>uploaded {new Date(resume.uploadedAt).toLocaleString()}</small></span> : <span><b>No resume yet</b><small>Upload a PDF or DOCX.</small></span>}</span>
        <label className={busy ? 'btn secondary file-btn disabled' : 'btn secondary file-btn'}><Icon name="upload" size={14} />{resume ? 'Replace resume' : 'Upload resume'}
          <input className="sr-only" type="file" accept=".pdf,.docx,.txt" disabled={Boolean(busy)} onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file); }} />
        </label>
      </div>
      {busy && <p className="progress busy" role="status"><Spinner />{busy}</p>}
    </section>
    <section className="panel">
      <div className="card-head"><h3>Details</h3><p>Used to fill forms and to score job fit.</p></div>
      <div className="grid2">
        {(['fullName', 'email', 'phone', 'location', 'headline'] as const).map(key => <label key={key}>{FIELD_LABELS[key]}<input value={profile[key]} onChange={event => set(key, event.target.value)} /></label>)}
        <label>Full-time experience (years)<input type="number" step="0.1" value={profile.yearsExperience} onChange={event => set('yearsExperience', Number(event.target.value))} /></label>
        <label className="span2">Skills (comma separated)<input value={profile.skills.join(', ')} onChange={event => set('skills', event.target.value.split(',').map(item => item.trim()).filter(Boolean))} /></label>
        <label className="span2">Target roles<input value={profile.targetRoles.join(', ')} onChange={event => set('targetRoles', event.target.value.split(',').map(item => item.trim()).filter(Boolean))} /></label>
        <label className="span2">Links<input value={profile.links.join(', ')} onChange={event => set('links', event.target.value.split(',').map(item => item.trim()).filter(Boolean))} /></label>
        <label className="span2">Summary<textarea rows={3} value={profile.summary} onChange={event => set('summary', event.target.value)} /></label>
      </div>
    </section>
    <section className="panel">
      <div className="card-head"><h3>Application answers</h3><p>The agent copies these, never guesses.</p></div>
      <div className="grid2">{ANSWER_KEYS.map(key => <label key={key}>{key}<input value={profile.answers[key] ?? ''} onChange={event => set('answers', { ...profile.answers, [key]: event.target.value })} /></label>)}</div>
    </section>
    <section className="panel">
      <div className="card-head"><h3>Experience</h3><p>Extracted from your resume.</p></div>
      {profile.experience.map(job => <div key={job.company + job.title} className="exp"><div className="exp-head"><b>{job.title} @ {job.company}</b><span className="muted">{job.start} – {job.end}</span></div><ul>{job.bullets.map(bullet => <li key={bullet}>{bullet}</li>)}</ul></div>)}
      {!profile.experience.length && <p className="muted">Nothing extracted yet. Upload a resume above.</p>}
    </section>
    <div className="savebar"><span className="muted">Changes to details and answers are saved together.</span><button type="button" className="btn primary lg" onClick={() => void save()}>Save profile</button></div>
    <section className="panel">
      <div className="card-head"><h3>Global MEMORY.md</h3><p>Loaded into every chat and agent run.</p></div>
      <textarea className="mono" aria-label="Global MEMORY.md" rows={10} value={globalMemory} onChange={event => setGlobalMemory(event.target.value)} />
      <div className="panel-foot"><button type="button" className="btn secondary" onClick={saveMemory}>Save memory</button></div>
    </section>
  </div>;
}
