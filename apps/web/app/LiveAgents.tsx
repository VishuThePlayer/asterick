'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { describeTool } from '@applyer/shared/activity';
import { API, ago, api, followRun, type RunEvent } from './api';
import { Markdown } from './Markdown';
import { LiveView } from './Remote';
import { Icon, Spinner, errorText, useToast } from './ui';

/**
 * Global "Live agent" dock: browser-agent runs (started from the extension, Jobs or Chat) and their
 * pending prompts, answerable from any view. Whichever surface answers first wins; the other drops it on
 * the next poll.
 */

type Run = { id: string; kind: string; title: string; status: string; result?: string; createdAt?: string };
type Queued = Run & { position: number };
type Pending = { runId: string; runTitle?: string; id: string; kind: 'question' | 'approval' | 'human' | 'secret'; prompt: string };
type Step = { key: string; label: string; state: 'ok' | 'fail' | 'busy' | 'note' | 'error' };

const ACTIVE = ['running', 'waiting', 'awaiting_approval'];
const POLL_MS = 2000;
const SHOWN_STEPS = 6;

function buildSteps(events: RunEvent[]): Step[] {
  type Tool = { key: string; id: string; name: string; args: unknown; started: boolean; result?: { ok: boolean; text: string } };
  const rows: Array<Tool | Step> = [];
  const tools: Tool[] = [];
  events.forEach((event, index) => {
    const key = `${event.seq ?? 'x'}-${index}`;
    if (event.type === 'tool_call_start') {
      tools.push({ key, id: event.id, name: event.name, args: null, started: false });
      rows.push(tools[tools.length - 1]!);
    } else if (event.type === 'tool_call') {
      // The same call id as an earlier "preparing" row: fill that row in instead of adding another.
      const existing = tools.find(tool => tool.id === event.id);
      if (existing) { existing.args = event.args; existing.started = true; }
      else { const tool: Tool = { key, id: event.id, name: event.name, args: event.args, started: true }; tools.push(tool); rows.push(tool); }
    } else if (event.type === 'tool_result') {
      const target = tools.find(tool => tool.id === event.id && !tool.result) ?? [...tools].reverse().find(tool => !tool.result);
      if (target) target.result = { ok: event.ok, text: event.text };
    } else if (event.type === 'text' && event.text.trim()) rows.push({ key, label: event.text.trim(), state: 'note' });
    else if (event.type === 'error') rows.push({ key, label: event.message, state: 'error' });
    // text_delta / text_reset are live typing noise: only the finished text becomes a step.
  });
  return rows.map(row => 'state' in row ? row : {
    key: row.key,
    label: row.started || row.result ? describeTool(row.name, row.args, row.result) : 'Preparing…',
    state: row.result ? (row.result.ok ? 'ok' : 'fail') : 'busy',
  });
}

/** "1) Honest: …  2) Stretch: …" → clickable choices that answer "1" / "2". */
function parseChoices(prompt: string): { lead: string; choices: Array<{ n: string; title: string; body: string }> } | null {
  const marks = [...prompt.matchAll(/(?:^|\n|\s)(\d{1,2})[).]\s+/g)];
  const seq: RegExpMatchArray[] = [];
  for (const mark of marks) if (Number(mark[1]) === seq.length + 1) seq.push(mark);
  if (seq.length < 2) return null;
  const lead = prompt.slice(0, seq[0]!.index ?? 0).trim();
  const choices = seq.map((mark, i) => {
    const start = (mark.index ?? 0) + mark[0].length;
    const end = i + 1 < seq.length ? seq[i + 1]!.index ?? prompt.length : prompt.length;
    const text = prompt.slice(start, end).trim().replace(/\*\*/g, '');
    const split = /^([^:\n]{1,32}):\s*([\s\S]*)$/.exec(text);
    return { n: mark[1]!, title: split ? split[1]!.trim() : text, body: split ? split[2]!.trim() : '' };
  });
  return { lead, choices };
}

const STATUS: Record<string, { label: string; tone: string }> = {
  running: { label: 'Running', tone: 'accent' }, waiting: { label: 'Needs you', tone: 'warning' }, awaiting_approval: { label: 'Needs you', tone: 'warning' },
  queued: { label: 'Queued', tone: 'neutral' }, done: { label: 'Done', tone: 'success' }, failed: { label: 'Failed', tone: 'danger' }, stopped: { label: 'Stopped', tone: 'neutral' },
};
const Badge = ({ status, needsYou = false }: { status: string; needsYou?: boolean }) => {
  const meta = needsYou ? STATUS.waiting! : STATUS[status] ?? { label: status.replace(/_/g, ' '), tone: 'neutral' };
  return <span className={`pill tone-${meta.tone}${ACTIVE.includes(status) ? ' live' : ''}`}>{meta.label}</span>;
};
const KIND_LABEL: Record<Pending['kind'], string> = { approval: 'Approval needed', question: 'Question', human: 'Your turn', secret: 'Secure input' };

function Prompt({ item, title, onDone }: { item: Pending; title?: string | undefined; onDone: (id: string) => void }) {
  const toast = useToast();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const parsed = item.kind === 'question' ? parseChoices(item.prompt) : null;
  const answer = async (ok: boolean, override?: string) => {
    setBusy(true);
    try {
      const response = await fetch(`${API}/v1/runs/${item.runId}/interactions/${item.id}`, {
        method: 'POST', headers: { 'x-applyer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ ok, value: override ?? value }),
      });
      // 404/409: already answered elsewhere (extension) or the run ended. Drop it quietly.
      if (!response.ok && response.status !== 404 && response.status !== 409) {
        const body = await response.json().catch(() => ({})) as { message?: string };
        throw new Error(body.message ?? `HTTP ${response.status}`);
      }
      onDone(item.id);
    } catch (error) { toast('error', `Answer not sent: ${errorText(error)}`); }
    finally { setBusy(false); }
  };
  const hasInput = item.kind === 'question' || item.kind === 'secret';
  return <section className="live-ask" aria-label={KIND_LABEL[item.kind]}>
    <p className="live-ask-head"><span className="pill tone-warning live">{KIND_LABEL[item.kind]}</span>{(title ?? item.runTitle) && <span className="live-ask-run">{title ?? item.runTitle}</span>}</p>
    <div className="live-ask-prompt"><Markdown source={parsed ? parsed.lead || 'Choose an option' : item.prompt} /></div>
    {parsed && <ol className="live-choices">{parsed.choices.map(choice => <li key={choice.n}>
      <button type="button" disabled={busy} onClick={() => void answer(true, choice.n)}>
        <span className="live-choice-n">{choice.n}</span>
        <span className="live-choice-text"><b>{choice.title}</b>{choice.body && <span>{choice.body}</span>}</span>
      </button>
    </li>)}</ol>}
    {hasInput && <input aria-label="Your answer" value={value} autoComplete="off" type={item.kind === 'secret' ? 'password' : 'text'}
      placeholder={item.kind === 'secret' ? 'Stored encrypted on this computer' : parsed ? 'Or type your own answer' : 'Your answer'}
      onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && value.trim()) void answer(true); }} />}
    <div className="row">
      {item.kind === 'approval' && <><button type="button" className="btn primary sm" disabled={busy} onClick={() => void answer(true)}>Approve</button>
        <button type="button" className="btn secondary sm" disabled={busy} onClick={() => void answer(false)}>Deny</button></>}
      {item.kind === 'human' && <button type="button" className="btn primary sm" disabled={busy} onClick={() => void answer(true)}>Done</button>}
      {hasInput && <><button type="button" className="btn primary sm" disabled={busy || !value.trim()} onClick={() => void answer(true)}>Send</button>
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void answer(false)}>Cancel</button></>}
    </div>
  </section>;
}

function RunBlock({ run, events, needsYou, onStop }: { run: Run; events: RunEvent[]; needsYou: boolean; onStop: () => void }) {
  const steps = useMemo(() => buildSteps(events), [events]);
  const shown = steps.slice(-SHOWN_STEPS);
  const hidden = steps.length - shown.length;
  return <section className="live-run">
    <div className="live-run-head"><Badge status={run.status} needsYou={needsYou} /><span className="live-run-count">{steps.length ? `${steps.length} steps` : ''}</span>
      <button type="button" className="btn ghost sm" onClick={onStop}>Stop</button></div>
    <h3 className="live-run-title" title={run.title}>{run.title}</h3>
    <LiveView active={run.status === 'running' || run.status === 'waiting'} runId={run.id} />
    {steps.length > 0 && <ol className="live-steps">
      {hidden > 0 && <li className="live-step more">{hidden} earlier step{hidden === 1 ? '' : 's'}</li>}
      {shown.map(step => <li key={step.key} className={`live-step ${step.state}`}>
        <span className="live-step-mark" aria-hidden="true">{step.state === 'busy' ? <Spinner /> : <i />}</span>
        <span className="live-step-label" title={step.label}>{step.label}</span>
      </li>)}
    </ol>}
  </section>;
}

export function LiveAgents({ onOpenChange }: { onOpenChange?: (open: boolean) => void } = {}) {
  const toast = useToast();
  const [runs, setRuns] = useState<Run[]>([]);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [events, setEvents] = useState<Record<string, RunEvent[]>>({});
  const [open, setOpen] = useState(false);
  const [syncError, setSyncError] = useState('');
  const streams = useRef(new Map<string, () => void>());
  const seenPrompts = useRef(new Set<string>());
  const answered = useRef(new Set<string>());

  useEffect(() => { onOpenChange?.(open); }, [open, onOpenChange]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const [{ runs: list }, { pending: waiting }, queued] = await Promise.all([
          api<{ runs: Run[] }>('/v1/runs', {}, { quiet: true }), api<{ pending: Pending[] }>('/v1/interactions', {}, { quiet: true }),
          api<{ queued: Queued[] }>('/v1/queue', {}, { quiet: true }).catch(() => ({ queued: [] as Queued[] })),
        ]);
        if (!alive) return;
        setSyncError('');
        setQueue(queued.queued ?? []);
        const browserRuns = (list ?? []).filter(run => run.kind === 'browser_agent');
        const chatRunIds = new Set((list ?? []).filter(run => run.kind === 'chat').map(run => run.id));
        setRuns(browserRuns);
        // Chat runs show their own prompts inline in the conversation; everything else is answered here.
        const mine = (waiting ?? []).filter(item => !chatRunIds.has(item.runId) && !answered.current.has(item.id));
        setPending(mine);
        if (mine.some(item => !seenPrompts.current.has(item.id))) setOpen(true);
        mine.forEach(item => seenPrompts.current.add(item.id));
        const activeIds = new Set(browserRuns.filter(run => ACTIVE.includes(run.status)).map(run => run.id));
        for (const id of activeIds) {
          if (streams.current.has(id)) continue;
          streams.current.set(id, followRun(id, event => {
            if (event.type === 'usage' || event.type === 'status' || event.type === 'text_delta' || event.type === 'text_reset') return;
            setEvents(map => ({ ...map, [id]: [...(map[id] ?? []), event].slice(-200) }));
          }));
        }
        for (const [id, stop] of streams.current) if (!activeIds.has(id)) { stop(); streams.current.delete(id); }
      } catch (caught) { if (alive) setSyncError(errorText(caught)); }
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    const active = streams.current;
    return () => { alive = false; clearInterval(timer); active.forEach(stop => stop()); active.clear(); };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('.palette')) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const stop = (id: string) => void api(`/v1/runs/${id}/stop`, { method: 'POST', body: '{}' }).catch(error => toast('error', errorText(error)));
  const cancelQueued = (id: string) => { setQueue(list => list.filter(item => item.id !== id)); stop(id); };
  const done = (id: string) => { answered.current.add(id); setPending(list => list.filter(item => item.id !== id)); };

  const active = runs.filter(run => ACTIVE.includes(run.status));
  const finished = runs.filter(run => !ACTIVE.includes(run.status) && run.status !== 'queued').slice(0, 3);
  const titles = new Map(runs.map(run => [run.id, run.title]));
  const waitingRuns = new Set(pending.map(item => item.runId));
  const state = pending.length ? 'ask' : active.length || queue.length ? 'live' : 'idle';
  const counts = [active.length ? `${active.length} running` : '', queue.length ? `${queue.length} queued` : ''].filter(Boolean).join(' · ');
  const label = pending.length ? `${pending.length} needs you` : counts || 'Idle';

  return <>
    <button type="button" className={`live-trigger ${state}`} aria-expanded={open} aria-controls="live-dock" onClick={() => setOpen(value => !value)}>
      <i aria-hidden="true" /><span className="live-trigger-name">Agent</span><span className="live-trigger-state">{label}</span>
    </button>
    {open && <aside id="live-dock" className="live-dock" aria-label="Live browser agent">
      <header className="live-head">
        <h2>Live agent</h2>
        <span className="live-head-state">{label}</span>
        <button type="button" className="icon-btn" aria-label="Close live agent panel" onClick={() => setOpen(false)}><Icon name="close" size={14} /></button>
      </header>
      <div className="live-scroll">
        {syncError && <p className="turn-error" role="status">Could not refresh live runs ({syncError}). Retrying…</p>}
        {pending.map(item => <Prompt key={item.id} item={item} title={titles.get(item.runId)} onDone={done} />)}
        {active.map(run => <RunBlock key={run.id} run={run} events={events[run.id] ?? []} needsYou={waitingRuns.has(run.id)} onStop={() => stop(run.id)} />)}
        {queue.length > 0 && <section className="live-queue" aria-label="Queue">
          <p className="eyebrow">Queue</p>
          <ol>{queue.map(item => <li key={item.id}>
            <span className="live-queue-n">{item.position}</span>
            <span className="live-queue-title" title={item.title}>{item.title}</span>
            <button type="button" className="btn ghost sm" onClick={() => cancelQueued(item.id)}>Cancel</button>
          </li>)}</ol>
        </section>}
        {!active.length && !pending.length && !queue.length && <p className="live-idle">No browser agent is running. Start one from the Chrome side panel, the Jobs table, or Chat.</p>}
        {finished.length > 0 && <section className="live-recent">
          <p className="eyebrow">Recently finished</p>
          {finished.map(run => <details key={run.id} className="live-done">
            <summary><Badge status={run.status} /><span className="live-done-title">{run.title}</span>{run.createdAt && <span className="live-done-time">{ago(run.createdAt)}</span>}</summary>
            <div className="live-done-body">{run.result?.trim() ? <Markdown source={run.result} /> : <p className="muted">No result recorded.</p>}</div>
          </details>)}
        </section>}
      </div>
    </aside>}
  </>;
}
