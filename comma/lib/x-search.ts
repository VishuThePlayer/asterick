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
export type Operation = { queryId: string; name: string; features: string[]; provided: string[] };
export type Discovery = { bearer: string; operation: Operation; at: number };

const PAGE_SIZE = 20;
const MAX_PAGES = 10;
const DISCOVERY_TTL_MS = 6 * 3_600_000;
const SCRIPTS_TRIED = 1_200;
const FETCH_AT_ONCE = 12;
const READ_PACING_MS = 30_000;
const OPERATION_NAMES = ['SearchByRawQuery', 'SearchTimeline'];

// ---- discovery, from the site's own JavaScript ----

/** The script files the x.com shell names: script tags, preloads, and the entry the inline loader points at. */
export function scriptUrls(html: string): string[] {
  const found = [...html.matchAll(/https:\/\/abs\.twimg\.com\/[\w./-]+\.js/g)].map(m => m[0]);
  return [...new Set(found)];
}

/** The scripts a bundle pulls in: static imports, dynamic imports and Vite's preload list, as absolute addresses. */
export function chunkRefs(js: string, from: string): string[] {
  const assets = from.replace(/[^/]*$/, '').replace(/assets\/$/, '') + 'assets/';
  const found = new Set<string>();
  for (const m of js.matchAll(/(?:\bfrom|\bimport\()\s*["`]\.\/([\w-]+\.js)["`]|["`]assets\/([\w-]+\.js)["`]/g)) found.add(assets + (m[1] ?? m[2]!));
  return [...found];
}

/** The web app's public bearer token, as it appears in the bundle. */
export function findBearer(js: string): string | null {
  return js.match(/AAAAAAAAAAAAAAAAAAAAA[A-Za-z0-9%]{30,}/)?.[0] ?? null;
}

/** The id and the inputs of a named GraphQL operation in a bundle, in the old inline form or the Relay form. */
export function findOperation(js: string, name: string): Operation | null {
  const legacy = js.indexOf(`operationName:"${name}"`);
  if (legacy >= 0) {
    const head = js.slice(Math.max(0, legacy - 120), legacy + 4_000);
    const queryId = head.match(/queryId:"([\w-]+)",operationName:"/)?.[1];
    if (!queryId) return null;
    const list = head.slice(head.indexOf(`operationName:"${name}"`)).match(/featureSwitches:\[([^\]]*)\]/)?.[1] ?? '';
    return { queryId, name, features: [...list.matchAll(/"([\w]+)"/g)].map(m => m[1]!), provided: [] };
  }
  const relay = js.match(new RegExp('params:\\{id:`([\\w-]+)`,metadata:\\{\\},name:`' + name + '`,operationKind:`query`([^]*?)\\}\\}\\}?'));
  if (!relay) return null;
  return { queryId: relay[1]!, name, features: [], provided: [...new Set((relay[2] ?? '').match(/__relay_internal__pv__\w+/g) ?? [])] };
}

// ---- the request ----

export const searchVariables = (query: string, mode: 'latest' | 'top', count: number, cursor: string | null) => ({
  rawQuery: query, count, querySource: 'typed_query', product: mode === 'top' ? 'Top' : 'Latest', ...(cursor ? { cursor } : {}),
});

/** The page's own switches are computed in the client; the viewer-is-signed-in one is on and the rest are left off. */
const providedValues = (names: string[]) => Object.fromEntries(names.map(name => [name, /isloggedin/.test(name)]));

/** The switches the operation lists, all on: the page sends the values it computes, and the operation only needs the names. */
export const featureValues = (names: string[]) => Object.fromEntries(names.map(name => [name, true]));

export function searchUrl(operation: Operation, query: string, mode: 'latest' | 'top', count: number, cursor: string | null): string {
  const variables = { ...searchVariables(query, mode, count, cursor), ...(operation.provided.length ? { withMediaGridTweet: false, ...providedValues(operation.provided) } : {}) };
  const params = new URLSearchParams({ variables: JSON.stringify(variables) });
  if (operation.features.length) params.set('features', JSON.stringify(featureValues(operation.features)));
  return `https://x.com/i/api/graphql/${operation.queryId}/${operation.name}?${params}`;
}

// ---- the response ----

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const TWITTER_DATE = /^\w{3} \w{3} \d{2} \d{2}:\d{2}:\d{2} \+0000 \d{4}$/;

function postFrom(result: Json | undefined): SearchPost | null {
  const tweet: Json | undefined = result?.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
  // X now sends counts, details and relationship_counts as groups; the older legacy block is read when it is still there.
  const legacy: Json = tweet?.legacy ?? {};
  const details: Json = tweet?.details ?? {};
  const counts: Json = tweet?.counts ?? legacy;
  const id = String(tweet?.rest_id ?? '');
  if (!(tweet?.legacy || tweet?.details) || !/^\d+$/.test(id)) return null;
  const user: Json = tweet!.core?.user_results?.result ?? {};
  const handle: string = user.core?.screen_name ?? user.legacy?.screen_name ?? '';
  if (!handle) return null;
  const note: Json | undefined = tweet!.note_tweet?.note_tweet_results?.result ?? tweet!.note_tweet;
  const long: string | undefined = typeof note?.text === 'string' ? note.text : undefined;
  const media: Json[] = tweet!.media_entities2 ?? legacy.extended_entities?.media ?? legacy.entities?.media ?? [];
  const kinds = new Set(media.map(item => item.type));
  const media_type: SearchPost['media_type'] = kinds.has('animated_gif') ? 'gif' : kinds.has('video') ? 'video' : kinds.has('photo') ? 'image'
    : tweet!.card ? 'card' : 'none';
  const durationMs: number | undefined = media.find(item => item.video_info?.duration_millis)?.video_info.duration_millis;
  const quoted: Json | undefined = tweet!.quoted_tweet_results?.result ?? tweet!.quoted_status_result?.result;
  const quotedPost: Json | undefined = quoted?.__typename === 'TweetWithVisibilityResults' ? quoted.tweet : quoted;
  const quotedUser: Json = quotedPost?.core?.user_results?.result ?? {};
  const followers = user.relationship_counts?.followers ?? user.legacy?.followers_count ?? null;
  const views = tweet!.views?.count;
  const createdAt: string | null = typeof details.created_at_ms === 'number' ? new Date(details.created_at_ms).toISOString()
    : typeof legacy.created_at === 'string' && TWITTER_DATE.test(legacy.created_at) ? new Date(legacy.created_at.replace(' +0000', ' UTC')).toISOString() : null;
  const text: string = long ?? details.full_text ?? legacy.full_text ?? '';
  const urls: Json[] = tweet!.url_entities ?? legacy.entities?.urls ?? [];
  const replyTo: Json | undefined = tweet!.reply_to_results;
  const repliedId: string | null = replyTo?.rest_id ?? replyTo?.result?.rest_id ?? legacy.in_reply_to_status_id_str ?? null;
  const repliedUser: Json = tweet!.reply_to_user_results?.result ?? {};
  const verified = user.verification?.is_blue_verified ?? user.is_blue_verified;
  return {
    id, url: `https://x.com/${handle}/status/${id}`, handle,
    author: user.core?.name ?? user.legacy?.name ?? '',
    created_at: createdAt ?? createdAtFromId(id),
    text: text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
    replies: counts.reply_count ?? null, reposts: counts.retweet_count ?? null, likes: counts.favorite_count ?? null,
    bookmarks: counts.bookmark_count ?? null, views: views === undefined ? null : countFrom(String(views)),
    media_type, has_link: urls.some((item: Json) => !/^https?:\/\/(x|twitter)\.com\//.test(item.expanded_url ?? '')) || media_type === 'card',
    is_pinned: false, is_repost: Boolean(legacy.retweeted_status_result), reposted_by: null,
    is_reply: Boolean(repliedId), quoted_id: quotedPost?.rest_id ?? legacy.quoted_status_id_str ?? null, is_ad: false,
    images: media.filter(item => item.type === 'photo').map(item => String(item.media_url_https)),
    quoted_handle: quotedUser.core?.screen_name ?? quotedUser.legacy?.screen_name ?? null,
    quoted_text: quotedPost?.details?.full_text ?? quotedPost?.legacy?.full_text ?? null, quoted_images: [],
    avatar: user.avatar?.image_url ?? user.legacy?.profile_image_url_https ?? null,
    verified: typeof verified === 'boolean' ? verified || Boolean(user.legacy?.verified) : null,
    author_followers: typeof followers === 'number' ? followers : null,
    video_duration: durationMs ? `${Math.floor(durationMs / 60_000)}:${String(Math.round((durationMs % 60_000) / 1000)).padStart(2, '0')}` : null,
    replied_to_handle: repliedUser.core?.screen_name ?? legacy.in_reply_to_screen_name ?? null, replied_to_id: repliedId,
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
      const inner: Json = content.itemContent ?? content.content ?? {};
      if (content.cursorType === 'Bottom' || /^cursor-bottom/.test(String(entry.entry_id ?? ''))) cursor = content.value ?? inner.value ?? cursor;
      const post = postFrom(inner.tweet_results?.result);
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

const WHERE_KEY = 'x_search_where';
type Where = { bearerAt: string; operationAt: string };

/** Which two scripts held the token and the operation. Only the addresses are kept, in session storage; the token itself stays in memory. */
async function remembered(): Promise<Where | null> {
  try { return ((await browser.storage.session.get(WHERE_KEY))[WHERE_KEY] as Where | undefined) ?? null; } catch { return null; }
}

async function fromRemembered(where: Where): Promise<Discovery | null> {
  try {
    const [first, second] = await Promise.all([fetch(where.bearerAt).then(r => r.text()), fetch(where.operationAt).then(r => r.text())]);
    const bearer = findBearer(first);
    let operation: Operation | null = null;
    for (const name of OPERATION_NAMES) operation ??= findOperation(second, name);
    return bearer && operation ? { bearer, operation, at: Date.now() } : null;
  } catch { return null; }
}

async function discover(): Promise<Discovery> {
  const where = await remembered();
  const quick = where ? await fromRemembered(where) : null;
  if (quick) return quick;
  return crawl();
}

async function crawl(): Promise<Discovery> {
  const shell = await fetch('https://x.com/home', { credentials: 'include', headers: { accept: 'text/html' } });
  if (shell.status !== 200) throw new SearchFailure(`x.com answered ${shell.status}`, shell.status === 401 || shell.status === 403);
  const queue = scriptUrls(await shell.text());
  const seen = new Set(queue);
  let bearer: string | null = null;
  let operation: Operation | null = null;
  let tried = 0;
  const at: Partial<Where> = {};
  // Breadth first from the entry the shell names, a few at a time, until both values are found or the cap is reached.
  while (queue.length && tried < SCRIPTS_TRIED && !(bearer && operation)) {
    const batch = queue.splice(0, FETCH_AT_ONCE);
    tried += batch.length;
    const bodies = await Promise.all(batch.map(url => fetch(url).then(r => (r.ok ? r.text() : '')).catch(() => '')));
    bodies.forEach((js, i) => {
      if (!bearer && (bearer = findBearer(js))) at.bearerAt = batch[i]!;
      if (!operation) for (const name of OPERATION_NAMES) if ((operation ??= findOperation(js, name))) at.operationAt = batch[i]!;
      for (const ref of chunkRefs(js, batch[i]!)) if (!seen.has(ref)) { seen.add(ref); queue.push(ref); }
    });
  }
  if (!bearer || !operation) throw new SearchFailure(`could not find ${!bearer ? 'the web token' : 'the search operation'} in x.com's scripts`, false, true);
  await browser.storage.session.set({ [WHERE_KEY]: at }).catch(() => undefined);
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
    if (posts.size < max) await sleep(READ_PACING_MS);
  }
  return {
    page: `https://x.com/search?q=${encodeURIComponent(query)}&f=${mode === 'top' ? 'top' : 'live'}`,
    captured_at: new Date().toISOString(), profile_followers: null, stopped_by_wall: false, via: 'web',
    posts: [...posts.values()].filter(post => !post.is_ad).slice(0, max),
  };
}

/** Forgets what was discovered, so the next search reads the site's scripts again. */
export const forgetDiscovery = () => { discovery = null; };
