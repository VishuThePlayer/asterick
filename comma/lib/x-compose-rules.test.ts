import { describe, expect, it } from 'vitest';
import { chipSays, composeUrl, composerHolds, grantFor, isComposerUrl, isScheduleControl, isSendControl, monthIndexOf, parseComposeArgs, parseMedia, schedulerLabels, type ComposeArgs } from './x-compose-rules';

describe('send controls', () => {
  it.each(['Post', 'post', ' Post all ', 'Reply', 'Send', 'Tweet'])('%s is refused', name => expect(isSendControl(name)).toBe(true));
  it.each(['Add GIF', 'Add media', 'Post your reply', 'Search for GIFs', 'Reply settings', ''])('%s is allowed', name => expect(isSendControl(name)).toBe(false));
});

describe('where it works', () => {
  it('accepts the composer and the intent links', () => {
    expect(isComposerUrl('https://x.com/compose/post')).toBe(true);
    expect(isComposerUrl('https://x.com/compose/post?intent=post&text=hi')).toBe(true);
    expect(isComposerUrl('https://x.com/intent/post?text=hi')).toBe(true);
  });
  it('refuses everything else', () => {
    expect(isComposerUrl('https://x.com/home')).toBe(false);
    expect(isComposerUrl('https://x.com/i/flow/login')).toBe(false);
    expect(isComposerUrl('https://example.com/compose/post')).toBe(false);
    expect(isComposerUrl('https://x.com.evil.test/compose/post')).toBe(false);
  });
});

describe('the intent link', () => {
  it('encodes the text', () => {
    expect(composeUrl({ text: 'ship it & tell me\n#x', mode: 'post', inReplyTo: '', quoteUrl: '' }))
      .toBe('https://x.com/intent/post?text=ship+it+%26+tell+me%0A%23x');
  });
  it('targets the post a reply answers', () => {
    expect(composeUrl({ text: 'hi', mode: 'reply', inReplyTo: '42', quoteUrl: '' })).toBe('https://x.com/intent/post?text=hi&in_reply_to=42');
    expect(composeUrl({ text: 'hi', mode: 'reply', inReplyTo: '', quoteUrl: '' })).toBeNull();
  });
  it('carries the quoted post', () => {
    expect(composeUrl({ text: 'hi', mode: 'quote', inReplyTo: '', quoteUrl: 'https://x.com/a/status/1' }))
      .toBe('https://x.com/intent/post?text=hi&url=https%3A%2F%2Fx.com%2Fa%2Fstatus%2F1');
    expect(composeUrl({ text: 'hi', mode: 'quote', inReplyTo: '', quoteUrl: 'https://evil.test/' })).toBeNull();
  });
});

describe('the composer text', () => {
  const post = { text: 'one\ntwo', mode: 'post' as const, quoteUrl: '' };
  it('ignores spacing X normalises', () => expect(composerHolds('one  two ', post)).toBe(true));
  it('notices altered text', () => expect(composerHolds('one tw', post)).toBe(false));
  it('allows the link X appends to a quote', () => {
    const quote = { text: 'hi', mode: 'quote' as const, quoteUrl: 'https://x.com/a/status/1' };
    expect(composerHolds('hi https://x.com/a/status/1', quote)).toBe(true);
    expect(composerHolds('hi', quote)).toBe(true);
  });
});

describe('arguments', () => {
  it('defaults to a post and trims the optional fields', () => {
    expect(parseComposeArgs({ text: 'hi', gif_query: ' cat ' })).toEqual({ text: 'hi', mode: 'post', inReplyTo: '', quoteUrl: '', gifQuery: 'cat', autopilot: '', scheduleAt: null, press: '', media: null, url: 'https://x.com/intent/post?text=hi' });
  });
  it('explains what is missing', () => {
    expect(parseComposeArgs({})).toMatch(/needs the text/);
    expect(parseComposeArgs({ text: 'hi', mode: 'reply' })).toMatch(/in_reply_to/);
  });
});

describe('schedule controls', () => {
  it.each(['Schedule', 'schedule post', ' Confirm ', 'Update'])('%s needs a grant', name => expect(isScheduleControl(name)).toBe(true));
  it.each(['View Scheduled Posts', 'Scheduled', 'Next month', 'Post'])('%s is not a schedule control', name => expect(isScheduleControl(name)).toBe(false));
});

describe('the autopilot grant', () => {
  const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
  const HOUR = 3_600_000;
  const base = (over: Partial<ComposeArgs> = {}): ComposeArgs => ({ text: 'hi', mode: 'post', inReplyTo: '', quoteUrl: '', gifQuery: '', autopilot: '', scheduleAt: null, press: '', media: null, ...over });
  const ASTERICK = 'caller:asterick-auto';

  it('gives a plain call nothing, so Post, Reply and Send stay refused', () => {
    expect(grantFor(base(), 'caller:probe', NOW)).toBeNull();
    expect(grantFor(base({ mode: 'reply', inReplyTo: '42' }), ASTERICK, NOW)).toBeNull();
  });
  it('schedules only 60 minutes or more ahead', () => {
    const grant = grantFor(base({ autopilot: 'posts', scheduleAt: NOW + HOUR }), ASTERICK, NOW);
    expect(grant).toMatchObject({ kind: 'schedule', at: NOW + HOUR });
    expect(grantFor(base({ autopilot: 'posts', scheduleAt: NOW + HOUR - 15 * 60_000 }), ASTERICK, NOW)).toMatch(/60 minutes/);
    expect(grantFor(base({ autopilot: 'posts', scheduleAt: NOW - HOUR }), ASTERICK, NOW)).toMatch(/60 minutes/);
  });
  it('wants the autopilot token and a 15-minute mark', () => {
    expect(grantFor(base({ scheduleAt: NOW + 2 * HOUR }), ASTERICK, NOW)).toMatch(/autopilot "posts"/);
    expect(grantFor(base({ autopilot: 'posts' }), ASTERICK, NOW)).toMatch(/schedule_at/);
    expect(grantFor(base({ autopilot: 'posts', scheduleAt: NOW + 2 * HOUR + 60_000 }), ASTERICK, NOW)).toMatch(/15-minute/);
  });
  it('is for Asterick alone', () => {
    expect(grantFor(base({ autopilot: 'posts', scheduleAt: NOW + 2 * HOUR }), 'caller:probe', NOW)).toMatch(/only Asterick/);
    expect(grantFor(base({ autopilot: 'posts', scheduleAt: NOW + 2 * HOUR }), 'caller:guest', NOW)).toMatch(/only Asterick/);
    expect(grantFor(base({ autopilot: 'replies', mode: 'reply', inReplyTo: '42' }), 'default', NOW)).toMatch(/only Asterick/);
  });
  it('lets a reply press Reply, and only for a known post', () => {
    const grant = grantFor(base({ autopilot: 'replies', mode: 'reply', inReplyTo: '42' }), ASTERICK, NOW);
    expect(grant).toMatchObject({ kind: 'reply' });
    expect(grant && typeof grant !== 'string' && grant.allows.test('Reply')).toBe(true);
    expect(grant && typeof grant !== 'string' && grant.allows.test('Post')).toBe(false);
    expect(grantFor(base({ autopilot: 'replies', mode: 'post' }), ASTERICK, NOW)).toMatch(/known post/);
    expect(grantFor(base({ autopilot: 'replies', mode: 'reply', inReplyTo: '' }), ASTERICK, NOW)).toMatch(/known post/);
  });
  it('never lets a reply be scheduled or a post be sent', () => {
    expect(grantFor(base({ autopilot: 'replies', mode: 'reply', inReplyTo: '42', scheduleAt: NOW + 2 * HOUR }), ASTERICK, NOW)).toMatch(/cannot be scheduled/);
    expect(grantFor(base({ autopilot: 'posts', mode: 'reply', inReplyTo: '42', scheduleAt: NOW + 2 * HOUR }), ASTERICK, NOW)).toMatch(/never replies/);
    const grant = grantFor(base({ autopilot: 'posts', scheduleAt: NOW + 2 * HOUR }), ASTERICK, NOW);
    expect(grant && typeof grant !== 'string' && ['Post', 'Reply', 'Send', 'Tweet', 'Post all'].some(name => grant.allows.test(name))).toBe(false);
  });
  it('lets the posts autopilot press Post, and nothing else', () => {
    const grant = grantFor(base({ autopilot: 'posts', press: 'post' }), ASTERICK, NOW);
    expect(grant).toMatchObject({ kind: 'post' });
    expect(grant && typeof grant !== 'string' && grant.allows.test('Post')).toBe(true);
    expect(grant && typeof grant !== 'string' && ['Reply', 'Send', 'Tweet', 'Post all', 'Schedule'].some(name => grant.allows.test(name))).toBe(false);
    const quote = grantFor(base({ autopilot: 'posts', press: 'post', mode: 'quote', quoteUrl: 'https://x.com/a/status/1' }), ASTERICK, NOW);
    expect(quote).toMatchObject({ kind: 'post' });
  });
  it('refuses Post to other callers, without the posts token, for a reply or with a schedule', () => {
    expect(grantFor(base({ autopilot: 'posts', press: 'post' }), 'caller:asterick', NOW)).toMatch(/only the posts autopilot/);
    expect(grantFor(base({ autopilot: 'posts', press: 'post' }), 'caller:probe', NOW)).toMatch(/only Asterick/);
    expect(grantFor(base({ press: 'post' }), ASTERICK, NOW)).toMatch(/needs autopilot "posts"/);
    expect(grantFor(base({ autopilot: 'replies', press: 'post', mode: 'reply', inReplyTo: '42' }), ASTERICK, NOW)).toMatch(/needs autopilot "posts"/);
    expect(grantFor(base({ autopilot: 'posts', press: 'post', mode: 'reply', inReplyTo: '42' }), ASTERICK, NOW)).toMatch(/never replies/);
    expect(grantFor(base({ autopilot: 'posts', press: 'post', scheduleAt: NOW + 2 * HOUR }), ASTERICK, NOW)).toMatch(/not both/);
  });
  it('without press "post" the posts autopilot still only schedules', () => {
    expect(grantFor(base({ autopilot: 'posts' }), ASTERICK, NOW)).toMatch(/schedule_at/);
    expect(grantFor(base({ autopilot: 'posts', scheduleAt: NOW + HOUR }), ASTERICK, NOW)).toMatchObject({ kind: 'schedule' });
  });
  it('reads press from the call', () => {
    expect(parseComposeArgs({ text: 'hi', autopilot: 'posts', press: 'post' })).toMatchObject({ press: 'post' });
    expect(parseComposeArgs({ text: 'hi', press: 'now' })).toMatchObject({ press: '' });
  });
  it('reads schedule_at and the autopilot token from the call', () => {
    const parsed = parseComposeArgs({ text: 'hi', autopilot: 'posts', schedule_at: '2027-01-03T04:45:00Z' });
    expect(parsed).toMatchObject({ autopilot: 'posts', scheduleAt: Date.UTC(2027, 0, 3, 4, 45) });
    expect(parseComposeArgs({ text: 'hi', schedule_at: 'soon' })).toMatch(/ISO/);
    expect(parseComposeArgs({ text: 'hi', autopilot: 'yes' })).toMatchObject({ autopilot: '' });
  });
});

describe("X's scheduler wording", () => {
  const at = new Date(2027, 0, 3, 10, 15).getTime();
  it('names the day, month and time the way X shows them', () => {
    expect(schedulerLabels(at)).toMatchObject({ day: 'Sunday, January 3, 2027', month: 'January 2027', time: '10:15 AM', chip: 'Will send on Sun, Jan 3, 2027 at 10:15 AM' });
    expect(schedulerLabels(new Date(2027, 0, 3, 0, 0).getTime()).time).toBe('12:00 AM');
    expect(schedulerLabels(new Date(2027, 0, 3, 12, 30).getTime()).time).toBe('12:30 PM');
    expect(schedulerLabels(new Date(2027, 0, 3, 21, 45).getTime()).time).toBe('9:45 PM');
  });
  it('reads the calendar heading', () => {
    expect(monthIndexOf('January 2027')).toBe(schedulerLabels(at).monthIndex);
    expect(monthIndexOf('Today')).toBeNull();
  });
  it('checks the composer line', () => {
    expect(chipSays('Will send on Sun, Jan 3, 2027 at 10:15\u202fAM', at)).toBe(true);
    expect(chipSays('Will send on Sun, Jan 3, 2027 at 10:30 AM', at)).toBe(false);
  });
});

describe('a file of his own', () => {
  const png = { name: 'routing.png', mime: 'image/png', base64: 'iVBORw0KGgo=' };
  it('takes a PNG, a JPEG, a WebP or a GIF', () => {
    expect(parseMedia(png)).toEqual(png);
    expect(parseMedia({ ...png, mime: 'image/jpeg' })).toMatchObject({ mime: 'image/jpeg' });
    expect(parseMedia({ ...png, name: 'chalk.gif', mime: 'image/gif' })).toMatchObject({ mime: 'image/gif' });
    expect(parseMedia(undefined)).toBeNull();
  });
  it('refuses other files, files over X\'s limits and a GIF search beside it', () => {
    expect(parseMedia({ ...png, mime: 'application/pdf' })).toContain('cannot be attached');
    expect(parseMedia({ ...png, base64: 'A'.repeat(8 * 1024 * 1024) })).toContain('over X');
    expect(parseComposeArgs({ text: 'hi', media: png, gif_query: 'yes' })).toContain('not both');
    expect(parseComposeArgs({ text: 'hi', media: png })).toMatchObject({ media: png });
  });
  it('does not change who may press Post or Schedule', () => {
    const now = Date.UTC(2026, 11, 12, 6, 0);
    const args = { mode: 'post' as const, autopilot: '' as const, scheduleAt: null, inReplyTo: '', press: '' as const };
    expect(grantFor(args, 'caller:someone', now)).toBeNull();
    expect(typeof grantFor({ ...args, autopilot: 'posts', press: 'post' }, 'caller:someone', now)).toBe('string');
  });
});
