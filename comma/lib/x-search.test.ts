import { describe, expect, it } from 'vitest';
import { chunkRefs, featureValues, findBearer, findOperation, parseSearchResponse, scriptUrls, searchUrl, searchVariables } from './x-search';

const BEARER = `AAAAAAAAAAAAAAAAAAAAA${'x'.repeat(24)}%2B${'y'.repeat(30)}`;
const BUNDLE = `a.exports={queryId:"abc-123_X",operationName:"SearchTimeline",operationType:"query",metadata:{featureSwitches:["rweb_video_screen_enabled","longform_notetweets_consumption_enabled"],fieldToggles:["withArticleRichContentState"]}};` +
  `b.exports={queryId:"zzz",operationName:"Other",operationType:"query",metadata:{featureSwitches:["nope"]}};var t="${BEARER}";`;

const user = (handle: string, followers: number, extra: object = {}) => ({
  __typename: 'User', is_blue_verified: true, avatar: { image_url: `https://pbs.twimg.com/profile_images/1/${handle}.jpg` },
  core: { screen_name: handle, name: handle.toUpperCase() }, legacy: { followers_count: followers }, ...extra,
});
const tweet = (id: string, handle: string, legacy: object, extra: object = {}) => ({
  __typename: 'Tweet', rest_id: id, core: { user_results: { result: user(handle, 12_000) } }, views: { count: '48210' },
  legacy: { full_text: 'Qwen &amp; llama on a laptop', created_at: 'Fri Dec 12 09:00:00 +0000 2026', favorite_count: 120, reply_count: 7, retweet_count: 15, bookmark_count: 9, entities: { urls: [] }, ...legacy }, ...extra,
});
const entry = (result: object) => ({ content: { itemContent: { tweet_results: { result } } } });
const response = {
  data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{
    type: 'TimelineAddEntries',
    entries: [
      entry(tweet('2000000000000000001', 'alice', { extended_entities: { media: [{ type: 'video', media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/1.jpg', video_info: { duration_millis: 83_000 } }] } })),
      entry({ __typename: 'TweetWithVisibilityResults', tweet: tweet('2000000000000000002', 'bob', { in_reply_to_status_id_str: '5', in_reply_to_screen_name: 'carol' }, { note_tweet: { note_tweet_results: { result: { text: 'the long version' } } } }) }),
      entry(tweet('2000000000000000003', 'dave', { retweeted_status_result: {} })),
      { content: { entryType: 'TimelineTimelineModule', items: [] } },
      { content: { cursorType: 'Bottom', value: 'DAACCgACG' } },
    ],
  }] } } } },
};

describe('discovery from the site scripts', () => {
  it('lists the shell\'s own scripts, once each', () => {
    const html = '<script src="https://abs.twimg.com/responsive-web/client-web/main.1.js"></script><script src="https://abs.twimg.com/responsive-web/client-web/main.1.js"></script><script src="https://evil.example/a.js"></script>';
    expect(scriptUrls(html)).toEqual(['https://abs.twimg.com/responsive-web/client-web/main.1.js']);
  });

  it('reads the operation id and its feature switches, and the bearer, from a bundle', () => {
    expect(findOperation(BUNDLE, 'SearchTimeline')).toEqual({ queryId: 'abc-123_X', name: 'SearchTimeline', features: ['rweb_video_screen_enabled', 'longform_notetweets_consumption_enabled'], provided: [] });
    expect(findOperation(BUNDLE, 'Missing')).toBeNull();
    expect(findBearer(BUNDLE)).toBe(BEARER);
    expect(findBearer('nothing here')).toBeNull();
  });

  it('finds the entry the inline loader names, and the Relay form of the operation', () => {
    const html = '<script>var entryHref="https://abs.twimg.com/x-web/x-web/entry-client-AbC.js";</script><link rel="modulepreload" href="https://abs.twimg.com/x-web/x-web/assets/p.js"/><link href="https://abs.twimg.com/x/a.png"/>';
    expect(scriptUrls(html)).toEqual(['https://abs.twimg.com/x-web/x-web/entry-client-AbC.js', 'https://abs.twimg.com/x-web/x-web/assets/p.js']);
    const relay = 'x={params:{id:`9gE3m_c-wU`,metadata:{},name:`SearchByRawQuery`,operationKind:`query`,text:null,providedVariables:{__relay_internal__pv__aisloggedinrelayprovider:m,__relay_internal__pv__otherrelayprovider:h}}}})();';
    expect(findOperation(relay, 'SearchByRawQuery')).toEqual({ queryId: '9gE3m_c-wU', name: 'SearchByRawQuery', features: [], provided: ['__relay_internal__pv__aisloggedinrelayprovider', '__relay_internal__pv__otherrelayprovider'] });
    const url = new URL(searchUrl(findOperation(relay, 'SearchByRawQuery')!, 'q', 'latest', 20, null));
    expect(url.pathname).toBe('/i/api/graphql/9gE3m_c-wU/SearchByRawQuery');
    expect(JSON.parse(url.searchParams.get('variables')!)).toMatchObject({ rawQuery: 'q', __relay_internal__pv__aisloggedinrelayprovider: true, __relay_internal__pv__otherrelayprovider: false });
  });

  it('follows imports, dynamic imports and the preload list, from the importing file', () => {
    const js = 'import{a as b}from"./One.js";const m=["assets/Two.js","assets/Three-x.js"];x=()=>import(`./Four.js`);';
    expect(chunkRefs(js, 'https://abs.twimg.com/x-web/x-web/entry-client-A.js').sort()).toEqual(['Four', 'One', 'Three-x', 'Two'].map(n => `https://abs.twimg.com/x-web/x-web/assets/${n}.js`));
    expect(chunkRefs('from"./Z.js"', 'https://abs.twimg.com/x-web/x-web/assets/One.js')).toEqual(['https://abs.twimg.com/x-web/x-web/assets/Z.js']);
  });
});

describe('the request', () => {
  it('asks for the latest or top tab with the query as written', () => {
    expect(searchVariables('rust lang:en min_faves:20', 'latest', 20, null)).toEqual({ rawQuery: 'rust lang:en min_faves:20', count: 20, querySource: 'typed_query', product: 'Latest' });
    expect(searchVariables('q', 'top', 20, 'CUR')).toMatchObject({ product: 'Top', cursor: 'CUR' });
    expect(featureValues(['a', 'b'])).toEqual({ a: true, b: true });
    const url = new URL(searchUrl({ queryId: 'abc', name: 'SearchTimeline', features: ['a'], provided: [] }, 'a b', 'latest', 20, null));
    expect(url.pathname).toBe('/i/api/graphql/abc/SearchTimeline');
    expect(JSON.parse(url.searchParams.get('variables')!).rawQuery).toBe('a b');
    expect(JSON.parse(url.searchParams.get('features')!)).toEqual({ a: true });
  });
});

describe('the response', () => {
  const page = parseSearchResponse(response);

  it('reads posts with author, followers, verified mark, counts and media', () => {
    expect(page.cursor).toBe('DAACCgACG');
    expect(page.posts.map(p => p.id)).toEqual(['2000000000000000001', '2000000000000000002', '2000000000000000003']);
    expect(page.posts[0]).toMatchObject({
      handle: 'alice', author: 'ALICE', author_followers: 12_000, verified: true, text: 'Qwen & llama on a laptop',
      likes: 120, replies: 7, reposts: 15, bookmarks: 9, views: 48_210, media_type: 'video', video_duration: '1:23',
      created_at: '2026-12-12T09:00:00.000Z', url: 'https://x.com/alice/status/2000000000000000001', is_reply: false, is_repost: false,
    });
  });

  it('prefers the long text, flags replies and reposts, and sees through visibility wrappers', () => {
    expect(page.posts[1]).toMatchObject({ handle: 'bob', text: 'the long version', is_reply: true, replied_to_handle: 'carol', replied_to_id: '5' });
    expect(page.posts[2]!.is_repost).toBe(true);
  });

  it('answers with no posts for an error body', () => {
    expect(parseSearchResponse({ errors: [{ code: 88 }] })).toEqual({ posts: [], cursor: null });
    expect(parseSearchResponse(null)).toEqual({ posts: [], cursor: null });
  });
});

describe('the grouped response X sends now', () => {
  const grouped = (id: string, extra: object = {}) => ({
    __typename: 'Tweet', rest_id: id, counts: { favorite_count: 40, reply_count: 3, retweet_count: 5, bookmark_count: 2, quote_count: 1 },
    details: { created_at_ms: Date.UTC(2026, 11, 12, 9, 0, 0), full_text: 'Qwen &amp; llama locally' }, legacy: { lang: 'en' }, views: { count: '9000' },
    core: { user_results: { result: { core: { name: 'Eve', screen_name: 'eve' }, relationship_counts: { followers: 31_000 }, verification: { is_blue_verified: true }, avatar: { image_url: 'https://pbs.twimg.com/a.jpg' } } } },
    media_entities2: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/m.jpg' }], url_entities: [{ expanded_url: 'https://example.com/x' }], ...extra,
  });
  const body = { data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ entries: [
    { entry_id: 'tweet-1', content: { content: { tweet_results: { result: grouped('3000000000000000001', { reply_to_results: { rest_id: '9' }, reply_to_user_results: { result: { core: { screen_name: 'zed' } } } }) } } } },
    { entry_id: 'cursor-bottom-1', content: { value: 'CUR2' } },
  ] }] } } } } };

  it('reads followers, counts, text, time, media and reply target from the groups', () => {
    const page = parseSearchResponse(body);
    expect(page.cursor).toBe('CUR2');
    expect(page.posts[0]).toMatchObject({
      handle: 'eve', author_followers: 31_000, likes: 40, replies: 3, text: 'Qwen & llama locally', created_at: '2026-12-12T09:00:00.000Z',
      media_type: 'image', has_link: true, is_reply: true, replied_to_handle: 'zed', replied_to_id: '9', verified: true, views: 9000,
    });
  });
});
