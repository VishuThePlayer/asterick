import { Eye, EyeOff, Send } from 'lucide-react';
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { acknowledgeCaller, lookOf, type CallerRecord, type OwnerLook } from '../../lib/callers';
import { pauseOwner } from '../../lib/control';
import { allowSite } from '../../lib/allowed-sites';
import { apiJson } from '../../lib/api';
import { clearSeen } from '../../lib/activity';
import type { Interaction } from '../../lib/engine';
import { allowOnce, closeRequest, describeRequest, snoozeRequest, SUBMIT_WAIT_MS, type CommaRequest } from '../../lib/requests';
import type { RunLabel } from '../../lib/run-start';
import { ago, firstLine } from './format';
import { OwnerIcon } from './icons';
import { Markdown } from './Markdown';
import { describeNeed, type Need } from './model';
import { showTab, tabOf, type TabView } from './tabs';
import { Button, IconButton } from './ui';

type Shared = { callers: Record<string, CallerRecord>; labels: Record<string, RunLabel>; tabs: TabView[]; now: number; /** The page the owner last worked on, for "On {host}". */ hostOf: (owner: string) => string; onAnswered: (id: string) => void };

const KIND_WORD = { approval: 'Approval', question: 'Question', secret: 'Sign-in', human: 'Your turn', site: 'Site access', submit: 'Submit', protected: 'Protected field', 'new-caller': 'New caller' } as const;

/** An approval for something that sends, posts or pays asks for a second press. */
const SENDS_SOMETHING = /\b(submit|send|apply|post|pay)/i;

type Identity = { look: OwnerLook; name: string; kind: string; sends: boolean; /** Seconds left, for a request that times out; else the age. */ clock: { text: string; urgent: boolean } };

function identify(need: Need, { callers, labels, now }: Shared): Identity {
  const record = callers[need.owner];
  const look = lookOf(need.owner, record, labels[need.owner]);
  // An engine run the extension has not seen yet only has the engine's title.
  const title = need.source === 'engine' && !record && !labels[need.owner] ? need.item.runTitle.replace(/^Apply:\s*/, '').trim() : '';
  const kind = need.source === 'engine' ? need.item.kind : need.request.kind;
  const sends = need.source === 'engine' ? kind === 'approval' && SENDS_SOMETHING.test(need.item.prompt) : kind === 'submit';
  const left = Math.ceil((SUBMIT_WAIT_MS - (now - need.at)) / 1000);
  const clock = need.source === 'request' && kind === 'submit' ? { text: `${Math.max(0, left)}s left`, urgent: true } : { text: ago(now - need.at), urgent: false };
  return { look, name: title || look.name, kind: KIND_WORD[kind], sends, clock };
}

function Card({ identity, prompt, context, busy, failed, children, ...rest }: { identity: Identity; prompt: ReactNode; context?: string; busy?: boolean; failed?: boolean; children: ReactNode; onKeyDown?: (event: KeyboardEvent) => void }) {
  const { look, name, kind, sends, clock } = identity;
  return <article className="card" tabIndex={-1} {...(busy ? { 'data-busy': '' } : {})} {...rest}>
    <div className="card-head">
      {sends ? <Send size={16} data-sends="" aria-hidden="true" /> : <OwnerIcon icon={look.icon} />}
      <span className="truncate">{name}<span className="kind" {...(sends ? { 'data-sends': '' } : {})}> · {kind}</span></span>
      <span className="age mono" {...(clock.urgent ? { 'data-urgent': '' } : {})}>{clock.text}</span>
    </div>
    <div className="card-prompt">{prompt}</div>
    {context && <p className="card-context">{context}</p>}
    {failed && <p className="card-error" role="alert">Couldn't send. Try again.</p>}
    {children}
  </article>;
}

function SecureInput({ value, onChange, onEnter, hidden, disabled }: { value: string; onChange: (value: string) => void; onEnter: () => void; hidden: boolean; disabled: boolean }) {
  const [shown, setShown] = useState(false);
  return <div className="secure-input">
    <input className="field" autoFocus disabled={disabled} type={hidden && !shown ? 'password' : 'text'} value={value} autoComplete="off" aria-label="Value to store" onChange={event => onChange(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') onEnter(); }} />
    {hidden && <IconButton label={shown ? 'Hide' : 'Show'} onClick={() => setShown(!shown)}>{shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}</IconButton>}
  </div>;
}

/** "1) Title: detail" style options inside a question, if it offers them. */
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

const CONFIRM_MS = 8_000;

function EngineCard({ item, identity, shared }: { item: Interaction; identity: Identity; shared: Shared }) {
  const { tabs, hostOf, onAnswered } = shared;
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sent, setSent] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const id = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(id);
  }, [confirming]);

  const answer = async (ok: boolean, text = '') => {
    setBusy(true); setFailed(false);
    try {
      await apiJson(`/v1/runs/${item.runId}/interactions/${item.id}`, { method: 'POST', body: JSON.stringify({ ok, value: text }) });
      if (item.kind === 'secret' && ok) { setValue(''); setSent(true); setTimeout(() => onAnswered(item.id), 1000); }
      else onAnswered(item.id);
    } catch { setBusy(false); setFailed(true); }
  };

  const tab = tabOf(tabs, item.runId);
  const parsed = item.kind === 'question' ? parseChoices(item.prompt) : null;
  const host = hostOf(item.runId);
  const context = item.kind === 'approval' ? (host ? `On ${host}` : undefined)
    : item.kind === 'secret' ? 'Stored encrypted on this computer. Never sent to the AI.'
      : item.kind === 'human' ? 'Do it in the tab, then come back.' : undefined;
  const prompt = <Markdown text={parsed ? parsed.lead || 'Choose one' : item.prompt} />;
  const answerWithKey = (event: KeyboardEvent) => {
    if (!parsed || busy || event.target instanceof HTMLInputElement || !/^[1-9]$/.test(event.key)) return;
    const choice = parsed.choices.find(option => option.n === event.key);
    if (choice) void answer(true, choice.n);
  };

  return <Card identity={identity} prompt={prompt} {...(context ? { context } : {})} busy={busy} failed={failed} onKeyDown={answerWithKey}>
    {parsed && <div className="choices">{parsed.choices.map(choice =>
      <button key={choice.n} type="button" className="choice" disabled={busy} onClick={() => void answer(true, choice.n)}>
        <span className="choice-n">{choice.n}</span>
        <span className="choice-text"><b>{choice.title}</b>{choice.body && <span>{choice.body}</span>}</span>
      </button>)}
    </div>}
    {item.kind === 'question' && <input className="field" type="text" value={value} disabled={busy} aria-label="Your answer" placeholder={parsed ? 'Or type an answer' : 'Your answer'} onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && value.trim()) void answer(true, value); }} />}
    {item.kind === 'secret' && <SecureInput value={value} onChange={setValue} onEnter={() => value && void answer(true, value)} hidden={item.secretKind !== 'username'} disabled={busy || sent} />}
    {sent ? <p className="card-context" role="status">Sent</p> : <div className="card-actions">
      {item.kind === 'approval' && !confirming && <>
        <Button size="md" disabled={busy} onClick={() => void answer(false)}>Deny</Button>
        <Button size="md" variant="primary" disabled={busy} onClick={() => SENDS_SOMETHING.test(item.prompt) ? setConfirming(true) : void answer(true)}>Approve</Button>
      </>}
      {item.kind === 'approval' && confirming && <>
        <span className="card-context grow">This can't be undone.</span>
        <Button size="md" autoFocus onClick={() => setConfirming(false)}>Cancel</Button>
        <Button size="md" variant="primary" disabled={busy} onClick={() => void answer(true)}>Submit</Button>
      </>}
      {item.kind === 'question' && <>
        <Button size="md" disabled={busy} onClick={() => void answer(false)}>Skip</Button>
        <Button size="md" variant="primary" disabled={busy || !value.trim()} onClick={() => void answer(true, value)}>Send</Button>
      </>}
      {item.kind === 'secret' && <>
        <Button size="md" disabled={busy} onClick={() => void answer(false)}>Cancel</Button>
        <Button size="md" variant="primary" disabled={busy || !value} onClick={() => void answer(true, value)}>Send</Button>
      </>}
      {item.kind === 'human' && <>
        {tab && <Button size="md" onClick={() => showTab(tab)}>Show tab</Button>}
        <Button size="md" variant="primary" disabled={busy} onClick={() => void answer(true)}>I've done it</Button>
      </>}
    </div>}
  </Card>;
}

function RequestCard({ request, identity, shared }: { request: CommaRequest; identity: Identity; shared: Shared }) {
  const { tabs } = shared;
  const { prompt, context } = describeRequest(request, identity.look.name);
  const tab = tabOf(tabs, request.owner);
  const dismiss = () => void closeRequest(request.id);
  return <Card identity={identity} prompt={prompt} context={context}>
    <div className="card-actions">
      {request.kind === 'site' && <>
        <Button size="md" onClick={() => void snoozeRequest(request.id)}>Not now</Button>
        <Button size="md" onClick={() => void allowSite(request.host, null)}>Always</Button>
        <Button size="md" variant="primary" onClick={() => void allowSite(request.host, 60)}>Allow for 1 hour</Button>
      </>}
      {request.kind === 'submit' && <>
        {tab && <Button size="md" onClick={() => showTab(tab)}>Show tab</Button>}
        <Button size="md" onClick={dismiss}>Deny</Button>
        <Button size="md" variant="primary" onClick={() => void allowOnce(request.id)}>Allow once</Button>
      </>}
      {request.kind === 'protected' && <>
        <Button size="md" onClick={dismiss}>Dismiss</Button>
        {tab && <Button size="md" variant="primary" onClick={() => showTab(tab)}>Show tab</Button>}
      </>}
      {request.kind === 'new-caller' && <>
        <Button size="md" onClick={() => void Promise.all([pauseOwner(request.owner), clearSeen(request.owner), acknowledgeCaller(request.owner)])}>Pause it</Button>
        <Button size="md" variant="primary" onClick={() => void acknowledgeCaller(request.owner)}>OK</Button>
      </>}
    </div>
  </Card>;
}

const ROWS_SHOWN = 3;

/** One request open as a card, the others folded into rows; the user's pick holds until it is answered. */
export function NeedsYou({ needs, ...shared }: Shared & { needs: Need[] }) {
  const [picked, setPicked] = useState<string>();
  const [showAll, setShowAll] = useState(false);
  const openKey = needs.some(need => need.key === picked) ? picked : needs[0]?.key;
  const rows = needs.filter(need => need.key !== openKey);
  const shownRows = new Set((showAll ? rows : rows.slice(0, ROWS_SHOWN)).map(need => need.key));

  return <section className="section">
    <div className="section-head"><h2 className="section-label">Needs you</h2><span className="mono faint">{needs.length}</span></div>
    <div className="cards">
      {needs.map(need => {
        const identity = identify(need, shared);
        if (need.key === openKey) return need.source === 'engine'
          ? <EngineCard key={need.key} item={need.item} identity={identity} shared={shared} />
          : <RequestCard key={need.key} request={need.request} identity={identity} shared={shared} />;
        if (!shownRows.has(need.key)) return null;
        return <button key={need.key} type="button" className="need-row" onClick={() => setPicked(need.key)}>
          {identity.sends ? <Send data-sends="" aria-hidden="true" /> : <OwnerIcon icon={identity.look.icon} size={14} />}
          <b>{identity.name}</b>
          <span className="truncate">{firstLine(describeNeed(need, identity.name).replace(/[*`]/g, ''), 120)}</span>
          <span className="age mono" {...(identity.clock.urgent ? { 'data-urgent': '' } : {})}>{identity.clock.text}</span>
        </button>;
      })}
      {rows.length > ROWS_SHOWN && !showAll && <Button variant="ghost" onClick={() => setShowAll(true)}>Show {rows.length - ROWS_SHOWN} more</Button>}
    </div>
  </section>;
}
