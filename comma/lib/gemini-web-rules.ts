/** Pure rules of the gemini_web tool: arguments, errors, model names, chat ids and the tab pool. */

import {
  ASPECT_RATIOS, DEADLINE_MARGIN_MS, DriftTracker as SiteDriftTracker, firstSentence, MAX_DEADLINE_MS, MIN_DEADLINE_MS, PARTIAL_SHAPES, PRIORITIES, retryAtOf, SiteError, Timings as SiteTimings,
  type PartialShape, type SiteErrorExtra, type TimingsReport as SiteTimingsReport,
} from './site-rules';

// The site-neutral rules moved to site-rules.ts; every name stays here too, so Gemini web's code and tests do not change.
export { ASPECT_RATIOS, DEADLINE_MARGIN_MS, firstSentence, MAX_DEADLINE_MS, MIN_DEADLINE_MS, PARTIAL_SHAPES, PRIORITIES, retryAtOf };
export {
  Backoff, backsOff, BACKOFF_STEPS_MS, CAPTCHA_POLL_MS, CaptchaPause, CDP_TYPE_FROM, composerHolds, DRIFT_AFTER, failurePayload, healthDue, HEALTH_EVERY_MS, interruptedVerdict, MIN_START_GAP_MS,
  newFacts, NOT_PAUSED, onAccount, Pacer, PARTIAL_COUNTS, pauseVerdict, recordInFlight, RequestLog, squeeze, stablePrefix, stallOf, STALL_GROWTH_MS, STALL_START_MS, STALL_START_THINKING_MS, typeWaitMs,
} from './site-rules';
export type { FailFacts, FailStage, InFlight, PartialCount, PartialShape, PauseState, StallRead, TypeVia } from './site-rules';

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
/** The model used when a request names none: never "whatever the tab had last". */
export const DEFAULT_MODEL = 'Auto';
/** `requestId`: the caller's id for this request ('' when none), so a repeat is never typed twice. `deadlineMs`: the time the caller gives the whole request (0: the defaults). */
/** `canvas`: ask for Gemini's Canvas tool on purpose (it is used when the page offers it, and asked for in words otherwise). */
/** `partials`: how the answer so far is sent while it streams: `suffix` (only what was added, and a reset after a rewrite) for a bridge that reads that shape, else the whole text each time (older bridges). */
export type GeminiArgs = { prompt: string; model: string; images: string[]; mode: GeminiMode; keepChat: boolean; user: number; pool: number; thinking: Thinking | ''; aspect: string; requestId: string; deadlineMs: number; canvas: boolean; priority: '' | 'user' | 'auto' | 'background'; partials: PartialShape };
export type GeminiCode = 'bad_args' | 'forbidden_caller' | 'site_not_allowed' | 'not_logged_in' | 'quota' | 'refused' | 'timeout' | 'model_not_found' | 'no_composer' | 'upload_failed' | 'captcha' | 'captcha_paused' | 'backoff' | 'busy' | 'failed' | 'wrong_account' | 'cancelled' | 'empty' | 'tab_unresponsive'
  | 'selector_drift' | 'needs_confirmation' | 'dialog' | 'no_image' | 'image_unreadable' | 'lost_after_send' | 'comma_offline' | 'stalled';

/** What a failure carries besides its code and words (site-rules.ts SiteErrorExtra). */
export type GeminiErrorExtra = SiteErrorExtra;
/** The old name: GeminiError is SiteError (one class, so instanceof works either way), typed with Gemini's codes. */
export const GeminiError = SiteError as new (code: GeminiCode, message: string, extra?: GeminiErrorExtra) => SiteError<GeminiCode>;
export type GeminiError = SiteError<GeminiCode>;

/** A picture request: no drawing mark and no picture this long after the send is `no_image`. */
export const PICTURE_START_MS = 45_000;
/** A picture request: the drawing mark gone and still no picture after this long is `no_image`. */
export const PICTURE_GONE_MS = 15_000;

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

/** The path a request belongs to: its kind of work on one Google account. */
export const pathOf = (args: Pick<GeminiArgs, 'mode' | 'user'>) => `${args.mode}:${args.user}`;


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


/** How an answer ended: `length` when the page says it stopped or went wrong, or a code fence was left open. */
export function finishOf(text: string, stopped: boolean): 'stop' | 'length' {
  const fences = text.split('\n').filter(line => /^\s*(```|~~~)/.test(line)).length;
  return stopped || fences % 2 === 1 ? 'length' : 'stop';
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

/** Counts, per degraded note, the requests in a row that had it (Gemini's notes unless told otherwise). */
export class DriftTracker extends SiteDriftTracker {
  constructor(degraded: ReadonlySet<string> = DEGRADED_NOTES) { super(degraded); }
}


/** A request's stage, as reported to the bridge while it runs. */
export type ProgressStage = 'queued' | 'opening' | 'typing' | 'sent' | 'answering' | 'thinking' | 'drawing' | 'picture-seen' | 'fetching';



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
export type TimingsReport = SiteTimingsReport<TimingStep>;
/** Times the steps of one Gemini request (site-rules.ts Timings, with Gemini's steps). */
export class Timings extends SiteTimings<TimingStep> {}
