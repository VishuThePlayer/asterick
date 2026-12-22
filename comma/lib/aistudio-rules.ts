/**
 * Pure rules of the aistudio_* tools (docs/design/aistudio-swap-plan.md 2.1, 2.2, 6.1): addresses, the arguments each
 * tool takes, and the thinking map. Imports only site-neutral files, so deleting Gemini web later is a clean cut.
 */
import { ASPECT_RATIOS, MAX_DEADLINE_MS, MIN_DEADLINE_MS, PARTIAL_SHAPES, PRIORITIES, retryAtOf } from './site-rules';
import { SNAPSHOT_OPENERS } from './aistudio-selectors';
import { studioModels } from '@asterick/shared';

export const AISTUDIO_HOST = 'aistudio.google.com';
/** Callers allowed to use the aistudio tools (the bridge checks too; the extension is the authority). */
export const AISTUDIO_CALLERS: ReadonlySet<string> = new Set(['caller:asterick', 'caller:asterick-auto', 'caller:relay']);
/** The shell probes of phase 0: allowed only the read-only tools (health, snapshot, models). */
export const AISTUDIO_PROBE_CALLER = 'caller:aistudio-probe';
export const AISTUDIO_READ_CALLERS: ReadonlySet<string> = new Set([...AISTUDIO_CALLERS, AISTUDIO_PROBE_CALLER]);
/** The tab owner of one AI Studio slot (TabKind 'gemini' in agent-tabs.ts: one budget for both Google sites). */
export const aiOwner = (slot: number) => `aistudio:shared:${slot}`;

/** The model used when a request names none. */
export const AI_DEFAULT_MODEL = 'gemini-4-neon';
/** The model a picture request runs on when it names none (plan 3 item 1; then gemini-3.1-flash-image when it is out). */
export const AI_IMAGE_MODEL = 'gemini-nano-banana-3';
/** The ids aistudio_models reads (the API ids; a URL with an unknown id silently opens Neon, so each is read back). */
export const AI_KNOWN_MODELS: readonly string[] = studioModels.map(row => row.id);
export const MODEL_ID = /^[a-z0-9][a-z0-9.-]{1,60}$/;
/** The prompt limit for one request (2.3: AI Studio takes far more than Gemini web's 28,000; raised once typing is timed). */
export const AISTUDIO_PROMPT_CHARS = 60_000;
/** System instructions (2.3: the tool protocol lives there) and a schema (2.5) have their own limits. */
export const AISTUDIO_SYSTEM_CHARS = 60_000;
export const AISTUDIO_SCHEMA_CHARS = 20_000;

export type AiThinking = 'off' | 'low' | 'medium' | 'high';
export const AI_THINKING: readonly AiThinking[] = ['off', 'low', 'medium', 'high'];
export const AI_MODES: readonly string[] = ['text', 'image'];
export const AI_RESOLUTIONS: readonly string[] = ['1K', '2K'];
export const AI_BACKGROUNDS: readonly string[] = ['auto', 'opaque', 'transparent'];

// ---- addresses ----

/** A page of AI Studio for account `user`: aiUrl(1, 'library') is https://aistudio.google.com/u/1/library. */
export const aiUrl = (user: number, path: string) => `https://${AISTUDIO_HOST}/u/${user}/${path.replace(/^\/+/, '')}`;
/** A new chat on a model, chosen by URL (2.1): one navigation, no menu to drift. */
export const newChatUrl = (user: number, modelId: string) => aiUrl(user, `prompts/new_chat?model=${encodeURIComponent(modelId)}`);
export const isAiStudioUrl = (url: string) => { try { const u = new URL(url); return u.protocol === 'https:' && u.host === AISTUDIO_HOST; } catch { return false; } };
/** The id in /prompts/<id> ('' for new_chat and anything else). */
export const promptIdOf = (url: string): string => {
  try { const id = /\/prompts\/([A-Za-z0-9_-]{6,})\/?$/.exec(new URL(url).pathname)?.[1] ?? ''; return id === 'new_chat' ? '' : id; } catch { return ''; }
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The Build app's id in /apps/<uuid> ('' for /apps and anything else). */
export const appIdOf = (url: string): string => {
  try { const id = /\/apps\/([^/]+)\/?$/.exec(new URL(url).pathname)?.[1] ?? ''; return UUID.test(id) ? id.toLowerCase() : ''; } catch { return ''; }
};
export type AiUrlKind = 'new-chat' | 'prompt' | 'library' | 'apps' | 'app' | 'login' | 'other' | 'off-site';
/** What kind of page an address is (aistudio-page.ts aiHealth works the same out in the page). */
export function urlKind(url: string): AiUrlKind {
  let u: URL;
  try { u = new URL(url); } catch { return 'off-site'; }
  if (u.host === 'accounts.google.com') return 'login';
  if (u.host !== AISTUDIO_HOST) return 'off-site';
  const path = u.pathname.replace(/^\/u\/\d+/, '').replace(/\/$/, '');
  if (path === '/prompts/new_chat') return 'new-chat';
  if (promptIdOf(url)) return 'prompt';
  if (path === '/library') return 'library';
  if (path === '/apps') return 'apps';
  if (appIdOf(url)) return 'app';
  return 'other';
}

/**
 * The model button's text, "<Label> <api-id> <blurb>" ("Gemini 4 Neon gemini-4-neon Frontier-level…"), as its label
 * and id: the id is the first word in lower case with a dash (the label's words are capitalised or plain numbers).
 */
export function modelLabelParts(text: string): { label: string; id: string } {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const at = words.findIndex(word => MODEL_ID.test(word) && word.includes('-') && /[a-z]/.test(word));
  return at < 0 ? { label: words.join(' '), id: '' } : { label: words.slice(0, at).join(' '), id: words[at]! };
}

// ---- arguments ----

const isUser = (value: unknown) => value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 10);
const requestIdRefusal = (value: unknown) => value === undefined || value === '' || (typeof value === 'string' && /^[\w.-]{0,80}$/.test(value)) ? null : 'request_id must be up to 80 letters, digits, dots, dashes or underscores.';
const deadlineRefusal = (value: unknown) => value === undefined || value === 0 || (typeof value === 'number' && Number.isFinite(value) && value >= MIN_DEADLINE_MS && value <= MAX_DEADLINE_MS) ? null : `deadline_ms must be between ${MIN_DEADLINE_MS} and ${MAX_DEADLINE_MS}.`;
const imagesRefusal = (value: unknown) => value === undefined || (Array.isArray(value) && value.length <= 6 && value.every(item => typeof item === 'string' && item)) ? null : 'images must be a list of at most 6 file paths.';
const flagRefusal = (raw: Record<string, unknown>, name: string) => raw[name] === undefined || typeof raw[name] === 'boolean' ? null : `${name} must be true or false.`;
const oneOf = (raw: Record<string, unknown>, name: string, values: readonly string[]) => raw[name] === undefined || raw[name] === '' || values.includes(raw[name] as string) ? null : `${name} must be one of ${values.join(', ')}.`;
const appIdRefusal = (value: unknown, required: boolean) => (value === undefined && !required) || (typeof value === 'string' && UUID.test(value)) ? null : `app_id ${required ? 'is required: ' : 'must be '}the id of a Build app (a UUID).`;
const chatIdRefusal = (value: unknown, required: boolean) => (value === undefined && !required) || (typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value)) ? null : `chat_id ${required ? 'is required: ' : 'must be '}the id of a kept chat.`;
const accountRefusal = (raw: Record<string, unknown>) => flagRefusal(raw, 'refresh') ?? (isUser(raw.user) ? null : 'user must be an account number from 0 to 9.');

function chatRefusal(raw: Record<string, unknown>): string | null {
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  if (!prompt) return 'prompt is required.';
  if (prompt.length > AISTUDIO_PROMPT_CHARS) return `prompt is longer than ${AISTUDIO_PROMPT_CHARS} characters.`;
  if (raw.system !== undefined && typeof raw.system !== 'string') return 'system must be text.';
  if (raw.model !== undefined && raw.model !== '' && (typeof raw.model !== 'string' || !MODEL_ID.test(raw.model))) return 'model must be an AI Studio model id such as gemini-4-neon.';
  if (typeof raw.system === 'string' && raw.system.length > AISTUDIO_SYSTEM_CHARS) return `system is longer than ${AISTUDIO_SYSTEM_CHARS} characters.`;
  if (raw.schema !== undefined && (typeof raw.schema !== 'object' || raw.schema === null || Array.isArray(raw.schema))) return 'schema must be a JSON schema object.';
  if (raw.schema !== undefined && JSON.stringify(raw.schema).length > AISTUDIO_SCHEMA_CHARS) return `schema is longer than ${AISTUDIO_SCHEMA_CHARS} characters.`;
  if (!isUser(raw.user)) return 'user must be an account number from 0 to 9.';
  return oneOf(raw, 'thinking', AI_THINKING) ?? oneOf(raw, 'mode', AI_MODES) ?? imagesRefusal(raw.images) ?? flagRefusal(raw, 'search') ?? chatIdRefusal(raw.chat_id, false)
    ?? flagRefusal(raw, 'keep_chat') ?? oneOf(raw, 'aspect_ratio', ASPECT_RATIOS) ?? oneOf(raw, 'resolution', AI_RESOLUTIONS) ?? oneOf(raw, 'background', AI_BACKGROUNDS)
    ?? requestIdRefusal(raw.request_id) ?? deadlineRefusal(raw.deadline_ms) ?? oneOf(raw, 'priority', PRIORITIES) ?? oneOf(raw, 'partials', PARTIAL_SHAPES);
}

/**
 * What an aistudio tool's own check refuses in a call's arguments, or null (unknown names are message-box.ts's job).
 * The tools run it, and so do the callers' contract tests, as with geminiArgsRefusal.
 */
export function aistudioArgsRefusal(tool: string, raw: Record<string, unknown>): string | null {
  switch (tool) {
    case 'aistudio_chat': return chatRefusal(raw);
    case 'aistudio_cancel': return typeof raw.request_id === 'string' && raw.request_id ? requestIdRefusal(raw.request_id) : 'request_id is required.';
    case 'aistudio_models': case 'aistudio_health': return accountRefusal(raw);
    case 'aistudio_forget': return chatIdRefusal(raw.chat_id, true);
    case 'aistudio_snapshot':
      if (raw.url !== undefined && (typeof raw.url !== 'string' || !isAiStudioUrl(raw.url))) return `url must be an https://${AISTUDIO_HOST}/ address.`;
      return raw.open === undefined || raw.open === '' || (SNAPSHOT_OPENERS as readonly unknown[]).includes(raw.open) ? null : `open must be one of ${SNAPSHOT_OPENERS.join(', ')}.`;
    case 'aistudio_build': {
      const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
      if (!prompt) return 'prompt is required.';
      if (prompt.length > AISTUDIO_PROMPT_CHARS) return `prompt is longer than ${AISTUDIO_PROMPT_CHARS} characters.`;
      if (!isUser(raw.user)) return 'user must be an account number from 0 to 9.';
      return appIdRefusal(raw.app_id, false) ?? imagesRefusal(raw.images) ?? requestIdRefusal(raw.request_id) ?? deadlineRefusal(raw.deadline_ms);
    }
    case 'aistudio_build_status': return appIdRefusal(raw.app_id, true) ?? (isUser(raw.user) ? null : 'user must be an account number from 0 to 9.');
    case 'aistudio_export': return appIdRefusal(raw.app_id, true) ?? (isUser(raw.user) ? null : 'user must be an account number from 0 to 9.') ?? requestIdRefusal(raw.request_id);
    default: return null;
  }
}

// ---- the thinking map (2.2) ----

/** The levels a level list may offer, lowest first. */
export const LEVEL_ORDER = ['minimal', 'low', 'medium', 'high'] as const;
/** A thinking budget: an on/off toggle (when the model allows off), its range, and whether "dynamic" is offered. */
export type BudgetControl = { toggle: boolean; min: number; max: number; dynamic: boolean };
export type ThinkingApply =
  | { kind: 'level'; level: string }
  | { kind: 'budget'; on: boolean; budget: number | 'dynamic' | null }
  | { kind: 'none' };
/** `noted`: '' when applied as asked, else `thinking:<asked>-><applied>` (the quiet note; never a failure). */
export type ThinkingMap = { apply: ThinkingApply; applied: string; noted: string };

const LOW_BUDGET = 1_024;
const MEDIUM_BUDGET = 8_192;
const note = (asked: AiThinking, applied: string) => (applied === asked ? '' : `thinking:${asked}->${applied}`);

/**
 * The page setting for an asked level, from the control the page shows: a live level list (labels as the page writes
 * them: a subset of Minimal, Low, Medium, High, any case) or a budget. A level not offered goes to the next one up,
 * else the next one down (the UI lane is free, so quality wins a tie); off always goes down: the lowest level, the
 * toggle off, or the least budget. Budgets: low 1,024 (or the least if that is higher), medium 8,192, high the most
 * or dynamic.
 */
export function mapThinking(asked: AiThinking, control: readonly string[] | BudgetControl): ThinkingMap {
  if (Array.isArray(control)) {
    const offered = LEVEL_ORDER.map(level => ({ level, label: (control as readonly string[]).find(item => item.trim().toLowerCase() === level) }))
      .filter((item): item is { level: (typeof LEVEL_ORDER)[number]; label: string } => item.label !== undefined);
    if (!offered.length) return { apply: { kind: 'none' }, applied: '', noted: 'thinking:absent' };
    let pick = offered[0]!;
    if (asked !== 'off') {
      const want = LEVEL_ORDER.indexOf(asked);
      pick = offered.find(item => LEVEL_ORDER.indexOf(item.level) >= want) ?? offered[offered.length - 1]!;
    }
    return { apply: { kind: 'level', level: pick.label.trim() }, applied: pick.level, noted: note(asked, pick.level) };
  }
  const budget = control as BudgetControl;
  const clamp = (value: number) => Math.min(budget.max, Math.max(budget.min, value));
  if (asked === 'off') {
    if (budget.toggle) return { apply: { kind: 'budget', on: false, budget: null }, applied: 'off', noted: '' };
    return { apply: { kind: 'budget', on: true, budget: budget.min }, applied: `budget-${budget.min}`, noted: note(asked, `budget-${budget.min}`) };
  }
  if (asked === 'high') {
    if (budget.dynamic) return { apply: { kind: 'budget', on: true, budget: 'dynamic' }, applied: 'high', noted: '' };
    return { apply: { kind: 'budget', on: true, budget: budget.max }, applied: 'high', noted: '' };
  }
  const want = asked === 'low' ? LOW_BUDGET : MEDIUM_BUDGET;
  const value = clamp(want);
  return { apply: { kind: 'budget', on: true, budget: value }, applied: value === want ? asked : `budget-${value}`, noted: value === want ? '' : note(asked, `budget-${value}`) };
}

// ---- phase 1: aistudio_chat's own rules ----

/** The parsed arguments of aistudio_chat. */
export type AiChatArgs = {
  prompt: string; model: string; thinking: AiThinking; search: boolean; keepChat: boolean; user: number;
  requestId: string; deadlineMs: number; priority: string; mode: 'text' | 'image';
  /** The System instructions field's text ('' empties it: the field may keep text across new chats). */
  system: string;
  /** A JSON schema for Structured outputs (2.5); null switches Structured outputs off. */
  schema: Record<string, unknown> | null;
  /** Input pictures (absolute paths the bridge made), attached through the file input (plan 3 item 3). */
  images: string[];
  /** Picture settings (mode image): the ratio asked ('' for Auto), the resolution and the background as asked or their defaults. */
  aspect: string; resolution: '1K' | '2K'; background: 'auto' | 'opaque' | 'transparent';
};
/** The level asked when the caller names none: set on every request all the same (2.2 rule 2), never the page's. */
export const AI_DEFAULT_THINKING: AiThinking = 'medium';
/** Arguments not built yet: refused (`not_built`) rather than silently ignored. */
export const AI_CHAT_LATER: readonly string[] = ['chat_id'];
/**
 * Arguments that only a picture request takes: refused in text mode (they would change nothing, unseen).
 * `images` is not one of them: in text mode the pictures are attached for the model to read (Asterick's
 * vision fallback describes a post's pictures this way when the Gemini API cannot).
 */
export const AI_PICTURE_ARGS: readonly string[] = ['aspect_ratio', 'resolution', 'background'];
/** The arguments of aistudio_chat, or a refusal (the code and the words). */
export function parseAiChatArgs(raw: Record<string, unknown>): AiChatArgs | { code: 'bad_args' | 'not_built'; message: string } {
  const refused = aistudioArgsRefusal('aistudio_chat', raw);
  if (refused) return { code: 'bad_args', message: refused };
  const given = (name: string) => raw[name] !== undefined && raw[name] !== '' && !(Array.isArray(raw[name]) && !(raw[name] as unknown[]).length);
  const later = AI_CHAT_LATER.filter(given);
  if (later.length) return { code: 'not_built', message: `aistudio_chat does not take ${later.join(', ')} yet (AI Studio phase 2b).` };
  const image = raw.mode === 'image';
  const pictureOnly = AI_PICTURE_ARGS.filter(given);
  if (!image && pictureOnly.length) return { code: 'bad_args', message: `${pictureOnly.join(', ')} ${pictureOnly.length === 1 ? 'is' : 'are'} for mode "image" only.` };
  if (image && raw.schema !== undefined) return { code: 'bad_args', message: 'schema is for text answers, not for mode "image".' };
  return {
    prompt: (raw.prompt as string).trim(), model: typeof raw.model === 'string' && raw.model ? raw.model : image ? AI_IMAGE_MODEL : AI_DEFAULT_MODEL,
    thinking: (typeof raw.thinking === 'string' && raw.thinking ? raw.thinking : AI_DEFAULT_THINKING) as AiThinking,
    // A picture request never searches (plan 3 item 2: Search and Image search off).
    search: raw.search === true && !image, keepChat: raw.keep_chat === true,
    user: typeof raw.user === 'number' ? raw.user : 1, requestId: typeof raw.request_id === 'string' ? raw.request_id : '',
    deadlineMs: typeof raw.deadline_ms === 'number' ? raw.deadline_ms : 0, priority: typeof raw.priority === 'string' ? raw.priority : '', mode: image ? 'image' : 'text',
    system: typeof raw.system === 'string' ? raw.system.trim() : '',
    schema: raw.schema && typeof raw.schema === 'object' && !Array.isArray(raw.schema) ? raw.schema as Record<string, unknown> : null,
    images: Array.isArray(raw.images) ? (raw.images as string[]).slice() : [],
    aspect: typeof raw.aspect_ratio === 'string' ? raw.aspect_ratio : '',
    resolution: raw.resolution === '2K' ? '2K' : '1K',
    background: raw.background === 'opaque' || raw.background === 'transparent' ? raw.background : 'auto',
  };
}

// ---- phase 3: the picture settings, the size check ----

/** A ratio in an option's words ("16:9", "Landscape (16:9)", "16 : 9"), as width over height; null when it names none. */
export function ratioOf(text: string): number | null {
  const found = /(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)/i.exec(text);
  if (!found) return null;
  const width = Number(found[1]);
  const height = Number(found[2]);
  return width > 0 && height > 0 ? width / height : null;
}
export const isAutoOption = (text: string) => /^\s*auto\b/i.test(text);
/**
 * The Aspect ratio option for an asked ratio, from the options the page offers (plan 3 item 2): the same ratio, else the
 * nearest one (by the log of the ratio, so 16:9 and 9:16 are as far from 1:1), `nearest` set. Nothing asked: Auto when
 * offered. Null when no option names a ratio.
 */
export function matchAspect(asked: string, offered: readonly string[]): { label: string; nearest: boolean } | null {
  if (!asked) { const auto = offered.find(isAutoOption); return auto ? { label: auto, nearest: false } : null; }
  const want = ratioOf(asked);
  const ratios = offered.map(label => ({ label, ratio: isAutoOption(label) ? null : ratioOf(label) })).filter((item): item is { label: string; ratio: number } => item.ratio !== null);
  if (want === null || !ratios.length) return null;
  const distance = (ratio: number) => Math.abs(Math.log(ratio) - Math.log(want));
  const best = ratios.reduce((a, b) => (distance(b.ratio) < distance(a.ratio) ? b : a));
  return { label: best.label, nearest: distance(best.ratio) > 1e-6 };
}
/** The resolution a request may have: 2K only on Nano Banana 3 (plan 3 item 2); any other asks 1K, noted. */
export const resolutionFor = (asked: '1K' | '2K', model: string): { want: '1K' | '2K'; noted: string } =>
  asked === '2K' && model !== AI_IMAGE_MODEL ? { want: '1K', noted: 'resolution:2K->1K' } : { want: asked, noted: '' };
const kOf = (text: string) => { const found = /(\d+(?:\.\d+)?)\s*k\b/i.exec(text); return found ? Number(found[1]) : null; };
/** The Resolution option for 1K or 2K: the one that names it, else the next one up, else the largest (`nearest`). */
export function matchResolution(want: '1K' | '2K', offered: readonly string[]): { label: string; nearest: boolean } | null {
  const size = want === '2K' ? 2 : 1;
  const known = offered.map(label => ({ label, k: kOf(label) })).filter((item): item is { label: string; k: number } => item.k !== null).sort((a, b) => a.k - b.k);
  if (!known.length) return null;
  const exact = known.find(item => item.k === size);
  if (exact) return { label: exact.label, nearest: false };
  return { label: (known.find(item => item.k > size) ?? known.at(-1)!).label, nearest: true };
}
/** Two settings' words say the same: the same text (case and spaces aside), the same ratio, or the same K. */
export function sameSetting(a: string, b: string): boolean {
  const plain = (text: string) => text.replace(/\s+/g, '').toLowerCase();
  if (plain(a) === plain(b)) return true;
  if (isAutoOption(a) || isAutoOption(b)) return isAutoOption(a) && isAutoOption(b);
  const ra = ratioOf(a);
  const rb = ratioOf(b);
  if (ra !== null && rb !== null) return Math.abs(ra - rb) < 1e-6;
  const ka = kOf(a);
  return ka !== null && ka === kOf(b);
}
/** The long side a picture of this resolution has at least; a smaller one is a preview (plan 3 item 5). */
export const longSideFor = (resolution: '1K' | '2K') => (resolution === '2K' ? 2_048 : 1_024);
export const isPreview = (size: readonly [number, number], resolution: '1K' | '2K') => Math.max(size[0], size[1]) < longSideFor(resolution);
/** The saved path in a download report (downloads.ts: "Downloaded <path> (<bytes> bytes)"), or ''. */
export const downloadedPath = (report: string) => /^Downloaded (.+) \((\d+) bytes\)$/m.exec(report)?.[1] ?? '';

// ---- phase 2: System instructions, Structured outputs, the JSON read ----

/** The schema as the dialog gets it: indented JSON, the caller's key order kept (propertyOrdering means it). */
export const schemaText = (schema: Record<string, unknown>) => JSON.stringify(schema, null, 2);
/** The schema asked for in words, after the prompt, when it is not set in the dialog (`schema:in-prompt`). */
export const schemaInPrompt = (schema: Record<string, unknown>) => `Answer with one JSON object that matches this JSON schema, and nothing else:\n\n${schemaText(schema)}`;
/** FNV-1a of the schema's text: the dialog is opened only when this differs from what was last saved on that tab (2.4). */
export function schemaHash(schema: Record<string, unknown>): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(schema)) { hash ^= char.codePointAt(0) ?? 0; hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(16).padStart(8, '0');
}
/** The System instructions card's subtitle while the field is empty (seen live 2026-12-15). */
export const AI_SYSTEM_PLACEHOLDER = /^optional tone and style instructions\b/i;
/** The saved-instruction picker of the System instructions panel while no saved instruction is chosen ("+ Create new instruction", fixture aistudio-system-open.html). */
export const AI_SYSTEM_NEW_ENTRY = /^\W*(create new instruction|new instruction|none)\W*$/i;
/** System text as it is compared: line ends and trailing spaces aside. */
export const systemSame = (shown: string, want: string) => shown.replace(/\r\n/g, '\n').trim() === want.replace(/\r\n/g, '\n').trim();

/**
 * The JSON a structured answer holds, or null: the whole text, else a fenced block, else the first balanced `{…}` or
 * `[…]` that parses. Strings are walked, so a brace inside one does not end the object.
 */
export function firstJson(text: string): unknown {
  const tryParse = (value: string): { ok: true; value: unknown } | null => { try { return { ok: true, value: JSON.parse(value) }; } catch { return null; } };
  const whole = tryParse(text.trim());
  if (whole) return whole.value;
  const fence = /```(?:json)?[ \t]*\n([\s\S]*?)\n?```/i.exec(text);
  if (fence) { const inner = tryParse(fence[1]!.trim()); if (inner) return inner.value; }
  for (let start = 0; start < text.length; start += 1) {
    const open = text[start];
    if (open !== '{' && open !== '[') continue;
    let depth = 0;
    let inString = false;
    for (let at = start; at < text.length; at += 1) {
      const char = text[at];
      if (inString) { if (char === '\\') at += 1; else if (char === '"') inString = false; continue; }
      if (char === '"') inString = true;
      else if (char === '{' || char === '[') depth += 1;
      else if (char === '}' || char === ']') {
        depth -= 1;
        if (depth === 0) { const found = tryParse(text.slice(start, at + 1)); if (found) return found.value; break; }
      }
    }
  }
  return null;
}

/** Notes that say the page may have changed: three requests in a row with one shows as drift in aistudio_status. */
export const AI_DEGRADED_NOTES: ReadonlySet<string> = new Set(['system:in-prompt', 'json:unread', 'footer:absent', 'response:fallback-selector', 'temp:unavailable', 'temp:leaked', 'copy:mismatch', 'thinking:absent', 'thinking:not-applied', 'search:absent', 'answer:stalled',
  'aspect:not-applied', 'resolution:not-applied', 'background:not-applied', 'output:not-applied', 'attach:unconfirmed', 'picture:small']);

/** The tools a request switches off when they are on (2.6, the settleTools rule): every one but Search, which is set per request. */
export const AI_OFF_TOOLS: readonly RegExp[] = [/^code execution$/i, /^browse the url context$/i, /^grounding with google maps$/i, /^function calling$/i, /^image search$/i];
export const AI_SEARCH_SWITCH = /^grounding with google search$/i;
/** Structured outputs: on with a schema, off without one (2.5), set on every request like Search. */
export const AI_STRUCTURED_SWITCH = /^structured outputs?$/i;
export const toolSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'tool';

/** What a notice on the page means, or null: a rate limit (`quota`, with `retry_at` when it names a time), a blocked answer (`refused`), or any other error. */
export function classifyAiNotice(notice: string, answer = '', now = Date.now()): { code: 'quota' | 'refused' | 'failed'; message: string; retryAt?: string } | null {
  const text = notice.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (/quota|rate limit|resource.?exhausted|too many requests|reached .*limit|exceeded .*limit|try again later/i.test(text)) {
    const retryAt = retryAtOf(text, now);
    return { code: 'quota', message: `AI Studio says: ${text.slice(0, 200)}`, ...(retryAt ? { retryAt } : {}) };
  }
  if (/blocked|safety|prohibited|recitation|content (was )?(not permitted|filtered)/i.test(text)) return { code: 'refused', message: `AI Studio blocked the answer: ${text.slice(0, 200)}` };
  return answer.trim() ? null : { code: 'failed', message: `AI Studio showed an error: ${text.slice(0, 200)}` };
}

/** Text compared for the copy check: no whitespace, no Markdown marks, no fence lines (the DOM may not know a block's language), no case. */
const markless = (text: string) => text.replace(/^[ \t]*(```|~~~)[^\n]*$/gm, '').replace(/[\s*_`#>|~\\[\]()!-]+/g, '').toLowerCase();
/**
 * The answer inside what "Copy as Markdown" copied (UNVERIFIED: the whole prompt, or the turn), checked against the
 * DOM's own reading: the shortest tail of the copy, cut at a line start, that says exactly what the DOM says (Markdown
 * marks and spaces aside). '' when none does: the copy is then not used (never a wrong text).
 */
export function markdownTail(copied: string, domText: string): string {
  const want = markless(domText);
  if (!want) return '';
  const text = copied.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  if (markless(text) === want) return text.trim();
  for (let at = text.lastIndexOf('\n'); at > 0; at = text.lastIndexOf('\n', at - 1)) {
    const tail = markless(text.slice(at + 1));
    if (tail === want) return text.slice(at + 1).trim();
    if (tail.length > want.length) break;
  }
  return '';
}
