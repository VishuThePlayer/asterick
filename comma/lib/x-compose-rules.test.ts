import { describe, expect, it } from 'vitest';
import { composeUrl, composerHolds, isComposerUrl, isSendControl, parseComposeArgs } from './x-compose-rules';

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
    expect(parseComposeArgs({ text: 'hi', gif_query: ' cat ' })).toEqual({ text: 'hi', mode: 'post', inReplyTo: '', quoteUrl: '', gifQuery: 'cat', url: 'https://x.com/intent/post?text=hi' });
  });
  it('explains what is missing', () => {
    expect(parseComposeArgs({})).toMatch(/needs the text/);
    expect(parseComposeArgs({ text: 'hi', mode: 'reply' })).toMatch(/in_reply_to/);
  });
});
