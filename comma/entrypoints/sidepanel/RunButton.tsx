import { Briefcase, Zap } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { isInternalTestOrUiUrl } from '../../lib/agent-tabs';
import type { RunSummary } from '../../lib/engine';
import { looksLikeJobPage } from '../../lib/job-page';
import { APPLY_GOAL, noWww, saveRunMode, startRunHere, type RunMode } from '../../lib/run-start';
import type { ActiveTab } from './data';
import { Button } from './ui';

const MODES: Array<{ mode: RunMode; name: string; hint: string }> = [
  { mode: 'ASSISTED', name: 'Assisted', hint: 'Fills the form only. You review and submit.' },
  { mode: 'SUPERVISED', name: 'Supervised', hint: 'Does the work and asks you before submitting.' },
  { mode: 'AUTONOMOUS', name: 'Autonomous', hint: 'Runs end to end without stopping.' },
];
const nameOf = (mode: RunMode) => MODES.find(item => item.mode === mode)!.name;

/** The engine's minimum goal length. */
const MIN_GOAL = 3;
const FOCUSABLE = 'button:not([disabled]), textarea, select';

type Props = {
  tab: ActiveTab;
  mode: RunMode;
  connected: boolean;
  pausedAll: boolean;
  /** Name of the caller already working in this tab, if any. */
  usedBy: string | undefined;
  onStarted: (run: RunSummary) => void;
};

/** Starts an engine run on the page in front of the user: one click on a known job page, a small form anywhere else. */
export function RunButton({ tab, mode, connected, pausedAll, usedBy, onStarted }: Props) {
  // The popover belongs to the tab it was opened on, so changing tabs closes it.
  const [openFor, setOpenFor] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [goal, setGoal] = useState('');
  const [pickedMode, setPickedMode] = useState(mode);
  const [error, setError] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);

  const tabKey = `${tab.id}:${tab.url}`;
  const open = openFor === tabKey;
  const setOpen = (next: boolean) => setOpenFor(next ? tabKey : undefined);
  const job = looksLikeJobPage(tab.url);
  const blocked = !connected ? 'Start the Asterick engine to run tasks'
    : pausedAll ? 'Resume agents to run tasks'
      : usedBy ? `${usedBy} is already using this tab` : undefined;
  // One click never goes beyond Supervised: it always stops for approval before submitting.
  const oneClickMode: RunMode = mode === 'AUTONOMOUS' ? 'SUPERVISED' : mode;
  const label = starting ? 'Starting…' : blocked ?? (job ? `Apply to this job · ${nameOf(oneClickMode)}. Shift-click for options` : 'Run a task on this page');

  useEffect(() => { if (blocked) setOpenFor(undefined); }, [blocked]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element;
      if (popover.current?.contains(target) || button.current?.contains(target)) return;
      setOpen(false);
      if (!target.closest('button, a, input, select, textarea, summary')) button.current?.focus();
    };
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);

  if (tab.id === undefined || !/^https?:/.test(tab.url) || isInternalTestOrUiUrl(tab.url)) return null;
  const tabId = tab.id;

  const openPopover = () => {
    setPickedMode(mode);
    setGoal(current => current || (job ? APPLY_GOAL : ''));
    setOpen(true);
  };

  const launch = async (text: string, runMode: RunMode) => {
    setStarting(true);
    setError('');
    try {
      const run = await startRunHere({ id: tabId, url: tab.url }, text, text.trim() === APPLY_GOAL ? 'apply' : 'task', runMode);
      setOpen(false);
      setGoal('');
      onStarted(run);
    } catch (failure) {
      setGoal(text);
      setError(`Couldn't start. ${failure instanceof Error ? failure.message : 'Try again.'}`);
      setPickedMode(runMode);
      setOpen(true);
    } finally { setStarting(false); }
  };

  const click = (event: MouseEvent) => {
    if (blocked || starting) return;
    if (open) setOpen(false);
    else if (job && !event.shiftKey) void launch(APPLY_GOAL, oneClickMode);
    else openPopover();
  };

  const submit = () => {
    if (goal.trim().length < MIN_GOAL || starting) return;
    void saveRunMode(pickedMode);
    void launch(goal.trim(), pickedMode);
  };

  const trapTab = (event: KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    const items = [...(popover.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = items[0], last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };

  const hint = MODES.find(item => item.mode === pickedMode)!.hint;

  return <>
    <button
      ref={button} type="button" className="run-btn" title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      {...(job ? { 'data-job': '' } : {})} {...(blocked ? { 'aria-disabled': true } : {})} {...(starting ? { 'aria-busy': true } : {})}
      onClick={click}
      onContextMenu={event => { event.preventDefault(); if (!blocked && !starting) openPopover(); }}
      onKeyDown={event => { if (event.key === 'ArrowDown' && !blocked && !starting) { event.preventDefault(); openPopover(); } }}
    >
      {starting ? <span className="spinner" aria-hidden="true" /> : <Zap size={16} aria-hidden="true" />}
    </button>
    {open && <div ref={popover} className="run-pop" role="dialog" aria-label="Run a task on this page" onKeyDown={trapTab}>
      <p className="run-host mono faint truncate">On {noWww(new URL(tab.url).hostname)}</p>
      <textarea
        className="field" rows={2} autoFocus value={goal} placeholder="What should an agent do on this page?" aria-label="Task"
        onChange={event => setGoal(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }}
      />
      {error && <p className="card-error" role="alert">{error}</p>}
      <div className="run-controls">
        <select className="field" aria-label="Mode" value={pickedMode} onChange={event => setPickedMode(event.target.value as RunMode)}>
          {MODES.map(item => <option key={item.mode} value={item.mode}>{item.name}</option>)}
        </select>
        <Button variant="primary" disabled={goal.trim().length < MIN_GOAL} loading={starting} onClick={submit}>Run</Button>
      </div>
      <p className="dim faint">{hint}</p>
      {!job && <Button variant="ghost" disabled={starting} onClick={() => void launch(APPLY_GOAL, pickedMode)}><Briefcase aria-hidden="true" />Apply to the job on this page</Button>}
    </div>}
  </>;
}
