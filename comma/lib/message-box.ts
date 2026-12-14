import { ASPECT_RATIOS, MAX_DEADLINE_MS, MIN_DEADLINE_MS, PARTIAL_SHAPES, PRIORITIES, THINKING_LEVELS } from './gemini-web-rules';
import { AI_BACKGROUNDS, AI_MODES, AI_RESOLUTIONS, AI_THINKING } from './aistudio-rules';
import { SNAPSHOT_OPENERS } from './aistudio-selectors';
import { AUTOPILOT_CALLERS, isComposerUrl } from './x-compose-rules';

/**
 * May this caller type or press keys into a message box (a chat composer, a reply or comment box)?
 * Only Asterick's autopilot, on X's own composer, where x_compose's grants apply. Everyone else must
 * go through x_compose, which fills the composer and leaves the sending to the user.
 */
export const messageBoxAllowed = (url: string, owner: string) => AUTOPILOT_CALLERS.has(owner) && isComposerUrl(url);

/** Argument names each tool understands besides the ones every call may carry; a name outside them is an error, not a silent no-op. */
// Exported for the contract tests: the jobs bridge and Relay are checked against these very lists (comma/known-args.json).
export const COMMON = new Set(['tab', 'client', 'inline', 'passive', 'runId']);
export const KNOWN: Record<string, string[]> = {
  key: ['keys', 'key', 'ref'],
  type: ['ref', 'text', 'clear', 'secret'],
  scroll: ['direction', 'amount', 'ref', 'x', 'y'],
  video_frames: ['ref', 'count', 'from', 'to', 'at'],
  download: ['url'],
  gemini_web: ['prompt', 'model', 'images', 'mode', 'keep_chat', 'user', 'pool', 'thinking', 'aspect_ratio', 'request_id', 'deadline_ms', 'canvas', 'priority', 'partials'],
  gemini_cancel: ['request_id'],
  gemini_models: ['refresh', 'user', 'pool'],
  gemini_status: [],
  gemini_health: ['refresh', 'user', 'pool'],
  gemini_forget: ['chat_id'],
  gemini_snapshot: [],
  gemini_reset: [],
  // AI Studio (docs/design/aistudio-swap-plan.md 6.1): all eleven listed now, so the contract is fixed; phase 0 builds
  // health, snapshot and models, the rest answer not_built. aistudio_snapshot takes `url` (an aistudio.google.com
  // page to open first) and `open` (one opener of the selector table), beyond the plan's empty list: the phase-0 probes
  // read pages and menus with them, running nothing.
  aistudio_chat: ['prompt', 'system', 'model', 'thinking', 'mode', 'images', 'search', 'schema', 'chat_id', 'keep_chat',
    'aspect_ratio', 'resolution', 'background', 'user', 'request_id', 'deadline_ms', 'priority', 'partials'],
  aistudio_cancel: ['request_id'],
  aistudio_models: ['refresh', 'user'],
  aistudio_status: [],
  aistudio_health: ['refresh', 'user'],
  aistudio_forget: ['chat_id'],
  aistudio_snapshot: ['url', 'open'],
  aistudio_reset: [],
  aistudio_build: ['prompt', 'app_id', 'images', 'user', 'request_id', 'deadline_ms'],
  aistudio_build_status: ['app_id', 'user'],
  aistudio_export: ['app_id', 'user', 'request_id'],
};
/** The two lists as the JSON checked in at comma/known-args.json and in Relay (`node scripts/known-args.mjs` writes both). */
// `values` are what gemini_web's own check (parseGeminiArgs) takes for the arguments with a fixed set;
// `aistudio_values` the same for the aistudio tools (aistudioArgsRefusal), where they differ (thinking has "off").
export const knownArgsJson = () => `${JSON.stringify({
  generated_by: 'comma/scripts/known-args.mjs from comma/lib/message-box.ts; do not edit',
  common: [...COMMON],
  known: KNOWN,
  values: { thinking: THINKING_LEVELS, aspect_ratio: ASPECT_RATIOS, mode: ['text', 'image'], priority: PRIORITIES, deadline_ms: [MIN_DEADLINE_MS, MAX_DEADLINE_MS], partials: PARTIAL_SHAPES },
  aistudio_values: { thinking: AI_THINKING, aspect_ratio: ASPECT_RATIOS, mode: AI_MODES, resolution: AI_RESOLUTIONS, background: AI_BACKGROUNDS, priority: PRIORITIES, deadline_ms: [MIN_DEADLINE_MS, MAX_DEADLINE_MS], partials: PARTIAL_SHAPES, open: SNAPSHOT_OPENERS },
}, null, 2)}\n`;
export function unknownArgs(tool: string, args: Record<string, unknown>): string | null {
  const known = KNOWN[tool];
  if (!known) return null;
  const extra = Object.keys(args).filter(name => !known.includes(name) && !COMMON.has(name));
  return extra.length ? `${tool} does not take ${extra.map(name => `"${name}"`).join(', ')}. It takes: ${known.join(', ')}.` : null;
}

/** Asterick's own UI on this machine: http://127.0.0.1:8790 or http://localhost:8790, nothing else. */
export function isOwnWorkbench(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.port === '8790';
  } catch {
    return false;
  }
}
