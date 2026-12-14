import { afterEach, describe, expect, it } from 'vitest';
import { installPage, removePage } from './dom';
import { SEARCH_ENGINES, engineSearchUrl, pageSearchResults, searchResultRelevant, type SearchEngine } from './page-scripts';

afterEach(removePage);

const DDG = `<body><div class="results">
<div class="result"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fthreejs.org%2Fdocs%2F%23GLTFLoader&rut=x">GLTFLoader - three.js docs</a></h2><a class="result__snippet">A loader for glTF 2.0 models.</a></div>
<div class="result"><a class="result__a" href="//duckduckgo.com/y.js?ad=1">Ad</a></div>
<div class="result"><a class="result__a" href="https://example.com/a">Second</a><a class="result__snippet">Two</a></div></div></body>`;
const DDG_ANOMALY = '<body><form action="//duckduckgo.com/anomaly.js"><div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too. Please select all squares</div></form></body>';
const u = btoa('https://example.com/bing-page').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const BING = `<body><ol id="b_results">
<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=1&u=a1${u}&ntb=1">Bing page title</a></h2><div class="b_caption"><p>Bing snippet text.</p></div></li>
<li class="b_algo"><h2><a href="https://github.com/mrdoob/three.js">three.js on GitHub</a></h2><div class="b_caption"><p>JavaScript 3D library.</p></div></li></ol></body>`;
const BING_BLOCKED = '<body><div id="b_captcha">One last step. Please solve the challenge below</div></body>';
const BRAVE = `<body><div id="results">
<div class="snippet" data-type="web" data-pos="1"><a href="https://threejs.org/manual/"><div class="title">Three.js Manual</div></a><div class="generic-snippet"><div class="content">Learn three.js basics.</div></div></div>
<div class="snippet" data-type="web" data-pos="2"><a href="https://discourse.threejs.org/"><div class="title">Forum</div></a><div class="content">Questions</div></div></div></body>`;
const BRAVE_BLOCKED = '<body><h1>Are you a robot? Verify you are human</h1></body>';

function parse(engine: SearchEngine, html: string) {
  installPage(`<html><head><title>t</title></head>${html}</html>`);
  return JSON.parse(pageSearchResults(engine).text) as { blocked: boolean; results: { title: string; url: string; snippet: string }[] };
}

describe('search parsers', () => {
  it('reads DuckDuckGo, unwrapping redirects and dropping ads', () => {
    const { blocked, results } = parse('duckduckgo', DDG);
    expect(blocked).toBe(false);
    expect(results.map(r => r.url)).toEqual(['https://threejs.org/docs/#GLTFLoader', 'https://example.com/a']);
    expect(results[0]).toMatchObject({ title: 'GLTFLoader - three.js docs', snippet: 'A loader for glTF 2.0 models.' });
  });
  it('reads Bing, decoding its click redirect', () => {
    const { results } = parse('bing', BING);
    expect(results.map(r => r.url)).toEqual(['https://example.com/bing-page', 'https://github.com/mrdoob/three.js']);
    expect(results[0]).toMatchObject({ title: 'Bing page title', snippet: 'Bing snippet text.' });
  });
  it('reads Brave', () => {
    const { results } = parse('brave', BRAVE);
    expect(results.map(r => r.title)).toEqual(['Three.js Manual', 'Forum']);
    expect(results[0]!.snippet).toBe('Learn three.js basics.');
  });
  it('detects CAPTCHA or anomaly pages and reports them blocked', () => {
    expect(parse('duckduckgo', DDG_ANOMALY).blocked).toBe(true);
    expect(parse('bing', BING_BLOCKED).blocked).toBe(true);
    expect(parse('brave', BRAVE_BLOCKED).blocked).toBe(true);
    installPage(DDG_ANOMALY);
    expect(pageSearchResults('duckduckgo').ok).toBe(false);
  });
});

describe('search urls and fallback order', () => {
  it('tries DuckDuckGo, then Bing, then Brave', () => {
    expect(SEARCH_ENGINES).toEqual(['duckduckgo', 'bing', 'brave']);
    expect(engineSearchUrl('duckduckgo', 'a b')).toContain('html.duckduckgo.com/html/?q=a+b&kl=us-en');
    expect(engineSearchUrl('bing', 'a b')).toBe('https://www.bing.com/search?q=a+b&setlang=en&cc=US');
    expect(engineSearchUrl('brave', 'a b')).toContain('https://search.brave.com/search?q=a+b');
  });
  it('relevance rejects off-topic and foreign-script junk', () => {
    const q = 'three.js gltf loader example';
    expect(searchResultRelevant(q, { title: 'GLTFLoader', url: 'https://threejs.org/docs', snippet: 'loader' })).toBe(true);
    expect(searchResultRelevant(q, { title: '샘 올트먼 인터뷰', url: 'https://x.kr/a', snippet: '인공지능 이야기' })).toBe(false);
    expect(searchResultRelevant(q, { title: 'Coupons', url: 'https://c.com', snippet: 'games' })).toBe(false);
  });
});
