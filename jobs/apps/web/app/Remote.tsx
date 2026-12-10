'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { API, api } from './api';

const isLocalHost = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);

/** On a phone (anything that is not the laptop itself) the app needs the pairing code first. */
export function RemoteGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'checking' | 'ok' | 'locked'>('checking');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isLocalHost() || window.location.pathname.startsWith('/landing')) { setState('ok'); return; }
    const check = () => api<{ authed: boolean }>('/v1/remote/session', {}, { quiet: true }).then(result => setState(result.authed ? 'ok' : 'locked')).catch(caught => { setError(caught instanceof Error ? caught.message : 'Cannot reach the laptop.'); setState('locked'); });
    void check();
    const onLocked = () => setState('locked');
    window.addEventListener('applyer:locked', onLocked);
    return () => window.removeEventListener('applyer:locked', onLocked);
  }, []);

  if (state === 'checking') return <div className="pair"><p className="eyebrow">Connecting to your laptop…</p></div>;

  const submit = async () => {
    if (!code.trim() || busy) return;
    setBusy(true); setError('');
    try { await api('/v1/remote/login', { method: 'POST', body: JSON.stringify({ code }) }); setCode(''); setState('ok'); window.dispatchEvent(new Event('applyer:unlocked')); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Wrong code.'); }
    finally { setBusy(false); }
  };
  const locked = state === 'locked';
  // Children stay mounted underneath so a lock mid-session never destroys chat state.
  return <>
    <div style={{ display: 'contents' }} inert={locked} aria-hidden={locked || undefined}>{children}</div>
    {locked && <div className="pair-overlay" role="dialog" aria-modal="true" aria-label="Pairing code">
      <form className="pair" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <span className="brand-mark"><i /> applyer</span>
        <p className="eyebrow">Phone access</p>
        <h1>Enter the pairing code</h1>
        <p className="muted">It is shown on your laptop under Settings, Phone access. This phone stays signed in for 30 days.</p>
        <input className="mono pair-code" autoFocus inputMode="text" autoCapitalize="characters" autoComplete="one-time-code" spellCheck={false} maxLength={8} placeholder="8 characters" value={code} onChange={event => setCode(event.target.value.toUpperCase())} aria-label="Pairing code" />
        {error && <p className="pair-error" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy || code.trim().length < 8}>{busy ? 'Checking…' : 'Connect'}</button>
      </form>
    </div>}
  </>;
}

type Status = { installed: boolean; running: boolean; url: string | null; code: string; devices: number };

/** Settings section (laptop only): start/stop the Cloudflare tunnel and show the link + code. */
export function PhoneAccess() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [local, setLocal] = useState(true);

  useEffect(() => {
    setLocal(isLocalHost());
    if (isLocalHost()) void api<Status>('/v1/remote/status').then(setStatus).catch(() => undefined);
  }, []);

  if (!local) return null;
  const act = async (path: string) => {
    setBusy(true); setError('');
    try { setStatus(await api<Status>(path, { method: 'POST', body: '{}' })); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(false); }
  };

  return <section className="panel">
    <div className="card-head"><h3>Phone access</h3><p>Chat and approve from your phone while the agent works in this laptop&rsquo;s browser. Uses a free Cloudflare tunnel; off until you start it.</p></div>
    {!status ? <p className="muted">Checking…</p> : !status.installed ? <p className="muted">Cloudflare&rsquo;s tunnel client is not installed yet. In a terminal run <code>winget install Cloudflare.cloudflared</code>, then reopen this page.</p> : <>
      {status.running && status.url ? <dl className="phone-spec">
        <div><dt>Open on phone</dt><dd><a href={status.url} target="_blank" rel="noreferrer" className="mono">{status.url.replace('https://', '')}</a></dd></div>
        <div><dt>Pairing code</dt><dd className="mono phone-code">{status.code}</dd></div>
        <div><dt>Paired phones</dt><dd className="mono">{status.devices}</dd></div>
      </dl> : <p className="muted">Off. Nothing on this laptop is reachable from outside.</p>}
      <div className="row wrap">
        {status.running
          ? <button type="button" className="btn secondary" disabled={busy} onClick={() => void act('/v1/remote/stop')}>Turn off</button>
          : <button type="button" className="btn primary" disabled={busy} onClick={() => void act('/v1/remote/start')}>{busy ? 'Starting…' : 'Turn on phone access'}</button>}
        <button type="button" className="btn ghost" disabled={busy} onClick={() => void act('/v1/remote/revoke')}>New code, sign phones out</button>
      </div>
      <p className="muted">The link changes each time you turn this on. Passwords, saved logins, local-model controls and these settings cannot be reached from the phone.</p>
    </>}
    {error && <p className="pair-error" role="alert">{error}</p>}
  </section>;
}

/** Live picture of an agent run's browser tab. Plain screenshots to the phone: no model sees them, so no tokens. */
export function LiveView({ active, runId }: { active: boolean; runId?: string }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<{ image: string; at: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const path = runId ? `/v1/agent/view?runId=${encodeURIComponent(runId)}` : '/v1/agent/view';
    const load = () => fetch(`${API}${path}`, { headers: { 'x-applyer': '1' } })
      .then(async response => { if (!response.ok) throw new Error((await response.json().catch(() => ({})) as { message?: string }).message ?? `HTTP ${response.status}`); return response.json() as Promise<{ image: string; at: number }>; })
      .then(result => { if (alive) { setView(result); setError(''); } })
      .catch(caught => { if (alive) setError(caught instanceof Error ? caught.message : 'No picture'); });
    void load();
    // Refresh only while a run is active; an idle browser doesn't change.
    const timer = active ? setInterval(load, 3000) : null;
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [open, active, runId]);

  return <section className="live-view">
    <button type="button" className="live-view-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="eyebrow">Browser view</span><span className="mono">{open ? (active ? 'LIVE · 3 S' : 'STILL') : 'SHOW'}</span>
    </button>
    {open && (view ? <img src={view.image} alt="The agent's browser tab right now" /> : <p className="muted">{error || 'Loading…'}</p>)}
    {open && view && error && <p className="muted">{error}</p>}
  </section>;
}
