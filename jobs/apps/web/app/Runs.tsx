'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { describeTool } from '@applyer/shared/activity';
import { ago, api, followRun, type RunEvent } from './api';
import { ConfirmAction, EmptyState, Icon, Pill, errorText, useToast } from './ui';

type Run = { id: string; kind: string; title: string; status: string; createdAt: string; result: string };
type Line = { ref?: string; time: string; level: 'call' | 'ok' | 'err' | 'warn' | 'info' | 'plain'; glyph: string; text: string };

const LIVE = ['running', 'waiting'];
const CANCELLABLE = ['queued', 'running', 'waiting', 'awaiting_approval'];
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour12: false });

const flatten = (value: string, max: number) => value.replace(/\s*\n\s*/g, ' ').slice(0, max);

/** Turn the event list into log lines. A reply streams into one growing line per message id; a tool call is one line from "Preparing…" to its final label. */
function buildLines(events: RunEvent[]): Line[] {
  const lines: Line[] = [];
  const put = (line: Line) => {
    const at = line.ref ? lines.findIndex(existing => existing.ref === line.ref) : -1;
    if (at >= 0) lines[at] = { ...line, time: lines[at]!.time }; else lines.push(line);
  };
  for (const event of events) {
    const time = clock(event.at);
    switch (event.type) {
      case 'text_delta': {
        const ref = `text:${event.messageId}`;
        const before = lines.find(existing => existing.ref === ref)?.text ?? '';
        put({ ref, time, level: 'plain', glyph: '›', text: event.full ? event.delta : before + event.delta });
        break;
      }
      case 'text_reset': { const at = lines.findIndex(existing => existing.ref === `text:${event.messageId}`); if (at >= 0) lines.splice(at, 1); break; }
      case 'text': if (event.text.trim()) put({ ...(event.messageId ? { ref: `text:${event.messageId}` } : {}), time, level: 'plain', glyph: '›', text: event.text }); break;
      case 'tool_call_start': put({ ref: `tool:${event.id}`, time, level: 'call', glyph: '→', text: `Preparing… ${event.name}` }); break;
      case 'tool_call': put({ ref: `tool:${event.id}`, time, level: 'call', glyph: '→', text: `${describeTool(event.name, event.args)} · ${event.name} ${flatten(JSON.stringify(event.args) ?? '', 160)}` }); break;
      case 'tool_result': lines.push({ time, level: event.ok ? 'ok' : 'err', glyph: event.ok ? '✓' : '✗', text: `${describeTool(event.name, null, { ok: event.ok, text: event.text })}: ${flatten(event.text, 200)}` }); break;
      case 'status': lines.push({ time, level: event.status === 'done' ? 'ok' : event.status === 'failed' ? 'err' : event.status === 'waiting' ? 'warn' : 'info', glyph: '●', text: event.status }); break;
      case 'usage': break;
      case 'interaction': lines.push({ time, level: 'warn', glyph: '?', text: `${event.interaction.kind}: ${event.interaction.prompt}` }); break;
      case 'error': lines.push({ time, level: 'err', glyph: '⚠', text: event.message }); break;
      default: lines.push({ time, level: 'plain', glyph: '·', text: `${event.type} ${'message' in event ? event.message : ''}` });
    }
  }
  return lines;
}

export function Runs() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [follow, setFollow] = useState(true);
  const [listError, setListError] = useState('');
  const [logError, setLogError] = useState('');
  const lastSeq = useRef(-1);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tick = () => void api<{ runs: Run[] }>('/v1/runs', {}, { quiet: true })
      .then(data => { setListError(''); setRuns(data.runs); })
      .catch(error => setListError(errorText(error)));
    tick();
    const id = setInterval(tick, 3000);
    return () => clearInterval(id);
  }, []);
  const openRun = runs.find(run => run.id === open);
  const openIsLive = Boolean(openRun && LIVE.includes(openRun.status));
  // History comes from one GET (re-read when the run goes live or finishes); a live run then streams in on top of it (seqs already shown are skipped).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let stopFollowing: (() => void) | undefined;
    const add = (incoming: RunEvent[]) => {
      const fresh = incoming.filter(event => event.seq > lastSeq.current);
      if (!fresh.length) return;
      lastSeq.current = fresh[fresh.length - 1]!.seq;
      setEvents(list => [...list, ...fresh]);
    };
    void api<{ events: RunEvent[] }>(`/v1/runs/${open}`).then(data => {
      if (cancelled) return;
      setLogError('');
      add(data.events);
      if (openIsLive) stopFollowing = followRun(open, event => add([event]));
    }).catch(error => { if (!cancelled) setLogError(errorText(error)); });
    return () => { cancelled = true; stopFollowing?.(); };
  }, [open, openIsLive]);
  useEffect(() => { if (follow && log.current) log.current.scrollTop = log.current.scrollHeight; }, [events, follow, open]);

  const toast = useToast();
  const rate = async (id: string, rating: 'good' | 'bad') => {
    try { await api(`/v1/trajectories/${id}/rating`, { method: 'POST', body: JSON.stringify({ rating }) }); toast('success', rating === 'good' ? 'Marked good — included in training export.' : 'Marked bad — excluded from training.'); }
    catch (error) { toast('error', errorText(error)); }
  };
  const stopRun = async (id: string) => {
    try { await api(`/v1/runs/${id}/stop`, { method: 'POST', body: '{}' }); setRuns(list => list.map(run => run.id === id ? { ...run, status: 'stopped' } : run)); }
    catch (error) { toast('error', errorText(error)); }
  };
  const deleteRun = async (id: string) => {
    try { await api(`/v1/runs/${id}`, { method: 'DELETE' }); setRuns(list => list.filter(run => run.id !== id)); if (open === id) setOpen(null); }
    catch (error) { toast('error', errorText(error)); }
  };
  const toggle = (id: string) => { setEvents([]); lastSeq.current = -1; setFollow(true); setOpen(open === id ? null : id); };
  const onScroll = () => {
    const element = log.current;
    if (element) setFollow(element.scrollHeight - element.scrollTop - element.clientHeight < 24);
  };
  const current = runs.find(run => run.id === open);
  const lines = useMemo(() => buildLines(events), [events]);
  const isLive = Boolean(current && LIVE.includes(current.status));

  if (!runs.length) return listError
    ? <p className="turn-error" role="status">Could not load runs ({listError}). Retrying…</p>
    : <EmptyState icon="runs" title="No runs yet" action={<a className="btn primary" href="#chat">Open Chat</a>}>
      Start one from Chat, the Jobs table, or the Chrome side panel. Every step the agent takes is logged here.
    </EmptyState>;

  return <div className="runs">
    {listError && <p className="turn-error" role="status">Could not refresh runs ({listError}). Retrying…</p>}
    <div className="table-wrap">
      <table className="data">
        <thead><tr><th>Run</th><th className="col-sm-hide">Kind</th><th>Status</th><th>Started</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{runs.map(run => <tr key={run.id} onClick={() => toggle(run.id)} className={open === run.id ? 'selected' : ''}>
          <td className="cell-main"><button type="button" className="row-title" aria-expanded={open === run.id} onClick={event => { event.stopPropagation(); toggle(run.id); }}>{run.title}</button></td>
          <td className="col-sm-hide"><code className="kind">{run.kind}</code></td>
          <td><Pill status={run.status} live={LIVE.includes(run.status)} /></td>
          <td className="num" title={new Date(run.createdAt).toLocaleString()}>{clock(run.createdAt)} <span className="muted">· {ago(run.createdAt)}</span></td>
          <td onClick={event => event.stopPropagation()}><div className="actions">
            {CANCELLABLE.includes(run.status)
              ? <button type="button" className="btn ghost sm" onClick={() => void stopRun(run.id)}>Cancel</button>
              : <ConfirmAction label="Delete" aria={`Delete run ${run.title}`} onConfirm={() => deleteRun(run.id)} />}
          </div></td>
        </tr>)}</tbody>
      </table>
    </div>
    {open && <section className="logpanel" aria-label="Run log">
      <header className="log-head">
        <div className="log-title"><Icon name="runs" size={14} /><b>{current?.title ?? open}</b>{current && <Pill status={current.status} live={isLive} />}</div>
        <div className="log-meta"><span className="muted">{lines.length} lines</span><button type="button" className="icon-btn" aria-label="Close log" onClick={() => toggle(open)}><Icon name="close" size={14} /></button></div>
      </header>
      <div className="logstream" ref={log} onScroll={onScroll} role="log" aria-label="Run events" tabIndex={0}>
        {logError && <p className="turn-error" role="status">Could not load this run log ({logError}).</p>}
        {lines.map((item, index) => <div key={item.ref ?? index} className={`log-line ${item.level}`}>
          <span className="log-time">{item.time}</span><span className="log-glyph" aria-hidden="true">{item.glyph}</span><span className="log-text">{item.text}</span>
        </div>)}
        {isLive && <div className="log-line plain"><span className="log-time" /><span className="log-glyph cursor" aria-hidden="true">▍</span><span className="log-text" /></div>}
        {!lines.length && !isLive && !logError && <p className="log-empty">No events recorded for this run.</p>}
      </div>
      {!follow && <button type="button" className="follow" onClick={() => setFollow(true)}><Icon name="down" size={12} />Follow</button>}
      {current?.result && <footer className="log-result"><span className="eyebrow">Result</span><p>{current.result}</p></footer>}
      {current && !isLive && current.status !== 'queued' && <div className="row rate-run">
        <span className="muted">Was this run good? Rated runs become fine-tuning data.</span>
        <button type="button" className="btn secondary sm" onClick={() => void rate(current.id, 'good')}>Good</button>
        <button type="button" className="btn ghost sm" onClick={() => void rate(current.id, 'bad')}>Bad</button>
      </div>}
    </section>}
  </div>;
}
