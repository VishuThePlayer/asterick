/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import * as page from './gemini-page';
import { GEMINI_SELECTORS as S } from './gemini-selectors';
import { Backoff, backsOff, canvasBlock, CaptchaPause, chatIdOf, finishOf, isToolPrompt, onAccount, RequestLog, watchBudget, classifyNotice, DEFAULT_POOL, imagePrompt, matchModel, matchThinking, NOT_PAUSED, Pacer, parseGeminiArgs, pathOf, pauseVerdict, slotOwner, stablePrefix, Timings, labelModel, labelThinking, prewarmWanted, type PauseState } from './gemini-web-rules';
import done from './fixtures/gemini-done.html?raw';
import streaming from './fixtures/gemini-streaming.html?raw';
import quota from './fixtures/gemini-quota.html?raw';
import image from './fixtures/gemini-image.html?raw';
import captcha from './fixtures/gemini-captcha.html?raw';
import menu from './fixtures/gemini-menu.html?raw';
import picker from './fixtures/gemini-picker.html?raw';
import modes from './fixtures/gemini-new-chat-modes.html?raw';
import thinkingMenu from './fixtures/gemini-thinking.html?raw';

// Every page function takes the selector table as its argument (an injected function cannot import it).
const geminiSample = () => page.geminiSample(S);
const geminiWatch = (baseline: number, timeoutMs: number, quietMs = 1_500, wantPicture = false) => page.geminiWatch(baseline, timeoutMs, quietMs, wantPicture, S);
const geminiRead = () => page.geminiRead(S);
const geminiAct = (action: Parameters<typeof page.geminiAct>[0]) => page.geminiAct(action, S);
const geminiCanvas = () => page.geminiCanvas(S);
const { geminiCanvasModels, geminiFetchImages } = page;

const globals = globalThis as Record<string, unknown>;
function load(html: string, path = '/u/1/app') {
  const dom = parseHTML(html);
  Object.assign(globals, { document: dom.document, window: dom.window, location: { href: `https://gemini.google.com${path}`, pathname: path, hostname: 'gemini.google.com' } });
}
afterEach(() => { for (const key of ['document', 'window', 'location']) delete globals[key]; });

describe('answer-done detector', () => {
  it('sees a stop button as still streaming', () => {
    load(streaming, '/u/1/app/abc');
    const seen = geminiSample();
    expect(seen.streaming).toBe(true);
    expect(seen.chatId).toBe('abc');
  });
  it('finishes once the stop button is gone and the text is stable', async () => {
    load(done, '/u/1/app/bbb222');
    const result = await geminiWatch(0, 3_000, 50);
    expect(result.reason).toBe('done');
    expect(result.sample.streaming).toBe(false);
  });
  it('does not finish while streaming; times out', async () => {
    load(streaming);
    expect((await geminiWatch(0, 600, 50)).reason).toBe('timeout');
  });
  it('does not take an old answer for the new one', async () => {
    load(done);
    expect((await geminiWatch(1, 600, 50)).reason).toBe('timeout');
  });
  it('reports an error notice', async () => {
    load(quota);
    const result = await geminiWatch(0, 4_000, 50);
    expect(result.reason).toBe('notice');
    expect(classifyNotice(result.sample.notice)?.code).toBe('quota');
  });
});

describe('answer extractor', () => {
  it('turns the last answer into markdown and finds only the generated picture', () => {
    load(done);
    const { text, images } = geminiRead();
    expect(text).toContain('## Ownership');
    expect(text).toContain('Rust has **one owner** per value, see [the book](https://doc.rust-lang.org).');
    expect(text).toContain('- move\n- borrow\n  - shared');
    expect(text).toContain('```rust\nfn main() {}\n```');
    expect(text).toContain('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(text).not.toContain('content_copy');
    expect(images).toEqual(['https://lh3.googleusercontent.com/gg/abc=s512']);
  });
});

describe('code blocks and sources', () => {
  const answer = (inner: string) => `<html><body><model-response><message-content><div class="markdown">${inner}</div></message-content></model-response></body></html>`;
  it('reads only the code of a code block: its header naming the language is not a line of text', () => {
    load(answer('<p>Here:</p><code-block><div class="code-block-decoration header"><span>JavaScript</span><button>content_copy</button></div><div class="code-block-internal-container"><pre><code class="code-container">console.log(1);</code></pre></div></code-block>'));
    const { text } = geminiRead();
    expect(text).toBe('Here:\n\n```javascript\nconsole.log(1);\n```');
    expect(text.split('\n')).not.toContain('JavaScript');
  });
  it('collects the sources its answer cites, unique and http only, and keeps them out of the text', () => {
    load(answer('<p>Vite is fast.<source-footnote><a href="https://vitejs.dev/guide/">Vite guide</a></source-footnote></p><sources-carousel-inline><a href="https://vitejs.dev/guide/">Vite guide</a><a href="https://example.com/b" aria-label="Example B">b</a><a href="javascript:alert(1)">x</a></sources-carousel-inline>'));
    const read = geminiRead();
    expect(read.text).toBe('Vite is fast.');
    expect(read.sources).toEqual([{ title: 'Vite guide', url: 'https://vitejs.dev/guide/' }, { title: 'Example B', url: 'https://example.com/b' }]);
    expect(read.sourcesVia).toBe('holder');
  });
  it('with no holder, the external links in the answer body stand in (at most 12, never a Google search)', () => {
    const links = Array.from({ length: 14 }, (_, index) => `<a href="https://site${index}.example/page">Site ${index}</a>`).join(' ');
    load(answer(`<p>See <a href="https://www.google.com/search?q=vite">a search</a>, <a href="/u/1/app/x">a chat</a>, <a href="https://gemini.google.com/app">Gemini</a> and ${links}.</p>`));
    const read = geminiRead();
    expect(read.sourcesVia).toBe('links');
    expect(read.sources).toHaveLength(12);
    expect(read.sources![0]).toEqual({ title: 'Site 0', url: 'https://site0.example/page' });
    expect(read.sources!.some(source => /google\.com/.test(source.url))).toBe(false);
  });
  it('a body with no link has no sources', () => {
    load(answer('<p>Vite is fast.</p>'));
    const read = geminiRead();
    expect(read.sources).toBeUndefined();
    expect(read.sourcesVia).toBeUndefined();
  });
  it('the holders are a control in the selector table, so gemini_health reports which one matched', () => {
    load(answer('<p>Vite.<source-footnote><a href="https://vitejs.dev/">v</a></source-footnote></p>'));
    expect(page.geminiHealth(S, [], []).controls.sources).toBe('source-footnote');
  });
});

describe('Google CAPTCHA', () => {
  it('is reported as blocked, and a normal page is not', () => {
    load(captcha);
    expect(geminiSample().blocked).toBe(true);
    load(done);
    expect(geminiSample().blocked).toBe(false);
  });
});

describe('generated pictures', () => {
  it('finds the picture inside its button and leaves the follow-up suggestions out of the text', () => {
    load(image);
    const read = geminiRead();
    expect(read.images).toEqual(['blob:https://gemini.google.com/f559ed60']);
    expect(read.text).toBe('');
  });
});

describe('chat deletion targeting', () => {
  it('finds the More options button of exactly the chat id given', () => {
    load(done, '/u/1/app/aaa111');
    expect(geminiAct({ op: 'chat-menu', chatId: 'aaa111' })).toMatchObject({ ok: true, text: 'More options for Old trip plan' });
  });
  it('never targets a chat whose id is unknown, even if another chat has the same title', () => {
    load(done, '/u/1/app/zzz999');
    expect(geminiAct({ op: 'chat-menu', chatId: 'zzz999' }).ok).toBe(false);
    expect(geminiAct({ op: 'click', kind: 'more' }).ok).toBe(false);
  });
  it('with two chats of the same title, picks the one in its own row', () => {
    load(done, '/u/1/app/ccc333');
    const button = (document.querySelector('a[href$="ccc333"]') as Element).parentElement!.querySelector('button')!;
    let clicked = '';
    for (const other of document.querySelectorAll('button')) (other as HTMLElement).click = () => { clicked = other === button ? 'own' : 'other'; };
    expect(geminiAct({ op: 'click', kind: 'more' }).ok).toBe(true);
    expect(clicked).toBe('own');
  });
  it('finds Delete in the menu without its icon text, and the dialog Delete (not Cancel)', () => {
    load(menu, '/u/1/app/x');
    expect(geminiAct({ op: 'point', kind: 'menu-delete' }).ok).toBe(true);
    let pressed = '';
    for (const button of document.querySelectorAll('[role=dialog] button')) (button as HTMLElement).click = () => { pressed = button.textContent ?? ''; };
    geminiAct({ op: 'click', kind: 'dialog-delete' });
    expect(pressed).toBe('Delete');
  });
  it('reads picker names by their first line', () => {
    load(picker);
    const read = geminiAct({ op: 'picker-names' });
    expect(read.names).toEqual(['Auto', 'Hydrogen', 'Neon']);
    expect(read.titles).toEqual(['Auto', 'Everyday help', 'Deeper analysis']);
    expect(geminiAct({ op: 'picker-current' }).text).toBe('Neon');
    expect(geminiAct({ op: 'point', kind: 'option', name: 'Carbon' }).ok).toBe(false);
    expect(geminiAct({ op: 'point', kind: 'option', name: 'Deeper analysis' }).ok).toBe(true);
  });
});

describe('injected page functions', () => {
  // chrome.scripting copies a function's source into the page, so it must work with nothing but the page's globals.
  const alone = <T,>(fn: unknown) => (0, eval)(`(${String(fn)})`) as T;
  it('run when rebuilt from their source alone', () => {
    load(done, '/u/1/app/bbb222');
    expect(alone<typeof page.geminiWatch>(page.geminiWatch)(0, 0, 0, false, S).responses).toBe(1);
    expect(alone<typeof page.geminiRead>(page.geminiRead)(S).text).toContain('## Ownership');
    expect(alone<typeof page.geminiAct>(page.geminiAct)({ op: 'picker-names' }, S).ok).toBe(false);
    expect(typeof alone<typeof geminiFetchImages>(geminiFetchImages)).toBe('function');
    for (const fn of [page.geminiCanvas, page.geminiCanvasCopy, page.geminiCanvasScroll, page.geminiHealth, page.geminiCanvasModels]) expect(typeof alone(fn)).toBe('function');
  });
});

describe('rules', () => {
  it('parses arguments and bounds the pool', () => {
    expect(parseGeminiArgs({})).toBe('prompt is required.');
    expect(parseGeminiArgs({ prompt: 'hi', pool: 99 })).toMatchObject({ pool: 2, mode: 'text', user: 1, keepChat: false });
    expect(parseGeminiArgs({ prompt: 'hi', mode: 'video' })).toMatch(/mode/);
    expect(parseGeminiArgs({ prompt: 'hi', images: [3] })).toMatch(/images/);
  });
  it('reads chat ids', () => {
    expect(chatIdOf('https://gemini.google.com/u/1/app/abc123')).toBe('abc123');
    expect(chatIdOf('https://gemini.google.com/u/1/app')).toBe('');
  });
  it('matches model names and lists them when missing', () => {
    expect(matchModel(['Fast', 'Neon', 'Thinking'], 'neon')).toBe('Neon');
    expect(matchModel(['Fast', 'Neon'], 'Pro')).toBeNull();
  });
  it('recognises refusals and quota', () => {
    expect(classifyNotice('', "I can't help with that.")?.code).toBe('refused');
    expect(classifyNotice('Try again later', '')?.code).toBe('quota');
    expect(classifyNotice('', 'Here is the answer.')).toBeNull();
  });
  it('asks for a picture when the prompt does not', () => {
    expect(imagePrompt('a red fox', false)).toBe('Create an image: a red fox');
    expect(imagePrompt('draw a fox', false)).toBe('draw a fox');
  });
  it('keeps slots apart per caller', () => { expect(slotOwner('caller:relay', 2)).toBe('gemini-web:relay:2'); });
});

/** A clock the tests move by hand; sleeping moves it forward. */
const fakeClock = () => { const clock = { at: 1_000_000, slept: [] as number[], now: () => clock.at, sleep: async (ms: number) => { clock.slept.push(ms); const until = clock.at + ms; await Promise.resolve(); clock.at = Math.max(clock.at, until); } }; return clock; };

describe('pacing', () => {
  it('starts nothing within 3 s of the last start, across slots', async () => {
    const clock = fakeClock();
    const pacer = new Pacer(3_000, clock);
    const waits = await Promise.all([pacer.waitTurn(), pacer.waitTurn(), pacer.waitTurn()]);
    expect(waits).toEqual([0, 3_000, 6_000]);
    expect(clock.slept).toEqual([3_000, 6_000]);
  });
  it('does not wait when enough time has passed', async () => {
    const clock = fakeClock();
    const pacer = new Pacer(3_000, clock);
    await pacer.waitTurn();
    clock.at += 5_000;
    expect(await pacer.waitTurn()).toBe(0);
  });
  it('never goes above 2 tabs', () => {
    expect(DEFAULT_POOL).toBe(2);
    expect(parseGeminiArgs({ prompt: 'hi' })).toMatchObject({ pool: 2 });
    expect(parseGeminiArgs({ prompt: 'hi', pool: 8 })).toMatchObject({ pool: 2 });
  });

});

describe('back-off after failures', () => {
  it('waits 1, 2, 4, 8 minutes and stays at 8, per path', () => {
    const clock = fakeClock();
    const backoff = new Backoff(undefined, clock);
    expect([1, 2, 3, 4, 5].map(() => backoff.failed('text:1'))).toEqual([60_000, 120_000, 240_000, 480_000, 480_000]);
    expect(backoff.remaining('text:1')).toBe(480_000);
    expect(backoff.remaining('image:1')).toBe(0);
    clock.at += 480_000;
    expect(backoff.remaining('text:1')).toBe(0);
  });
  it('starts over after a success', () => {
    const backoff = new Backoff(undefined, fakeClock());
    backoff.failed('p'); backoff.failed('p');
    backoff.succeeded('p');
    expect(backoff.failed('p')).toBe(60_000);
  });
  it('is for failures of the page, not of the request', () => {
    expect(['timeout', 'failed', 'quota', 'no_composer'].every(backsOff)).toBe(true);
    expect(['bad_args', 'refused', 'model_not_found', 'captcha', 'captcha_paused', 'backoff', 'forbidden_caller'].some(backsOff)).toBe(false);
    expect(pathOf({ mode: 'image', user: 1 })).toBe('image:1');
  });
});

describe('paused: captcha', () => {
  const memory = () => { const box: { state?: PauseState } = {}; return { box, store: { read: async () => box.state, write: async (state: PauseState) => { box.state = state; } } }; };
  it('is set once, stored, and survives a new instance (a restarted worker)', async () => {
    const { box, store } = memory();
    const first = new CaptchaPause(store, fakeClock());
    expect(await first.isPaused()).toBe(false);
    expect(await first.pause(7, 'gemini-web:relay:0')).toBe(true);
    expect(await first.pause(7, 'gemini-web:relay:1')).toBe(false); // already paused: no second notice
    expect(box.state).toMatchObject({ paused: true, reason: 'captcha', tabId: 7, owner: 'gemini-web:relay:0' });
    const restarted = new CaptchaPause(store);
    expect(await restarted.isPaused()).toBe(true);
    expect((await restarted.state()).since).toBe(1_000_000);
  });
  it('is cleared once, back to not paused', async () => {
    const { box, store } = memory();
    const pause = new CaptchaPause(store, fakeClock());
    expect(await pause.resume()).toBe(false);
    await pause.pause(3, 'o');
    expect(await pause.resume()).toBe(true);
    expect(box.state).toEqual(NOT_PAUSED);
    expect(await pause.isPaused()).toBe(false);
  });
  it('decides from a look at the tab: resume only when the prompt box is back and no check shows', () => {
    expect(pauseVerdict({ tabOpen: true, composer: false, blocked: true })).toBe('wait');
    expect(pauseVerdict({ tabOpen: true, composer: true, blocked: true })).toBe('wait');
    expect(pauseVerdict({ tabOpen: true, composer: true, blocked: false })).toBe('resume');
    expect(pauseVerdict({ tabOpen: false, composer: false, blocked: false })).toBe('gone');
    expect(pauseVerdict(null)).toBe('wait');
  });
  it('reads a solved page from the DOM alone', () => {
    load(captcha);
    const seen = geminiSample();
    expect(pauseVerdict({ tabOpen: true, composer: seen.composer, blocked: seen.blocked })).toBe('wait');
    load(done);
    const back = geminiSample();
    expect(pauseVerdict({ tabOpen: true, composer: back.composer, blocked: back.blocked })).toBe('resume');
  });
});

describe('new chat inside the open tab', () => {
  it('finds Gemini\'s own New chat control, so no page load is needed', () => {
    const { document: doc } = parseHTML('<html><body><side-navigation><a aria-label="New chat" href="/app">New chat</a><button aria-label="Main menu"></button></side-navigation></body></html>');
    Object.assign(globals, { document: doc, window: {}, location: { href: 'https://gemini.google.com/u/1/app/abc', pathname: '/u/1/app/abc', hostname: 'gemini.google.com' } });
    let clicked = false;
    (doc.querySelector('a') as unknown as HTMLElement).click = () => { clicked = true; };
    expect(geminiAct({ op: 'point', kind: 'new-chat' }).ok).toBe(true);
    expect(geminiAct({ op: 'click', kind: 'new-chat' }).ok).toBe(true);
    expect(clicked).toBe(true);
  });
  it('reports a page with no New chat so the caller can navigate as a last resort', () => {
    load(done);
    expect(geminiAct({ op: 'click', kind: 'new-chat' }).ok).toBe(false);
  });
});

describe('thinking level and picture options', () => {
  it('reads the levels and the ticked one, and keeps them out of the model list', () => {
    load(thinkingMenu);
    expect(geminiAct({ op: 'point', kind: 'thinking' }).ok).toBe(true);
    const read = geminiAct({ op: 'thinking-current' });
    expect(read).toMatchObject({ ok: true, text: 'Low', names: ['Low', 'Medium', 'High'] });
    expect(geminiAct({ op: 'picker-names' }).names).toEqual(['Auto', 'Hydrogen', 'Neon']);
  });
  it('points at one level by label, and not at a level that does not exist', () => {
    load(thinkingMenu);
    expect(geminiAct({ op: 'point', kind: 'thinking-option', name: 'High' }).ok).toBe(true);
    expect(geminiAct({ op: 'point', kind: 'thinking-option', name: 'Extreme' }).ok).toBe(false);
  });
  it('finds no control on a page without one (so the request still runs, thinking_set false)', () => {
    load(picker.replace(/<gem-menu-item role="menuitem">.*?<\/gem-menu-item>/s, ''));
    expect(geminiAct({ op: 'point', kind: 'thinking' }).ok).toBe(false);
    expect(geminiAct({ op: 'thinking-names' }).ok).toBe(false);
    expect(geminiAct({ op: 'thinking-current' }).ok).toBe(false);
  });
  it('matches a wanted level to the page label, ignoring case', () => {
    expect(matchThinking(['Low', 'Medium', 'High'], 'high')).toBe('High');
    expect(matchThinking(['Low', 'Medium'], 'high')).toBeNull();
    expect(matchThinking(['Low'], '')).toBeNull();
  });
  it('reads thinking and aspect_ratio, and a bad value is bad_args', () => {
    expect(parseGeminiArgs({ prompt: 'hi', thinking: 'high', aspect_ratio: '16:9' })).toMatchObject({ thinking: 'high', aspect: '16:9' });
    expect(parseGeminiArgs({ prompt: 'hi' })).toMatchObject({ thinking: '', aspect: '' });
    expect(parseGeminiArgs({ prompt: 'hi', thinking: 'extreme' })).toMatch(/thinking/);
    expect(parseGeminiArgs({ prompt: 'hi', aspect_ratio: '7:3' })).toMatch(/aspect_ratio/);
  });
  it('always names a model: the default when the request names none', () => {
    expect(parseGeminiArgs({ prompt: 'hi' })).toMatchObject({ model: 'Auto' });
    expect(parseGeminiArgs({ prompt: 'hi', model: ' Neon ' })).toMatchObject({ model: 'Neon' });
  });
  it('adds the aspect ratio line once', () => {
    const once = imagePrompt('a fox', false, '16:9');
    expect(once).toBe('Create an image: a fox\n\nAspect ratio 16:9 (landscape).');
    expect(imagePrompt(once, false, '16:9')).toBe(once);
    expect(imagePrompt('a fox', false)).toBe('Create an image: a fox');
  });
});

const CHIP = `<model-response><message-content><div class="markdown"><p>I have created it in <code>HelloAnimated.jsx</code>.</p></div></message-content>
  <immersive-entry-chip><div class="title-text">Hello World Animated Opening Sequence</div><button aria-label="Open">Open</button></immersive-entry-chip></model-response>`;
const PANEL = (body: string) => `<main>${CHIP}</main><immersive-panel><div class="title-text">Hello World Animated Opening Sequence</div>${body}</immersive-panel>`;

describe('Gemini Canvas', () => {
  it('sees a chip with the panel closed and opens it from the chip', () => {
    load(`<main>${CHIP}</main>`);
    const canvas = geminiCanvas();
    expect(canvas).toMatchObject({ found: true, open: false, title: 'Hello World Animated Opening Sequence', files: [] });
    expect(geminiAct({ op: 'click', kind: 'canvas' }).ok).toBe(true);
  });
  it('reads the editor lines in order, named by the tab, with its language', () => {
    load(PANEL(`<div role="tab" aria-selected="true">HelloAnimated.jsx</div><div class="monaco-editor" data-mode-id="javascript"><div class="line-numbers">1</div><div class="view-lines">
      <div class="view-line" style="top:19px">export default function App() {</div><div class="view-line" style="top:0px">import { motion } from 'motion/react';</div><div class="view-line" style="top:38px">}</div></div></div>`));
    const canvas = geminiCanvas();
    expect(canvas.open).toBe(true);
    expect(canvas.partial).toBe(false);
    expect(canvas.files).toEqual([{ path: 'HelloAnimated.jsx', language: 'javascript', code: "import { motion } from 'motion/react';\nexport default function App() {\n}" }]);
  });
  it('reads several editors as several files, and a scrolled editor as partial', () => {
    load(PANEL(`<div class="monaco-editor" data-mode-id="html"><div class="line-numbers">40</div><div class="view-lines"><div class="view-line">&lt;div&gt;</div></div></div>
      <div class="monaco-editor" data-mode-id="css"><div class="view-lines"><div class="view-line">body { margin: 0 }</div></div></div>`));
    const canvas = geminiCanvas();
    expect(canvas.files.map(file => file.path)).toEqual(['hello-world-animated-opening-sequence.html', 'hello-world-animated-opening-sequence.css']);
    expect(canvas.partial).toBe(true);
  });
  it('falls back to code blocks, then to a document\'s text', () => {
    load(PANEL('<pre><code class="language-python">print("hi")</code></pre>'));
    expect(geminiCanvas().files).toEqual([{ path: 'hello-world-animated-opening-sequence.py', language: 'python', code: 'print("hi")' }]);
    load(PANEL('<div class="ProseMirror"><h1>Plan</h1><p>Step one.</p></div>'));
    expect(geminiCanvas().files[0]).toMatchObject({ language: 'markdown', path: 'hello-world-animated-opening-sequence.md' });
  });
  it('finds nothing in a plain answer, and no Monaco models without Monaco', () => {
    load(done, '/u/1/app/bbb222');
    expect(geminiCanvas()).toMatchObject({ found: false, open: false, files: [] });
    expect(geminiCanvasModels()).toEqual([]);
  });
  it('reads Monaco models whole when the page has them', () => {
    const model = (path: string, language: string, code: string) => ({ uri: { path: `/canvas/${path}` }, getLanguageId: () => language, getValue: () => code });
    Object.assign(globals, { monaco: { editor: { getModels: () => [model('App.jsx', 'javascript', 'x'), model('empty.css', 'css', ' ')] } } });
    try { expect(geminiCanvasModels()).toEqual([{ path: 'App.jsx', language: 'javascript', code: 'x' }]); } finally { delete globals.monaco; }
  });
  it('runs when rebuilt from its source alone', () => {
    load(`<main>${CHIP}</main>`);
    expect(((0, eval)(`(${String(page.geminiCanvas)})`) as typeof page.geminiCanvas)(S).found).toBe(true);
  });
  it('finds a picked Canvas tool chip to take off', () => {
    load('<div role="textbox" aria-label="Enter a prompt here"></div><button aria-label="Deselect Canvas">Canvas</button>');
    expect(geminiAct({ op: 'click', kind: 'canvas-off' }).ok).toBe(true);
    load('<div role="textbox" aria-label="Enter a prompt here"></div><button aria-label="Canvas">Canvas</button>');
    expect(geminiAct({ op: 'click', kind: 'canvas-off' }).ok).toBe(false);
  });
});

describe('Canvas as text', () => {
  it('returns every file in a labelled fence after a note', () => {
    const text = canvasBlock('Hello "World"', [{ path: 'App.jsx', language: 'jsx', code: 'const a = `x`;' }, { path: 'a.md', language: 'markdown', code: 'has ``` inside' }], false);
    expect(text).toContain(`> Made in Gemini Canvas ("Hello 'World'"): shown here, nothing was saved to your PC.`);
    expect(text).toContain('```jsx file="App.jsx"\nconst a = `x`;\n```');
    expect(text).toContain('````markdown file="a.md"\nhas ``` inside\n````');
  });
  it('says when the code was partial or unreadable', () => {
    expect(canvasBlock('T', [{ path: 'a.js', language: 'js', code: 'x' }], true)).toContain('Only the part of the code in view could be read.');
    expect(canvasBlock('T', [], false)).toContain('could not be read from the page');
  });
  it('knows a tool turn by its protocol', () => {
    expect(isToolPrompt('# Tools\n\nTo use one, reply with a fenced block of exactly this form, one block per call:\n\n```tool\n{}\n```')).toBe(true);
    expect(isToolPrompt('Build me a landing page in Canvas')).toBe(false);
  });
});

describe('request ids, deadlines and cancel', () => {
  it('runs one id once: a repeat waits for the same result', async () => {
    const log = new RequestLog<{ ok: boolean; text: string }>();
    let typed = 0;
    const work = async () => { typed += 1; await new Promise(resolve => setTimeout(resolve, 20)); return { ok: true, text: 'answer' }; };
    const first = log.run('ast-1', work);
    const again = log.run('ast-1', work);
    expect(again.repeat).toBe(true);
    expect(await again.result).toEqual(await first.result);
    expect((await log.run('ast-1', work).result).text).toBe('answer');
    expect(typed).toBe(1);
    // No id: every call is its own.
    await log.run('', work).result; await log.run('', work).result;
    expect(typed).toBe(3);
  });
  it('cancels a known id, forgets the oldest past its size', () => {
    const log = new RequestLog<number>(2);
    for (const id of ['a', 'b', 'c']) log.run(id, async () => 1);
    expect(log.cancel('a')).toBe(false);
    expect(log.cancel('c')).toBe(true);
    expect(log.cancelled('c')).toBe(true);
    expect(log.cancelled('b')).toBe(false);
    expect(log.cancelled('')).toBe(false);
  });
  it('takes request_id and deadline_ms, and checks them', () => {
    const args = parseGeminiArgs({ prompt: 'hi', request_id: 'ast-0f3a', deadline_ms: 300_000 });
    expect(typeof args !== 'string' && [args.requestId, args.deadlineMs]).toEqual(['ast-0f3a', 300_000]);
    expect(parseGeminiArgs({ prompt: 'hi', deadline_ms: 5 })).toContain('deadline_ms');
    expect(parseGeminiArgs({ prompt: 'hi', request_id: 'a b' })).toContain('request_id');
    const plain = parseGeminiArgs({ prompt: 'hi' });
    expect(typeof plain !== 'string' && [plain.requestId, plain.deadlineMs]).toEqual(['', 0]);
  });
  it('watches inside the deadline, leaving room to delete the chat', () => {
    expect(watchBudget('text', 0, 1_000)).toBe(170_000);
    expect(watchBudget('text', 301_000, 1_000)).toBe(285_000);
    expect(watchBudget('image', 10_000, 9_000)).toBe(5_000);
  });
  it('does not back a signed-out or wrong-account path off: the next call looks again', () => {
    expect(backsOff('not_logged_in')).toBe(false);
    expect(backsOff('wrong_account')).toBe(false);
    expect(backsOff('cancelled')).toBe(false);
    expect(backsOff('timeout')).toBe(true);
  });
});

describe('answer integrity', () => {
  it('knows the account from the address', () => {
    expect(onAccount('https://gemini.google.com/u/1/app', 1)).toBe(true);
    expect(onAccount('https://gemini.google.com/u/1/app/abc', 1)).toBe(true);
    expect(onAccount('https://gemini.google.com/u/0/app', 1)).toBe(false);
    expect(onAccount('https://gemini.google.com/app', 1)).toBe(false);
    expect(onAccount('https://gemini.google.com/app', 0)).toBe(true);
    expect(onAccount('not a url', 1)).toBe(false);
  });
  it('calls an open fence or a stopped answer cut off', () => {
    expect(finishOf('Here:\n```js\nconst a = 1;', false)).toBe('length');
    expect(finishOf('Here:\n```js\nconst a = 1;\n```', false)).toBe('stop');
    expect(finishOf('All done.', true)).toBe('length');
  });
  it('reads a stopped answer from the page', () => {
    load('<html><body><model-response><message-content><div class="markdown"><p>Half an answer</p></div></message-content><div class="response-footer">You stopped this response</div></model-response></body></html>');
    expect(geminiRead().stopped).toBe(true);
    load(done, '/u/1/app/bbb222');
    expect(geminiRead().stopped).toBe(false);
  });
  it('says whether a stream indicator was ever seen', async () => {
    load(done, '/u/1/app/bbb222');
    const result = await geminiWatch(0, 3_000, 50);
    expect(result.reason).toBe('done');
    expect(result.sawIndicator).toBe(false);
  });
});

describe('the stable prefix of a streaming answer', () => {
  it('sends finished lines and finished sentences; an open code fence is held back', () => {
    expect(stablePrefix('One')).toBe('');
    expect(stablePrefix('One\n\nTw')).toBe('One');
    expect(stablePrefix('One\n\nTwo\n\nThr')).toBe('One\n\nTwo');
    // An open fence that names its language streams up to its last finished line; a tool block or a bare fence waits.
    expect(stablePrefix('One\n\n```js\nlet a\n\nlet b')).toBe('One\n\n```js\nlet a');
    expect(stablePrefix('One\n\n```jsx\nconst A = 1;\nconst B = 2;\n```')).toBe('One\n\n```jsx\nconst A = 1;');
    expect(stablePrefix('One\n\n```tool\n{"name": "x"\n"args"')).toBe('One');
    expect(stablePrefix('One\n\n```\nlet a\nlet b')).toBe('One');
    expect(stablePrefix('One\n\n```js\nlet a\n\nlet b\n```\n\nNext')).toBe('One\n\n```js\nlet a\n\nlet b\n```');
    expect(stablePrefix('- a\n- b\n\n')).toBe('- a\n- b');
    // A numbered list has no blank lines (live: no delta at all for one): each finished item goes out.
    expect(stablePrefix('1. The sea\n2. The tide\n3. The fo')).toBe('1. The sea\n2. The tide');
    // A long paragraph streams by sentence; the sentence being written waits.
    expect(stablePrefix('The sea is deep. It is wide. It cov')).toBe('The sea is deep. It is wide.');
    expect(stablePrefix('The sea is deep.')).toBe('');
    // A fence being opened, a table row and an open fence line are not cut inside.
    expect(stablePrefix('Intro\n``')).toBe('Intro');
    expect(stablePrefix('Intro\n| a. b | c')).toBe('Intro');
    expect(stablePrefix('Intro\n```tool\n{"name": "x. y"')).toBe('Intro');
  });
  it('only grows while an answer streams in, so the bridge sends every part once', () => {
    const answer = 'Here are six lines.\n\n1. Waves roll in. They fall back.\n2. Salt on the wind.\n3. Deep blue.\n\n```js\nsea()\n```\n\nThe end. Bye.';
    let sent = '';
    let pieces = 0;
    for (let length = 1; length <= answer.length; length += 1) {
      const stable = stablePrefix(answer.slice(0, length));
      expect(answer.startsWith(stable)).toBe(true);
      if (stable.length > sent.length) { expect(stable.startsWith(sent)).toBe(true); sent = stable; pieces += 1; }
    }
    expect(pieces).toBeGreaterThanOrEqual(6);
    expect(sent).toBe('Here are six lines.\n\n1. Waves roll in. They fall back.\n2. Salt on the wind.\n3. Deep blue.\n\n```js\nsea()\n```\n\nThe end.');
  });
});

describe('Timings', () => {
  it('gives each step the time since the last lap, adds a retry to the same step, and the steps add up to the total', () => {
    let now = 1_000;
    const timings = new Timings(1_000, () => now);
    now += 200; timings.lap('queued');
    now += 50; timings.lap('open');
    now += 30; timings.lap('open');
    timings.firstText(1_500, 1_300);
    timings.firstText(1_900, 1_300);
    now += 20;
    expect(timings.report()).toEqual({ queued: 200, open: 80, first_text: 200, total: 300 });
  });
});

describe('the picker label', () => {
  const hint = { model: 'Neon', thinking: '', names: ['Auto', 'Neon'], titles: ['Auto', 'Deeper analysis'], at: 0 };
  it('names the wanted model as a whole word; a title is mapped through the hint; anything else opens the picker', () => {
    expect(labelModel('Neon', 'Neon')).toBe('Neon');
    expect(labelModel('Neon High', 'neon', hint)).toBe('Neon');
    expect(labelModel('Neon', 'Deeper analysis', hint)).toBe('Neon');
    expect(labelModel('Neon', 'Deeper analysis')).toBeNull();
    expect(labelModel('Neonate', 'Neon')).toBeNull();
    expect(labelModel('Auto', 'Neon', hint)).toBeNull();
    expect(labelModel('', 'Neon', hint)).toBeNull();
  });
  it('reads the level from the label, or nothing', () => {
    expect(labelThinking('Neon High')).toBe('high');
    expect(labelThinking('Neon')).toBe('');
    expect(labelThinking('Highlands')).toBe('');
  });
});

describe('pre-warm', () => {
  const idle = { lane: 0, held: true, queued: 0, paused: false, backoffMs: 0 };
  it('only lane A, still held, with nothing queued, not paused and not backing off', () => {
    expect(prewarmWanted(idle)).toBe(true);
    expect(prewarmWanted({ ...idle, lane: 1 })).toBe(false);
    expect(prewarmWanted({ ...idle, held: false })).toBe(false);
    expect(prewarmWanted({ ...idle, queued: 1 })).toBe(false);
    expect(prewarmWanted({ ...idle, paused: true })).toBe(false);
    expect(prewarmWanted({ ...idle, backoffMs: 60_000 })).toBe(false);
  });
});

describe('the Chat | Task toggle and the picker on the live new-chat page (2026-12-14)', () => {
  it('finds the picker and reads its label, with Chat mode on', () => {
    load(modes);
    expect(geminiAct({ op: 'picker-current' })).toMatchObject({ ok: true, text: 'Hydrogen' });
    expect(geminiAct({ op: 'prepare' }).prepare).toMatchObject({ label: 'Hydrogen', mode: 'chat' });
    expect(geminiAct({ op: 'prepare' }).ok).toBe(true);
  });
  it('finds the picker by its structure when its label is reworded', () => {
    load(modes.replace('Open mode picker, currently Hydrogen', 'Choose how Gemini thinks'));
    expect(geminiAct({ op: 'picker-current' }).ok).toBe(true);
  });
  it('sees Task mode and offers the Chat button to press', () => {
    load(modes.replace(/aria-pressed="true"/, 'aria-pressed="false"').replace(/(>Task<\/span>[\s\S]*?)/, '$1').replace(/(<button[^>]*?)aria-pressed="false"([^>]*>\s*<span[^>]*>\s*<!---->\s*<span[^>]*>Task)/, '$1aria-pressed="true"$2'));
    expect(geminiAct({ op: 'mode-state' }).text).toBe('task');
    expect(geminiAct({ op: 'point', kind: 'mode-chat' }).ok).toBe(true);
  });
});
