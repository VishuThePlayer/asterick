/** Pure rules of the gemini_web tool: arguments, errors, model names, chat ids and the tab pool. */

/** Callers allowed to use gemini_web (the bridge checks too; the extension is the authority). */
export const GEMINI_CALLERS: ReadonlySet<string> = new Set(['caller:asterick', 'caller:asterick-auto', 'caller:relay']);
export const GEMINI_HOST = 'gemini.google.com';
export const DEFAULT_POOL = 2;
/** The user's rule (2026-12-12): never more than 2 Gemini tabs, and at most 4 tasks at once (2 running, 2 waiting). */
export const MAX_POOL = 2;
export const MAX_WAITING = 2;

export type GeminiMode = 'text' | 'image';
/** The thinking levels asked for (ours; Comma maps them to the page's own labels). */
export type Thinking = 'low' | 'medium' | 'high';
export const THINKING_LEVELS: readonly Thinking[] = ['low', 'medium', 'high'];
/** The picture shapes accepted, written the way a person would ask for them. */
export const ASPECT_RATIOS: readonly string[] = ['16:9', '1:1', '4:5', '3:2', '2:3'];
/** The model used when a request names none: never "whatever the tab had last". */
export const DEFAULT_MODEL = 'Auto';
/** `requestId`: the caller's id for this request ('' when none), so a repeat is never typed twice. `deadlineMs`: the time the caller gives the whole request (0: the defaults). */
export type GeminiArgs = { prompt: string; model: string; images: string[]; mode: GeminiMode; keepChat: boolean; user: number; pool: number; thinking: Thinking | ''; aspect: string; requestId: string; deadlineMs: number };
export type GeminiCode = 'bad_args' | 'forbidden_caller' | 'site_not_allowed' | 'not_logged_in' | 'quota' | 'refused' | 'timeout' | 'model_not_found' | 'no_composer' | 'upload_failed' | 'captcha' | 'captcha_paused' | 'backoff' | 'busy' | 'failed' | 'wrong_account' | 'cancelled' | 'empty';

export class GeminiError extends Error {
  constructor(readonly code: GeminiCode, message: string) { super(message); }
}

/** The shortest and longest time a caller may give one request. */
export const MIN_DEADLINE_MS = 30_000;
export const MAX_DEADLINE_MS = 900_000;
/** Kept back from a deadline for deleting the chat and answering. */
export const DEADLINE_MARGIN_MS = 15_000;
/** How long the answer may be watched: the default for the mode, or what the deadline leaves after setup and the margin. */
export function watchBudget(mode: GeminiMode, deadlineAt: number, now: number): number {
  const fallback = mode === 'image' ? 200_000 : 170_000;
  if (!deadlineAt) return fallback;
  return Math.max(5_000, deadlineAt - now - DEADLINE_MARGIN_MS);
}

/** The tool's arguments, or the reason they are wrong. `images` are absolute file paths (the bridge turns URLs into files). */
export function parseGeminiArgs(raw: Record<string, unknown>): GeminiArgs | string {
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  if (!prompt) return 'prompt is required.';
  if (prompt.length > 30_000) return 'prompt is longer than 30000 characters.';
  const mode = raw.mode === undefined || raw.mode === 'text' ? 'text' : raw.mode === 'image' ? 'image' : null;
  if (!mode) return 'mode must be "text" or "image".';
  const images = raw.images === undefined ? [] : raw.images;
  if (!Array.isArray(images) || images.some(item => typeof item !== 'string' || !item)) return 'images must be a list of file paths.';
  if (images.length > 6) return 'at most 6 images.';
  const user = typeof raw.user === 'number' && Number.isInteger(raw.user) && raw.user >= 0 && raw.user < 10 ? raw.user : 1;
  const pool = typeof raw.pool === 'number' ? Math.min(MAX_POOL, Math.max(1, Math.floor(raw.pool))) : DEFAULT_POOL;
  const rawThinking = raw.thinking === undefined || raw.thinking === '' ? '' : raw.thinking;
  if (rawThinking !== '' && !THINKING_LEVELS.includes(rawThinking as Thinking)) return 'thinking must be "low", "medium" or "high".';
  const rawAspect = raw.aspect_ratio === undefined || raw.aspect_ratio === '' ? '' : raw.aspect_ratio;
  if (rawAspect !== '' && !ASPECT_RATIOS.includes(rawAspect as string)) return `aspect_ratio must be one of ${ASPECT_RATIOS.join(', ')}.`;
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  const requestId = raw.request_id === undefined || raw.request_id === '' ? '' : raw.request_id;
  if (typeof requestId !== 'string' || !/^[\w.-]{0,80}$/.test(requestId)) return 'request_id must be up to 80 letters, digits, dots, dashes or underscores.';
  const deadline = raw.deadline_ms === undefined ? 0 : raw.deadline_ms;
  if (typeof deadline !== 'number' || !Number.isFinite(deadline) || (deadline !== 0 && (deadline < MIN_DEADLINE_MS || deadline > MAX_DEADLINE_MS))) return `deadline_ms must be between ${MIN_DEADLINE_MS} and ${MAX_DEADLINE_MS}.`;
  return { prompt, model: model || DEFAULT_MODEL, thinking: rawThinking as Thinking | '', aspect: rawAspect as string, images: images as string[], mode, keepChat: raw.keep_chat === true, user, pool, requestId, deadlineMs: Math.floor(deadline) };
}

/** The id in /u/1/app/<id> (or /app/<id>); '' for the empty new-chat page. */
export const chatIdOf = (url: string): string => {
  try { return /\/app\/([A-Za-z0-9_-]+)\/?$/.exec(new URL(url).pathname)?.[1] ?? ''; } catch { return ''; }
};
export const newChatUrl = (user: number) => `https://${GEMINI_HOST}/u/${user}/app`;
export const chatUrl = (user: number, id: string) => `https://${GEMINI_HOST}/u/${user}/app/${id}`;
/** Any page of Gemini's web app (a chat, a new chat, any account). */
export const isGeminiUrl = (url: string) => { try { return new URL(url).host === GEMINI_HOST; } catch { return false; } };
export const isNewChatUrl = (url: string, user: number) => { try { const p = new URL(url); return p.host === GEMINI_HOST && p.pathname.replace(/\/$/, '') === `/u/${user}/app`; } catch { return false; } };

/** A chat error or a refusal in the page's own words, as a code. */
export function classifyNotice(text: string, answerText = ''): { code: GeminiCode; message: string } | null {
  const notice = text.replace(/\s+/g, ' ').trim();
  if (/sign in|log in to continue/i.test(notice) && !answerText) return { code: 'not_logged_in', message: 'Not logged in to Gemini.' };
  if (/try again later|reached (your|the|a) .*limit|exceeded .*(limit|quota)|too many requests|limit .*reset|come back (later|tomorrow)/i.test(notice)) return { code: 'quota', message: `Gemini says: ${notice.slice(0, 200)}` };
  if (notice && !answerText) return { code: 'failed', message: `Gemini showed an error: ${notice.slice(0, 200)}` };
  const answer = answerText.replace(/\s+/g, ' ').trim();
  if (answer.length < 400 && /^(i'm sorry,? but )?i (can't|cannot|am unable to|'m unable to|won't) (help|assist|create|generate|do that|fulfil)|^i('m| am) not able to (help|assist|create|generate)|violates? (my|our|the) (policy|policies|guidelines)/i.test(answer)) return { code: 'refused', message: `Gemini declined: ${answer.slice(0, 200)}` };
  return null;
}

/** The picker entry for a requested name: exact (ignoring case), else the only entry that starts with or contains it. */
export function matchModel(names: string[], wanted: string): string | null {
  const want = wanted.trim().toLowerCase();
  if (!want) return null;
  const exact = names.find(name => name.toLowerCase() === want);
  if (exact) return exact;
  for (const test of [(n: string) => n.toLowerCase().startsWith(want), (n: string) => n.toLowerCase().includes(want)]) {
    const found = names.filter(test);
    if (found.length === 1) return found[0]!;
  }
  return null;
}

/** The picker's thinking level for a requested one: exact (ignoring case) among the labels the page shows. */
export function matchThinking(labels: string[], wanted: string): string | null {
  const want = wanted.trim().toLowerCase();
  if (!want) return null;
  return labels.find(label => label.trim().toLowerCase() === want) ?? null;
}

export const modelMissing = (wanted: string, names: string[]) => new GeminiError('model_not_found', `Gemini has no model "${wanted}" in its picker. Available: ${names.length ? names.join(', ') : '(none could be read)'}.`);

/** A prompt that makes Gemini draw (or edit) rather than describe. Left alone when it already asks for a picture. */
export function imagePrompt(prompt: string, editing: boolean, aspect = ''): string {
  const base = /\b(image|picture|photo|draw|illustration|render|edit)\b/i.test(prompt) ? prompt : `${editing ? 'Edit the attached image:' : 'Create an image:'} ${prompt}`;
  return aspect && !/aspect ratio/i.test(base) ? `${base}\n\nAspect ratio ${aspect}${ASPECT_WORDS[aspect] ? ` (${ASPECT_WORDS[aspect]})` : ''}.` : base;
}
const ASPECT_WORDS: Record<string, string> = { '16:9': 'landscape', '3:2': 'landscape', '1:1': 'square', '4:5': 'portrait', '2:3': 'portrait' };

/** At most `limit` slots run at once; the rest wait in order. A slot is a small number, so each keeps its own tab. */
export class SlotPool {
  private busy = new Set<number>();
  private waiting: Array<() => void> = [];
  constructor(private limit: number) {}
  setLimit(limit: number) { this.limit = Math.min(MAX_POOL, Math.max(1, limit)); this.wake(); }
  get size() { return this.busy.size; }
  get queued() { return this.waiting.length; }
  /** Throws when MAX_WAITING are already waiting: a fifth task is turned away at once, not queued. */
  async acquire(): Promise<number> {
    if (this.busy.size >= this.limit && this.waiting.length >= MAX_WAITING) throw new Error('busy');
    while (this.busy.size >= this.limit) await new Promise<void>(resolve => this.waiting.push(resolve));
    let slot = 0;
    while (this.busy.has(slot)) slot += 1;
    this.busy.add(slot);
    return slot;
  }
  release(slot: number) { this.busy.delete(slot); this.wake(); }
  private wake() { while (this.waiting.length && this.busy.size < this.limit) this.waiting.shift()?.(); }
}

/** The tab owner of one slot of one caller: a registry id of its own, so its tab never mixes with the caller's. */
export const slotOwner = (runId: string, slot: number) => `gemini-web:${runId.replace(/^caller:/, '')}:${slot}`;

// ---- gentle pacing: how often Gemini is asked, and what happens after a failure or a CAPTCHA ----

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
  'not_logged_in', 'wrong_account', 'cancelled'].includes(code);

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
}

/** The path a request belongs to: its kind of work on one Google account. */
export const pathOf = (args: Pick<GeminiArgs, 'mode' | 'user'>) => `${args.mode}:${args.user}`;

export type PauseState = { paused: boolean; reason: 'captcha' | ''; since: number; tabId: number | null; owner: string };
export const NOT_PAUSED: PauseState = { paused: false, reason: '', since: 0, tabId: null, owner: '' };
type PauseStore = { read: () => Promise<PauseState | undefined>; write: (state: PauseState) => Promise<void> };

/**
 * The global "paused: captcha" state. It is kept in storage (not in memory), so a restarted service worker still
 * knows. While it is set every gemini_web call answers `captcha_paused` at once and nothing is opened or reloaded.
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

/** A prompt that carries Asterick's text tool protocol: Canvas is kept out of such a turn, since nothing made there reaches the PC. */
export const isToolPrompt = (prompt: string): boolean => /reply with a fenced block of exactly this form/i.test(prompt) && prompt.includes('```tool');

export type CanvasPart = { path: string; language: string; code: string };
/** The fence around `code`: longer than any run of backticks inside it. */
const fenceFor = (code: string) => '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map(run => run[0].length + 1)));
/**
 * A Canvas artifact as text after the answer, so nothing made there is lost or hidden: a note line, then one fenced block per
 * file, labelled `<language> file="<path>"`. Asterick reads this shape back into files (providers::canvas).
 */
export function canvasBlock(title: string, files: CanvasPart[], partial: boolean): string {
  if (!files.length) return `> Made in Gemini Canvas${title ? ` ("${title.replace(/"/g, "'")}")` : ''}, but its content could not be read from the page. Nothing was saved to your PC.`;
  const note = `> Made in Gemini Canvas${title ? ` ("${title.replace(/"/g, "'")}")` : ''}: shown here, nothing was saved to your PC.${partial ? ' Only the part of the code in view could be read.' : ''}`;
  const blocks = files.map(file => { const fence = fenceFor(file.code); return `${fence}${file.language || 'text'} file="${file.path.replace(/"/g, '')}"\n${file.code}\n${fence}`; });
  return [note, ...blocks].join('\n\n');
}

/** The tab is on the account asked for: `/u/<user>/...`, or, for account 0, a path with no `/u/` at all. */
export function onAccount(url: string, user: number): boolean {
  let path = '';
  try { path = new URL(url).pathname; } catch { return false; }
  const at = /^\/u\/(\d+)(\/|$)/.exec(path);
  return at ? Number(at[1]) === user : user === 0;
}

/** How an answer ended: `length` when the page says it stopped or went wrong, or a code fence was left open. */
export function finishOf(text: string, stopped: boolean): 'stop' | 'length' {
  const fences = text.split('\n').filter(line => /^\s*(```|~~~)/.test(line)).length;
  return stopped || fences % 2 === 1 ? 'length' : 'stop';
}

/**
 * The last requests by id: a repeat while one runs waits for that one, a repeat after it ended gets the same result,
 * and Cancel marks it so the watch stops at its next look. Nothing is typed into Gemini twice for one id.
 */
export class RequestLog<T> {
  private entries = new Map<string, { result: Promise<T>; cancelled: boolean }>();
  constructor(private readonly keep = 20) {}
  run(id: string, work: () => Promise<T>): { result: Promise<T>; repeat: boolean } {
    const known = id ? this.entries.get(id) : undefined;
    if (known) return { result: known.result, repeat: true };
    const result = work();
    if (id) {
      this.entries.set(id, { result, cancelled: false });
      while (this.entries.size > this.keep) { const oldest = this.entries.keys().next().value; if (oldest === undefined) break; this.entries.delete(oldest); }
    }
    return { result, repeat: false };
  }
  /** True when the id is known (running or ended). */
  cancel(id: string): boolean { const known = this.entries.get(id); if (known) known.cancelled = true; return !!known; }
  cancelled(id: string): boolean { return !!id && !!this.entries.get(id)?.cancelled; }
}
