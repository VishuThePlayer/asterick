import { describe, expect, it } from 'vitest';
import { parseFundingTitle, parseRss } from '../src/funding.js';

describe('funding news parsing', () => {
  it('extracts company, amount and round', () => {
    expect(parseFundingTitle('Acme AI raises $5M seed round led by Accel')).toEqual({ company: 'Acme AI', amount: '$5M', round: 'seed' });
    expect(parseFundingTitle('Exclusive: Zepto-backed Kiko bags ₹40 Cr in Series A')).toMatchObject({ company: 'Kiko', round: 'series a' });
  });
  it('ignores non-round news', () => {
    expect(parseFundingTitle('Funding winter: startups cut jobs')).toBeNull();
    expect(parseFundingTitle('Weekly funding roundup: Indian startups raised $200M this week')).toBeNull();
  });
  it('parses RSS items with CDATA', () => {
    const xml = '<rss><channel><item><title><![CDATA[Foo raises $1M]]></title><link>https://x.test/a</link><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>';
    expect(parseRss(xml)).toEqual([{ title: 'Foo raises $1M', url: 'https://x.test/a', publishedAt: '2026-12-01T10:00:00.000Z' }]);
  });
});
