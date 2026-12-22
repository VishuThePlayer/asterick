/**
 * Pure rules shared by the site drivers (Gemini web, AI Studio): errors and failure facts, pacing, backoff, the CAPTCHA
 * pause, drift, in-flight records, timings and the streaming cut. Nothing here knows a site. Moved out of
 * gemini-web-rules.ts (which re-exports every name, so Gemini web's code and tests do not change).
 */

/** The picture shapes accepted, written the way a person would ask for them. */
export const ASPECT_RATIOS: readonly string[] = ['16:9', '1:1', '4:5', '3:2', '2:3'];
/** A request's priority class, as a caller may ask for it (it may only lower its own; see lane-queue.ts classOf). */
export const PRIORITIES: readonly string[] = ['user', 'auto', 'background'];
/** `partials`: how the answer so far is sent while it streams: `suffix` (only what was added, and a reset after a rewrite) for a bridge that reads that shape, else the whole text each time (older bridges). */
export type PartialShape = 'text' | 'suffix';
export const PARTIAL_SHAPES: readonly PartialShape[] = ['text', 'suffix'];

/** Every failure code a site driver answers with (Gemini web's list, and AI Studio's own at the end). */
export type SiteCode = 'bad_args' | 'forbidden_caller' | 'site_not_allowed' | 'not_logged_in' | 'quota' | 'refused' | 'timeout' | 'model_not_found' | 'no_composer' | 'upload_failed' | 'captcha' | 'captcha_paused' | 'backoff' | 'busy' | 'failed' | 'wrong_account' | 'cancelled' | 'empty' | 'tab_unresponsive'
  | 'selector_drift' | 'needs_confirmation' | 'dialog' | 'no_image' | 'image_unreadable' | 'lost_after_send' | 'comma_offline' | 'stalled'
  | 'model_locked' | 'bad_json' | 'chat_changed' | 'chat_gone' | 'not_built'
  | 'temporary_required' | 'thinking_unverified' | 'system_unverified' | 'tools_unverified' | 'settings_unverified'
  | 'schema_empty' | 'schema_reverted' | 'schema_properties_changed' | 'schema_required_changed'
  | 'schema_constraints_changed' | 'schema_unreadable';

/** What a failure carries besides its code and words: when to try again, the kept chat to open, and the site's own words. `sent`: the prompt had reached the site (a request lost after a restart). */
export type SiteErrorExtra = { retryAt?: string; chatUrl?: string; detail?: string; sent?: boolean };

export class SiteError<C extends string = SiteCode> extends Error {
  constructor(readonly code: C, message: string, readonly extra: SiteErrorExtra = {}) { super(message); }
}

/** Where a request was when it failed. */
export type FailStage = 'queued' | 'opening' | 'setup' | 'typing' | 'sending' | 'answering' | 'reading';
/**
 * What a request knew when it failed, for the failure reply (live 2026-12-14: a failure carried no timings, so a flaky
 * one could not be explained). `sent` turns true at the first press of Send and never back: a failure after it is
 * never typed again under a new id.
 */
export type FailFacts = {
  stage: FailStage; sent: boolean; sentAt: number; paths: string[]; timings: { report(): object } | null;
  promptChars: number; typeVia: TypeVia | ''; composerChars: number; streaming: boolean; thinking: boolean;
};
export const newFacts = (paths: string[] = [], timings: FailFacts['timings'] = null): FailFacts => ({ stage: 'queued', sent: false, sentAt: 0, paths, timings, promptChars: 0, typeVia: '', composerChars: -1, streaming: false, thinking: false });

/**
 * A failure as the tool returns it: `{ error, message, retry_at?, chat_url?, detail?, sent, stage?, paths?, timings?,
 * since_send_ms?, streaming?, thinking?, prompt_chars?, type_via?, composer_chars? }` (the bridge passes them all on).
 */
export function failurePayload(error: SiteError<string>, facts: FailFacts | null = null, now = Date.now()): Record<string, unknown> {
  const sent = facts?.sent === true || error.extra.sent === true;
  return {
    error: error.code, message: error.message,
    ...(error.extra.retryAt ? { retry_at: error.extra.retryAt } : {}),
    ...(error.extra.chatUrl ? { chat_url: error.extra.chatUrl } : {}),
    ...(error.extra.detail ? { detail: error.extra.detail.slice(0, 600) } : {}),
    sent,
    ...(facts ? {
      stage: facts.stage, paths: facts.paths.slice(-80), ...(facts.timings ? { timings: facts.timings.report() } : {}),
      ...(facts.sentAt ? { since_send_ms: Math.max(0, now - facts.sentAt) } : {}),
      streaming: facts.streaming, thinking: facts.thinking,
      ...(facts.promptChars ? { prompt_chars: facts.promptChars } : {}),
      ...(facts.typeVia ? { type_via: facts.typeVia } : {}),
      ...(facts.composerChars >= 0 ? { composer_chars: facts.composerChars } : {}),
    } : {}),
  };
}

/** The shortest and longest time a caller may give one request. */
export const MIN_DEADLINE_MS = 30_000;
export const MAX_DEADLINE_MS = 900_000;
/** Kept back from a deadline for deleting the chat and answering. */
export const DEADLINE_MARGIN_MS = 15_000;
/** No first word this long after the send ends the request as `stalled` (the site hung; Gemini's first word comes in 4 to 17 s). */
export const STALL_START_MS = 60_000;
/** The same at thinking High, or while the site shows its thinking mark: thinking may take a while before the first word. */
export const STALL_START_THINKING_MS = 150_000;
/** Words seen, then no growth this long with nothing streaming: what there is is the answer. */
export const STALL_GROWTH_MS = 45_000;
/** A picture request: no drawing mark and no picture this long after the send is `no_image` (Gemini web and AI Studio). */
export const PICTURE_START_MS = 45_000;
/** A picture request: the drawing mark gone and still no picture after this long is `no_image`. */
export const PICTURE_GONE_MS = 15_000;
/** A prompt this long goes in with one CDP insert: the page script and its read-back wait cost more than they save. */
export const CDP_TYPE_FROM = 4_000;

/** `sawIndicator`: the Stop button or the thinking mark showed in any sample since the send (not only the last one). */
export type StallRead = { sentAt: number; now: number; high: boolean; sawText: boolean; lastGrowthAt: number; streaming: boolean; thinking: boolean; sawIndicator?: boolean };

/**
 * Whether an answer stands still: `no_start` (no word long after the send) fails fast instead of spending the whole
 * deadline; `no_growth` (words, then nothing and no indicator) ends with the words there are. Null while it moves.
 * Before the first word the long limit holds at High (asked for, or shown in the tab), and once a Stop button or a
 * thinking mark was seen at all: a mark that flickers off for one sample does not shorten it (live 2026-12-14).
 */
export function stallOf(read: StallRead): 'no_start' | 'no_growth' | null {
  if (!read.sawText) return read.now - read.sentAt >= (read.high || read.thinking || read.streaming || read.sawIndicator ? STALL_START_THINKING_MS : STALL_START_MS) ? 'no_start' : null;
  return !read.streaming && !read.thinking && read.now - read.lastGrowthAt >= STALL_GROWTH_MS ? 'no_growth' : null;
}

/** How long the read-back of a typed prompt may wait for the prompt box: 1 s, and 1 ms per 20 characters, at most 6 s. */
export const typeWaitMs = (chars: number) => Math.min(6_000, 1_000 + Math.ceil(chars / 20));
/** Text compared with every space and line break taken out (the prompt box has no line breaks in its text). */
export const squeeze = (text: string) => text.replace(/\s+/g, '');
/** Whether the prompt box holds the prompt: its start and its end, whitespace ignored. */
export function composerHolds(composer: string, prompt: string): boolean {
  const box = squeeze(composer);
  const want = squeeze(prompt);
  if (!want) return true;
  return box.includes(want.slice(0, 24)) && box.includes(want.slice(-24));
}

/** The first sentence of a text (up to 300 characters), for quoting the site's own words. */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return (/^.+?[.!?](?=\s|$)/.exec(flat)?.[0] ?? flat).slice(0, 300);
}

/**
 * When a limit notice says it ends, as an ISO time ('' when it does not say): "resets at 6:40 PM" (the next such local
 * time), "try again in 3 hours" / "in 20 minutes", "come back tomorrow" (the next local midnight).
 */
export function retryAtOf(text: string, now = Date.now()): string {
  const at = /\b(?:resets?|available again|try again|come back|until)\s+(?:at|after|on|by)?\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\.?/i.exec(text)
    ?? /\b(?:resets?|available again)\s+(?:at|after)\s*(\d{1,2}):(\d{2})()/i.exec(text);
  if (at) {
    let hour = Number(at[1]);
    const minute = Number(at[2] ?? 0);
    const half = (at[3] ?? '').toLowerCase();
    if (hour > 23 || minute > 59 || (half && (hour < 1 || hour > 12))) return '';
    if (half === 'p' && hour < 12) hour += 12;
    if (half === 'a' && hour === 12) hour = 0;
    const when = new Date(now);
    when.setHours(hour, minute, 0, 0);
    if (when.getTime() <= now) when.setDate(when.getDate() + 1);
    return when.toISOString();
  }
  const span = /\bin\s+(\d+|an?|one)\s*(minute|min|hour|hr|day)s?\b/i.exec(text);
  if (span && /try again|come back|wait|resets?|available/i.test(text)) {
    const count = /^\d+$/.test(span[1]!) ? Number(span[1]) : 1;
    const unit = /^min/i.test(span[2]!) ? 60_000 : /^(hour|hr)/i.test(span[2]!) ? 3_600_000 : 86_400_000;
    return new Date(now + count * unit).toISOString();
  }
  if (/\btomorrow\b/i.test(text)) {
    const when = new Date(now);
    when.setHours(24, 0, 0, 0);
    return when.toISOString();
  }
  return '';
}

/** The tab is on the account asked for: `/u/<user>/...`, or, for account 0, a path with no `/u/` at all. */
export function onAccount(url: string, user: number): boolean {
  let path = '';
  try { path = new URL(url).pathname; } catch { return false; }
  const at = /^\/u\/(\d+)(\/|$)/.exec(path);
  return at ? Number(at[1]) === user : user === 0;
}

// ---- gentle pacing: how often a site is asked, and what happens after a failure or a CAPTCHA ----

/** At least this long between the starts of two requests, across all slots. */
export const MIN_START_GAP_MS = 3_000;
/** After a failure on a path: wait this long before the next try, doubling on each further failure up to the last step. */
export const BACKOFF_STEPS_MS: readonly number[] = [60_000, 120_000, 240_000, 480_000];
/** While paused for a CAPTCHA the tab is looked at this often (the DOM only; never a reload). */
export const CAPTCHA_POLL_MS = 60_000;

type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };
const realClock: Clock = { now: () => Date.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) };

/** Spaces the starts of requests: each caller is given the next free moment, in order, so a burst becomes a queue. */
export class Pacer {
  private next = 0;
  constructor(private readonly gapMs = MIN_START_GAP_MS, private readonly clock: Clock = realClock) {}
  /** Resolves when this request may start; says how long it waited. */
  async waitTurn(): Promise<number> {
    const at = Math.max(this.clock.now(), this.next);
    this.next = at + this.gapMs;
    const wait = at - this.clock.now();
    if (wait > 0) await this.clock.sleep(wait);
    return Math.max(0, wait);
  }
}

/** Failures that say something about the page or the account, not about the caller's request. Only these back a path off. */
export const backsOff = (code: string): boolean => !['bad_args', 'forbidden_caller', 'site_not_allowed', 'model_not_found', 'refused', 'captcha', 'captcha_paused', 'backoff', 'busy',
  // A person fixes these (signs in, switches account), and the next call checks the page again: waiting would only refuse him after he did.
  'not_logged_in', 'wrong_account', 'cancelled', 'dialog', 'needs_confirmation', 'lost_after_send',
  // A tab the browser froze: the next request wakes or reloads it before typing; waiting would only refuse that one.
  'tab_unresponsive',
  // These say what the page did with one request; trying the path again at once is fine.
  'no_image', 'image_unreadable',
  // Nothing was sent, so no quota was used; waiting would only hide the drift message behind "backoff".
  'selector_drift', 'comma_offline', 'temporary_required', 'thinking_unverified', 'system_unverified',
  'tools_unverified', 'settings_unverified'].includes(code);

/** After a failure a path waits 1, 2, 4, then 8 minutes before it is tried again; a success starts over. */
export class Backoff {
  private paths = new Map<string, { fails: number; until: number }>();
  constructor(private readonly steps: readonly number[] = BACKOFF_STEPS_MS, private readonly clock: Pick<Clock, 'now'> = realClock) {}
  /** Milliseconds this path must still wait (0 when free). */
  remaining(path: string): number { return Math.max(0, (this.paths.get(path)?.until ?? 0) - this.clock.now()); }
  failed(path: string): number {
    const fails = (this.paths.get(path)?.fails ?? 0) + 1;
    const wait = this.steps[Math.min(fails, this.steps.length) - 1] ?? 0;
    this.paths.set(path, { fails, until: this.clock.now() + wait });
    return wait;
  }
  succeeded(path: string) { this.paths.delete(path); }
  /** Every path free again (the admin reset). */
  clear() { this.paths.clear(); }
}

export type PauseState = { paused: boolean; reason: 'captcha' | ''; since: number; tabId: number | null; owner: string };
export const NOT_PAUSED: PauseState = { paused: false, reason: '', since: 0, tabId: null, owner: '' };
type PauseStore = { read: () => Promise<PauseState | undefined>; write: (state: PauseState) => Promise<void> };

/**
 * The global "paused: captcha" state. It is kept in storage (not in memory), so a restarted service worker still
 * knows. While it is set every request answers `captcha_paused` at once and nothing is opened or reloaded.
 */
export class CaptchaPause {
  constructor(private readonly store: PauseStore, private readonly clock: Pick<Clock, 'now'> = realClock) {}
  async state(): Promise<PauseState> { return { ...NOT_PAUSED, ...(await this.store.read()) }; }
  async isPaused(): Promise<boolean> { return (await this.state()).paused; }
  /** Sets the pause. True when it was not set before (so the caller tells the user once, not on every failure). */
  async pause(tabId: number | null, owner: string): Promise<boolean> {
    if (await this.isPaused()) return false;
    await this.store.write({ paused: true, reason: 'captcha', since: this.clock.now(), tabId, owner });
    return true;
  }
  /** Clears the pause. True when it was set. */
  async resume(): Promise<boolean> {
    if (!await this.isPaused()) return false;
    await this.store.write(NOT_PAUSED);
    return true;
  }
}

/** What a look at the paused tab means: the user solved it (prompt box back), the tab is gone, or still waiting. */
export function pauseVerdict(look: { tabOpen: boolean; composer: boolean; blocked: boolean } | null): 'resume' | 'gone' | 'wait' {
  if (!look) return 'wait';
  if (!look.tabOpen) return 'gone';
  return look.composer && !look.blocked ? 'resume' : 'wait';
}

/**
 * The last requests by id: a repeat while one runs waits for that one, a repeat after it ended gets the same result,
 * and Cancel marks it so the watch stops at its next look. Nothing is typed into the site twice for one id.
 */
export class RequestLog<T> {
  private entries = new Map<string, { result: Promise<T>; cancelled: boolean }>();
  /** Cancels that arrived before their request did (a caller that gave up at once): the request then types nothing. */
  private early = new Set<string>();
  constructor(private readonly keep = 20) {}
  run(id: string, work: () => Promise<T>): { result: Promise<T>; repeat: boolean } {
    const known = id ? this.entries.get(id) : undefined;
    if (known) return { result: known.result, repeat: true };
    // Registered before the work starts, so a cancel from the work's first moment on finds it.
    const entry: { result: Promise<T>; cancelled: boolean } = { result: new Promise<T>(() => undefined), cancelled: this.early.delete(id) };
    if (id) this.entries.set(id, entry);
    const result = work();
    entry.result = result;
    if (id) {
      while (this.entries.size > this.keep) { const oldest = this.entries.keys().next().value; if (oldest === undefined) break; this.entries.delete(oldest); }
    }
    return { result, repeat: false };
  }
  /** True when this id ran (or runs) in this service worker. */
  has(id: string): boolean { return !!id && this.entries.has(id); }
  /** True when the id is known (running or ended). */
  cancel(id: string): boolean {
    const known = this.entries.get(id);
    if (known) { known.cancelled = true; return true; }
    if (id) { this.early.add(id); if (this.early.size > 50) this.early.delete(this.early.values().next().value as string); }
    return false;
  }
  cancelled(id: string): boolean { return !!id && !!this.entries.get(id)?.cancelled; }
}

// ---- evidence of a page that changed ----

export const DRIFT_AFTER = 3;

/** Counts, per degraded note (the site's own set), the requests in a row that had it. */
export class DriftTracker {
  private runs = new Map<string, number>();
  constructor(private readonly degraded: ReadonlySet<string>) {}
  observe(notes: readonly string[]) {
    const seen = new Set(notes.filter(note => this.degraded.has(note)));
    for (const note of [...this.runs.keys()]) if (!seen.has(note)) this.runs.delete(note);
    for (const note of seen) this.runs.set(note, (this.runs.get(note) ?? 0) + 1);
  }
  /** The notes seen in at least three requests in a row. */
  drift(): Array<{ note: string; count: number }> {
    return [...this.runs].filter(([, count]) => count >= DRIFT_AFTER).map(([note, count]) => ({ note, count }));
  }
}

/** A site's health check runs on the first request after a service-worker start and then at most every 6 hours. */
export const HEALTH_EVERY_MS = 6 * 3_600_000;
export const healthDue = (lastAt: number, now: number) => !lastAt || now - lastAt >= HEALTH_EVERY_MS;

/**
 * A request a restarted service worker finds in session storage: one that had been sent to the site lost its answer
 * (`lost_after_send`, and it is never typed again under that id); one that had not been sent is simply run.
 */
export type InFlight<R = unknown> = { id: string; phase: 'started' | 'sent' | 'done' | 'lost'; at: number; chatId: string; result?: R };
/** `replay`: answered before the restart and its result was kept; `lost`: sent, or answered with no result kept; `run`: never sent. */
export function interruptedVerdict(entry: InFlight | undefined): 'run' | 'replay' | 'lost' {
  if (!entry || entry.phase === 'started') return 'run';
  return entry.phase === 'done' && entry.result !== undefined ? 'replay' : 'lost';
}
/** The in-flight records with `entry` set, the newest 20 kept. */
export function recordInFlight<R>(list: Array<InFlight<R>>, entry: InFlight<R>): Array<InFlight<R>> {
  return [...list.filter(item => item.id !== entry.id), entry].slice(-20);
}

/**
 * The part of a streaming answer that is sent on as it grows: every finished line outside an open code fence, and in
 * the line being written, up to its last finished sentence. A fence still open is held back from its first line (a
 * tool block or code arrives whole). Live 2026-12-14: cutting only at blank lines sent nothing for a numbered list,
 * which has none. If the page later rewrites what was sent, the bridge stops sending until the final answer, whose
 * text is authoritative.
 */
export function stablePrefix(text: string): string {
  let inFence = false;
  // An open fence that names a language streams line by line; a tool block, or a fence with no language, arrives whole.
  let streams = false;
  let codeLines = 0;
  let cut = 0;
  let at = 0;
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const last = index === lines.length - 1;
    const fence = /^\s*(?:```|~~~)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      if (last) break;
      inFence = !inFence;
      const info = (fence[1] ?? '').toLowerCase();
      streams = inFence && info !== '' && info !== 'tool';
      codeLines = 0;
    } else if (inFence && streams) {
      // Every code line before this one is finished: the code so far, up to the line being written.
      if (codeLines > 0) cut = at;
      codeLines += 1;
    } else if (last && !inFence && !/^\s*[|`~]/.test(line)) {
      // The line being written: up to its last sentence end followed by more text (not a list number such as "3.").
      const ends = [...line.matchAll(/(?<![\d\s])[.!?。！？](?=\s+\S)/g)];
      const end = ends.at(-1);
      if (end?.index !== undefined) cut = at + end.index + 1;
      break;
    }
    if (last) break;
    at += line.length + 1;
    if (!inFence) cut = at;
  }
  return text.slice(0, cut).replace(/\s+$/, '');
}

/** Counts of the streamed answer so far: partials sent, rewrites skipped (or reset), page reads that failed, and the first partial's time from the send. */
export const PARTIAL_COUNTS = ['partials', 'partial_rewrites', 'partial_fails', 'partial_first_ms'] as const;
export type PartialCount = (typeof PARTIAL_COUNTS)[number];
export type TypeVia = 'script' | 'cdp';
/** `type_via` is how the prompt went in (a page script or one CDP insert); `stalled_ms`, how long an answer had stood still when the watch ended it. */
export type TimingsReport<S extends string> = Partial<Record<S | 'first_text' | 'total' | 'stalled_ms' | PartialCount, number>> & { type_via?: TypeVia };
/**
 * Times the steps of one request (the `timings` of its result): each `lap` gives the time since the last one to a
 * step, so the steps add up to `total`. A retry in a new chat adds to the same steps. `S` is the site's list of steps.
 */
export class Timings<S extends string> {
  private last: number;
  private readonly values: TimingsReport<S> = {};
  constructor(private readonly start: number, private readonly now: () => number = Date.now) { this.last = start; }
  lap(step: S) { const at = this.now(); const steps: Partial<Record<S, number>> = this.values; steps[step] = (steps[step] ?? 0) + Math.max(0, at - this.last); this.last = at; }
  /** When the answer's first words showed, given as the page's clock time; ignored when it is not after `sentAt`. */
  firstText(seenAt: number, sentAt: number) { if (seenAt > 0 && seenAt >= sentAt && this.values.first_text === undefined) this.values.first_text = seenAt - sentAt; }
  /** How the prompt was typed, kept with the times so a slow `type` explains itself. */
  via(how: TypeVia) { this.values.type_via = how; }
  stalled(ms: number) { this.values.stalled_ms = Math.max(0, Math.round(ms)); }
  /** A count of the streamed answer (not a step: it is not part of `total`). */
  count(name: PartialCount, value: number) { this.values[name] = Math.max(0, Math.round(value)); }
  report(): TimingsReport<S> { return { ...this.values, total: Math.max(0, this.now() - this.start) }; }
}
