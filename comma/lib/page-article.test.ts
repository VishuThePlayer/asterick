/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { pageArticle } from './page-scripts-extra';
import news from './fixtures/article-news.html?raw';
import listing from './fixtures/article-listing.html?raw';
import lever from './fixtures/job-lever.html?raw';

const globals = globalThis as Record<string, unknown>;
function readArticle(html: string, href: string, maxChars = 6_000) {
  const dom = parseHTML(html);
  Object.assign(globals, { document: dom.document, window: dom.window, location: { href, hostname: new URL(href).hostname } });
  return pageArticle(maxChars);
}
afterEach(() => { for (const key of ['document', 'window', 'location']) delete globals[key]; });

describe('read_article', () => {
  it('takes headline, author and date from JSON-LD and leaves out the cookie notice, newsletter and related links', () => {
    const { ok, text } = readArticle(news, 'https://news.example.com/fusion');
    expect(ok).toBe(true);
    expect(text).toMatch(/^Title: Fusion-powered rockets move a step closer\n/);
    expect(text).toContain('By: Ada Reporter · 2026-12-10 · Example News');
    expect(text).toContain('a compact fusion engine');
    expect(text).toContain('## What comes next');
    expect(text).not.toMatch(/cookie/i);
    expect(text).not.toContain('Ten other stories');
  });

  it('says a section index is not an article', () => {
    const { text } = readArticle(listing, 'https://news.example.com/tech');
    expect(text).toContain('This looks like a list of stories, not one article');
  });

  it('never returns a cookie notice as the body', () => {
    const { ok, text } = readArticle(lever, 'https://jobs.lever.co/palantir/6ed76ce8');
    expect(text).not.toMatch(/uses cookies/i);
    expect(ok).toBe(true);
  });
});
