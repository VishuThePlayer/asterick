/** Pure rules of the x_compose tool: where it may work, what it may touch, and what the composer should say. */

export type ComposeMode = 'post' | 'reply' | 'quote';

export type ComposeArgs = {
  text: string;
  mode: ComposeMode;
  inReplyTo: string;
  quoteUrl: string;
  gifQuery: string;
  /** Set only by Asterick's autopilot: which channel is acting. Without it no send or schedule control is ever pressed. */
  autopilot: '' | 'posts' | 'replies';
  /** When X should publish the post, in ms since the epoch; null unless scheduling. */
  scheduleAt: number | null;
  /** `post` asks the posts autopilot to press Post at once (the user's decision, 2026-12-12). */
  press: '' | 'post';
  /** A picture or GIF of his own to attach (a screenshot of his app, a Vider render); null for none. */
  media: ComposeMedia | null;
};

export type ComposeMedia = { name: string; mime: string; base64: string };

/** What X takes on a post: pictures up to 5 MB, a GIF up to 15 MB. */
const MEDIA_LIMITS: Record<string, number> = { 'image/png': 5, 'image/jpeg': 5, 'image/webp': 5, 'image/gif': 15 };

/** The file to attach, or why it cannot be. Nothing to attach is not an error. */
export function parseMedia(raw: unknown): ComposeMedia | null | string {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object') return 'media must be { name, mime, base64 }.';
  const { name, mime, base64 } = raw as Record<string, unknown>;
  if (typeof name !== 'string' || typeof mime !== 'string' || typeof base64 !== 'string' || !base64) return 'media must be { name, mime, base64 }.';
  const limit = MEDIA_LIMITS[mime];
  if (!limit) return `media of type ${mime} cannot be attached; PNG, JPEG, WebP and GIF can.`;
  const bytes = Math.floor((base64.length * 3) / 4);
  if (bytes > limit * 1024 * 1024) return `media is ${Math.round(bytes / 1024)} KB, over X's ${limit} MB limit for ${mime}.`;
  return { name: name.replace(/[\\/]/g, '_').slice(0, 80) || 'media', mime, base64 };
}

/** Accessible names of the controls that send something. x_compose never touches one. */
export const SEND_CONTROL = /^(post|post all|reply|send|tweet)$/i;

export const isSendControl = (name: string) => SEND_CONTROL.test(name.replace(/\s+/g, ' ').trim());

/** The only pages x_compose works on: X's composer and its intent links. */
export const isComposerUrl = (url: string) => /^https:\/\/(www\.)?(x|twitter)\.com\/(compose\/(post|tweet)|intent\/(post|tweet))(\?|$|#)/.test(url);

/** Controls that schedule a post. Like the send controls, x_compose touches them only under a grant. */
export const SCHEDULE_CONTROL = /^(schedule|schedule post|confirm|update|update schedule)$/i;

export const isScheduleControl = (name: string) => SCHEDULE_CONTROL.test(name.replace(/\s+/g, ' ').trim());

/** A post is scheduled at least this far ahead, so the user can cancel it from X's scheduled list. */
export const MIN_LEAD_MS = 60 * 60_000;

/** Who may use the autopilot grants: Asterick's own caller names, never an outside caller. */
export const AUTOPILOT_CALLERS: ReadonlySet<string> = new Set(['caller:asterick', 'caller:asterick-auto']);

/** The one caller that may press Post: Asterick's background caller, which runs the posts autopilot and Post now. */
export const POST_CALLER = 'caller:asterick-auto';

/**
 * The one exception to "x_compose never presses a send control", and what it lets through:
 * - `schedule`: the Schedule buttons, for a post whose time is at least 60 minutes ahead;
 * - `reply`: the Reply button, for an autopilot reply to a known post;
 * - `post`: the Post button, for an original or a quote the posts autopilot sends at once, and only for
 *   `POST_CALLER` with `press: "post"`.
 * Send, Tweet and Post all are never granted.
 */
export type Grant =
  | { kind: 'schedule'; at: number; allows: RegExp }
  | { kind: 'reply'; allows: RegExp }
  | { kind: 'post'; allows: RegExp };

const SCHEDULE_ALLOWS = /^(schedule post|schedule)$/i;
const REPLY_ALLOWS = /^reply$/i;
const POST_ALLOWS = /^post$/i;

/** The grant a call has earned, or why it has none. A call without `autopilot` earns nothing and is not an error. */
export function grantFor(args: Pick<ComposeArgs, 'mode' | 'autopilot' | 'scheduleAt' | 'inReplyTo' | 'press'>, caller: string, now: number): Grant | null | string {
  if (args.autopilot === '' && args.scheduleAt === null && args.press === '') return null;
  if (!AUTOPILOT_CALLERS.has(caller)) return 'Refused: only Asterick may schedule or send for the autopilot.';
  if (args.press === 'post') {
    if (caller !== POST_CALLER) return 'Refused: only the posts autopilot may press Post.';
    if (args.autopilot !== 'posts') return 'Refused: press "post" needs autopilot "posts".';
    if (args.mode === 'reply') return 'Refused: the posts autopilot posts originals and quotes, never replies.';
    if (args.scheduleAt !== null) return 'Refused: a post is either scheduled or posted now, not both.';
    return { kind: 'post', allows: POST_ALLOWS };
  }
  if (args.autopilot === 'posts') {
    if (args.mode === 'reply') return 'Refused: the posts autopilot schedules originals and quotes, never replies.';
    if (args.scheduleAt === null) return 'Refused: the posts autopilot only schedules; it needs schedule_at.';
    if (args.scheduleAt < now + MIN_LEAD_MS) return 'Refused: a post must be scheduled at least 60 minutes ahead.';
    if (args.scheduleAt % (15 * 60_000) !== 0) return 'Refused: schedule_at must fall on a 15-minute mark, which is how X lists times.';
    return { kind: 'schedule', at: args.scheduleAt, allows: SCHEDULE_ALLOWS };
  }
  if (args.autopilot === 'replies') {
    if (args.mode !== 'reply' || !/^\d+$/.test(args.inReplyTo)) return 'Refused: the replies autopilot only answers a known post.';
    if (args.scheduleAt !== null) return 'Refused: replies cannot be scheduled.';
    return { kind: 'reply', allows: REPLY_ALLOWS };
  }
  return 'Refused: schedule_at needs autopilot "posts".';
}

const INTENT = 'https://x.com/intent/post';

/** The intent link that opens the composer with the post already written. Null when the mode lacks its target. */
export function composeUrl(args: Pick<ComposeArgs, 'text' | 'mode' | 'inReplyTo' | 'quoteUrl'>): string | null {
  const params = new URLSearchParams({ text: args.text });
  if (args.mode === 'reply') {
    if (!/^\d+$/.test(args.inReplyTo)) return null;
    params.set('in_reply_to', args.inReplyTo);
  }
  if (args.mode === 'quote') {
    if (!/^https:\/\/(www\.)?(x|twitter)\.com\//.test(args.quoteUrl)) return null;
    params.set('url', args.quoteUrl);
  }
  return `${INTENT}?${params}`;
}

const squash = (value: string) => value.replace(/\s+/g, ' ').trim();

/** What the composer should hold. X adds the quoted post's link after the text. */
export const expectedComposerText = (args: Pick<ComposeArgs, 'text' | 'mode' | 'quoteUrl'>) =>
  args.mode === 'quote' ? `${args.text}\n${args.quoteUrl}` : args.text;

/** Whether the composer shows the post, ignoring the spacing X normalises. */
export function composerHolds(actual: string, args: Pick<ComposeArgs, 'text' | 'mode' | 'quoteUrl'>): boolean {
  const shown = squash(actual);
  return shown === squash(args.text) || shown === squash(expectedComposerText(args));
}

/** The validated arguments with the intent link to open, or what is wrong with them. */
export function parseComposeArgs(raw: Record<string, unknown>): (ComposeArgs & { url: string }) | string {
  const text = typeof raw.text === 'string' ? raw.text : '';
  if (!text.trim()) return 'x_compose needs the text of the post.';
  const mode = raw.mode === 'reply' || raw.mode === 'quote' ? raw.mode : 'post';
  const pick = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string).trim() : '');
  const autopilot = raw.autopilot === 'posts' || raw.autopilot === 'replies' ? raw.autopilot : '';
  const when = typeof raw.schedule_at === 'string' ? Date.parse(raw.schedule_at) : NaN;
  const scheduleAt = Number.isFinite(when) ? when : null;
  if (raw.schedule_at !== undefined && scheduleAt === null) return 'schedule_at must be an ISO date and time.';
  const press = raw.press === 'post' ? 'post' : '';
  const media = parseMedia(raw.media);
  if (typeof media === 'string') return media;
  if (media && pick('gif_query')) return 'A post carries a GIF from X\'s search or a file of its own, not both.';
  const parsed = { text, mode, inReplyTo: pick('in_reply_to'), quoteUrl: pick('quote_url'), gifQuery: pick('gif_query'), autopilot, scheduleAt, press, media } satisfies ComposeArgs;
  const url = composeUrl(parsed);
  return url ? { ...parsed, url } : `A ${mode} needs ${mode === 'reply' ? 'in_reply_to (a post id)' : 'quote_url (an x.com post link)'}.`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** What X's scheduler calls the pieces of a moment, in the browser's own time zone (the one X shows). */
export function schedulerLabels(at: number) {
  const date = new Date(at);
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const time = `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
  const month = MONTHS[date.getMonth()]!;
  const day = DAYS[date.getDay()]!;
  return {
    /** The calendar's day button: "Sunday, January 3, 2027". */
    day: `${day}, ${month} ${date.getDate()}, ${date.getFullYear()}`,
    /** The calendar's heading: "January 2027". */
    month: `${month} ${date.getFullYear()}`,
    monthIndex: date.getFullYear() * 12 + date.getMonth(),
    /** The time list's button: "10:15 AM". */
    time,
    /** What the composer says once the time is set: "Will send on Sun, Jan 3, 2027 at 10:15 AM". */
    chip: `Will send on ${day.slice(0, 3)}, ${month.slice(0, 3)} ${date.getDate()}, ${date.getFullYear()} at ${time}`,
  };
}

/** The month of the calendar heading "January 2027" as the same index schedulerLabels gives, or null. */
export function monthIndexOf(heading: string): number | null {
  const found = /^([A-Za-z]+)\s+(\d{4})$/.exec(heading.replace(/\s+/g, ' ').trim());
  const month = found ? MONTHS.indexOf(found[1]!) : -1;
  return found && month >= 0 ? Number(found[2]) * 12 + month : null;
}

/** Whether the composer's "Will send on ..." line says the moment asked for (spacing and case aside). */
export const chipSays = (shown: string, at: number) => squash(shown).toLowerCase() === squash(schedulerLabels(at).chip).toLowerCase();
