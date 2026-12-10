import { createRoot } from 'react-dom/client';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { describeTool } from '@applyer/shared/activity';
import { API_BASE, apiJson } from '../../lib/api';
import { onBridgeChange, readBridge, type BridgeState } from '../../lib/bridge-state';
import { forgetTab, listTabs, rememberTab, reopen, type AgentTab } from '../../lib/agent-tabs';
import { allowSite, hostOf, listAllowedSites, readActionLog, removeSite, type ActionLogEntry, type AllowedSites } from '../../lib/allowed-sites';
import './style.css';

type Interaction = { runId: string; runTitle: string; id: string; kind: 'approval' | 'question' | 'secret' | 'human'; prompt: string; secretKind?: string };
type RunSummary = { id: string; kind: string; title: string; status: string; result: string };
type RunEvent = { type: string; seq: number; id?: string; messageId?: string; delta?: string; full?: boolean; name?: string; args?: unknown; text?: string; ok?: boolean; status?: string; message?: string; action?: string; detail?: string };
type Mode = 'ASSISTED' | 'SUPERVISED' | 'AUTONOMOUS';

const ACTIVE = ['queued', 'running', 'waiting', 'awaiting_approval'];
const APPLY_GOAL = 'Apply to the job on this page using my profile. Fill every field, upload my resume, and stop for my approval before submitting.';
const MODES: Array<{ value: Mode; label: string; hint: string }> = [
  { value: 'ASSISTED', label: 'Assisted', hint: 'Fills the form only. You review and submit.' },
  { value: 'SUPERVISED', label: 'Supervised', hint: 'Does the work, asks you before submitting.' },
  { value: 'AUTONOMOUS', label: 'Autonomous', hint: 'Runs end to end without stopping.' },
];

/* ---------- Icons ---------- */

const ICONS: Record<string, ReactNode> = {
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  cursor: <path d="M5 3l14 7-6 2-2 6z" />,
  pencil: <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />,
  select: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M9 11l3 3 3-3" /></>,
  upload: <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  key: <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" /></>,
  scroll: <path d="M12 4v16M7 15l5 5 5-5" />,
  tabs: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 9h18" /></>,
  camera: <><rect x="3" y="7" width="18" height="13" rx="2" /><circle cx="12" cy="13.5" r="3.5" /><path d="M9 7l1.5-3h3L15 7" /></>,
  dot: <circle cx="12" cy="12" r="3" />,
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  chevron: <path d="M9 6l6 6-6 6" />,
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
  bolt: <path d="M13 2L4 14h7l-1 8 9-12h-7z" />,
  target: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /></>,
  alert: <><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18h.01" /></>,
};

function Icon({ name, size = 14 }: { name: keyof typeof ICONS; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>;
}

/* ---------- Minimal, safe markdown (builds React nodes; never injects HTML) ---------- */

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\s][^*\n]*\*|https?:\/\/[^\s)]+)/g;
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const key = `${keyBase}-${index++}`;
    if (token.startsWith('**') || token.startsWith('__')) out.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith('`')) out.push(<code key={key}>{token.slice(1, -1)}</code>);
    else if (token.startsWith('*')) out.push(<em key={key}>{token.slice(1, -1)}</em>);
    else out.push(<a key={key} href={token} target="_blank" rel="noopener noreferrer">{token}</a>);
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { type: 'p'; lines: string[] } | { type: 'ol'; start: number; items: string[] } | { type: 'ul'; items: string[] } | { type: 'h'; text: string };

function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const blocks: Block[] = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    const prev = blocks[blocks.length - 1];
    const ordered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (!line.trim()) { blocks.push({ type: 'p', lines: [] }); continue; }
    if (heading) blocks.push({ type: 'h', text: heading[1] ?? '' });
    else if (ordered) {
      if (prev?.type === 'ol') prev.items.push(ordered[2] ?? '');
      else blocks.push({ type: 'ol', start: Number(ordered[1]), items: [ordered[2] ?? ''] });
    } else if (bullet) {
      if (prev?.type === 'ul') prev.items.push(bullet[1] ?? '');
      else blocks.push({ type: 'ul', items: [bullet[1] ?? ''] });
    } else if (prev?.type === 'p' && prev.lines.length) prev.lines.push(line);
    else blocks.push({ type: 'p', lines: [line] });
  }
  return <div className={`md ${className}`}>{blocks.map((block, b) => {
    const key = `b${b}`;
    if (block.type === 'h') return <p key={key} className="md-h">{inline(block.text, key)}</p>;
    if (block.type === 'ol') return <ol key={key} start={block.start}>{block.items.map((item, i) => <li key={i}>{inline(item, `${key}-${i}`)}</li>)}</ol>;
    if (block.type === 'ul') return <ul key={key}>{block.items.map((item, i) => <li key={i}>{inline(item, `${key}-${i}`)}</li>)}</ul>;
    if (!block.lines.length) return null;
    return <p key={key}>{block.lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}{inline(line, `${key}-${i}`)}</Fragment>)}</p>;
  })}</div>;
}

/* ---------- Run timeline ---------- */

type Step =
  | { kind: 'tool'; key: string; id?: string | undefined; name: string; args: unknown; started: boolean; result?: { ok: boolean; text: string } }
  | { kind: 'text' | 'error' | 'log' | 'approval'; key: string; text: string };

function buildSteps(events: RunEvent[]): Step[] {
  const steps: Step[] = [];
  events.forEach((event, i) => {
    const key = `${event.seq ?? 'x'}-${i}`;
    switch (event.type) {
      case 'tool_call_start': steps.push({ kind: 'tool', key, id: event.id, name: event.name ?? 'tool', args: null, started: false }); break;
      case 'tool_call': {
        // Same id as an earlier "preparing" row: fill that row in instead of adding another.
        const preparing = steps.find((step): step is Extract<Step, { kind: 'tool' }> => step.kind === 'tool' && step.id === event.id && !step.started);
        if (preparing && event.id) { preparing.args = event.args; preparing.started = true; }
        else steps.push({ kind: 'tool', key, id: event.id, name: event.name ?? 'tool', args: event.args, started: true });
        break;
      }
      case 'tool_result': {
        const tools = steps.filter((step): step is Extract<Step, { kind: 'tool' }> => step.kind === 'tool');
        const target = (event.id && tools.find(step => step.id === event.id && !step.result)) || [...tools].reverse().find(step => !step.result);
        if (target) target.result = { ok: Boolean(event.ok), text: event.text ?? '' };
        break;
      }
      case 'text': if (event.text?.trim()) steps.push({ kind: 'text', key, text: event.text }); break;
      case 'error': steps.push({ kind: 'error', key, text: event.message ?? 'Error' }); break;
      case 'log': steps.push({ kind: 'log', key, text: event.message ?? '' }); break;
      case 'approval_request': steps.push({ kind: 'approval', key, text: event.action ?? 'Asked for approval' }); break;
      default: break;
    }
  });
  return steps;
}

/** Icon per tool; the wording comes from describeTool in the shared package. */
function toolIcon(name: string): keyof typeof ICONS {
  switch (name) {
    case 'navigate': return 'globe';
    case 'open_tab': case 'switch_tab': case 'tabs_list': return 'tabs';
    case 'read_page': case 'get_page_text': return 'eye';
    case 'find': case 'web_search': return 'search';
    case 'screenshot': return 'camera';
    case 'click': return 'cursor';
    case 'select_option': return 'select';
    case 'fill_form': case 'type': case 'form_input': return 'pencil';
    case 'key': return 'key';
    case 'scroll': return 'scroll';
    case 'upload_resume': return 'upload';
    case 'wait': return 'clock';
    default: return 'dot';
  }
}

function redact(args: unknown): unknown {
  if (args && typeof args === 'object' && !Array.isArray(args) && (args as Record<string, unknown>).secret === true) return { ...(args as Record<string, unknown>), value: '••••••' };
  return args;
}

function ToolRow({ step, active }: { step: Extract<Step, { kind: 'tool' }>; active: boolean }) {
  const icon = toolIcon(step.name);
  const label = step.started || step.result ? describeTool(step.name, step.args, step.result) : 'Preparing…';
  const state = step.result ? (step.result.ok ? 'ok' : 'fail') : active ? 'busy' : 'idle';
  const firstLine = step.result?.text.split('\n')[0]?.slice(0, 140) ?? '';
  return <li className={`step tool ${state}`}>
    <details>
      <summary>
        <span className="step-icon"><Icon name={icon} size={13} /></span>
        <span className="step-label" title={label}>{label}</span>
        <span className={`step-state ${state}`} aria-label={state === 'ok' ? 'Succeeded' : state === 'fail' ? 'Failed' : state === 'busy' ? 'In progress' : 'No result'}>
          {state === 'ok' ? <Icon name="check" size={12} /> : state === 'fail' ? <Icon name="x" size={12} /> : state === 'busy' ? <span className="spinner" /> : null}
        </span>
      </summary>
      <div className="step-details">
        <span className="kv-label">{step.name}</span>
        <pre>{JSON.stringify(redact(step.args) ?? {}, null, 2)}</pre>
        {step.result && <><span className="kv-label">Result</span><pre>{step.result.text.slice(0, 1200) || '(no output)'}</pre></>}
      </div>
    </details>
    {state === 'fail' && firstLine && <p className="step-error">{firstLine}</p>}
  </li>;
}

const VISIBLE_STEPS = 6;

/**
 * Add one event to a run's list. Typing deltas are folded into a single text event per reply
 * (otherwise they would flood the 150-event window), and a finished reply replaces its draft.
 */
function foldEvent(list: RunEvent[], event: RunEvent): RunEvent[] {
  const sameReply = (item: RunEvent) => item.type === 'text' && item.messageId === event.messageId;
  switch (event.type) {
    case 'text_delta': {
      if (!event.messageId) return list;
      const delta = event.delta ?? '';
      if (!list.some(sameReply)) return [...list, { ...event, type: 'text', text: delta }];
      return list.map(item => sameReply(item) ? { ...item, text: event.full ? delta : (item.text ?? '') + delta } : item);
    }
    case 'text_reset': return list.filter(item => !(item.type === 'text' && item.messageId === event.messageId));
    case 'text':
      if (event.messageId && list.some(sameReply)) return list.map(item => sameReply(item) ? { ...item, ...(event.text !== undefined ? { text: event.text } : {}) } : item);
      return [...list, event];
    default: return [...list, event];
  }
}

/** Follow one run's events: resumes from the last seen seq, skips repeats, reconnects with backoff. */
function followEvents(runId: string, onEvent: (event: RunEvent) => void): () => void {
  let source: EventSource | null = null;
  let nextSeq = 0;
  let closed = false;
  let delay = 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { closed = true; source?.close(); clearTimeout(timer); };
  const open = () => {
    if (closed) return;
    source = new EventSource(`${API_BASE}/v1/runs/${runId}/events?from=${nextSeq}`);
    source.onopen = () => { delay = 1000; };
    source.onmessage = message => {
      const event = JSON.parse(message.data) as RunEvent;
      if (typeof event.seq === 'number') {
        if (event.seq < nextSeq) return;
        nextSeq = event.seq + 1;
      }
      onEvent(event);
      if (event.type === 'status' && ['done', 'failed', 'stopped'].includes(event.status ?? '')) stop();
    };
    source.onerror = () => {
      source?.close();
      if (closed) return;
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, 8000);
    };
  };
  open();
  return stop;
}

function Timeline({ steps, active }: { steps: Step[]; active: boolean }) {
  const [showAll, setShowAll] = useState(false);
  if (!steps.length) return null;
  const hidden = showAll ? 0 : Math.max(0, steps.length - VISIBLE_STEPS);
  return <div className="timeline">
    {hidden > 0 && <button className="ghost tiny more" onClick={() => setShowAll(true)}>Show {hidden} earlier step{hidden === 1 ? '' : 's'}</button>}
    <ol className="steps">{steps.slice(hidden).map(step => {
      if (step.kind === 'tool') return <ToolRow key={step.key} step={step} active={active} />;
      if (step.kind === 'text') return <li key={step.key} className="step note"><Markdown text={step.text} /></li>;
      if (step.kind === 'error') return <li key={step.key} className="step notice error-row"><Icon name="alert" size={13} /><span>{step.text}</span></li>;
      if (step.kind === 'approval') return <li key={step.key} className="step notice"><Icon name="target" size={13} /><span>Asked: {step.text}</span></li>;
      return <li key={step.key} className="step notice log-row"><span>{step.text}</span></li>;
    })}</ol>
  </div>;
}

const STATUS: Record<string, { label: string; tone: string }> = {
  running: { label: 'Running', tone: 'accent' },
  queued: { label: 'Queued', tone: 'neutral' },
  waiting: { label: 'Needs you', tone: 'warning' },
  awaiting_approval: { label: 'Needs you', tone: 'warning' },
  done: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  stopped: { label: 'Stopped', tone: 'neutral' },
};

function StatusBadge({ status, needsYou }: { status: string; needsYou: boolean }) {
  const meta = needsYou ? STATUS.waiting! : STATUS[status] ?? { label: status.replace(/_/g, ' '), tone: 'neutral' };
  return <span className={`badge ${meta.tone}`}><i />{meta.label}</span>;
}

function RunCard({ run, events, needsYou, onStop }: { run: RunSummary; events: RunEvent[]; needsYou: boolean; onStop: () => void }) {
  const active = ACTIVE.includes(run.status);
  const result = run.result?.trim() ?? '';
  const steps = buildSteps(events).filter(step => !(result && step.kind === 'text' && step.text.trim() === result));
  const toolCount = steps.filter(step => step.kind === 'tool').length;
  return <section className={`card run ${active ? 'is-active' : ''}`}>
    <div className="run-head">
      <StatusBadge status={run.status} needsYou={needsYou} />
      {toolCount > 0 && <span className="meta">{toolCount} step{toolCount === 1 ? '' : 's'}</span>}
      {active && <button className="ghost tiny stop" onClick={onStop}>Stop</button>}
    </div>
    <h3 className="run-title" title={run.title}>{run.title}</h3>
    {active || !result ? <Timeline steps={steps} active={active} /> : steps.length > 0 && <details className="disclosure inner">
      <summary><Icon name="chevron" size={12} />Show {steps.length} step{steps.length === 1 ? '' : 's'}</summary>
      <Timeline steps={steps} active={false} />
    </details>}
    {result && <div className="result"><Markdown text={result} /></div>}
  </section>;
}

/* ---------- Interactions ---------- */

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

const KIND_LABEL: Record<Interaction['kind'], string> = { approval: 'Approval needed', secret: 'Secure input', human: 'Your turn', question: 'Question' };

function InteractionCard({ item, onDone }: { item: Interaction; onDone: () => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const answer = async (ok: boolean, override?: string) => {
    setBusy(true);
    try {
      await apiJson(`/v1/runs/${item.runId}/interactions/${item.id}`, { method: 'POST', body: JSON.stringify({ ok, value: override ?? value }) });
      setValue('');
      onDone();
    } finally { setBusy(false); }
  };
  const parsed = item.kind === 'question' ? parseChoices(item.prompt) : null;
  const hasInput = item.kind === 'question' || item.kind === 'secret';
  return <section className="card attention" aria-live="polite">
    <div className="attention-head">
      <span className="badge warning"><i />{KIND_LABEL[item.kind]}</span>
      {item.runTitle && <span className="meta clamp-1" title={item.runTitle}>{item.runTitle}</span>}
    </div>
    <Markdown className="prompt" text={parsed ? parsed.lead || 'Choose an option' : item.prompt} />
    {parsed && <div className="choices">{parsed.choices.map(choice =>
      <button key={choice.n} className="choice" disabled={busy} onClick={() => void answer(true, choice.n)}>
        <span className="choice-n">{choice.n}</span>
        <span className="choice-text"><b>{choice.title}</b>{choice.body && <span>{choice.body}</span>}</span>
      </button>)}
    </div>}
    {hasInput && (
      <input autoFocus={!parsed} type={item.kind === 'secret' && item.secretKind !== 'username' ? 'password' : 'text'} value={value}
        onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void answer(true); }}
        placeholder={item.kind === 'secret' ? 'Stored encrypted on this computer; never sent to the AI' : parsed ? 'Or type your own answer' : 'Your answer'} />
    )}
    <div className="actions">
      <button className="primary" disabled={busy} onClick={() => void answer(true)}>{item.kind === 'approval' ? 'Approve' : item.kind === 'human' ? 'Done' : 'Send'}</button>
      <button className="secondary" disabled={busy} onClick={() => void answer(false)}>{item.kind === 'approval' ? 'Deny' : 'Cancel'}</button>
    </div>
  </section>;
}

/* ---------- Panel ---------- */

/** Where outside AIs may click and type. These buttons are the only way to change the list. */
function AiAccess() {
  const [sites, setSites] = useState<AllowedSites>({});
  const [log, setLog] = useState<ActionLogEntry[]>([]);
  const [host, setHost] = useState('');

  const refresh = async () => {
    const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    setHost(hostOf(tab?.url ?? ''));
    setSites(await listAllowedSites());
    setLog(await readActionLog());
  };
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 2000);
    return () => clearInterval(id);
  }, []);

  const allow = (minutes: number | null) => void allowSite(host, minutes).then(refresh);
  const timeLeft = (until: number | null) => until === null ? 'always' : `${Math.ceil((until - Date.now()) / 60_000)} min left`;

  return <section className="card soft">
    <p className="section-label">AI access: click and type</p>
    {host
      ? <><p className="body">This page: <strong>{host}</strong></p>
        <div className="actions">
          <button className="primary" onClick={() => allow(60)}>Allow for 1 hour</button>
          <button className="ghost" onClick={() => allow(null)}>Always</button>
        </div></>
      : <p className="empty">Open an https page to allow it.</p>}
    <ul className="tablist">{Object.entries(sites).map(([site, until]) => <li key={site}>
      <span className="tab-title">{site} <em>{timeLeft(until)}</em></span>
      <button className="ghost tiny" onClick={() => void removeSite(site).then(refresh)}>Remove</button>
    </li>)}</ul>
    {log.length > 0 && <details className="disclosure inner">
      <summary><Icon name="chevron" size={12} />AI actions<span className="count">{log.length}</span></summary>
      <pre className="activity">{log.map(entry => `${new Date(entry.at).toLocaleTimeString()} ${entry.ok ? 'ok ' : 'no '} ${entry.tool} on ${entry.host}: ${entry.text}`).join('\n')}</pre>
    </details>}
  </section>;
}

function SidePanel() {
  const [bridge, setBridge] = useState<BridgeState>('connecting');
  const [activity, setActivity] = useState<string[]>([]);
  const [pending, setPending] = useState<Interaction[]>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [events, setEvents] = useState<Record<string, RunEvent[]>>({});
  const [goal, setGoal] = useState('');
  const [mode, setMode] = useState<Mode>('SUPERVISED');
  const [allSites, setAllSites] = useState(false);
  const [tabLabel, setTabLabel] = useState('');
  const [error, setError] = useState('');
  const streams = useRef(new Map<string, () => void>());

  const [agentTabs, setAgentTabs] = useState<Array<AgentTab & { open: boolean; current: boolean }>>([]);
  // The bridge runs in the background worker (auto-connects); the panel just mirrors its state.
  useEffect(() => {
    const apply = (value: { state: BridgeState; activity: string[] }) => { setBridge(value.state); setActivity(value.activity); };
    void readBridge().then(apply);
    void browser.runtime.sendMessage({ type: 'BRIDGE_RECONNECT' }).catch(() => undefined);
    return onBridgeChange(apply);
  }, []);
  useEffect(() => {
    const refresh = () => void listTabs().then(setAgentTabs);
    refresh();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => { void browser.permissions.contains({ origins: ['<all_urls>'] }).then(setAllSites); }, []);

  // Poll runs + pending interactions; open an SSE stream for each active run.
  useEffect(() => {
    const tick = async () => {
      try {
        const [{ pending: waiting }, { runs: list }] = await Promise.all([apiJson<{ pending: Interaction[] }>('/v1/interactions'), apiJson<{ runs: RunSummary[] }>('/v1/runs')]);
        setPending(waiting);
        setRuns(list.filter(run => run.kind === 'browser_agent').slice(0, 5));
        setError('');
        for (const run of list.filter(item => item.kind === 'browser_agent' && ACTIVE.includes(item.status))) {
          if (streams.current.has(run.id)) continue;
          streams.current.set(run.id, followEvents(run.id, event => {
            if (event.type === 'usage' || event.type === 'status') return;
            setEvents(map => ({ ...map, [run.id]: foldEvent(map[run.id] ?? [], event).slice(-150) }));
          }));
        }
      } catch { setError('The Asterick job engine is not running. Start it with: pnpm --filter @applyer/api dev (in asterick/jobs).'); }
    };
    void tick();
    const id = setInterval(() => void tick(), 1500);
    const open = streams.current;
    return () => { clearInterval(id); open.forEach(stop => stop()); open.clear(); };
  }, []);

  useEffect(() => {
    if (pending.length) void browser.notifications?.create({ type: 'basic', iconUrl: chrome.runtime.getURL('icon-128.png'), title: 'Comma needs you', message: pending[0]?.prompt.slice(0, 120) ?? '' }).catch(() => undefined);
  }, [pending.length]);

  const grantAll = async () => setAllSites(await browser.permissions.request({ origins: ['<all_urls>'] }));
  const useThisTab = async () => {
    const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id !== undefined) { await rememberTab(tab.id, 'chosen by you'); setTabLabel(tab.title?.slice(0, 50) ?? String(tab.id)); setAgentTabs(await listTabs()); }
  };
  const start = async (text: string) => {
    if (!text.trim()) return;
    if (!agentTabs.some(tab => tab.current && tab.open)) await useThisTab();
    try { await apiJson('/v1/agent/runs', { method: 'POST', body: JSON.stringify({ goal: text, mode }) }); setGoal(''); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  const stop = (id: string) => apiJson(`/v1/runs/${id}/stop`, { method: 'POST', body: '{}' });

  const currentTab = agentTabs.find(tab => tab.current && tab.open);
  const targetLabel = tabLabel || currentTab?.title || 'Active tab';
  const statusText = bridge === 'connected' ? 'Connected' : bridge === 'connecting' ? 'Connecting' : 'Offline';
  const waitingRuns = new Set(pending.map(item => item.runId));

  return <main>
    <header className="top">
      <div className="brand"><span className="mark" aria-hidden="true">,</span><span className="name">Comma</span></div>
      <span className={`pill ${bridge}`} title={bridge === 'connected' ? 'Agent bridge connected' : bridge === 'connecting' ? 'Connecting to local API…' : 'Offline — start the API'}><i />{statusText}</span>
    </header>

    {error && <div className="banner danger" role="alert"><Icon name="alert" size={14} /><span>{error}</span></div>}

    {!allSites && <section className="card soft">
      <p className="section-label">Site access</p>
      <p className="body">The agent needs permission to read and fill job sites.</p>
      <div className="actions"><button className="primary" onClick={() => void grantAll()}>Allow on all sites</button></div>
    </section>}

    {pending.map(item => <InteractionCard key={item.id} item={item} onDone={() => setPending(list => list.filter(x => x.id !== item.id))} />)}

    <section className="card composer">
      <div className="target">
        <span className="target-label"><Icon name="target" size={13} /><span className="clamp-1" title={targetLabel}>{targetLabel}</span></span>
        <button className="ghost tiny" onClick={() => void useThisTab()}>Use this tab</button>
      </div>
      <textarea value={goal} onChange={event => setGoal(event.target.value)} rows={3} placeholder="What should the agent do? e.g. Apply to this job with my profile"
        onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void start(goal); } }} />
      <div className="segmented" role="radiogroup" aria-label="Mode">
        {MODES.map(option => <button key={option.value} role="radio" aria-checked={mode === option.value} className={mode === option.value ? 'on' : ''} onClick={() => setMode(option.value)}>{option.label}</button>)}
      </div>
      <p className="hint">{MODES.find(option => option.value === mode)?.hint}</p>
      <div className="actions">
        <button className="primary grow" disabled={!goal.trim()} onClick={() => void start(goal)}>Run<kbd>Ctrl ↵</kbd></button>
      </div>
      <button className="quick" onClick={() => void start(APPLY_GOAL)}>
        <Icon name="bolt" size={14} /><span>Apply to the job on this page</span>
      </button>
    </section>

    <AiAccess />

    {runs.length > 0 && <p className="section-label pad">Runs</p>}
    {runs.map(run => <RunCard key={run.id} run={run} events={events[run.id] ?? []} needsYou={waitingRuns.has(run.id)} onStop={() => void stop(run.id)} />)}

    {agentTabs.length > 0 && <details className="disclosure">
      <summary><Icon name="chevron" size={12} />Agent tabs<span className="count">{agentTabs.length}</span></summary>
      <ul className="tablist">{agentTabs.map(tab => <li key={tab.key} className={tab.current ? 'current' : ''}>
        <span className="tab-dot" aria-hidden="true" />
        <span className="tab-title" title={tab.url}>{tab.runTitle ? <strong>{tab.runTitle.slice(0, 40)}: </strong> : null}{tab.title || tab.url}{!tab.open && <em> closed</em>}</span>
        <button className="ghost tiny" onClick={() => void reopen(tab.key, { focus: true }).then(() => listTabs().then(setAgentTabs))}>{tab.open ? 'Go' : 'Reopen'}</button>
        <button className="ghost tiny icon-btn" aria-label="Forget tab" title="Forget tab" onClick={() => void forgetTab(tab.key).then(() => listTabs().then(setAgentTabs))}><Icon name="x" size={12} /></button>
      </li>)}</ul>
    </details>}

    <details className="disclosure">
      <summary><Icon name="chevron" size={12} />Bridge activity{activity.length > 0 && <span className="count">{activity.length}</span>}</summary>
      {activity.length ? <pre className="activity">{activity.join('\n')}</pre> : <p className="empty">No activity yet.</p>}
    </details>

    <footer>
      <span className="note"><i className={bridge} />{bridge === 'connected' ? 'Auto-connected in the background' : 'Reconnecting automatically…'}</span>
      <button className="link" onClick={() => void browser.tabs.create({ url: 'http://localhost:3100' })}>Open workspace<Icon name="external" size={12} /></button>
    </footer>
  </main>;
}

createRoot(document.getElementById('root')!).render(<SidePanel />);
