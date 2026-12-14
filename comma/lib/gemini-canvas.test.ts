/// <reference types="vite/client" />
// Page-level fixtures for Canvas, integrity and drift (docs/design/neon-hardening-and-canvas.md, section 3), and the
// pure rules behind them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import * as page from './gemini-page';
import { pageEvents } from './gemini-fake-page';
import { GEMINI_SELECTORS as S, IDLE_CONTROLS, REQUIRED_CONTROLS } from './gemini-selectors';
import {
  artifactKind, canvasBlock, documentFile, canvasEntry, classifyNotice, cutToBytes, DriftTracker, failurePayload, finishOf, GeminiError, healthDue, interruptedVerdict,
  limitFiles, parseGeminiArgs, retryAtOf, uniquePaths, CANVAS_FILE_BYTES, composerHolds, newFacts, stallOf, Timings, typeWaitMs,
} from './gemini-web-rules';
import canvasCode from './fixtures/gemini-canvas-code.html?raw';
import canvasVirtual from './fixtures/gemini-canvas-virtual.html?raw';
import canvasDoc from './fixtures/gemini-canvas-doc.html?raw';
import canvasRich from './fixtures/gemini-canvas-richtext.html?raw';
import canvasRichCode from './fixtures/gemini-canvas-richtext-code.html?raw';
import canvasMulti from './fixtures/gemini-canvas-multi.html?raw';
import canvasStreaming from './fixtures/gemini-canvas-streaming.html?raw';
import canvasUnreadable from './fixtures/gemini-canvas-unreadable.html?raw';
import stopped from './fixtures/gemini-stopped.html?raw';
import empty from './fixtures/gemini-empty.html?raw';
import wrongAccount from './fixtures/gemini-wrong-account.html?raw';
import deepResearch from './fixtures/gemini-deep-research.html?raw';
import dialog from './fixtures/gemini-dialog.html?raw';
import noStop from './fixtures/gemini-no-stop-button.html?raw';
import healthOk from './fixtures/gemini-health-ok.html?raw';
import healthDrift from './fixtures/gemini-health-drift.html?raw';

const globals = globalThis as Record<string, unknown>;
function load(html: string, path = '/u/1/app/abc') {
  const dom = parseHTML(html);
  Object.assign(globals, { document: dom.document, window: dom.window, location: { href: `https://gemini.google.com${path}`, pathname: path, hostname: 'gemini.google.com' } });
  pageEvents(dom.window as unknown as { Event: typeof Event });
  return dom;
}
afterEach(() => { for (const key of ['document', 'window', 'location', 'monaco']) delete globals[key]; vi.useRealTimers(); });

describe('Canvas fixtures', () => {
  it('code: finds the chip and the open panel, and the editor models whole (read_by monaco)', () => {
    load(canvasCode);
    const canvas = page.geminiCanvas(S);
    expect(canvas).toMatchObject({ found: true, open: true, title: 'HelloAnimated', kind: 'code', copy: true, chips: [{ title: 'HelloAnimated', kind: 'code' }] });
    expect(canvas.partial).toBe(true);
    expect(canvas.hint).toEqual(["import { motion } from 'motion/react';", 'export default function HelloAnimated() {']);
    const whole = "import { motion } from 'motion/react';\nexport default function HelloAnimated() {\n  return <motion.h1>Hello</motion.h1>;\n}";
    const model = (path: string, code: string) => ({ uri: { path: `/c/${path}` }, getLanguageId: () => 'javascript', getValue: () => code });
    // An older panel's model is left behind: only the one holding the lines on screen is taken.
    globals.monaco = { editor: { getModels: () => [model('Old.jsx', 'const old = 1;'), model('HelloAnimated.jsx', whole)] } };
    expect(page.geminiCanvasModels(canvas.hint)).toEqual([{ path: 'HelloAnimated.jsx', language: 'javascript', code: whole }]);
  });

  it('virtual: Copy is captured whole, and the real clipboard is never written', async () => {
    const { document: doc } = load(canvasVirtual);
    const full = Array.from({ length: 200 }, (_, index) => `const line${index + 1} = ${index + 1};`).join('\n');
    const written: string[] = [];
    const clipboard = Object.create({ writeText: async (text: string) => { written.push(text); } }) as { writeText: (text: string) => Promise<void> };
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard }, configurable: true });
    // Gemini's own Copy handler.
    doc.querySelector('[aria-label="Copy code"]')!.addEventListener('click', () => { void clipboard.writeText(full); });
    const copied = await page.geminiCanvasCopy(S);
    expect(copied).toEqual({ ok: true, text: full, reason: '' });
    expect(copied.text.split('\n')).toHaveLength(200);
    expect(written).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(clipboard, 'writeText')).toBe(false);
    // The page's DOM had only 30 lines: that read alone is partial.
    expect(page.geminiCanvas(S)).toMatchObject({ partial: true });
    expect(page.geminiCanvas(S).files[0]?.code.split('\n')).toHaveLength(30);
  });

  it('virtual: a Copy button that copies nothing is said, not hung on', async () => {
    vi.useFakeTimers();
    load(canvasVirtual);
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => undefined } }, configurable: true });
    const running = page.geminiCanvasCopy(S);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(await running).toMatchObject({ ok: false, reason: 'copy-not-called' });
  });

  it('virtual: the scroll harvest collects all 200 lines as the editor draws them, and confirms the count', async () => {
    vi.useFakeTimers();
    const { document: doc } = load(canvasVirtual);
    const all = Array.from({ length: 200 }, (_, index) => `const line${index + 1} = ${index + 1};`);
    let top = 0;
    const lines = doc.querySelector('.view-lines')!;
    const draw = () => { const first = Math.floor(top / 19); lines.innerHTML = all.slice(first, first + 30).map((text, index) => `<div class="view-line" style="top:${(first + index) * 19}px;height:19px">${text}</div>`).join(''); };
    doc.querySelector('.monaco-scrollable-element')!.addEventListener('wheel', event => { top = Math.max(0, Math.min((200 - 30) * 19, top + ((event as unknown as { deltaY: number }).deltaY))); draw(); });
    const running = page.geminiCanvasScroll(S);
    await vi.advanceTimersByTimeAsync(10_000);
    const read = await running;
    expect(read).toMatchObject({ ok: true, lines: 200, complete: true, language: 'javascript' });
    expect(read.code).toBe(all.join('\n'));
  });

  it('virtual: lines the editor never draws leave the harvest incomplete', async () => {
    vi.useFakeTimers();
    load(canvasVirtual);
    const running = page.geminiCanvasScroll(S);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await running).toMatchObject({ ok: true, lines: 30, complete: true });
    // A gap (line 5 missing) is never called complete.
    const { document: doc } = load(canvasVirtual);
    doc.querySelectorAll('.view-line')[4]!.remove();
    const gap = page.geminiCanvasScroll(S);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await gap).toMatchObject({ complete: false });
  });

  it('doc: a text Canvas is read as markdown and becomes <title>.md', () => {
    load(canvasDoc);
    const canvas = page.geminiCanvas(S);
    expect(canvas.kind).toBe('document');
    expect(canvas.files[0]?.path).toBe('launch-plan.md');
    expect(page.geminiRead(S, 'canvas-doc').text).toBe('# Launch plan\n\nFirst, **ship** the beta.\n\n- Invite ten users\n- Collect notes');
  });

  it('live DOM (2026-12-14): a rich-text Canvas in an unknown panel is found from "Canvas editor" and read, title without "Export"', () => {
    load(canvasRich);
    const canvas = page.geminiCanvas(S);
    expect(canvas).toMatchObject({ found: true, open: true, title: 'x.txt', kind: 'document', busy: false, chips: [{ title: 'x.txt', kind: 'document' }] });
    expect(canvas.files).toEqual([{ path: 'x.txt', language: 'text', code: 'hi' }]);
    // The tooltip is not the document's text.
    expect(page.geminiRead(S, 'canvas-doc').text).toBe('hi');
    expect(documentFile(canvas.title, 'hi', canvas.files[0]!.code)).toEqual({ path: 'x.txt', language: 'text', code: 'hi' });
    // Its Close button is found inside the panel, so the panel can be closed.
    expect(page.geminiAct({ op: 'point', kind: 'canvas-close' }, S).ok).toBe(true);
  });

  it('live DOM: a rich-text Canvas with prose and a code block is a document with the code fenced', () => {
    load(canvasRichCode);
    const canvas = page.geminiCanvas(S);
    expect(canvas).toMatchObject({ title: 'Setup guide', kind: 'document' });
    const markdown = page.geminiRead(S, 'canvas-doc').text;
    expect(markdown).toBe('# Setup guide\n\nInstall it, then run:\n\n```python\nimport sys\nprint(sys.argv)\n```\n\nThat is all.');
    expect(documentFile(canvas.title, markdown, '')).toEqual({ path: 'setup-guide.md', language: 'markdown', code: markdown });
  });

  it('live DOM: a rich-text Canvas that is only a code block, titled as a file, is that file with its code as written', () => {
    load(canvasRichCode.replace(/Setup guide/g, 'app.py').replace(/<h1>.*?<\/h1><p>Install it, then run:<\/p>/, '').replace('<p>That is all.</p>', ''));
    const canvas = page.geminiCanvas(S);
    expect(canvas).toMatchObject({ title: 'app.py', kind: 'code' });
    expect(canvas.files).toEqual([{ path: 'app.py', language: 'python', code: 'import sys\nprint(sys.argv)' }]);
    expect(documentFile('app.py', '```python\nimport sys\nprint(sys.argv)\n```', 'import sys print(sys.argv)')).toEqual({ path: 'app.py', language: 'python', code: 'import sys\nprint(sys.argv)' });
  });

  it('a title is read without the button labels next to it', () => {
    const html = canvasDoc.replace('<div class="title-text">Launch plan</div>\n  <div class="ProseMirror"', '<div class="title-text">Launch plan<span>Export</span><span>Share</span></div>\n  <div class="ProseMirror"');
    expect(html).toContain('Launch plan<span>Export');
    load(html);
    expect(page.geminiCanvas(S).title).toBe('Launch plan');
  });

  it('multi: two chips are listed in order and each opens by its index; one artifact with the page as entry', () => {
    const { document: doc } = load(canvasMulti);
    const canvas = page.geminiCanvas(S);
    expect(canvas.chips.map(chip => chip.title)).toEqual(['index.html', 'styles.css']);
    const pressed: number[] = [];
    doc.querySelectorAll('immersive-entry-chip button').forEach((button, index) => button.addEventListener('click', () => pressed.push(index)));
    expect(page.geminiAct({ op: 'click', kind: 'canvas', name: '1' }, S).ok).toBe(true);
    expect(pressed).toEqual([1]);
    const files = uniquePaths([{ path: 'styles.css', language: 'css', code: 'a' }, { path: 'index.html', language: 'html', code: '<p>' }]);
    expect(canvasEntry(files)).toBe('index.html');
    expect(artifactKind(files)).toBe('html');
    expect(artifactKind([{ path: 'App.jsx', language: 'javascript' }])).toBe('react');
    expect(artifactKind([{ path: 'a.md', language: 'markdown' }])).toBe('markdown');
    expect(uniquePaths([{ path: 'a.js' }, { path: 'a.js' }, { path: 'A.js' }]).map(file => file.path)).toEqual(['a.js', 'a-2.js', 'A-3.js']);
  });

  it('streaming: canvasBusy keeps the watch from finishing', async () => {
    load(canvasStreaming);
    expect(page.geminiSample(S)).toMatchObject({ canvasBusy: true, canvasChips: 1 });
    expect((await page.geminiWatch(0, 900, 50, false, S)).reason).toBe('timeout');
  });

  it('unreadable: found, no files, and no throw', () => {
    load(canvasUnreadable);
    expect(page.geminiCanvas(S)).toMatchObject({ found: true, open: true, files: [], kind: '' });
  });
});

describe('answer integrity fixtures', () => {
  it('stopped: the answer is cut off', () => {
    load(stopped);
    const read = page.geminiRead(S);
    expect(read.stopped).toBe(true);
    expect(finishOf(read.text, read.stopped)).toBe('length');
  });
  it('empty: `empty` after 10 s of nothing, not the 170 s watch', async () => {
    vi.useFakeTimers();
    load(empty);
    const watching = page.geminiWatch(0, 170_000, 1_500, false, S);
    await vi.advanceTimersByTimeAsync(10_500);
    const outcome = await watching;
    expect(outcome).toMatchObject({ reason: 'empty', sawText: false });
  });
  it('no stop button: a done watch says it never saw an indicator', async () => {
    load(noStop);
    expect(await page.geminiWatch(0, 3_000, 50, false, S)).toMatchObject({ reason: 'done', sawIndicator: false });
  });
  it('wrong account: the account button names who is signed in', () => {
    load(wrongAccount, '/u/0/app');
    expect(page.geminiAct({ op: 'account' }, S)).toMatchObject({ ok: true, text: 'Google Account: Other Person (other@example.com)' });
  });
  it('deep research: the picked tool chip is listed and switched off, and the plan is seen', () => {
    const { document: doc } = load(deepResearch);
    expect(page.geminiAct({ op: 'tool-chips' }, S).names).toEqual(['Deep Research']);
    let off = false;
    doc.querySelector('[aria-label="Deselect Deep Research"]')!.addEventListener('click', () => { off = true; });
    expect(page.geminiAct({ op: 'click', kind: 'tool-off', name: 'deep research' }, S).ok).toBe(true);
    expect(off).toBe(true);
    expect(page.geminiSample(S).plan).toBe(true);
    const read = page.geminiRead(S);
    expect(read.plan).toBe(true);
    expect(read.text).not.toContain('Start research');
  });
  it('dialog: a notice is seen (its text kept), Gemini\'s own Delete dialog is not', () => {
    load(dialog);
    expect(page.geminiSample(S).dialog).toContain('Meet the new Gemini');
    load('<html><body><div role="dialog">Delete chat? <button>Delete</button></div></body></html>');
    expect(page.geminiSample(S).dialog).toBe('');
  });
});

describe('gemini_health fixtures', () => {
  it('a healthy idle page matches every control it can check', () => {
    load(healthOk, '/u/1/app');
    const health = page.geminiHealth(S, [...IDLE_CONTROLS], [...REQUIRED_CONTROLS]);
    expect(health.missing).toEqual([]);
    expect(health.controls).toMatchObject({ composer: 'div[role="textbox"][aria-label*="prompt" i]', send: 'button ~ /^send message$/', stop: 'not-shown', 'canvas-panel': 'not-shown' });
  });
  it('a drifted page names the missing controls', () => {
    load(healthDrift, '/u/1/app');
    const health = page.geminiHealth(S, [...IDLE_CONTROLS], [...REQUIRED_CONTROLS]);
    expect(health.missing).toEqual(['composer', 'send']);
    expect(health.required_missing).toEqual(['composer', 'send']);
  });
  it('runs when rebuilt from its source alone', () => {
    load(healthOk, '/u/1/app');
    const alone = (0, eval)(`(${String(page.geminiHealth)})`) as typeof page.geminiHealth;
    expect(alone(S, [...IDLE_CONTROLS], [...REQUIRED_CONTROLS]).missing).toEqual([]);
  });
});

describe('fixture capture', () => {
  it('keeps the controls and blanks what is personal', () => {
    load('<html><head><script>secret()</script></head><body><nav><conversations-list><div class="conversation"><a href="/u/1/app/abcdef123" title="My tax return">My tax return</a><button aria-label="More options for My tax return">more</button></div></conversations-list></nav><a aria-label="Google Account: Jane Doe (jane@mail.com)" href="#">J</a><model-response><message-content><div class="markdown"><p>Your salary is 100</p></div></message-content><img src="blob:https://gemini.google.com/123"></model-response><button aria-label="Send message">send</button></body></html>', '/u/1/app/abcdef123');
    const html = page.geminiSnapshot();
    for (const kept of ['aria-label="Send message"', 'model-response', 'Google Account: Test User (someone@example.com)', 'blob:https://gemini.google.com/fixture', '/u/1/app/fixture']) expect(html).toContain(kept);
    for (const gone of ['secret()', 'salary', 'tax', 'jane@mail.com', 'Jane', 'abcdef123']) expect(html).not.toContain(gone);
  });
});

describe('rules', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0);
  it('reads when a limit ends', () => {
    const at = new Date(retryAtOf('You reached your limit. It resets at 6:40 PM.', now));
    expect([at.getHours(), at.getMinutes()]).toEqual([18, 40]);
    expect(at.getTime()).toBeGreaterThan(now);
    expect(retryAtOf('Try again in 3 hours', now)).toBe(new Date(now + 3 * 3_600_000).toISOString());
    expect(retryAtOf('try again in 20 minutes', now)).toBe(new Date(now + 20 * 60_000).toISOString());
    expect(new Date(retryAtOf('Come back tomorrow', now)).getHours()).toBe(0);
    expect(retryAtOf('Something went wrong', now)).toBe('');
    expect(retryAtOf('resets at 13:61 pm', now)).toBe('');
  });
  it('puts retry_at on a quota, also when the limit is inside the answer area', () => {
    expect(classifyNotice('You have reached your limit. Try again in 2 hours.', '', now)).toMatchObject({ code: 'quota', extra: { retryAt: new Date(now + 7_200_000).toISOString() } });
    expect(classifyNotice('', "You've reached your Thinking limit. It resets at 6:40 PM.", now)?.code).toBe('quota');
    expect(classifyNotice('', 'Here is a long answer about rate limits and how they reset.', now)).toBeNull();
  });
  it('a failure carries its extras, short', () => {
    const error = new GeminiError('refused', 'Gemini declined.', { detail: 'x'.repeat(900), chatUrl: 'https://gemini.google.com/u/1/app/a' });
    const payload = failurePayload(error);
    expect(payload).toMatchObject({ error: 'refused', message: 'Gemini declined.', chat_url: 'https://gemini.google.com/u/1/app/a' });
    expect(payload.detail).toHaveLength(600);
    expect(failurePayload(new GeminiError('timeout', 't'))).toEqual({ error: 'timeout', message: 't', sent: false });
  });
  it('a failure carries what the request knew: stage, paths, timings, the time since the send', () => {
    const timings = new Timings(1_000, () => 9_000);
    const facts = { ...newFacts(['lane:A', 'type:cdp'], timings), stage: 'answering' as const, sent: true, sentAt: 4_000, promptChars: 20_000, typeVia: 'cdp' as const, composerChars: 19_990, streaming: true };
    expect(failurePayload(new GeminiError('stalled', 'Gemini did not start answering.'), facts, 9_000)).toEqual({
      error: 'stalled', message: 'Gemini did not start answering.', sent: true, stage: 'answering', paths: ['lane:A', 'type:cdp'], timings: { total: 8_000 },
      since_send_ms: 5_000, streaming: true, thinking: false, prompt_chars: 20_000, type_via: 'cdp', composer_chars: 19_990,
    });
    // A request lost after a restart was sent, whatever else is known.
    expect(failurePayload(new GeminiError('lost_after_send', 'lost', { sent: true }))).toMatchObject({ sent: true });
  });
  it('the stall rule: a Stop button or a thinking mark seen once keeps 150 s before the first word', () => {
    const base = { sentAt: 0, high: false, sawText: false, lastGrowthAt: 0, streaming: false, thinking: false };
    expect(stallOf({ ...base, now: 61_000 })).toBe('no_start');
    expect(stallOf({ ...base, now: 61_000, streaming: true })).toBeNull();
    expect(stallOf({ ...base, now: 61_000, sawIndicator: true })).toBeNull();
    expect(stallOf({ ...base, now: 151_000, sawIndicator: true })).toBe('no_start');
    expect(stallOf({ ...base, now: 61_000, high: true })).toBeNull();
  });
  it('the read-back of a typed prompt waits longer for a long one and ignores whitespace', () => {
    expect(typeWaitMs(0)).toBe(1_000);
    expect(typeWaitMs(20_000)).toBe(2_000);
    expect(typeWaitMs(200_000)).toBe(6_000);
    expect(composerHolds('Line one line two', 'Line one\nline two')).toBe(true);
    expect(composerHolds('Line one', 'Line one\nline two')).toBe(false);
  });
  it('takes partials "suffix" (a bridge that reads suffixes) and refuses another shape', () => {
    expect(parseGeminiArgs({ prompt: 'hi' })).toMatchObject({ partials: 'text' });
    expect(parseGeminiArgs({ prompt: 'hi', partials: 'suffix' })).toMatchObject({ partials: 'suffix' });
    expect(parseGeminiArgs({ prompt: 'hi', partials: 'diff' })).toMatch(/partials must be/);
  });
  it('three requests in a row with one degraded note are drift; one without it starts over', () => {
    const drift = new DriftTracker();
    drift.observe(['stream-indicator:absent', 'dialog:closed']);
    drift.observe(['stream-indicator:absent']);
    expect(drift.drift()).toEqual([]);
    drift.observe(['stream-indicator:absent', 'send:cdp-enter']);
    expect(drift.drift()).toEqual([{ note: 'stream-indicator:absent', count: 3 }]);
    drift.observe([]);
    expect(drift.drift()).toEqual([]);
  });
  it('health runs on the first request and then every 6 hours', () => {
    expect(healthDue(0, now)).toBe(true);
    expect(healthDue(now - 3_600_000, now)).toBe(false);
    expect(healthDue(now - 6 * 3_600_000, now)).toBe(true);
  });
  it('a request found after a restart: replayed, lost, or run', () => {
    expect(interruptedVerdict(undefined)).toBe('run');
    expect(interruptedVerdict({ id: 'a', phase: 'started', at: 0, chatId: '' })).toBe('run');
    expect(interruptedVerdict({ id: 'a', phase: 'sent', at: 0, chatId: 'c' })).toBe('lost');
    expect(interruptedVerdict({ id: 'a', phase: 'done', at: 0, chatId: '' })).toBe('lost');
    expect(interruptedVerdict({ id: 'a', phase: 'done', at: 0, chatId: '', result: {} })).toBe('replay');
  });
  it('limits a Canvas answer to 512 KB a file, 20 files and 2 MB', () => {
    const big = 'é'.repeat(CANVAS_FILE_BYTES);
    const one = limitFiles([{ path: 'a.txt', language: '', code: big }]);
    expect(one.complete).toBe(false);
    expect(new TextEncoder().encode(one.files[0]!.code).length).toBeLessThanOrEqual(CANVAS_FILE_BYTES);
    expect(cutToBytes('aé', 2)).toBe('a');
    const many = limitFiles(Array.from({ length: 25 }, (_, n) => ({ path: `f${n}.js`, language: 'js', code: 'x' })));
    expect([many.files.length, many.complete]).toEqual([20, false]);
    expect(limitFiles([{ path: 'a.js', language: 'js', code: 'ok' }]).complete).toBe(true);
  });
  it('writes the kept chat link into the Canvas note, and only a Gemini link', () => {
    const url = 'https://gemini.google.com/u/1/app/abc';
    expect(canvasBlock('T', [{ path: 'a.js', language: 'js', code: 'x' }], false, url)).toContain(`> Made in Gemini Canvas ("T") <${url}>: shown here`);
    expect(canvasBlock('T', [], false, url)).toBe(`> Made in Gemini Canvas ("T") <${url}>, but its content could not be read from the page. Nothing was saved to your PC.`);
    expect(canvasBlock('T', [], false, 'https://evil.example/x')).not.toContain('<');
    const ui = /^> Made in Gemini Canvas(?: \("([^"]*)"\))?(?: <(https:\/\/gemini\.google\.com\/[^>\s]+)>)?(:|,)/;
    expect(ui.exec(canvasBlock('T', [], false, url))?.slice(1)).toEqual(['T', url, ',']);
  });
  it('takes canvas: true|false', () => {
    expect(parseGeminiArgs({ prompt: 'x', canvas: true })).toMatchObject({ canvas: true });
    expect(parseGeminiArgs({ prompt: 'x' })).toMatchObject({ canvas: false });
    expect(parseGeminiArgs({ prompt: 'x', canvas: 'yes' })).toMatch(/canvas/);
  });
});
