/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import { installPage, removePage } from './dom';
import { pageXTimeline } from './page-scripts-extra';
import { formatXPost, statusIdOf } from './x-post';
import fixture from './fixtures/x-status.html?raw';

afterEach(removePage);
const read = () => {
  installPage(fixture, 'https://x.com/ada_codes/status/2131334889979175351');
  return (JSON.parse(pageXTimeline(false).text) as { posts: Parameters<typeof formatXPost>[0] }).posts;
};

describe('X status reader', () => {
  it('finds the post id in a status address and nothing in other addresses', () => {
    expect(statusIdOf('https://x.com/ada_codes/status/2131334889979175351?s=20')).toBe('2131334889979175351');
    expect(statusIdOf('https://x.com/ada_codes')).toBeNull();
  });

  it('reads counts from the action bar label, the badge, the video length and who a reply answers', () => {
    const [main, bob] = read();
    expect(main).toMatchObject({ handle: 'ada_codes', author: 'Ada Codes', replies: 2, reposts: 5, likes: 1240, bookmarks: 3, views: 12500, verified: true, media_type: 'video', video_duration: '0:47' });
    expect(bob).toMatchObject({ handle: 'bob_dev', verified: false, replied_to_handle: 'ada_codes', replied_to_id: '2131334889979175351', likes: 7 });
  });

  it('formats the post with its media and first replies', () => {
    const text = formatXPost(read(), '2131334889979175351', 1);
    expect(text).toContain('Post by Ada Codes (@ada_codes) [verified]');
    expect(text).toContain('Shipped the demo reel: 8 scenes, no cuts.');
    expect(text).toContain('Media: video, 0:47 long, pictures: https://pbs.twimg.com/amplify_video_thumb/111/img/abc.jpg');
    expect(text).toContain('Counts: 2 replies, 5 reposts, 1,240 likes, 3 bookmarks, 12,500 views');
    expect(text).toContain('First 1 replies:');
    expect(text).toContain('@bob_dev');
    expect(text).not.toContain('@cy');
  });

  it('says nothing when the post is not on the page', () => {
    expect(formatXPost(read(), '1')).toBe('');
  });
});
