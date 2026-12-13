/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import { installPage, removePage } from './dom';
import { pageXArticle } from './page-scripts-extra';
import fixture from './fixtures/x-article.html?raw';

afterEach(removePage);

describe('X Article reader', () => {
  it('reads title, headings, paragraphs and list items as plain lines', () => {
    installPage(fixture, 'https://x.com/ada/status/1');
    const { ok, text } = pageXArticle(6000);
    expect(ok).toBe(true);
    expect(text).toBe('Fake guide to testing hooks\n\n## 1. Start small\n\nFirst fake paragraph.\n- Fake point one\n- Fake point two\n\n## 2. Then repeat\n\nSecond fake paragraph.');
  });

  it('reports not found on a page without an article container, so the caller falls back', () => {
    installPage('<html><body><article>tweet</article></body></html>', 'https://x.com/ada/status/1');
    expect(pageXArticle(6000).ok).toBe(false);
  });
});
