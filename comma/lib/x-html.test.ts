/// <reference types="vite/client" />
import { describe, expect, it, vi } from 'vitest';
import { avatarOf, verifiedOf, mediaImages, videoPosters, countFrom, createdAtFromId, decodeEntities, fastOnlyFailure, parseProfileHtml, profileTarget, readTimelineViaHtml, fastPathMiss } from './x-html';
import fixture from './fixtures/x-profile-logged-out.html?raw';

const timeline = parseProfileHtml(fixture, 'https://x.com/vishubissa1');

describe('profile fixture', () => {
  it('finds the five posts in page order', () => {
    expect(timeline.posts.map(p => p.id)).toEqual([
      '2131334889979175351', '2131038395342409907', '2130973059620409426', '2130947587436147051', '2130908621345288620',
    ]);
  });

  it('reads the first post in full', () => {
    const [first] = timeline.posts;
    expect(first).toMatchObject({
      handle: 'vishubissa1', author: 'High Sylvie', replies: 1, reposts: 1, likes: 4, views: 120, bookmarks: null,
      media_type: 'gif', quoted_id: '2131067930200686592', is_pinned: false, is_repost: false, is_ad: false,
      created_at: '2026-12-11T10:26:50.000Z', url: 'https://x.com/vishubissa1/status/2131334889979175351',
    });
    expect(first!.text.startsWith('Sales teams now')).toBe(true);
  });

  it('keeps a quoted post out of the quoting post', () => {
    expect(timeline.posts[0]!.text).not.toMatch(/Ember/);
    expect(timeline.posts[1]).toMatchObject({ text: expect.stringContaining('this is math'), media_type: 'none', quoted_id: null, views: 35, likes: 0 });
  });

  it('decodes entities and detects links to other posts', () => {
    expect(timeline.posts[3]!.text).toBe('my agent after reading 400 dubai chocolate tiktoks: "bro have you tried pistachio"');
    expect(timeline.posts[4]!.text).toContain('(stat via @TradedVC)');
  });

  it('reads the follower count from the header', () => {
    expect(timeline.profile_followers).toBe(28);
  });
});

describe('pictures and quoted posts', () => {
  it('reads the quoted post author and text, and leaves them out of the quoting post', () => {
    expect(timeline.posts[0]).toMatchObject({ quoted_handle: 'TalPeretz13', quoted_images: [], media_type: 'gif', images: ['https://pbs.twimg.com/tweet_video_thumb/HZQFyUfasAEXBUC?format=jpg&name=large'] });
    expect(timeline.posts[0]!.quoted_text).toMatch(/^When Instinct came out, I was obsessed\./);
    expect(timeline.posts[0]!.quoted_text).toContain('Ember catches both');
    expect(timeline.posts[1]).toMatchObject({ quoted_handle: null, quoted_text: null, quoted_images: [] });
  });

  it('collects the post pictures from X media only, decoded and without repeats', () => {
    const html = '<img src="https://pbs.twimg.com/media/A?format=jpg&amp;name=large"/><img src="https://pbs.twimg.com/profile_images/1/a_normal.jpg"/>'
      + '<img src="https://pbs.twimg.com/media/A?format=jpg&amp;name=large"/><img src="https://example.com/x.png"/>';
    expect(mediaImages(html)).toEqual(['https://pbs.twimg.com/media/A?format=jpg&name=large']);
  });

  it('keeps the poster of a video as its picture and the media type as video', () => {
    const extra = '<div id="P-attachments"><video poster="https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg"></video></div>';
    const [post] = parseProfileHtml(article('', '', extra), 'x').posts;
    expect(post).toMatchObject({ media_type: 'video', images: ['https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg'] });
    expect(videoPosters('<img src="https://pbs.twimg.com/tweet_video_thumb/G.jpg"/><img src="https://pbs.twimg.com/profile_images/1/a.jpg"/>')).toEqual(['https://pbs.twimg.com/tweet_video_thumb/G.jpg']);
  });

  it('puts a picture of the post itself in images and a picture of its quote in quoted_images', () => {
    const quote = '<div data-slot="embedded-tweet-frame" id="Q" role="link" data-href="/bob/status/9"><article><div lang="en">the bet</div>'
      + '<img src="https://pbs.twimg.com/media/Q?format=jpg"/></article></div>';
    const extra = `<div id="P-attachments"><img src="https://pbs.twimg.com/media/P?format=jpg"/></div>${quote}`;
    const [post] = parseProfileHtml(article('', '', extra), 'x').posts;
    expect(post).toMatchObject({ images: ['https://pbs.twimg.com/media/P?format=jpg'], quoted_id: '9', quoted_handle: 'bob', quoted_text: 'the bet', quoted_images: ['https://pbs.twimg.com/media/Q?format=jpg'] });
  });
});

describe('counts', () => {
  it('reads abbreviated and separated numbers', () => {
    expect(countFrom('1.2K Likes. Like')).toBe(1200);
    expect(countFrom('3M views')).toBe(3_000_000);
    expect(countFrom('12,345 views. View post analytics')).toBe(12345);
    expect(countFrom('Bookmark')).toBeNull();
  });
});

const article = (counts: string, social = '', extra = '') => `<div id="r1" role="article" data-href="/ann/status/2131334889979175351">
  ${social ? `<div id="P-social">${social}</div>` : ''}<div id="P-author"><a href="/ann"><div dir="auto">Ann</div></a><span dir="ltr">@ann</span></div>
  <a id="P-time" href="/ann/status/2131334889979175351">1h</a>
  <div lang="en"><span id="P-text"><span>hi <a href="https://t.co/x">link</a></span></span></div>${extra}
  <div role="group" id="P-counts">${counts}</div></div>`;

describe('inline posts', () => {
  it('handles abbreviated counts and a missing views label', () => {
    const html = article('<button aria-label="1.2K Likes. Like"></button><button aria-label="3 reposts. Repost"></button><button aria-label="Bookmark"></button>');
    const [post] = parseProfileHtml(html, 'x').posts;
    expect(post).toMatchObject({ likes: 1200, reposts: 3, views: null, replies: null, bookmarks: null, has_link: true });
    expect(post!.created_at).toBe(createdAtFromId('2131334889979175351'));
  });

  it('reads pinned and reposted context, and an ad is dropped', () => {
    expect(parseProfileHtml(article('', 'Pinned'), 'x').posts[0]!.is_pinned).toBe(true);
    expect(parseProfileHtml(article('', 'Ann reposted'), 'x').posts[0]).toMatchObject({ is_repost: true, reposted_by: 'Ann' });
    expect(parseProfileHtml(article('', '', '<div id="P-promoted">Ad</div>'), 'x').posts).toEqual([]);
  });

  it('returns no posts for a page without articles', () => {
    expect(parseProfileHtml('<html><body>Sign in to X</body></html>', 'x').posts).toEqual([]);
  });

  it('reads a follower count of 1.2K', () => {
    expect(parseProfileHtml('<a href="/ann/verified_followers"><span>1.2K</span> <span>Followers</span></a>', 'x').profile_followers).toBe(1200);
  });
});

describe('helpers', () => {
  it('decodes entities', () => {
    expect(decodeEntities('a &amp; b &#x27;c&#39; &quot;d&quot; &unknown;')).toBe('a & b \'c\' "d" &unknown;');
  });
  it('accepts only profile urls', () => {
    expect(profileTarget('https://x.com/ann')).toEqual({ handle: 'ann', withReplies: false });
    expect(profileTarget('https://x.com/ann/with_replies')).toEqual({ handle: 'ann', withReplies: true });
    expect(profileTarget('https://x.com/search?q=a')).toBeNull();
    expect(profileTarget('https://x.com/ann/status/1')).toBeNull();
  });
});

describe('the card author', () => {
  it('takes the profile picture and says verified only when the mark is there', () => {
    expect(avatarOf('<img src="https://pbs.twimg.com/media/A.jpg"/><img src="https://pbs.twimg.com/profile_images/1/a_normal.jpg?x=1&amp;y=2"/>'))
      .toBe('https://pbs.twimg.com/profile_images/1/a_normal.jpg?x=1&y=2');
    expect(avatarOf('<img src="https://pbs.twimg.com/media/A.jpg"/>')).toBeNull();
    expect(verifiedOf('<svg aria-label="Verified account" data-testid="icon-verified"></svg>')).toBe(true);
    expect(verifiedOf('<div dir="auto">Ann</div>')).toBeNull();
  });
  it('fills both fields on every parsed post', () => {
    for (const post of timeline.posts) {
      expect(post).toHaveProperty('avatar');
      expect(post).toHaveProperty('verified');
    }
  });
});

describe('fast_only', () => {
  it('names the reason and never falls back to a tab', async () => {
    vi.stubGlobal('fetch', async () => ({ status: 200, url: 'https://x.com/ann', text: async () => '<html><body>Sign in to X</body></html>' }));
    expect(await readTimelineViaHtml('https://x.com/ann', 1)).toBeNull();
    expect(fastOnlyFailure(fastPathMiss())).toBe('fast path unavailable: login wall');
    vi.unstubAllGlobals();
  });
});
