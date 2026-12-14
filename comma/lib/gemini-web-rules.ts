/** Pure rules of the gemini_web tool: arguments, errors, model names, chat ids and the tab pool. */

/** Callers allowed to use gemini_web (the bridge checks too; the extension is the authority). */
export const GEMINI_CALLERS: ReadonlySet<string> = new Set(['caller:asterick', 'caller:asterick-auto', 'caller:relay']);
export const GEMINI_HOST = 'gemini.google.com';
export const DEFAULT_POOL = 2;
/** The user's rule (2026-12-12): never more than 2 Gemini tabs (lane A resident, lane B on demand; see gemini-queue.ts). */
export const MAX_POOL = 2;

export type GeminiMode = 'text' | 'image';
/** The thinking levels asked for (ours; Comma maps them to the page's own labels). */
export type Thinking = 'low' | 'medium' | 'high';
export const THINKING_LEVELS: readonly Thinking[] = ['low', 'medium', 'high'];
/** The picture shapes accepted, written the way a person would ask for them. */
export const ASPECT_RATIOS: readonly string[] = ['16:9', '1:1', '4:5', '3:2', '2:3'];
/** A request's priority class, as a caller may ask for it (it may only lower its own; see gemini-queue.ts classOf). */
export const PRIORITIES: readonly string[] = ['user', 'auto', 'background'];
/** The model used when a request names none: never "whatever the tab had last". */
export const DEFAULT_MODEL = 'Auto';
/** `requestId`: the caller's id for this request ('' when none), so a repeat is never typed twice. `deadlineMs`: the time the caller gives the whole request (0: the defaults). */
/** `canvas`: ask for Gemini's Canvas tool on purpose (it is used when the page offers it, and asked for in words otherwise). */
/** `partials`: how the answer so far is sent while it streams: `suffix` (only what was added, and a reset after a rewrite) for a bridge that reads that shape, else the whole text each time (older bridges). */
export type GeminiArgs = { prompt: string; model: string; images: string[]; mode: GeminiMode; keepChat: boolean; user: number; pool: number; thinking: Thinking | ''; aspect: string; requestId: string; deadlineMs: number; canvas: boolean; priority: '' | 'user' | 'auto' | 'background'; partials: PartialShape };
export type PartialShape = 'text' | 'suffix';
export const PARTIAL_SHAPES: readonly PartialShape[] = ['text', 'suffix'];
export type GeminiCode = 'bad_args' | 'forbidden_caller' | 'site_not_allowed' | 'not_logged_in' | 'quota' | 'refused' | 'timeout' | 'model_not_found' | 'no_composer' | 'upload_failed' | 'captcha' | 'captcha_paused' | 'backoff' | 'busy' | 'failed' | 'wrong_account' | 'cancelled' | 'empty' | 'tab_unresponsive'
  | 'selector_drift' | 'needs_confirmation' | 'dialog' | 'no_image' | 'image_unreadable' | 'lost_after_send' | 'comma_offline' | 'stalled';

/** What a failure carries besides its code and words: when to try again, the kept chat to open, and Gemini's own words. `sent`: the prompt had reached Gemini (a request lost after a restart). */
export type GeminiErrorExtra = { retryAt?: string; chatUrl?: string; detail?: string; sent?: boolean };

export class GeminiError extends Error {
  constructor(readonly code: GeminiCode, message: string, readonly extra: GeminiErrorExtra = {}) { super(message); }
}

/** Where a request was when it failed. */
export type FailStage = 'queued' | 'opening' | 'setup' | 'typing' | 'sending' | 'answering' | 'reading';
/**
 * What a request knew when it failed, for the failure reply (live 2026-12-14: a failure carried no timings, so a flaky
 * one could not be explained). `sent` turns true at the first press of Send and never back: a failure after it is
 * never typed again under a new id.
 */
export type FailFacts = {
  stage: FailStage; sent: boolean; sentAt: number; paths: string[]; timings: Timings | null;
  promptChars: number; typeVia: TypeVia | ''; composerChars: number; streaming: boolean; thinking: boolean;
};
export const newFacts = (paths: string[] = [], timings: Timings | null = null): FailFacts => ({ stage: 'queued', sent: false, sentAt: 0, paths, timings, promptChars: 0, typeVia: '', composerChars: -1, streaming: false, thinking: false });

/**
 * A failure as the tool returns it: `{ error, message, retry_at?, chat_url?, detail?, sent, stage?, paths?, timings?,
 * since_send_ms?, streaming?, thinking?, prompt_chars?, type_via?, composer_chars? }` (the bridge passes them all on).
 */
export function failurePayload(error: GeminiError, facts: FailFacts | null = null, now = Date.now()): Record<string, unknown> {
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
/** No first word this long after the send ends the request as `stalled` (Gemini hung; the first word comes in 4 to 17 s). */
export const STALL_START_MS = 60_000;
/** The same at thinking High, or while Gemini shows its thinking mark: thinking may take a while before the first word. */
export const STALL_START_THINKING_MS = 150_000;
/** Words seen, then no growth this long with nothing streaming: what there is is the answer. */
export const STALL_GROWTH_MS = 45_000;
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

/** A picture request: no drawing mark and no picture this long after the send is `no_image`. */
export const PICTURE_START_MS = 45_000;
/** A picture request: the drawing mark gone and still no picture after this long is `no_image`. */
export const PICTURE_GONE_MS = 15_000;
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
  if (raw.canvas !== undefined && typeof raw.canvas !== 'boolean') return 'canvas must be true or false.';
  const priority = raw.priority === undefined || raw.priority === '' ? '' : raw.priority;
  if (priority !== '' && !PRIORITIES.includes(priority as string)) return `priority must be one of ${PRIORITIES.join(', ')} (it can only lower a caller's own).`;
  const partials = raw.partials === undefined || raw.partials === '' ? 'text' : raw.partials;
  if (!PARTIAL_SHAPES.includes(partials as PartialShape)) return `partials must be one of ${PARTIAL_SHAPES.join(', ')}.`;
  return { prompt, model: model || DEFAULT_MODEL, thinking: rawThinking as Thinking | '', aspect: rawAspect as string, images: images as string[], mode, keepChat: raw.keep_chat === true, user, pool, requestId, deadlineMs: Math.floor(deadline), canvas: raw.canvas === true, priority: priority as GeminiArgs['priority'], partials: partials as PartialShape };
}

/**
 * What a gemini tool's own check refuses in a call's arguments, or null. The tools run it, and so do the contract
 * tests of the callers (the jobs bridge, Relay), so a caller that builds a call Comma would refuse fails its tests.
 */
export function geminiArgsRefusal(tool: string, raw: Record<string, unknown>): string | null {
  switch (tool) {
    case 'gemini_web': { const parsed = parseGeminiArgs(raw); return typeof parsed === 'string' ? parsed : null; }
    case 'gemini_cancel': return typeof raw.request_id === 'string' && raw.request_id ? null : 'request_id is required.';
    case 'gemini_forget': return typeof raw.chat_id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(raw.chat_id) ? null : 'chat_id is required: the id of a kept chat.';
    default: return null;
  }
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
export function classifyNotice(text: string, answerText = '', now = Date.now()): { code: GeminiCode; message: string; extra?: GeminiErrorExtra } | null {
  const notice = text.replace(/\s+/g, ' ').trim();
  if (/sign in|log in to continue/i.test(notice) && !answerText) return { code: 'not_logged_in', message: 'Not logged in to Gemini.' };
  const answer = answerText.replace(/\s+/g, ' ').trim();
  // A limit can show as a notice, or inside the answer area itself (a short answer that is only the limit message).
  const quotaWords = /try again later|reached (your|the|a) .*limit|exceeded .*(limit|quota)|too many requests|limit .*reset|come back (later|tomorrow)|resets? (at|after|on) /i;
  const quotaText = quotaWords.test(notice) ? notice : answer.length < 300 && /(limit|quota)/i.test(answer) && quotaWords.test(answer) ? answer : '';
  if (quotaText) {
    const retryAt = retryAtOf(quotaText, now);
    return { code: 'quota', message: `Gemini says: ${quotaText.slice(0, 200)}`, ...(retryAt ? { extra: { retryAt } } : {}) };
  }
  if (notice && !answerText) return { code: 'failed', message: `Gemini showed an error: ${notice.slice(0, 200)}` };
  if (answer.length < 400 && /^(i'm sorry,? but )?i (can't|cannot|am unable to|'m unable to|won't) (help|assist|create|generate|do that|fulfil|draw|make)|^i('m| am) not able to (help|assist|create|generate|draw|make)|violates? (my|our|the) (policy|policies|guidelines)/i.test(answer)) return { code: 'refused', message: `Gemini declined: ${answer.slice(0, 200)}`, extra: { detail: firstSentence(answer) } };
  return null;
}

/** The first sentence of a text (up to 300 characters), for quoting Gemini's own words. */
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

/**
 * Whether a request runs in Temporary chat (live test T4, 2026-12-14): only a plain text one-shot. Temporary chat has
 * no Canvas and refuses pictures, and it has no address, so a kept chat (or a Canvas, which is kept) needs a normal one.
 */
export function useTemporary(args: Pick<GeminiArgs, 'mode' | 'canvas' | 'keepChat' | 'prompt' | 'images'>, config: { temp: 'off' | 'auto' }): boolean {
  return config.temp === 'auto' && args.mode === 'text' && !args.canvas && !args.keepChat && args.images.length === 0 && !/\bcanvas\b/i.test(args.prompt);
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
  'not_logged_in', 'wrong_account', 'cancelled', 'dialog', 'needs_confirmation', 'lost_after_send',
  // A tab the browser froze: the next request wakes or reloads it before typing; waiting would only refuse that one.
  'tab_unresponsive',
  // These say what the page did with one request; trying the path again at once is fine.
  'no_image', 'image_unreadable',
  // Nothing was sent, so no quota was used; waiting would only hide the drift message behind "backoff".
  'selector_drift', 'comma_offline'].includes(code);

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

const DOC_LANGUAGES: Record<string, string> = { md: 'markdown', markdown: 'markdown', txt: 'text', js: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', py: 'python', html: 'html', css: 'css', json: 'json', rs: 'rust', sh: 'shell', svg: 'svg', xml: 'xml' };
/**
 * A document Canvas as one file. A title that is a file name ("x.txt", "app.py") names it and keeps its text as written:
 * the document's text (paragraphs apart), or the code of a document that is a single code block. Any other title is a markdown file of the
 * document (its code blocks fenced). `markdown` is the document walked as markdown, `plain` its text.
 */
export function documentFile(title: string, markdown: string, plain: string): CanvasPart | null {
  const named = /^[^\s/\\]+\.([a-z0-9]{1,8})$/i.exec(title.trim());
  const ext = named?.[1]?.toLowerCase() ?? '';
  if (!named || ext === 'md' || ext === 'markdown') {
    const code = (markdown || plain).trim();
    const base = title.toLowerCase().replace(/\.(md|markdown)$/i, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'canvas';
    return code ? { path: named ? title.trim() : `${base}.md`, language: 'markdown', code } : null;
  }
  const block = /^(`{3,})([\w+-]*)\n([\s\S]*?)\n\1$/.exec(markdown.trim());
  const code = (block && !block[3]!.includes(block[1]!) ? block[3]! : markdown || plain).replace(/\s+$/, '');
  if (!code.trim()) return null;
  return { path: title.trim(), language: DOC_LANGUAGES[ext] ?? (block?.[2] || ext), code };
}
/** The fence around `code`: longer than any run of backticks inside it. */
const fenceFor = (code: string) => '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map(run => run[0].length + 1)));
/**
 * A Canvas artifact as text after the answer, so nothing made there is lost or hidden: a note line, then one fenced block per
 * file, labelled `<language> file="<path>"`. Asterick reads this shape back into files (providers::canvas).
 */
export function canvasBlock(title: string, files: CanvasPart[], partial: boolean, url = ''): string {
  // The kept chat's address, so "Open in Gemini" works: only a plain Gemini chat link is written.
  const link = /^https:\/\/gemini\.google\.com\/[^\s<>]+$/.test(url) ? ` <${url}>` : '';
  const head = `> Made in Gemini Canvas${title ? ` ("${title.replace(/"/g, "'")}")` : ''}${link}`;
  if (!files.length) return `${head}, but its content could not be read from the page. Nothing was saved to your PC.`;
  const note = `${head}: shown here, nothing was saved to your PC.${partial ? ' Only the part of the code in view could be read.' : ''}`;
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

// ---- Canvas artifacts ----

/** The most a Canvas answer brings back: per file, files, and in all. Past that the first part is kept, marked incomplete. */
export const CANVAS_FILE_BYTES = 512 * 1024;
export const CANVAS_MAX_FILES = 20;
export const CANVAS_ANSWER_BYTES = 2 * 1024 * 1024;
export type CanvasReadBy = 'monaco' | 'copy' | 'scroll' | 'dom' | 'document';
export type ArtifactFile = { path: string; language: string; content: string };
export type Artifact = { id: string; title: string; kind: 'html' | 'react' | 'svg' | 'markdown' | 'code'; files: ArtifactFile[]; entry: string; source: 'gemini-canvas'; complete: boolean; read_by: CanvasReadBy[] };

const utf8Length = (text: string) => new TextEncoder().encode(text).length;
/** `text` cut to at most `bytes` UTF-8 bytes, never mid-character. */
export function cutToBytes(text: string, bytes: number): string {
  if (utf8Length(text) <= bytes) return text;
  let low = 0, high = text.length;
  while (low < high) { const mid = Math.ceil((low + high) / 2); if (utf8Length(text.slice(0, mid)) <= bytes) low = mid; else high = mid - 1; }
  return text.slice(0, low);
}

/** The files within the limits, and whether all of them fit whole. */
export function limitFiles(files: CanvasPart[]): { files: CanvasPart[]; complete: boolean } {
  let complete = files.length <= CANVAS_MAX_FILES;
  let left = CANVAS_ANSWER_BYTES;
  const kept: CanvasPart[] = [];
  for (const file of files.slice(0, CANVAS_MAX_FILES)) {
    if (left <= 0) { complete = false; break; }
    const code = cutToBytes(cutToBytes(file.code, CANVAS_FILE_BYTES), left);
    if (code.length < file.code.length) complete = false;
    left -= utf8Length(code);
    kept.push({ ...file, code });
  }
  return { files: kept, complete };
}

/** The file a preview starts from: the HTML page, else the first JSX/TSX file, else the first file. */
export function canvasEntry(files: Array<{ path: string }>): string {
  return (files.find(file => /\.html?$/i.test(file.path)) ?? files.find(file => /\.(jsx|tsx)$/i.test(file.path)) ?? files[0])?.path ?? '';
}

/** What kind of artifact the files make. */
export function artifactKind(files: Array<{ path: string; language: string }>): Artifact['kind'] {
  const has = (test: RegExp) => files.some(file => test.test(file.path) || test.test(`.${file.language}`));
  if (has(/\.html?$/i)) return 'html';
  if (has(/\.(jsx|tsx)$/i)) return 'react';
  if (files.length && files.every(file => /\.svg$/i.test(file.path))) return 'svg';
  if (files.length && files.every(file => /\.(md|markdown)$/i.test(file.path))) return 'markdown';
  return 'code';
}

/** Two chips may name their files alike: later ones get "-2", "-3" before the extension. */
export function uniquePaths<T extends { path: string }>(files: T[]): T[] {
  const seen = new Set<string>();
  return files.map(file => {
    let path = file.path || 'canvas.txt';
    for (let n = 2; seen.has(path.toLowerCase()); n += 1) path = file.path.replace(/(\.[^./]+)?$/, ext => `-${n}${ext}`);
    seen.add(path.toLowerCase());
    return { ...file, path };
  });
}

// ---- evidence of a page that changed ----

/** Notes that mean the page no longer matches what Comma expects; three requests in a row with one is `selector_drift`. */
export const DEGRADED_NOTES: ReadonlySet<string> = new Set(['stream-indicator:absent', 'response:fallback-selector', 'send:cdp-enter', 'thinking:absent', 'canvas:unread', 'picture:fallback']);
export const DRIFT_AFTER = 3;

/** Counts, per degraded note, the requests in a row that had it. */
export class DriftTracker {
  private runs = new Map<string, number>();
  observe(notes: readonly string[]) {
    const seen = new Set(notes.filter(note => DEGRADED_NOTES.has(note)));
    for (const note of [...this.runs.keys()]) if (!seen.has(note)) this.runs.delete(note);
    for (const note of seen) this.runs.set(note, (this.runs.get(note) ?? 0) + 1);
  }
  /** The notes seen in at least three requests in a row. */
  drift(): Array<{ note: string; count: number }> {
    return [...this.runs].filter(([, count]) => count >= DRIFT_AFTER).map(([note, count]) => ({ note, count }));
  }
}

/** `gemini_health` runs on the first request after a service-worker start and then at most every 6 hours. */
export const HEALTH_EVERY_MS = 6 * 3_600_000;
export const healthDue = (lastAt: number, now: number) => !lastAt || now - lastAt >= HEALTH_EVERY_MS;

/** A request's stage, as reported to the bridge while it runs. */
export type ProgressStage = 'queued' | 'opening' | 'typing' | 'sent' | 'answering' | 'thinking' | 'drawing' | 'picture-seen' | 'fetching';

/**
 * A request a restarted service worker finds in session storage: one that had been sent to Gemini lost its answer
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

/** What a lane last set its picker to: a hint only (the label on the page decides; the page can reset the model). */
export type PickerHint = { model: string; thinking: string; names: string[]; titles: string[]; at: number };
const wordIn = (text: string, word: string) => !!word && new RegExp(`(^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(text);
/**
 * The model the picker's label already shows, when it is the one wanted, or null (then the picker is opened). A model
 * asked for by its title ("Deeper analysis") is found through the lane's hint, which only maps titles to names: the
 * label alone decides whether the model is set.
 */
export function labelModel(label: string, wanted: string, hint: PickerHint | null = null): string | null {
  if (!label || !wanted) return null;
  if (wordIn(label, wanted)) return hint?.names.find(name => name.toLowerCase() === wanted.toLowerCase()) ?? wanted;
  const title = hint ? matchModel(hint.titles, wanted) : null;
  const name = title && hint ? hint.names[hint.titles.indexOf(title)] ?? '' : '';
  return name && wordIn(label, name) ? name : null;
}
/** The thinking level the picker's label shows ("Neon High"), or ''. */
export const labelThinking = (label: string): string => /(^|\s)(low|medium|high)(\s|$)/i.exec(label)?.[2]?.toLowerCase() ?? '';

/** A pre-warmed new chat older than this is pressed again (the page may have moved on by itself). */
export const PREWARM_FRESH_MS = 10 * 60_000;
/**
 * Whether lane A is left on a fresh new chat after an answer (one New chat click; nothing is sent to Gemini and
 * nothing is counted): only lane A, only while it is still held, never while paused for a CAPTCHA, while its path
 * backs off, or while a job waits (that job takes the lane at once instead).
 */
export function prewarmWanted(look: { lane: number; held: boolean; queued: number; paused: boolean; backoffMs: number }): boolean {
  return look.lane === 0 && look.held && look.queued === 0 && !look.paused && look.backoffMs <= 0;
}

/** Fields of Comma's gemini_status the bridge's GET /v1/comma/gemini-status passes on as they are (the contract test checks it). */
export const STATUS_PASSTHROUGH = ['lanes', 'lane_b_place', 'lane_a_warm', 'cleanup', 'split_api'] as const;

/** The steps of one request whose time is measured (ms), in the order they run. `first_text` is from the send. */
export const TIMING_STEPS = ['queued', 'pace', 'open', 'health', 'temp', 'model', 'thinking', 'attach', 'tools', 'type', 'send', 'chat_id', 'answer', 'read'] as const;
export type TimingStep = (typeof TIMING_STEPS)[number];
/** Counts of the streamed answer so far: partials sent, rewrites skipped (or reset), page reads that failed, and the first partial's time from the send. */
export const PARTIAL_COUNTS = ['partials', 'partial_rewrites', 'partial_fails', 'partial_first_ms'] as const;
export type PartialCount = (typeof PARTIAL_COUNTS)[number];
/** `type_via` is how the prompt went in (a page script or one CDP insert); `stalled_ms`, how long an answer had stood still when the watch ended it. */
export type TimingsReport = Partial<Record<TimingStep | 'first_text' | 'total' | 'stalled_ms' | PartialCount, number>> & { type_via?: TypeVia };
export type TypeVia = 'script' | 'cdp';
/**
 * Times the steps of one request (the `timings` of its result): each `lap` gives the time since the last one to a
 * step, so the steps add up to `total`. A retry in a new chat adds to the same steps.
 */
export class Timings {
  private last: number;
  private readonly values: TimingsReport = {};
  constructor(private readonly start: number, private readonly now: () => number = Date.now) { this.last = start; }
  lap(step: TimingStep) { const at = this.now(); this.values[step] = (this.values[step] ?? 0) + Math.max(0, at - this.last); this.last = at; }
  /** When the answer's first words showed, given as the page's clock time; ignored when it is not after `sentAt`. */
  firstText(seenAt: number, sentAt: number) { if (seenAt > 0 && seenAt >= sentAt && this.values.first_text === undefined) this.values.first_text = seenAt - sentAt; }
  /** How the prompt was typed, kept with the times so a slow `type` explains itself. */
  via(how: TypeVia) { this.values.type_via = how; }
  stalled(ms: number) { this.values.stalled_ms = Math.max(0, Math.round(ms)); }
  /** A count of the streamed answer (not a step: it is not part of `total`). */
  count(name: PartialCount, value: number) { this.values[name] = Math.max(0, Math.round(value)); }
  report(): TimingsReport { return { ...this.values, total: Math.max(0, this.now() - this.start) }; }
}
