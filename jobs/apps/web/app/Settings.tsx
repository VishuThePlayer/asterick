'use client';
import { useEffect, useState } from 'react';
import { API, api } from './api';
import { EmptyState, Icon, Spinner, errorText, useToast } from './ui';
import { EngineCard } from './Engine';
import { PhoneAccess } from './Remote';

type Settings = {
  llm: { mode?: string; groq: { enabled: boolean; apiKey: string }; local: { enabled: boolean; baseUrl: string; model: string; visionModel: string; apiKey: string; thinking?: boolean; autoStart?: boolean }; routing: Record<string, string> };
  search: { searxngUrl: string; braveApiKey: string; allowGroqBrowserSearch: boolean };
  agent: { mode: string; maxSteps: number; parallelRuns?: number };
  email: { enabled: boolean; host: string; port: number; user: string; sinceDays: number };
};

/** LinkedIn/Naukri/Indeed jobs arrive via your own job-alert emails (no LinkedIn automation). */
function JobAlerts({ email, onSaved }: { email: Settings['email']; onSaved: () => void }) {
  const toast = useToast();
  const [user, setUser] = useState(email.user);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const connect = async () => {
    try { await api('/v1/alerts/credentials', { method: 'POST', body: JSON.stringify({ user, password }) }); setPassword(''); toast('success', 'Mailbox saved (password encrypted on this computer).'); onSaved(); }
    catch (error) { toast('error', errorText(error)); }
  };
  const sync = async () => {
    setBusy(true);
    try {
      const result = await api<{ added: number; messages: number; bySource: Record<string, number> }>('/v1/alerts/sync', { method: 'POST', body: JSON.stringify({}) });
      toast('success', `Read ${result.messages} alert emails → ${result.added} jobs (${Object.entries(result.bySource).map(([name, count]) => `${name} ${count}`).join(', ') || 'none'}).`);
    } catch (error) { toast('error', errorText(error)); }
    setBusy(false);
  };
  return <section className="panel">
    <div className="card-head"><h3>Job alerts (LinkedIn, Naukri, Indeed…)</h3><p>Turn on job alerts on LinkedIn/Naukri, then connect the mailbox they go to. Applyer reads only alert emails and adds those jobs — no LinkedIn automation. Gmail needs 2-Step Verification and an App Password (myaccount.google.com → Security → App passwords).</p></div>
    <div className="grid2">
      <label>Mailbox address<input type="email" autoComplete="off" value={user} placeholder="you@gmail.com" onChange={event => setUser(event.target.value)} /></label>
      <label>App password<input type="password" autoComplete="new-password" value={password} placeholder={email.enabled ? 'saved — enter to replace' : '16-character app password'} onChange={event => setPassword(event.target.value)} /></label>
    </div>
    <div className="row">
      <button type="button" className="btn secondary" disabled={!user || password.length < 8} onClick={() => void connect()}>Save mailbox</button>
      <button type="button" className="btn primary" disabled={!email.enabled || busy} onClick={() => void sync()}>{busy ? <Spinner /> : null}Sync alerts now</button>
      <span className="muted">{email.enabled ? `Connected: ${email.user} (${email.host})` : 'Not connected'}</span>
    </div>
  </section>;
}
type Role = { role: string; modelId: string };

const PRESETS = [
  { name: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
  { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1' },
  { name: 'llama.cpp', baseUrl: 'http://localhost:8080/v1' },
];

export function SettingsView() {
  const toast = useToast();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [vault, setVault] = useState<Array<{ host: string; savedAt: string }>>([]);
  const [note, setNote] = useState('');

  const load = async () => {
    setSettings(await api<Settings>('/v1/settings'));
    setRoles((await api<{ roles: Role[] }>('/v1/ai/registry')).roles);
    setStatus(await api<Record<string, unknown>>('/v1/llm/status'));
    setVault((await api<{ entries: typeof vault }>('/v1/vault')).entries);
  };
  const reload = () => { setNote(''); void load().catch(() => setNote('API offline — run pnpm dev.')); };
  useEffect(() => { void load().catch(() => setNote('API offline — run pnpm dev.')); }, []);

  if (!settings) return note
    ? <EmptyState icon="settings" title="Settings unavailable" action={<button type="button" className="btn primary" onClick={reload}>Retry</button>}>{note}</EmptyState>
    : <p className="progress busy" role="status"><Spinner />Loading…</p>;
  const patch = (mutate: (draft: Settings) => void) => setSettings(current => { if (!current) return current; const next = structuredClone(current); mutate(next); return next; });
  const save = async () => {
    try { setSettings(await api<Settings>('/v1/settings', { method: 'PUT', body: JSON.stringify(settings) })); setStatus(await api('/v1/llm/status')); toast('success', 'Settings saved.'); }
    catch (error) { toast('error', `Settings not saved: ${errorText(error)}`); }
  };
  const forget = (host: string) => void api(`/v1/vault/${encodeURIComponent(host)}`, { method: 'DELETE' }).then(load)
    .then(() => toast('success', `Forgot the login for ${host}.`))
    .catch(error => toast('error', errorText(error)));
  const providerPills = (['groq', 'local'] as const).filter(key => typeof status?.[key] === 'string').map(key => ({ key, value: String(status![key]) }));

  const setMode = async (mode: string) => {
    try { setSettings(await api<Settings>('/v1/settings', { method: 'PUT', body: JSON.stringify({ llm: { mode, ...(mode !== 'groq' ? { local: { enabled: true } } : {}) } }) })); toast('success', 'AI engine updated.'); }
    catch (error) { toast('error', errorText(error)); }
  };

  return <div className="settings stack">
    <EngineCard mode={settings.llm.mode ?? 'backup'} groqKeySet={Boolean(settings.llm.groq.apiKey)} onModeChange={setMode}
      autoStart={Boolean(settings.llm.local.autoStart)}
      onAutoStart={async on => {
        try { setSettings(await api<Settings>('/v1/settings', { method: 'PUT', body: JSON.stringify({ llm: { local: { autoStart: on } } }) })); toast('success', on ? 'Local model will start with Applyer.' : 'Local model will NOT start automatically.'); }
        catch (error) { toast('error', errorText(error)); }
      }} />
    <details className="panel advanced">
      <summary><b>Advanced: providers, per-task routing</b> <span className="muted">— only if you want to fine-tune which model does what</span></summary>
    <section>
      <div className="card-head">
        <h3>LLM providers</h3>
        <p>Groq first when available; the local model takes over automatically when Groq has no key or hits its daily limit. Simple bulk jobs (scoring, extraction, summaries) prefer the local model to save Groq's budget.</p>
      </div>
      {providerPills.length > 0 && <div className="row wrap">{providerPills.map(item => <span key={item.key} className={`pill tone-${item.value === 'ready' || item.value.startsWith('configured') ? 'success' : 'neutral'}`}>{item.key === 'groq' ? 'Groq' : 'Local'}: {item.value}</span>)}</div>}
      <div className="provider-grid">
        <fieldset className="provider">
          <legend>Groq</legend>
          <label className="check"><input type="checkbox" checked={settings.llm.groq.enabled} onChange={event => patch(draft => { draft.llm.groq.enabled = event.target.checked; })} />Use Groq</label>
          <label>Groq API key<input className="mono" autoComplete="off" spellCheck={false} value={settings.llm.groq.apiKey} placeholder="gsk_…" onChange={event => patch(draft => { draft.llm.groq.apiKey = event.target.value; })} /></label>
        </fieldset>
        <fieldset className="provider">
          <legend>Local model</legend>
          <label className="check"><input type="checkbox" checked={settings.llm.local.enabled} onChange={event => patch(draft => { draft.llm.local.enabled = event.target.checked; })} />Use local model</label>
          <label>Local server URL<input className="mono" spellCheck={false} value={settings.llm.local.baseUrl} onChange={event => patch(draft => { draft.llm.local.baseUrl = event.target.value; })} /></label>
          <div className="presets" role="group" aria-label="Local server presets">{PRESETS.map(preset => <button type="button" className={settings.llm.local.baseUrl === preset.baseUrl ? 'btn secondary sm on' : 'btn secondary sm'} aria-pressed={settings.llm.local.baseUrl === preset.baseUrl} key={preset.name} onClick={() => patch(draft => { draft.llm.local.baseUrl = preset.baseUrl; })}>{preset.name}</button>)}</div>
          <label>Local model<input className="mono" spellCheck={false} value={settings.llm.local.model} placeholder="glm-4.7-flash" onChange={event => patch(draft => { draft.llm.local.model = event.target.value; })} /></label>
          <label>Local vision model (optional)<input className="mono" spellCheck={false} value={settings.llm.local.visionModel} placeholder="e.g. qwen2.5vl" onChange={event => patch(draft => { draft.llm.local.visionModel = event.target.value; })} /></label>
        </fieldset>
      </div>
      <div className="subhead"><h4>Per-task routing</h4><p>Choose which provider handles each kind of work.</p></div>
      <div className="table-wrap">
        <table className="data compact">
          <thead><tr><th>Task</th><th>Groq model</th><th>Route</th></tr></thead>
          <tbody>{roles.map(role => <tr key={role.role}><td className="cell-strong">{role.role}</td><td><code className="kind">{role.modelId}</code></td><td>
            <select aria-label={`Route for ${role.role}`} value={settings.llm.routing[role.role] ?? 'default'} onChange={event => patch(draft => { if (event.target.value === 'default') delete draft.llm.routing[role.role]; else draft.llm.routing[role.role] = event.target.value; })}>
              <option value="default">default</option><option value="auto">Groq → local</option><option value="local-first">local → Groq</option><option value="groq">Groq only</option><option value="local">local only</option>
            </select></td></tr>)}</tbody>
        </table>
      </div>
      <label className="check"><input type="checkbox" checked={Boolean(settings.llm.local.thinking)} onChange={event => patch(draft => { draft.llm.local.thinking = event.target.checked; })} />Let the local model "think" before answering (slower; off is recommended)</label>
      <details className="raw"><summary>Raw provider status</summary><pre className="status-box">{JSON.stringify(status, null, 1)}</pre></details>
    </section>
    </details>
    <section className="panel">
      <div className="card-head"><h3>Web search</h3><p>Free sources first.</p></div>
      <div className="grid2">
        <label>SearXNG URL (self-hosted, free)<input className="mono" spellCheck={false} value={settings.search.searxngUrl} placeholder="http://localhost:8888" onChange={event => patch(draft => { draft.search.searxngUrl = event.target.value; })} /></label>
        <label>Brave API key (optional)<input className="mono" autoComplete="off" spellCheck={false} value={settings.search.braveApiKey} onChange={event => patch(draft => { draft.search.braveApiKey = event.target.value; })} /></label>
        <label className="check span2"><input type="checkbox" checked={settings.search.allowGroqBrowserSearch} onChange={event => patch(draft => { draft.search.allowGroqBrowserSearch = event.target.checked; })} />Allow Groq browser_search as last resort (uses tokens; results are verified)</label>
      </div>
    </section>
    <PhoneAccess />
    {settings.email && <JobAlerts email={settings.email} onSaved={reload} />}
    <section className="panel">
      <div className="card-head"><h3>Browser agent</h3><p>How much the agent may do without asking.</p></div>
      <div className="grid2">
        <label>Default mode<select value={settings.agent.mode} onChange={event => patch(draft => { draft.agent.mode = event.target.value; })}><option value="ASSISTED">Assisted — fill only</option><option value="SUPERVISED">Supervised — ask before submit</option><option value="AUTONOMOUS">Autonomous — submit without asking</option></select></label>
        <label>Max steps per run<input type="number" value={settings.agent.maxSteps} onChange={event => patch(draft => { draft.agent.maxSteps = Number(event.target.value); })} /></label>
        <label>Parallel runs<input type="number" min={1} max={4} value={settings.agent.parallelRuns ?? 2} onChange={event => patch(draft => { draft.agent.parallelRuns = Math.min(4, Math.max(1, Number(event.target.value) || 1)); })} /><span className="muted">How many applications the agent works on at once, each in its own browser tab (1 to 4). Higher uses more tokens per minute.</span></label>
      </div>
    </section>
    <div className="savebar"><span className="muted">Applies to providers, routing, search and agent settings.</span><button type="button" className="btn primary lg" onClick={() => void save()}>Save settings</button></div>
    <section className="panel">
      <div className="card-head"><h3>Saved logins</h3><p>Encrypted on this computer; values are never shown or sent to the AI.</p></div>
      {vault.length
        ? <ul className="list">{vault.map(entry => <li key={entry.host}><span className="list-main">{entry.host}</span><span className="muted">saved {new Date(entry.savedAt).toLocaleDateString()}</span><button type="button" className="btn ghost sm danger" onClick={() => forget(entry.host)}>Forget</button></li>)}</ul>
        : <p className="muted">None yet. The agent asks the first time it meets a login.</p>}
    </section>
    <section className="panel">
      <div className="card-head"><h3>Training data</h3><p>Every agent run is logged. Export successful runs as JSONL to fine-tune an open model later (Unsloth/Axolotl), then serve it locally.</p></div>
      <a className="btn secondary" href={`${API}/v1/trajectories/export`}><Icon name="down" size={14} />Download training JSONL</a>
    </section>
  </div>;
}
