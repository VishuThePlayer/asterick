/**
 * The chats Comma made in Gemini, by id (docs/design/gemini-tab-manager.md 3.2, 3.3). Pure. A chat enters only when
 * its id first appears in a tab Comma was driving, right after Comma's own send (or, once, the owner's own test chats
 * adopted by id). Nothing else is ever deleted. A delete that fails is retried, then kept on a list for the owner:
 * it is never forgotten.
 */

export type ChatState = 'live' | 'done' | 'kept' | 'deleted' | 'delete_failed';
export type ChatReason = '' | 'canvas' | 'image' | 'caller' | 'suspect' | 'adopted' | 'migrated' | 'returned';
export type DeleteStep = '' | 'load' | 'entry' | 'more' | 'menu' | 'dialog' | 'gone' | 'url' | 'probe' | 'error';
export type ChatRecord = {
  id: string; user: number;
  /** The lane owner that made it ('' for an adopted chat: any lane may delete it). */
  owner: string;
  state: ChatState; reason: ChatReason; requestId: string;
  /** A hash of the first 24 normalized characters of the prompt Comma typed ('' when unknown: adopted, migrated). */
  probeHash: string;
  createdAt: number; at: number;
  tries: number; nextDeleteAt: number; failedStep: DeleteStep;
};

/** A failed delete is tried again after 1 minute, 10 minutes and 1 hour; then it is `delete_failed`, on the owner's list. */
export const DELETE_RETRY_MS: readonly number[] = [60_000, 600_000, 3_600_000];
export const TOMBSTONE_MS = 24 * 3_600_000;
export const KEPT_MAX = 20;
export const KEPT_MS = 7 * 86_400_000;
export const REGISTRY_MAX = 200;
/** A `live` chat older than this (its request died with a worker) is due to be deleted. */
export const LIVE_STALE_MS = 15 * 60_000;
/** Three chats in a row failing at one step: the delete controls drifted. */
export const DRIFT_AFTER = 3;

/**
 * The owner's own test chats from the live tests of 2026-12-14 (T1 A, B, C): adopted once into the registry and
 * deleted through the same safe path as every other Comma chat.
 */
export const ADOPT_ONCE: readonly string[] = ['7a8ec42e80e769d7', 'c527763fcd93c53b', 'a1bfa05a15fb9dae'];

const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
/** FNV-1a of the first 24 normalized characters: enough to tell a chat's first turn apart, without storing the prompt. */
export function probeHashOf(prompt: string): string {
  let hash = 0x811c9dc5;
  for (const char of norm(prompt).slice(0, 24)) { hash ^= char.codePointAt(0) ?? 0; hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Screen-reader labels Gemini puts in front of a prompt on the page ("You said"): not part of what Comma typed.
 * Live 2026-12-14: every delete stopped at `probe` because the first turn read "You said <prompt>".
 */
const TURN_LABELS = /^(you said|you asked|your prompt|user query|prompt)\s*:?\s*/i;
/** How far into the first turn the typed prompt may start (a file chip or a tool label may come before it). */
export const PROBE_SCAN_CHARS = 160;
/**
 * Whether the first turn read from a chat is the prompt Comma typed there: its first 24 normalized characters hash to
 * `hash` at the start of the turn, after a screen-reader label, or at most PROBE_SCAN_CHARS into it. Only the hash is
 * stored, so the turn is scanned window by window; a different prompt never matches (a 32-bit hash per window).
 */
export function probeMatches(turn: string, hash: string): boolean {
  if (!hash) return true;
  const text = norm(turn);
  if (!text) return false;
  if (probeHashOf(text) === hash || probeHashOf(text.replace(TURN_LABELS, '')) === hash) return true;
  for (let at = 1; at <= Math.min(PROBE_SCAN_CHARS, Math.max(0, text.length - 1)); at += 1) if (probeHashOf(text.slice(at)) === hash) return true;
  return false;
}

export type Registry = Record<string, ChatRecord>;
const fresh = (id: string, user: number, owner: string, now: number, extra: Partial<ChatRecord> = {}): ChatRecord =>
  ({ id, user, owner, state: 'done', reason: '', requestId: '', probeHash: '', createdAt: now, at: now, tries: 0, nextDeleteAt: now, failedStep: '', ...extra });

/** A chat Comma just made: `live` while its request runs. */
export function noteLive(registry: Registry, chat: { id: string; user: number; owner: string; requestId: string; probeHash: string }, now: number): Registry {
  const known = registry[chat.id];
  return { ...registry, [chat.id]: { ...fresh(chat.id, chat.user, chat.owner, now), ...(known ?? {}), ...chat, state: 'live', at: now } };
}
/** The answer was read (or the request failed): the chat is due to be deleted now. */
export const markDone = (registry: Registry, id: string, now: number): Registry => {
  const known = registry[id];
  return known && known.state !== 'deleted' ? { ...registry, [id]: { ...known, state: 'done', at: now, nextDeleteAt: now } } : registry;
};

/** Only a `done` chat whose retry time has come may be deleted; a kept, failed, live or unknown id never is. */
export const deletable = (record: ChatRecord | undefined, now: number): boolean => !!record && record.state === 'done' && record.nextDeleteAt <= now;

/**
 * The chats a lane may delete now, oldest first. Any lane deletes any due chat of the registry (every record is a chat
 * Comma itself made or adopted, and both lanes are one caller's): a chat made on lane B no longer waits for lane B's
 * next request (its tab closes after 2 minutes idle), which left one Gemini chat per Neon turn piling up. `owner` is
 * kept for the call sites and tests; it no longer narrows the list.
 */
export function dueFor(registry: Registry, _owner: string, now: number): ChatRecord[] {
  return Object.values(registry).filter(record => deletable(record, now)).sort((a, b) => a.nextDeleteAt - b.nextDeleteAt);
}

export const afterDeleted = (registry: Registry, id: string, now: number): Registry => {
  const known = registry[id];
  return known ? { ...registry, [id]: { ...known, state: 'deleted', at: now, failedStep: '' } } : registry;
};

/** A delete that failed at `step`: tried again later, and after the last try on the owner's list. Never dropped. */
export function afterDeleteFailed(registry: Registry, id: string, step: DeleteStep, now: number, suspect = false): Registry {
  const known = registry[id];
  if (!known) return registry;
  const tries = known.tries + 1;
  const wait = DELETE_RETRY_MS[tries - 1];
  const failed = suspect || wait === undefined;
  return { ...registry, [id]: { ...known, tries, failedStep: step, at: now, state: failed ? 'delete_failed' : 'done', reason: suspect ? 'suspect' : known.reason, nextDeleteAt: failed ? Number.MAX_SAFE_INTEGER : now + wait } };
}

/** Keeps a chat for "Open in Gemini" a week; past KEPT_MAX kept chats the oldest goes back to be deleted. */
export function keepChat(registry: Registry, id: string, reason: ChatReason, now: number): Registry {
  const known = registry[id];
  if (!known) return registry;
  const next: Registry = { ...registry, [id]: { ...known, state: 'kept', reason, at: now } };
  const kept = Object.values(next).filter(record => record.state === 'kept').sort((a, b) => a.at - b.at);
  for (const old of kept.slice(0, Math.max(0, kept.length - KEPT_MAX))) next[old.id] = { ...old, state: 'done', nextDeleteAt: now };
  return next;
}

/** Back on the delete list: a kept chat the caller forgot, or a failed one the owner asked to try again. */
export function requeue(registry: Registry, id: string, now: number): Registry {
  const known = registry[id];
  return known && (known.state === 'kept' || known.state === 'delete_failed') ? { ...registry, [id]: { ...known, state: 'done', reason: known.state === 'kept' ? known.reason : '', tries: 0, nextDeleteAt: now, at: now } } : registry;
}

/**
 * Housekeeping: kept chats past their week and `live` chats whose request died go back to be deleted; tombstones past a
 * day go; past REGISTRY_MAX the oldest tombstones go first. A `delete_failed` chat stays until the owner deals with it.
 */
export function tidy(registry: Registry, now: number): Registry {
  const next: Registry = {};
  for (const record of Object.values(registry)) {
    if (record.state === 'deleted' && now - record.at >= TOMBSTONE_MS) continue;
    if (record.state === 'kept' && now - record.at >= KEPT_MS) { next[record.id] = { ...record, state: 'done', nextDeleteAt: now }; continue; }
    if (record.state === 'live' && now - record.at >= LIVE_STALE_MS) { next[record.id] = { ...record, state: 'done', nextDeleteAt: now }; continue; }
    next[record.id] = record;
  }
  const all = Object.values(next);
  if (all.length > REGISTRY_MAX) {
    const rank = (record: ChatRecord) => (record.state === 'deleted' ? 0 : 1);
    for (const old of all.sort((a, b) => rank(a) - rank(b) || a.at - b.at).slice(0, all.length - REGISTRY_MAX)) if (old.state === 'deleted') delete next[old.id];
  }
  return next;
}

/** The registry made from the two old lists (`commaGeminiChats`: to delete; `commaGeminiKept`: kept). */
export function migrateV1(made: Array<{ id: string; owner: string; user: number }>, kept: Array<{ id: string; owner: string; user: number; at: number; reason: string }>, now: number): Registry {
  let registry: Registry = {};
  for (const chat of made) registry[chat.id] = fresh(chat.id, chat.user, chat.owner, now, { reason: 'migrated' });
  for (const chat of kept) {
    registry = { ...registry, [chat.id]: fresh(chat.id, chat.user, chat.owner, chat.at, { state: 'kept', reason: (['canvas', 'image', 'caller'].includes(chat.reason) ? chat.reason : 'caller') as ChatReason, at: chat.at }) };
  }
  return registry;
}

/** The known test chats, added once as `done` (owner '' so any lane deletes them); one already known is left as it is. */
export function adoptKnown(registry: Registry, ids: readonly string[], user: number, now: number): Registry {
  const next = { ...registry };
  for (const id of ids) if (!next[id]) next[id] = fresh(id, user, '', now, { reason: 'adopted' });
  return next;
}

/** What `gemini_status` says about cleanup: how many wait to be deleted, and the ones the owner must delete by hand. */
export function cleanupSummary(registry: Registry, chatUrl: (user: number, id: string) => string) {
  const all = Object.values(registry);
  return {
    pending: all.filter(record => record.state === 'done' || record.state === 'live').length,
    // Kept chats (Canvas, pictures, "keep chat"), so the owner can find one and take it off with gemini_forget.
    kept: all.filter(record => record.state === 'kept').sort((a, b) => a.at - b.at).map(record => ({ id: record.id, url: chatUrl(record.user, record.id), reason: record.reason, since: new Date(record.at).toISOString() })),
    failed: all.filter(record => record.state === 'delete_failed').sort((a, b) => a.at - b.at).map(record => ({ id: record.id, url: chatUrl(record.user, record.id), reason: record.reason || record.failedStep, step: record.failedStep, since: new Date(record.at).toISOString() })),
    drift: deleteDrift(registry),
  };
}

/** The step the last DRIFT_AFTER failed deletes (of different chats) all stopped at, or ''. */
export function deleteDrift(registry: Registry): DeleteStep {
  const failures = Object.values(registry).filter(record => record.failedStep !== '' && record.state !== 'deleted').sort((a, b) => b.at - a.at).slice(0, DRIFT_AFTER);
  const [first] = failures;
  return failures.length === DRIFT_AFTER && first && failures.every(record => record.failedStep === first.failedStep) && first.failedStep !== 'load' ? first.failedStep : '';
}

/** A stored registry that does not parse is treated as empty for deleting (nothing is deleted on bad data). */
export function parseRegistry(raw: unknown): { registry: Registry; corrupt: boolean } {
  if (raw === undefined || raw === null) return { registry: {}, corrupt: false };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { registry: {}, corrupt: true };
  const registry: Registry = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const record = value as Partial<ChatRecord> | null;
    if (!record || typeof record !== 'object' || record.id !== id || typeof record.state !== 'string' || typeof record.user !== 'number') return { registry: {}, corrupt: true };
    registry[id] = { ...fresh(id, record.user, String(record.owner ?? ''), Number(record.createdAt) || 0), ...record } as ChatRecord;
  }
  return { registry, corrupt: false };
}
