// X search without a tab: one credentialed request to the SearchTimeline operation the x.com web app itself calls when he
// searches, made in the background with his own session. Read-only. This relies on X's undocumented endpoint, so it can
// break whenever X changes its bundle, and it carries the account risk of any automated use of the site.
//
// Nothing about the operation is hard-coded: the operation id and its feature switches are read from the site's own
// JavaScript at run time, and read again after a 400 or 404. The public web-app token and the csrf cookie are used
// the way the page uses them and are never logged or stored.

import { browser } from 'wxt/browser';
import { countFrom, createdAtFromId, type XPost } from './x-html';

export type SearchPost = XPost & { author_followers: number | null; video_duration: string | null; replied_to_handle: string | null; replied_to_id: string | null };
export type SearchPage = { posts: SearchPost[]; cursor: string | null };
export type Operation = { queryId: string; features: string[] };
export type Discovery = { bearer: string; operation: Operation; at: number };

const PAGE_SIZE = 20;
const MAX_PAGES = 10;
const DISCOVERY_TTL_MS = 6 * 3_600_000;
const SCRIPTS_TRIED = 24;

// ---- discovery, from the site's own JavaScript ----

/** The script files the x.com shell loads. */
export function scriptUrls(html: string): string[] {
  const found = [...html.matchAll(/<script\b[^>]*?\bsrc="(https:\/\/abs\.twimg\.com\/[^"]+\.js)"/g)].map(m => m[1]!);
  return [...new Set(found)];
}

/** The web app's public bearer token, as it appears in the bundle. */
export function findBearer(js: string): string | null {
  return js.match(/AAAAAAAAAAAAAAAAAAAAA[A-Za-z0-9%]{30,}/)?.[0] ?? null;
}

/** The id and the feature switches of a named GraphQL operation in a bundle. */
export function findOperation(js: string, name: string): Operation | null {
  const at = js.indexOf(`operationName:"${name}"`);
  if (at < 0) return null;
  const head = js.slice(Math.max(0, at - 120), at + 4_000);
  const queryId = head.match(/queryId:"([\w-]+)",operationName:"/)?.[1];
  if (!queryId) return null;
  const list = head.slice(head.indexOf(`operationName:"${name}"`)).match(/featureSwitches:\[([^\]]*)\]/)?.[1] ?? '';
  const features = [...list.matchAll(/"([\w]+)"/g)].map(m => m[1]!);
  return { queryId, features };
}

// ---- the request ----

export const searchVariables = (query: string, mode: 'latest' | 'top', count: number, cursor: string | null) => ({
  rawQuery: query, count, querySource: 'typed_query', product: mode === 'top' ? 'Top' : 'Latest', ...(cursor ? { cursor } : {}),
});

/** The switches the operation lists, all on: the page sends the values it computes, and the operation only needs the names. */
export const featureValues = (names: string[]) => Object.fromEntries(names.map(name => [name, true]));

export function searchUrl(operation: Operation, query: string, mode: 'latest' | 'top', count: number, cursor: string | null): string {
  const params = new URLSearchParams({
    variables: JSON.stringify(searchVariables(query, mode, count, cursor)),
    features: JSON.stringify(featureValues(operation.features)),
  });
  return `https://x.com/i/api/graphql/${operation.queryId}/SearchTimeline?${params}`;
}

// ---- the response ----

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const TWITTER_DATE = /^\w{3} \w{3} \d{2} \d{2}:\d{2}:\d{2} \+0000 \d{4}$/;

function postFrom(result: Json | undefined): SearchPost | null {
  const tweet: Json | undefined = result?.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
  const legacy: Json | undefined = tweet?.legacy;
  const id = String(tweet?.rest_id ?? '');
  if (!legacy || !/^\d+$/.test(id)) return null;
  const user: Json = tweet!.core?.user_results?.result ?? {};
  const handle: string = user.core?.screen_name ?? user.legacy?.screen_name ?? '';
  if (!handle) return null;
  const long: string | undefined = tweet!.note_tweet?.note_tweet_results?.result?.text;
  const media: Json[] = legacy.extended_entities?.media ?? legacy.entities?.media ?? [];
  const kinds = new Set(media.map(item => item.type));
  const media_type: SearchPost['media_type'] = kinds.has('animated_gif') ? 'gif' : kinds.has('video') ? 'video' : kinds.has('photo') ? 'image'
    : tweet!.card ? 'card' : 'none';
  const durationMs: number | undefined = media.find(item => item.video_info?.duration_millis)?.video_info.duration_millis;
  const quoted: Json | undefined = tweet!.quoted_status_result?.result?.tweet ?? tweet!.quoted_status_result?.result;
  const quotedUser: Json = quoted?.core?.user_results?.result ?? {};
  const followers = user.legacy?.followers_count ?? user.relationship_counts?.followers ?? null;
  const views = tweet!.views?.count;
  const created = typeof legacy.created_at === 'string' && TWITTER_DATE.test(legacy.created_at) ? new Date(legacy.created_at.replace(' +0000', ' UTC')).toISOString() : null;
  const text: string = long ?? legacy.full_text ?? '';
  return {
    id, url: `https://x.com/${handle}/status/${id}`, handle,
    author: user.core?.name ?? user.legacy?.name ?? '',
    created_at: created ?? createdAtFromId(id),
    text: text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
    replies: legacy.reply_count ?? null, reposts: legacy.retweet_count ?? null, likes: legacy.favorite_count ?? null,
    bookmarks: legacy.bookmark_count ?? null, views: views === undefined ? null : countFrom(String(views)),
    media_type, has_link: (legacy.entities?.urls ?? []).some((item: Json) => !/^https?:\/\/(x|twitter)\.com\//.test(item.expanded_url ?? '')) || media_type === 'card',
    is_pinned: false, is_repost: Boolean(legacy.retweeted_status_result), reposted_by: null,
    is_reply: Boolean(legacy.in_reply_to_status_id_str), quoted_id: quoted?.rest_id ?? legacy.quoted_status_id_str ?? null, is_ad: false,
    images: media.filter(item => item.type === 'photo').map(item => String(item.media_url_https)),
    quoted_handle: quotedUser.core?.screen_name ?? quotedUser.legacy?.screen_name ?? null,
    quoted_text: quoted?.legacy?.full_text ?? null, quoted_images: [],
    avatar: user.avatar?.image_url ?? user.legacy?.profile_image_url_https ?? null,
    verified: typeof user.is_blue_verified === 'boolean' ? user.is_blue_verified || Boolean(user.legacy?.verified) : null,
    author_followers: typeof followers === 'number' ? followers : null,
    video_duration: durationMs ? `${Math.floor(durationMs / 60_000)}:${String(Math.round((durationMs % 60_000) / 1000)).padStart(2, '0')}` : null,
    replied_to_handle: legacy.in_reply_to_screen_name ?? null, replied_to_id: legacy.in_reply_to_status_id_str ?? null,
  };
}

/** The posts and the next-page cursor in one SearchTimeline answer. */
export function parseSearchResponse(body: unknown): SearchPage {
  const instructions: Json[] = (body as Json)?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions ?? [];
  const posts = new Map<string, SearchPost>();
  let cursor: string | null = null;
  for (const instruction of instructions) {
    const entries: Json[] = instruction.entries ?? (instruction.entry ? [instruction.entry] : []);
    for (const entry of entries) {
      const content: Json = entry.content ?? {};
      if (content.cursorType === 'Bottom') cursor = content.value ?? cursor;
      const post = postFrom(content.itemContent?.tweet_results?.result);
      if (post && !posts.has(post.id)) posts.set(post.id, post);
    }
  }
  return { posts: [...posts.values()], cursor };
}

// ---- running it ----

/** Why a search could not be read; `wall` is X refusing the session, which the caller backs off from. */
export class SearchFailure extends Error {
  constructor(message: string, readonly wall: boolean, readonly stale = false) { super(message); }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let discovery: Discovery | null = null;

async function discover(): Promise<Discovery> {
  const shell = await fetch('https://x.com/home', { credentials: 'include', headers: { accept: 'text/html' } });
  if (shell.status !== 200) throw new SearchFailure(`x.com answered ${shell.status}`, shell.status === 401 || shell.status === 403);
  const urls = scriptUrls(await shell.text());
  let bearer: string | null = null;
  let operation: Operation | null = null;
  for (const url of urls.slice(0, SCRIPTS_TRIED)) {
    if (bearer && operation) break;
    try {
      const js = await (await fetch(url)).text();
      bearer ??= findBearer(js);
      operation ??= findOperation(js, 'SearchTimeline');
    } catch { /* a script that does not load is skipped */ }
  }
  if (!bearer || !operation) throw new SearchFailure(`could not find ${!bearer ? 'the web token' : 'the SearchTimeline operation'} in x.com's scripts`, false, true);
  return { bearer, operation, at: Date.now() };
}

async function csrfToken(): Promise<string> {
  const cookie = await browser.cookies.get({ url: 'https://x.com', name: 'ct0' });
  if (!cookie?.value) throw new SearchFailure('X shows a login wall: not signed in to x.com in this browser (login)', true);
  return cookie.value;
}

async function fetchPage(known: Discovery, query: string, mode: 'latest' | 'top', cursor: string | null): Promise<SearchPage> {
  const response = await fetch(searchUrl(known.operation, query, mode, PAGE_SIZE, cursor), {
    credentials: 'include',
    headers: {
      authorization: `Bearer ${known.bearer}`, 'x-csrf-token': await csrfToken(), 'x-twitter-active-user': 'yes',
      'x-twitter-auth-type': 'OAuth2Session', 'x-twitter-client-language': 'en', accept: '*/*',
    },
  });
  if (response.status === 400 || response.status === 404) throw new SearchFailure(`X answered ${response.status} to the search`, false, true);
  if (response.status === 401 || response.status === 403) throw new SearchFailure(`X refused the session (${response.status}): login wall`, true);
  if (response.status === 429) throw new SearchFailure('X rate limit exceeded (429)', true);
  if (response.status !== 200) throw new SearchFailure(`X answered ${response.status} to the search`, false);
  return parseSearchResponse(await response.json());
}

export type SearchResult = { page: string; captured_at: string; profile_followers: null; stopped_by_wall: boolean; via: 'web'; posts: SearchPost[] };

/** Runs a search and pages through it until `max` posts. Operation details are read again once if X says they changed. */
export async function searchViaWeb(query: string, mode: 'latest' | 'top', max: number): Promise<SearchResult> {
  const posts = new Map<string, SearchPost>();
  let refreshed = false;
  let cursor: string | null = null;
  for (let pages = 0; pages < MAX_PAGES && posts.size < max; pages += 1) {
    if (!discovery || Date.now() - discovery.at > DISCOVERY_TTL_MS) discovery = await discover();
    let page: SearchPage;
    try {
      page = await fetchPage(discovery, query, mode, cursor);
    } catch (error) {
      if (error instanceof SearchFailure && error.stale && !refreshed) { refreshed = true; discovery = null; pages -= 1; continue; }
      throw error;
    }
    const before = posts.size;
    for (const post of page.posts) if (!posts.has(post.id)) posts.set(post.id, post);
    cursor = page.cursor;
    if (!cursor || posts.size === before) break;
    if (posts.size < max) await sleep(1500 + Math.random() * 1500);
  }
  return {
    page: `https://x.com/search?q=${encodeURIComponent(query)}&f=${mode === 'top' ? 'top' : 'live'}`,
    captured_at: new Date().toISOString(), profile_followers: null, stopped_by_wall: false, via: 'web',
    posts: [...posts.values()].filter(post => !post.is_ad).slice(0, max),
  };
}

/** Forgets what was discovered, so the next search reads the site's scripts again. */
export const forgetDiscovery = () => { discovery = null; };
