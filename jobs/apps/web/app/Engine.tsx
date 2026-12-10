'use client';
import { useEffect, useState } from 'react';
import { api } from './api';
import { Spinner, errorText, useToast } from './ui';

type Status = { mode: string; groq: string; local: string; localInfo?: { model: string; nCtx: number; vision: boolean; ok: boolean } };
type Preset = { id: string; label: string; detail: string; vision: boolean; needGb?: number };
type Resources = { now: { ramFreeGb: number; ramTotalGb: number; vramUsedMb: number | null; vramTotalMb: number | null; pressure: 'ok' | 'warn' | 'danger'; reason: string }; events: Array<{ at: string; action: string; reason: string }> };

const MODES: Array<{ id: string; title: string; text: string }> = [
  { id: 'backup', title: 'Groq, local as backup', text: 'Uses Groq; switches to your local model when Groq is missing or hits its limit. Recommended.' },
  { id: 'both', title: 'Both together (fastest)', text: 'Agent and bulk work run on your local model (no rate limits); chat uses Groq. Each covers for the other.' },
  { id: 'groq', title: 'Groq only', text: 'Cloud only. Fast replies, but limited tokens per minute.' },
  { id: 'local', title: 'Local only', text: 'Everything on this computer. Private and free; needs a model running below.' },
];

/** The one card most people need: which AI runs, and start/stop the local models. */
export function EngineCard({ mode, groqKeySet, onModeChange, autoStart, onAutoStart }: { mode: string; groqKeySet: boolean; onModeChange: (mode: string) => Promise<void>; autoStart: boolean; onAutoStart: (on: boolean) => Promise<void> }) {
  const toast = useToast();
  const [status, setStatus] = useState<Status | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [available, setAvailable] = useState(true);
  const [busy, setBusy] = useState('');
  const [res, setRes] = useState<Resources | null>(null);

  const refresh = async () => { setStatus(await api<Status>('/v1/llm/status?refresh=1')); setRes(await api<Resources>('/v1/system/resources').catch(() => null)); };
  useEffect(() => {
    void api<{ available: boolean; presets: Preset[] }>('/v1/local/presets').then(data => { setPresets(data.presets); setAvailable(data.available); }).catch(() => undefined);
    void refresh().catch(() => undefined);
    const id = setInterval(() => void refresh().catch(() => undefined), 5000);
    return () => clearInterval(id);
  }, []);

  const start = async (preset: Preset) => {
    setBusy(preset.id);
    try { await api('/v1/local/start', { method: 'POST', body: JSON.stringify({ preset: preset.id }) }); toast('success', `Loading ${preset.label}… takes 2–3 minutes from the D: drive.`); }
    catch (error) { toast('error', errorText(error)); }
    setBusy('');
  };
  const stop = async () => { await api('/v1/local/stop', { method: 'POST', body: '{}' }).catch(() => undefined); toast('info', 'Local model stopped. GPU memory is free.'); void refresh(); };

  const local = status?.localInfo;
  const running = Boolean(local?.ok);
  return <section className="panel engine">
    <div className="card-head"><h3>AI engine</h3><p>Pick how the app thinks. You can change this any time.</p></div>
    <div className="engine-modes" role="radiogroup" aria-label="AI engine">
      {MODES.map(item => <button type="button" role="radio" aria-checked={mode === item.id} key={item.id} className={mode === item.id ? 'engine-mode on' : 'engine-mode'} onClick={() => void onModeChange(item.id)}>
        <b>{item.title}</b><span>{item.text}</span>
      </button>)}
    </div>
    <div className="engine-status">
      <div><span className={`dot ${status?.groq === 'ready' ? 'ok' : groqKeySet ? 'warn' : 'bad'}`} />Groq: <b>{status?.groq ?? '…'}</b></div>
      {res && <div><span className={`dot ${res.now.pressure === 'ok' ? 'ok' : res.now.pressure === 'warn' ? 'warn' : 'bad'}`} />PC memory: <b>{res.now.ramFreeGb.toFixed(1)} GB free of {res.now.ramTotalGb} GB{res.now.vramTotalMb ? ` · GPU ${Math.round((res.now.vramUsedMb ?? 0) / 1024 * 10) / 10}/${Math.round(res.now.vramTotalMb / 1024)} GB` : ''}</b>{res.now.pressure !== 'ok' ? <span className="muted"> — {res.now.reason}; heavy work paused</span> : null}</div>}
      {res?.events[0] && <div className="watchdog-note">Watchdog {new Date(res.events[0].at).toLocaleTimeString()}: {res.events[0].action} ({res.events[0].reason}).</div>}
      <div><span className={`dot ${running ? 'ok' : 'warn'}`} />Local: <b>{running ? `${local?.model} · ${Math.round((local?.nCtx ?? 0) / 1024)}K context · ${local?.vision ? 'sees images' : 'text only'}` : 'not running'}</b></div>
    </div>
    <label className="check autostart"><input type="checkbox" checked={autoStart} onChange={event => void onAutoStart(event.target.checked)} />Start the local model automatically when Applyer starts <span className="muted">(off by default — models are heavy. A model you start yourself is detected automatically, or ask in Chat: “turn on the local model”.)</span></label>
    <div className="subhead"><h4>Local models on this computer</h4><p>{available ? 'One runs at a time (they share the GPU). Starting one stops the other.' : 'Drive with D:\\AI not found — plug it in to use local models.'}</p></div>
    <div className="preset-grid">
      {presets.map(preset => {
        const active = running && local?.model && (preset.id.startsWith('glm') ? local.model.includes('glm') : local.model.includes('gemma'));
        return <div key={preset.id} className={active ? 'preset on' : 'preset'}>
          <b>{preset.label}</b><span>{preset.detail}{preset.needGb ? ` Needs ~${preset.needGb} GB free RAM.` : ''}</span>
          <button type="button" className={active ? 'btn secondary sm' : 'btn primary sm'} disabled={!available || Boolean(busy)} title={!available ? 'Plug in the D:\\AI drive (or set LOCAL_AI_DIR) to start local models' : undefined} onClick={() => void (active ? stop() : start(preset))}>
            {busy === preset.id ? <Spinner /> : null}{active ? 'Stop' : 'Start'}
          </button>
        </div>;
      })}
    </div>
  </section>;
}
