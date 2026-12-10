import type { ActivityEntry, LiveCalls } from '../../lib/activity';
import { lookOf, type CallerRecord, type OwnerLook } from '../../lib/callers';
import { isPaused, type Control } from '../../lib/control';
import { ACTIVE_RUN_STATUSES, type Interaction, type RunSummary } from '../../lib/engine';
import { describeRequest, waitingOnUser, type CommaRequest } from '../../lib/requests';
import type { RunLabel } from '../../lib/run-start';
import { ago, firstLine } from './format';
import type { Status } from './ui';

/** An owner whose last call ended less than this long ago still counts as active, so rows do not jump between sections. */
const LINGER_MS = 60_000;
/** A running call is only worth a time next to its name after this long. */
const SHOW_ELAPSED_MS = 3_000;

export type Need = { key: string; owner: string; at: number } & ({ source: 'engine'; item: Interaction } | { source: 'request'; request: CommaRequest });

/** Lower comes first: a submit approval times out in 40 s, a blocked run waits, the rest can wait longer. */
const urgency = (need: Need) => need.source === 'engine' ? 1 : { submit: 0, site: 2, protected: 3, 'new-caller': 4 }[need.request.kind];

/** Everything waiting for the user, most urgent first and oldest first within a kind. Engine questions cannot be answered while offline, so they are not passed in then. */
export function buildNeeds(interactions: Interaction[], requests: CommaRequest[], now: number): Need[] {
  return [
    ...interactions.map((item): Need => ({ key: item.id, owner: item.runId, at: Date.parse(item.createdAt) || now, source: 'engine', item })),
    ...waitingOnUser(requests, now).map((request): Need => ({ key: request.id, owner: request.owner, at: request.at, source: 'request', request })),
  ].sort((a, b) => urgency(a) - urgency(b) || a.at - b.at);
}

export type OwnerView = {
  owner: string;
  look: OwnerLook;
  record: CallerRecord;
  /** Null for a finished caller in Recent: it has no state to show. */
  status: Status | null;
  line: string;
  lineTone?: 'danger';
  active: boolean;
  paused: boolean;
  lastAt: number;
  run?: RunSummary;
  /** Oldest first, the running and queued calls last. */
  steps: ActivityEntry[];
};

type Input = { now: number; callers: Record<string, CallerRecord>; labels: Record<string, RunLabel>; live: LiveCalls; history: ActivityEntry[]; control: Control; runs: RunSummary[]; needs: Need[]; /** Engine runs only count while the bridge is up. */ engineUp: boolean };

const RUN_END: Record<string, Status> = { done: 'done', failed: 'failed', stopped: 'stopped' };

export const describeNeed = (need: Need, name: string) => need.source === 'engine' ? need.item.prompt : describeRequest(need.request, name).prompt;
const pausedFor = (ms: number) => ms < 2000 ? 'Paused just now' : `Paused ${ago(ms)} ago`;

export function buildOwners({ now, callers, labels, live, history, control, runs, needs, engineUp }: Input): OwnerView[] {
  const views: OwnerView[] = [];
  for (const record of Object.values(callers)) {
    const { owner } = record;
    const look = lookOf(owner, record, labels[owner]);
    const past = history.filter(entry => entry.owner === owner);
    const current = live[owner] ?? [];
    const run = runs.find(item => item.id === owner);
    const runActive = engineUp && run !== undefined && ACTIVE_RUN_STATUSES.includes(run.status);
    const need = needs.find(item => item.owner === owner);
    const pausedHere = owner in control.paused;
    const last = past[0];
    const lastEnded = last?.endedAt ?? 0;
    const running = current.find(entry => entry.startedAt !== undefined);
    const active = current.length > 0 || runActive || pausedHere || need !== undefined || now - lastEnded < LINGER_MS;
    if (!active && !past.length) continue;

    const finished = run && !runActive ? RUN_END[run.status] : undefined;
    const doing = (entry: ActivityEntry) => `${entry.verb} ${entry.target}`.trim();
    const started = running?.startedAt ?? now;
    let status: Status | null = null;
    let line: string;
    let lineTone: 'danger' | undefined;
    if (need) { status = 'needs-you'; line = describeNeed(need, look.name).slice(0, 60); }
    else if (pausedHere || (control.pausedAll && active)) { status = 'paused'; line = `${pausedHere ? pausedFor(now - (control.paused[owner] ?? now)) : 'Paused'} · ${record.turnedAway} calls turned away`; }
    else if (running?.waitUntil !== undefined && running.waitUntil > now) { status = 'waiting'; line = `X read in ${Math.ceil((running.waitUntil - now) / 1000)}s`; }
    else if (running) { status = 'working'; line = `${doing(running)}${now - started > SHOW_ELAPSED_MS ? ` · ${ago(now - started)}` : ''}`; }
    else if (current.length) { status = 'waiting'; line = `Queued · ${current.length} waiting`; }
    else if (!active) { status = finished ?? null; line = `${record.calls} calls${last?.host ? ` · ${last.host}` : ''} · ${ago(now - lastEnded)}`; }
    else if (finished === 'failed') { status = 'failed'; line = firstLine(run?.result ?? '', 80) || 'Failed'; lineTone = 'danger'; }
    else if (last && last.ok === false && !last.refused) { status = 'failed'; line = last.outcome ?? 'Failed'; lineTone = 'danger'; }
    else { status = finished ?? 'idle'; line = last ? `${doing(last)} · ${ago(now - lastEnded)}` : ''; }

    views.push({ owner, look, record, status, line, ...(lineTone ? { lineTone } : {}), active, paused: isPaused(control, owner), lastAt: Math.max(lastEnded, ...current.map(entry => entry.queuedAt), record.firstSeen), ...(run ? { run } : {}), steps: [...past].reverse().concat(current) });
  }
  if (engineUp) for (const run of runs) {
    const label = labels[run.id];
    if (!label || callers[run.id] || !ACTIVE_RUN_STATUSES.includes(run.status)) continue;
    // A run the user just started has made no tool call yet, so it has no caller record.
    const record: CallerRecord = { owner: run.id, kind: 'run', title: '', firstSeen: label.at, lastSeen: label.at, calls: 0, chars: 0, turnedAway: 0, acknowledged: true };
    views.push({ owner: run.id, look: lookOf(run.id, undefined, label), record, status: 'waiting', line: 'Starting…', active: true, paused: false, lastAt: label.at, run, steps: [] });
  }
  return views;
}

const RANK: Partial<Record<Status, number>> = { 'needs-you': 0, working: 1, waiting: 2, idle: 3 };

/** Needs you, Working, Waiting, Idle; then everything else; most recent first within each. */
export const sortActive = (views: OwnerView[]) => [...views].sort((a, b) => (RANK[a.status ?? 'idle'] ?? 4) - (RANK[b.status ?? 'idle'] ?? 4) || b.lastAt - a.lastAt);
