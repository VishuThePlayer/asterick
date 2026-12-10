import { ChevronDown, MoreHorizontal, Pause, Play, Square, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { clearActivity, clearSeen, type ActivityEntry, type Refusal, type Seen } from '../../lib/activity';
import { forgetTab } from '../../lib/agent-tabs';
import { apiJson } from '../../lib/api';
import { pauseOwner, resumeOwner } from '../../lib/control';
import { ACTIVE_RUN_STATUSES } from '../../lib/engine';
import { ago, compact, duration, plural, since } from './format';
import { OwnerIcon, ToolIcon } from './icons';
import { Markdown } from './Markdown';
import type { OwnerView } from './model';
import { showTab, tabOf, type TabView } from './tabs';
import { Button, IconButton, StatusChip } from './ui';
import { usePageVisible } from './data';

const FIRST_STEPS = 6;
const MORE_STEPS = 20;
const PREVIEW_EVERY_MS = 3_000;
/** A read that returned more than this many characters is worth the user's attention. */
const LARGE_CHARS = 20_000;

const REFUSAL_WORDS: Record<Refusal, string> = { site: 'Not allowed on this site', protected: 'Protected field', submit: 'Needs your approval', paused: 'Paused', rate: 'X read queue full' };

function StepRow({ entry, seen, now }: { entry: ActivityEntry; seen: Seen | undefined; now: number }) {
  const [open, setOpen] = useState(false);
  const running = entry.startedAt !== undefined && entry.endedAt === undefined;
  const failed = entry.ok === false && !entry.refused;
  const large = (entry.chars ?? 0) > LARGE_CHARS;
  const received = seen?.id === entry.id ? seen : undefined;
  return <li className="step">
    <button type="button" className="step-row" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ToolIcon tool={entry.tool} />
      <span className="truncate">{`${entry.verb} ${entry.target}`.trim()}</span>
      {large && <span className="chip chip-attention">Large</span>}
      <span className="step-time mono">
        {running ? <span className="spinner" role="status" aria-label="Running" />
          : entry.refused ? <span className="status-dot status-needs-you" role="img" aria-label="Refused" />
            : failed ? <X size={14} className="danger" role="img" aria-label="Failed" />
              : entry.endedAt !== undefined && entry.startedAt !== undefined ? duration(entry.endedAt - entry.startedAt)
                : <span className="status-dot status-queued" role="img" aria-label="Waiting" />}
      </span>
    </button>
    {failed && entry.outcome && <p className="step-note" data-tone="danger">{entry.outcome}</p>}
    {entry.refused && <p className="step-note">{REFUSAL_WORDS[entry.refused]}</p>}
    {open && <div className="step-detail">
      <span>{entry.tool}</span>
      {entry.target && <span>{entry.target}</span>}
      {entry.outcome && !failed && <span>{entry.outcome}</span>}
      {entry.endedAt !== undefined && <span>{plural(entry.chars ?? 0, 'character')} returned{entry.hasImage ? ' · with an image' : ''}</span>}
      {entry.waitUntil !== undefined && entry.waitUntil > now && <span>Waiting for its turn</span>}
      {received && <details>
        <summary>What it received · {plural(received.chars, 'character')}</summary>
        {received.diff && <span className="faint">Changes since its last read</span>}
        <pre className="seen">{received.text}</pre>
      </details>}
    </div>}
  </li>;
}

type Peek = { state: 'ok' | 'no-tab' | 'background'; image?: string; at: number };

/** A passive look at the caller's tab. Refreshes only while the caller works and the panel is on screen. */
function Preview({ view, now, tab }: { view: OwnerView; now: number; tab: TabView | undefined }) {
  const [peek, setPeek] = useState<Peek | null>(null);
  const visible = usePageVisible();
  const working = view.status === 'working';
  useEffect(() => {
    if (!visible) return;
    let current = true;
    const capture = () => void browser.runtime.sendMessage({ type: 'COMMA_PEEK', owner: view.owner })
      .then((answer: Omit<Peek, 'at'>) => { if (current) setPeek({ ...answer, at: Date.now() }); }, () => undefined);
    capture();
    const id = working ? setInterval(capture, PREVIEW_EVERY_MS) : undefined;
    return () => { current = false; clearInterval(id); };
  }, [view.owner, working, visible]);

  const last = view.steps.at(-1);
  const show = tab ? () => showTab(tab) : undefined;
  return <div className="stack">
    <div className="preview">
      {!peek && <div className="skeleton">Capturing…</div>}
      {peek?.state === 'no-tab' && 'No tab open.'}
      {peek?.state === 'background' && <div className="preview-note"><span>No preview while the tab is in the background.</span>{show && <Button variant="ghost" onClick={show}>Show tab</Button>}</div>}
      {peek?.state === 'ok' && <button type="button" className="shot" aria-label="Show tab" onClick={show}><img src={peek.image} alt="" /></button>}
    </div>
    {peek && last?.host && <p className="mono faint preview-caption">{last.host} · {ago(now - peek.at)}</p>}
  </div>;
}

export function CallerRow({ view, now, open, onToggle, seen, tabs, mode }: { view: OwnerView; now: number; open: boolean; onToggle: () => void; seen: Seen | undefined; tabs: TabView[]; mode: 'active' | 'recent' }) {
  const { owner, look, record, run } = view;
  const [shown, setShown] = useState(FIRST_STEPS);
  const [menu, setMenu] = useState(false);
  const tab = tabOf(tabs, owner);
  const runActive = run !== undefined && ACTIVE_RUN_STATUSES.includes(run.status);
  // The running step is already line 2 of the head.
  const listed = view.steps.filter(entry => entry.startedAt === undefined || entry.endedAt !== undefined);
  const hidden = Math.max(0, listed.length - shown);
  const ownTabs = tabs.filter(item => item.runId === owner);
  const close = (action: () => unknown) => () => { setMenu(false); void action(); };

  return <div className="caller" data-owner={owner} {...(open ? { 'data-open': '' } : {})} {...(view.paused ? { 'data-paused': '' } : {})} onKeyDown={event => { if (event.key === 'Escape' && open) onToggle(); }}>
    <button type="button" className="caller-head" aria-expanded={open} onClick={onToggle}>
      <span className="caller-line">
        <OwnerIcon icon={look.icon} {...(look.noun ? { noun: look.noun } : {})} />
        <span className="caller-name truncate">{look.name}</span>
        {look.chip && <span className={`chip ${look.chip === 'New' ? 'chip-accent-soft' : 'chip-neutral'}`}>{look.chip}</span>}
        {view.status && <StatusChip status={view.status} />}
        <ChevronDown size={14} className="chevron" aria-hidden="true" />
      </span>
      <span className="caller-live truncate" {...(view.lineTone ? { 'data-tone': view.lineTone } : {})}>{view.line}</span>
    </button>
    <div className="caller-body"><div>
      {open && <>
        <div className="caller-actions">
          {tab && <Button onClick={() => showTab(tab)}>{tab.open ? 'Show tab' : 'Reopen tab'}</Button>}
          {mode === 'active' && (run
            ? runActive && <Button variant="ghost" onClick={() => void apiJson(`/v1/runs/${run.id}/stop`, { method: 'POST', body: '{}' })}><Square aria-hidden="true" />Stop</Button>
            : view.paused
              ? <Button variant="ghost" onClick={() => void resumeOwner(owner)}><Play aria-hidden="true" />Resume</Button>
              : <Button variant="ghost" onClick={() => void Promise.all([pauseOwner(owner), clearSeen(owner)])}><Pause aria-hidden="true" />Pause</Button>)}
          {mode === 'active' && <IconButton label="More" aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreHorizontal aria-hidden="true" /></IconButton>}
          {menu && <div className="menu" role="menu">
            <Button variant="ghost" role="menuitem" disabled={!ownTabs.length} onClick={close(() => Promise.all(ownTabs.map(item => forgetTab(item.key))))}>Forget its tabs</Button>
            <Button variant="ghost" role="menuitem" onClick={close(() => clearActivity(owner))}>Clear its history</Button>
          </div>}
        </div>
        {mode === 'active' && <Preview view={view} now={now} tab={tab} />}
        {listed.length > 0 && <ul className="steps">
          {hidden > 0 && <li><Button variant="ghost" onClick={() => setShown(shown + MORE_STEPS)}>Show {hidden} earlier</Button></li>}
          {listed.slice(-shown).map(entry => <StepRow key={entry.id} entry={entry} seen={seen} now={now} />)}
        </ul>}
        {record.calls > 0 && <p className="totals" title={`${plural(record.chars, 'character')} returned`}>{plural(record.calls, 'call')} · about {compact(Math.round(record.chars / 4))} tokens · since {since(record.firstSeen)}</p>}
        {run && !runActive && run.result.trim() && <div className="result"><Markdown text={run.result} /></div>}
      </>}
    </div></div>
  </div>;
}
