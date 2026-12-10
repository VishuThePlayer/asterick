import { browser } from 'wxt/browser';
import { closeRequest, raise, readRequests } from './requests';
import type { RunLabel } from './run-start';
import { serial } from './serial';

export type CallerKind = 'caller' | 'run' | 'internal';
export type CallerRecord = {
  owner: string; kind: CallerKind;
  /** The last runTitle seen, for runs. */
  title: string;
  firstSeen: number; lastSeen: number;
  calls: number; chars: number; turnedAway: number;
  /** False until the user dismisses the "New caller" card. */
  acknowledged: boolean;
};

export const CALLERS_KEY = 'commaCallers';
const MAX_CALLERS = 40;
const RUN_KEEP_MS = 7 * 24 * 3_600_000;
/** Asterick's own names never raise the "New caller" card. */
const KNOWN_CALLERS = new Set(['caller:asterick', 'caller:asterick-auto']);

const exclusive = serial();

const kindOf = (owner: string): CallerKind => owner.startsWith('caller:') ? 'caller' : owner === 'default' ? 'internal' : 'run';

export async function readCallers(): Promise<Record<string, CallerRecord>> {
  return ((await browser.storage.local.get(CALLERS_KEY))[CALLERS_KEY] ?? {}) as Record<string, CallerRecord>;
}

async function writeCallers(callers: Record<string, CallerRecord>) {
  const now = Date.now();
  const kept = Object.values(callers)
    .filter(record => record.kind !== 'run' || now - record.lastSeen < RUN_KEEP_MS)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, MAX_CALLERS);
  await browser.storage.local.set({ [CALLERS_KEY]: Object.fromEntries(kept.map(record => [record.owner, record])) });
}

const changeCallers = (apply: (callers: Record<string, CallerRecord>) => void | Promise<void>) => exclusive(async () => {
  const callers = await readCallers();
  await apply(callers);
  await writeCallers(callers);
});

/** A call arrived: remember who is calling, and ask the user about a caller seen for the first time. */
export const noteCaller = (owner: string, runTitle: string) => changeCallers(async callers => {
  const now = Date.now();
  const known = callers[owner];
  const record: CallerRecord = known ?? { owner, kind: kindOf(owner), title: '', firstSeen: now, lastSeen: now, calls: 0, chars: 0, turnedAway: 0, acknowledged: kindOf(owner) !== 'caller' || KNOWN_CALLERS.has(owner) };
  record.lastSeen = now;
  if (record.kind === 'run' && runTitle) record.title = runTitle;
  callers[owner] = record;
  if (!known && !record.acknowledged) await raise('new-caller', owner, '');
});

export const countCall = (owner: string, chars: number, turnedAway: boolean) => changeCallers(callers => {
  const record = callers[owner];
  if (!record) return;
  record.calls += 1; record.chars += chars; record.lastSeen = Date.now();
  if (turnedAway) record.turnedAway += 1;
});

/** The user dismissed the "New caller" card. */
export async function acknowledgeCaller(owner: string) {
  await changeCallers(callers => { if (callers[owner]) callers[owner].acknowledged = true; });
  for (const request of await readRequests()) if (request.kind === 'new-caller' && request.owner === owner) await closeRequest(request.id);
}

/** "Clear its history": start the totals again. */
export const resetTotals = (owner?: string) => changeCallers(callers => {
  for (const record of Object.values(callers)) {
    if (owner !== undefined && record.owner !== owner) continue;
    Object.assign(record, { firstSeen: Date.now(), calls: 0, chars: 0, turnedAway: 0 });
  }
});

export type OwnerLook = {
  name: string;
  chip?: 'Background' | 'New';
  /** Said to screen readers and in a tooltip: the icon already tells everyone else. */
  noun?: 'Job run' | 'Task';
  icon: 'asterisk' | 'bot' | 'briefcase' | 'server' | 'zap';
};

const spaced = (slug: string) => { const text = slug.replace(/-/g, ' ').trim(); return text ? text[0]!.toUpperCase() + text.slice(1) : 'Unnamed caller'; };

/** Display name, chip and icon, derived from the owner id. Nothing here is sent to agents. */
export function lookOf(owner: string, record?: CallerRecord, label?: RunLabel): OwnerLook {
  if (owner === 'default') return { name: 'Job engine', icon: 'server' };
  if (label) return label.kind === 'task' ? { name: label.label, noun: 'Task', icon: 'zap' } : { name: label.label, noun: 'Job run', icon: 'briefcase' };
  if (!owner.startsWith('caller:')) return { name: record?.title.replace(/^Apply:\s*/, '').trim() || 'Job run', noun: 'Job run', icon: 'briefcase' };
  const slug = owner.slice('caller:'.length);
  if (slug === 'asterick') return { name: 'Asterick', icon: 'asterisk' };
  if (slug === 'asterick-auto') return { name: 'Asterick', chip: 'Background', icon: 'asterisk' };
  if (slug === 'guest') return { name: 'Unnamed caller', icon: 'bot' };
  if (slug.endsWith('-auto')) return { name: spaced(slug.slice(0, -'-auto'.length)), chip: 'Background', icon: 'bot' };
  return { name: spaced(slug), ...(record && !record.acknowledged ? { chip: 'New' as const } : {}), icon: 'bot' };
}
