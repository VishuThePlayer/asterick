// Tab-free read of an X profile: x.com renders a profile's posts on the server, so one credentialed GET of the
// page carries them. Read-only. Every failure returns null so the caller falls back to the page reader.

const TWITTER_EPOCH_MS = 1288834974657n;
const RESERVED_PATHS = new Set(['home', 'search', 'explore', 'notifications', 'messages', 'i', 'settings', 'compose', 'intent', 'hashtag']);

export type XPost = {
  id: string; url: string; handle: string; author: string; created_at: string | null; text: string;
  replies: number | null; reposts: number | null; likes: number | null; bookmarks: number | null; views: number | null;
  media_type: 'none' | 'image' | 'video' | 'gif' | 'card'; has_link: boolean; is_pinned: boolean; is_repost: boolean;
  reposted_by: string | null; is_reply: boolean; quoted_id: string | null; is_ad: boolean;
  /** The post's own pictures (pbs.twimg.com/media), so a reader can describe them. */
  images: string[];
  /** The quoted post as the embedded copy shows it; null when the page did not carry it. */
  quoted_handle: string | null; quoted_text: string | null; quoted_images: string[];
  /** The author's picture (pbs.twimg.com/profile_images) and verified mark; null when the markup did not carry them. */
  avatar: string | null; verified: boolean | null;
};
export type XTimeline = { page: string; captured_at: string; profile_followers: number | null; stopped_by_wall: boolean; posts: XPost[] };

/** Why the last fast-path attempt fell back to the page reader; reported with the page result. */
let lastMiss: string | null = null;
export const fastPathMiss = () => lastMiss;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(value: string): string {
  return value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex?: string, dec?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    try { return String.fromCodePoint(code); } catch { return whole; }
  });
}

/** Same rules as `pageXTimeline`: "1,234", "1.2K", "3M"; the first number in the label. */
export function countFrom(label: string): number | null {
  const match = label.replace(/,/g, '').match(/^(\d+(?:\.\d+)?)\s*([KkMm])?/);
  if (!match) return null;
  const n = Number(match[1]);
  const unit = (match[2] ?? '').toLowerCase();
  return Math.round(unit === 'k' ? n * 1e3 : unit === 'm' ? n * 1e6 : n);
}

export function createdAtFromId(id: string): string | null {
  try { return new Date(Number((BigInt(id) >> 22n) + TWITTER_EPOCH_MS)).toISOString(); } catch { return null; }
}

export function profileTarget(url: string): { handle: string; withReplies: boolean } | null {
  const match = url.match(/^https:\/\/(?:www\.)?x\.com\/(\w{1,15})(\/with_replies)?\/?(?:[?#].*)?$/);
  if (!match || RESERVED_PATHS.has(match[1]!.toLowerCase())) return null;
  return { handle: match[1]!, withReplies: !!match[2] };
}

/** The element whose opening tag starts at `start`, through its matching close tag (tags of the same name are counted). */
function elementAt(html: string, start: number): string {
  const name = html.slice(start).match(/^<([a-z][a-z0-9]*)/i)?.[1];
  if (!name) return '';
  const tags = new RegExp(`<(/?)${name}(?=[\\s>/])[^>]*?(/?)>`, 'gi');
  tags.lastIndex = start;
  let depth = 0;
  for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
    if (tag[2]) continue;
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, tags.lastIndex);
  }
  return html.slice(start);
}

/** The element carrying `id="<id>"`, or an empty string. */
function elementById(html: string, id: string): string {
  const at = html.indexOf(`id="${id}"`);
  if (at < 0) return '';
  const open = html.lastIndexOf('<', at);
  return open < 0 ? '' : elementAt(html, open);
}

/** Removes every element whose opening tag contains `marker`, returning the html without them and the removed pieces. */
function cutElements(html: string, marker: string): { rest: string; cut: string[] } {
  const cut: string[] = [];
  let rest = html;
  for (let at = rest.indexOf(marker); at >= 0; at = rest.indexOf(marker)) {
    const open = rest.lastIndexOf('<', at);
    const piece = elementAt(rest, open);
    cut.push(piece);
    rest = rest.slice(0, open) + rest.slice(open + Math.max(piece.length, 1));
  }
  return { rest, cut };
}

const withoutScripts = (html: string) => html.replace(/<script\b[\s\S]*?<\/script>/gi, '');

/** Visible text: line breaks and emoji images kept, everything else flattened. */
function textOf(html: string): string {
  const flat = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<img\b[^>]*?\balt="([^"]*)"[^>]*>/gi, (_, alt: string) => (/^(Image|Video thumbnail)?$/.test(alt) ? '' : alt))
    .replace(/<[^>]+>/g, '');
  return decodeEntities(flat).trim();
}

/** Picture URLs on X's media host inside a piece of html, in page order and without repeats. */
export function mediaImages(html: string): string[] {
  const urls = [...html.matchAll(/<img\b[^>]*?\bsrc="(https:\/\/pbs\.twimg\.com\/media\/[^"]+)"/g)].map(m => decodeEntities(m[1]!));
  return [...new Set(urls)];
}

/** First-frame pictures of a post's video or GIF: a `poster` attribute or a thumbnail image on X's media host. */
export function videoPosters(html: string): string[] {
  const host = 'https:\\/\\/pbs\\.twimg\\.com\\/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\\/[^"]+';
  const urls = [...html.matchAll(new RegExp(`<(?:video|img)\\b[^>]*?\\b(?:poster|src)="(${host})"`, 'g'))].map(m => decodeEntities(m[1]!));
  return [...new Set(urls)];
}

/** The article's own profile picture, outside any quoted post. Best effort; selectors not checked live. */
export function avatarOf(own: string): string | null {
  const found = own.match(/<img\b[^>]*?\bsrc="(https:\/\/pbs\.twimg\.com\/profile_images\/[^"]+)"/);
  return found ? decodeEntities(found[1]!) : null;
}

/** True when the author block shows the verified mark; null when it does not say, since its absence proves nothing. */
export function verifiedOf(author: string): boolean | null {
  return /data-testid="icon-verified"|aria-label="[^"]*Verified/i.test(author) ? true : null;
}

/** What an embedded quoted post shows: its author, text and pictures. */
function quotedPost(frame: string | undefined): { handle: string | null; text: string | null; images: string[] } {
  if (!frame) return { handle: null, text: null, images: [] };
  const handle = frame.match(/data-href="\/([^/"]+)\/status\/\d+"/)?.[1] ?? null;
  const at = frame.search(/<div\b[^>]*\blang="/);
  const text = at >= 0 ? textOf(elementAt(frame, at)) : '';
  return { handle, text: text || null, images: mediaImages(frame) };
}

function parseArticle(raw: string): XPost | null {
  const permalink = raw.match(/data-href="\/([^/"]+)\/status\/(\d+)"/);
  if (!permalink) return null;
  const handle = permalink[1]!;
  const id = permalink[2]!;
  const prefix = raw.match(/id="([^"]+)-(?:author|text|counts)"/)?.[1];
  if (!prefix) return null;

  const timestamp = raw.match(new RegExp(`run\\("${prefix}-time",\\s*"formatRelativePastTimestamp",\\s*\\{"timestamp":(\\d+)`))?.[1];
  const html = withoutScripts(raw);
  // Quoted posts are embedded inside the article; take only the link out of them.
  const { rest: own, cut: quotes } = cutElements(html, 'data-slot="embedded-tweet-frame"');
  const quotedId = quotes[0]?.match(/\/status\/(\d+)/)?.[1] ?? null;
  const quoted = quotedPost(quotes[0]);

  const author = elementById(own, `${prefix}-author`);
  const displayName = textOf(author.match(/<div\b[^>]*\bdir="auto"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '');
  const textBlock = elementById(own, `${prefix}-text`);
  const attachments = elementById(own, `${prefix}-attachments`);
  const social = textOf(elementById(own, `${prefix}-social`));
  const counts = elementById(own, `${prefix}-counts`);

  const found: Record<string, number | null> = {};
  for (const [, label] of counts.matchAll(/\baria-label="([^"]*)"/g)) {
    const text = decodeEntities(label!);
    const kind = /repl(y|ies)\b/i.test(text) ? 'replies' : /repost/i.test(text) ? 'reposts'
      : /\blikes?\b/i.test(text) ? 'likes' : /bookmark/i.test(text) ? 'bookmarks' : /\bviews?\b/i.test(text) ? 'views' : null;
    const value = countFrom(text);
    if (kind && value !== null && found[kind] === undefined) found[kind] = value;
  }

  const media_type: XPost['media_type'] = /tweet_video\/|>\s*GIF\s*</.test(attachments) ? 'gif'
    : /<video\b|amplify_video_thumb|ext_tw_video_thumb|>\s*Play\s*</.test(attachments) ? 'video'
    : /pbs\.twimg\.com\/media\//.test(attachments) ? 'image'
    : /card_img/.test(attachments) ? 'card' : 'none';
  const repostLine = /\breposted$/i.test(social) ? social : null;

  return {
    id, url: `https://x.com/${handle}/status/${id}`, handle,
    author: displayName,
    created_at: timestamp ? new Date(Number(timestamp)).toISOString() : createdAtFromId(id),
    text: textOf(textBlock),
    replies: found.replies ?? null, reposts: found.reposts ?? null, likes: found.likes ?? null,
    bookmarks: found.bookmarks ?? null, views: found.views ?? null,
    media_type,
    has_link: /<a\b[^>]*\bhref="https?:/i.test(textBlock) || media_type === 'card',
    is_pinned: /(^|\n)Pinned(\n|$)/.test(social),
    is_repost: repostLine !== null,
    reposted_by: repostLine ? repostLine.replace(/\s*reposted$/i, '').trim() : null,
    is_reply: /Replying to/i.test(textOf(elementById(own, `${prefix}-reply`))),
    quoted_id: quotedId,
    images: [...new Set([...mediaImages(attachments), ...videoPosters(attachments)])],
    quoted_handle: quoted.handle, quoted_text: quoted.text, quoted_images: quoted.images,
    is_ad: textOf(elementById(own, `${prefix}-promoted`)) !== '',
    avatar: avatarOf(own), verified: verifiedOf(author),
  };
}

/** The profile header's "N Followers" link. */
function followersOf(html: string): number | null {
  for (const link of withoutScripts(html).matchAll(/<a\b[^>]*\bhref="\/[^"/]+\/(?:verified_)?followers"[^>]*>([\s\S]*?)<\/a>/g)) {
    const text = textOf(link[1]!);
    if (/Followers/i.test(text)) return countFrom(text);
  }
  return null;
}

/** Parses a profile page's server-rendered HTML. */
export function parseProfileHtml(html: string, page: string): XTimeline {
  const starts = [...html.matchAll(/role="article"/g)].map(m => m.index!);
  const posts = new Map<string, XPost>();
  starts.forEach((start, i) => {
    const post = parseArticle(html.slice(start, starts[i + 1] ?? html.length));
    if (post && !post.is_ad && !posts.has(post.id)) posts.set(post.id, post);
  });
  return {
    page,
    captured_at: new Date().toISOString(),
    profile_followers: followersOf(html),
    stopped_by_wall: false,
    posts: [...posts.values()],
  };
}

/** The error a `fast_only` read answers with when the tab-free read missed. */
export const fastOnlyFailure = (miss: string | null) => `fast path unavailable: ${miss ?? 'unknown reason'}`;

/** Reads a profile without opening a tab. Null means "use the page reader" (reason in `fastPathMiss()`). */
export async function readTimelineViaHtml(url: string, _scrolls: number): Promise<XTimeline | null> {
  lastMiss = null;
  if (!profileTarget(url)) { lastMiss = 'not a profile URL'; return null; }
  try {
    const response = await fetch(url, { credentials: 'include', headers: { accept: 'text/html' } });
    if (response.status !== 200) { lastMiss = `x.com answered ${response.status}`; return null; }
    if (/\/i\/flow\/|\/login/.test(new URL(response.url).pathname)) { lastMiss = 'redirected to a login page'; return null; }
    const html = await response.text();
    const timeline = parseProfileHtml(html, url);
    if (timeline.posts.length === 0) {
      const body = decodeEntities(withoutScripts(html).replace(/<[^>]+>/g, ' '));
      lastMiss = /Sign in to X|Log in to X/i.test(body) ? 'login wall'
        : /Something went wrong|Rate limit exceeded/i.test(body) ? 'error page' : 'no posts in the page HTML';
      return null;
    }
    return timeline;
  } catch (error) {
    lastMiss = error instanceof Error ? error.message : String(error);
    console.warn(`x_read_timeline fast path unavailable: ${lastMiss}`);
    return null;
  }
}
