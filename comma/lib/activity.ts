import type { BridgeRequest, BridgeResponse } from '@asterick/shared';
import { browser } from 'wxt/browser';
import { currentUrl, ownerOf } from './agent-tabs';
import { countCall, noteCaller, resetTotals } from './callers';
import { serial } from './serial';
import { clickedLabel, outcomeOf, sequenceClicked, summarise } from './summarise';

export type Refusal = 'site' | 'protected' | 'submit' | 'paused' | 'rate';

/** One tool call, as the panel shows it. Never holds typed values or page content (see summarise.ts). */
export type ActivityEntry = {
  id: string;
  owner: string;
  tool: string;
  /** "Reading" while it runs, "Read" once it worked. */
  verb: string;
  /** Host and path, a query, or a quoted label; at most 80 characters. */
  target: string;
  /** Empty when unknown. */
  host: string;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  /** Set while a call waits on a rate limit. */
  waitUntil?: number;
  ok?: boolean;
  refused?: Refusal;
  /** One line, at most 160 characters, redacted. */
  outcome?: string;
  /** click_sequence: every label it pressed, in order (the user approved the batch, so they can check each one). */
  clicked?: string[];
  /** Length of the text returned to the agent. */
  chars?: number;
  hasImage?: boolean;
};

/** The last thing a read tool returned to an owner: the same text the agent got, kept for the user to check. */
export type Seen = { id: string; tool: string; at: number; text: string; chars: number; /** Only what changed since its last read. */ diff: boolean };

export const NOW_KEY = 'commaNow';
export const HISTORY_KEY = 'commaActivity';
export const SEEN_KEY = 'commaSeen';
const MAX_ENTRIES = 400;
const MAX_PER_OWNER = 60;
const MAX_AGE_MS = 7 * 24 * 3_600_000;
const SEEN_TOOLS = new Set(['read_page', 'get_page_text', 'read_article', 'find', 'web_search', 'x_read_timeline', 'x_search']);
const SEEN_MAX_CHARS = 12_000;
/** The start of a read_page diff: PAGE_DIFF_PREFIX in @asterick/shared, copied because importing it would put zod in the side panel. */
const DIFF_PREFIX = 'Same page as last read.';

const exclusive = serial();
/** What a running call needs at its end. Calls never survive a worker restart, so memory is enough. */
const calls = new Map<string, { owner: string; done: string; args: Record<string, unknown> }>();

export type LiveCalls = Record<string, ActivityEntry[]>;

export async function readLive(): Promise<LiveCalls> {
  return ((await browser.storage.session.get(NOW_KEY))[NOW_KEY] ?? {}) as LiveCalls;
}
export async function readHistory(): Promise<ActivityEntry[]> {
  return ((await browser.storage.local.get(HISTORY_KEY))[HISTORY_KEY] ?? []) as ActivityEntry[];
}
export async function readSeen(): Promise<Record<string, Seen>> {
  return ((await browser.storage.session.get(SEEN_KEY))[SEEN_KEY] ?? {}) as Record<string, Seen>;
}

/** Running calls first, then the queued ones. */
const inOrder = (entries: ActivityEntry[]) => [...entries].sort((a, b) => Number(b.startedAt !== undefined) - Number(a.startedAt !== undefined) || a.queuedAt - b.queuedAt);

const changeLive = async (owner: string, change: (entries: ActivityEntry[]) => ActivityEntry[]) => {
  const live = await readLive();
  const next = inOrder(change(live[owner] ?? []));
  if (next.length) live[owner] = next; else delete live[owner];
  await browser.storage.session.set({ [NOW_KEY]: live });
};

/** No call survives a restart of the worker, so nothing can still be running. */
export const resetLive = () => browser.storage.session.remove(NOW_KEY);

/** A call arrived. */
export const begin = (request: BridgeRequest) => exclusive(async () => {
  const owner = ownerOf(request.runId);
  const summary = summarise(request.tool, request.args, await currentUrl(request.runId));
  calls.set(request.id, { owner, done: summary.done, args: request.args });
  await noteCaller(owner, request.runTitle ?? '');
  await changeLive(owner, entries => [...entries, { id: request.id, owner, tool: request.tool, verb: summary.verb, target: summary.target, host: summary.host, queuedAt: Date.now() }]);
});

const update = (id: string, change: (entry: ActivityEntry) => ActivityEntry) => exclusive(async () => {
  const call = calls.get(id);
  if (call) await changeLive(call.owner, entries => entries.map(entry => entry.id === id ? change(entry) : entry));
});

/** The call's turn came. */
export const start = (id: string) => update(id, entry => ({ ...entry, startedAt: Date.now() }));

/** The call waits for a rate limit until then. */
export const waiting = (id: string, until: number) => update(id, entry => ({ ...entry, waitUntil: until }));

function classify(text: string): Refusal | undefined {
  if (/^Refused:.*(submits\/sends|would submit)/.test(text)) return 'submit';
  if (/^Too many X reads/.test(text)) return 'rate';
  return undefined;
}

/** The call ended: move it to the history and add it to its owner's totals. */
export const finish = (id: string, response: BridgeResponse, refused?: Refusal) => exclusive(async () => {
  const call = calls.get(id);
  if (!call) return;
  calls.delete(id);
  const live = await readLive();
  const entry = live[call.owner]?.find(item => item.id === id);
  if (!entry) return;
  const reason = refused ?? (response.ok ? undefined : classify(response.text));
  const { waitUntil: _waited, ...rest } = entry;
  const outcome = reason ? undefined : outcomeOf(entry.tool, call.args, response.ok, response.text);
  const target = entry.tool === 'click' && response.ok ? clickedLabel(response.text) ?? entry.target : entry.target;
  const clicked = entry.tool === 'click_sequence' ? sequenceClicked(response.text) : [];
  const ended: ActivityEntry = {
    ...rest, target, endedAt: Date.now(), ok: response.ok, chars: response.text.length,
    ...(response.ok ? { verb: call.done } : {}),
    ...(reason ? { refused: reason } : {}),
    ...(outcome ? { outcome } : {}),
    ...(clicked.length ? { clicked } : {}),
    ...(response.image ? { hasImage: true } : {}),
  };
  await changeLive(call.owner, entries => entries.filter(item => item.id !== id));
  await browser.storage.local.set({ [HISTORY_KEY]: trim([ended, ...await readHistory()]) });
  await countCall(call.owner, ended.chars ?? 0, reason === 'paused');
  if (response.ok && SEEN_TOOLS.has(entry.tool)) {
    const seen = await readSeen();
    seen[call.owner] = { id, tool: entry.tool, at: ended.endedAt ?? Date.now(), text: response.text.slice(0, SEEN_MAX_CHARS), chars: response.text.length, diff: response.text.startsWith(DIFF_PREFIX) };
    await browser.storage.session.set({ [SEEN_KEY]: seen });
  }
});

/** Newest first; 400 entries and 7 days, never more than 60 per owner. */
function trim(entries: ActivityEntry[]): ActivityEntry[] {
  const now = Date.now();
  const perOwner = new Map<string, number>();
  return entries
    .filter(entry => now - (entry.endedAt ?? entry.queuedAt) < MAX_AGE_MS)
    .filter(entry => { const count = (perOwner.get(entry.owner) ?? 0) + 1; perOwner.set(entry.owner, count); return count <= MAX_PER_OWNER; })
    .slice(0, MAX_ENTRIES);
}

export async function clearSeen(owner?: string) {
  if (owner === undefined) { await browser.storage.session.remove(SEEN_KEY); return; }
  const seen = await readSeen();
  delete seen[owner];
  await browser.storage.session.set({ [SEEN_KEY]: seen });
}

/** "Clear its history" for one owner, or for everyone. */
export const clearActivity = (owner?: string) => exclusive(async () => {
  await browser.storage.local.set({ [HISTORY_KEY]: owner === undefined ? [] : (await readHistory()).filter(entry => entry.owner !== owner) });
  await clearSeen(owner);
  await resetTotals(owner);
});
