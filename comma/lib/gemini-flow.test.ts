/// <reference types="vite/client" />
// The whole gemini_web flow against a scripted Gemini page (gemini-fake-page.ts), with fake timers: what is typed,
// what is deleted or kept, the stages reported, and every way a request ends.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { fake, resetFake } from './fake-chrome';
import { FakeGemini, pageEvents } from './gemini-fake-page';
import imageFixture from './fixtures/gemini-image.html?raw';
import dialogFixture from './fixtures/gemini-dialog.html?raw';
import richFixture from './fixtures/gemini-canvas-richtext.html?raw';

vi.mock('wxt/browser', async () => ({ browser: (await import('./fake-chrome')).fake }));
const web = await import('./gemini-web');
const { setProgressSink } = await import('./gemini-progress');

const caller = { runId: 'caller:relay', runTitle: 'test' };
let sim: FakeGemini;
let clock = Date.UTC(2026, 11, 14, 8);
let ids = 0;

beforeEach(async () => {
  resetFake();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  // Each test starts two hours on: any back-off a test left behind has run out.
  clock += 2 * 3_600_000;
  vi.setSystemTime(clock);
  await fake.storage.local.set({ commaAllowedSites: { 'gemini.google.com': null } });
  pageEvents(parseHTML('<html><body></body></html>').window as unknown as { Event: typeof Event });
  sim = new FakeGemini().install();
});
afterEach(() => { setProgressSink(null); sim.uninstall(); vi.useRealTimers(); });

/** Runs `work` while fake time moves on, and says how long it took in that time. */
async function drive<T>(work: Promise<T>, until?: () => boolean, limitMs = 900_000): Promise<{ value: T; ms: number }> {
  let settled = false;
  let value: T | undefined;
  let error: unknown;
  work.then(result => { settled = true; value = result; }, failure => { settled = true; error = failure; });
  const start = Date.now();
  while (!settled && Date.now() - start < limitMs && !(until?.())) await vi.advanceTimersByTimeAsync(50);
  if (until?.() && !settled) return { value: undefined as T, ms: Date.now() - start };
  if (!settled) throw new Error('the request did not finish');
  if (error) throw error;
  return { value: value as T, ms: Date.now() - start };
}
const ask = (args: Record<string, unknown> = {}) => web.geminiWeb(caller, { prompt: 'Say hello', request_id: `t-${(ids += 1)}`, ...args });
const body = (result: { text: string }) => JSON.parse(result.text) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const answerOf = (html: string) => /<model-response>([\s\S]*)<\/model-response>/.exec(html)?.[1] ?? html;
const deletedEverywhere = () => [...sim.pages.values()].flatMap(page => page.deleted);

describe('a plain answer', () => {
  it('is typed once, returned with what really ran, and its chat is deleted', async () => {
    const { value } = await drive(ask({ model: 'Neon' }));
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(result).toMatchObject({ text: 'Hello there.', finish: 'stop', model: 'Neon', model_after: 'Neon', account: 1, account_label: 'Test User (test@example.com)', chat_deleted: true, kept_chat_id: '' });
    expect(result.notes).toEqual([]);
    expect(result.queued_ms).toBeGreaterThanOrEqual(0);
    expect(sim.sent).toEqual(['Say hello']);
    expect(deletedEverywhere()).toHaveLength(1);
  });
  it('is never typed twice for one request id', async () => {
    const id = `same-${(ids += 1)}`;
    const first = await drive(web.geminiWeb(caller, { prompt: 'Say hello', request_id: id }));
    const again = await drive(web.geminiWeb(caller, { prompt: 'Say hello', request_id: id }));
    expect(again.value).toEqual(first.value);
    expect(sim.sent).toHaveLength(1);
  });
  it('says a cut-off answer is cut off', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Start:</p><pre><code>let a =</code></pre></div></message-content><div class="response-footer">You stopped this response</div>' }];
    expect(body((await drive(ask())).value).finish).toBe('length');
  });
});

describe('stages and cancel', () => {
  it('reports the stages of a picture in order', async () => {
    const stages: string[] = [];
    setProgressSink(message => stages.push(message.stage));
    sim.answers = [{ html: answerOf(imageFixture) }];
    const { value } = await drive(ask({ mode: 'image', prompt: 'a red fox', aspect_ratio: '16:9' }));
    expect(value.ok).toBe(true);
    expect(value.images).toHaveLength(1);
    expect(body(value).sizes).toEqual([[1344, 768]]);
    expect(stages).toEqual(['opening', 'typing', 'sent', 'drawing', 'picture-seen', 'fetching']);
  });
  it('types nothing when cancelled before the prompt is sent', async () => {
    const id = `cancel-early-${(ids += 1)}`;
    const running = web.geminiWeb(caller, { prompt: 'Say hello', request_id: id });
    await web.geminiCancel({ request_id: id });
    const { value } = await drive(running);
    expect(body(value).error).toBe('cancelled');
    expect(sim.sent).toEqual([]);
  });
  it('deletes the chat when cancelled after the prompt was sent', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Slow.</p></div></message-content>', streamMs: 120_000 }];
    const id = `cancel-late-${(ids += 1)}`;
    const running = web.geminiWeb(caller, { prompt: 'Say hello', request_id: id });
    await drive(running, () => sim.sent.length === 1);
    await vi.advanceTimersByTimeAsync(2_000);
    await web.geminiCancel({ request_id: id });
    const { value } = await drive(running);
    expect(body(value).error).toBe('cancelled');
    expect(deletedEverywhere()).toHaveLength(1);
  });
});

describe('answers that are not answers', () => {
  it('an empty answer is retried once in a new chat, then is `empty` within seconds, not minutes', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"></div></message-content>' }];
    const { value, ms } = await drive(ask());
    expect(body(value).error).toBe('empty');
    expect(sim.sent).toHaveLength(2);
    expect(ms).toBeLessThan(60_000);
  });
  it('switches a Deep Research chip off, and asks again when a plan comes back anyway', async () => {
    sim.tools = ['Deep Research'];
    const plan = '<message-content><div class="markdown"><p>Here is my research plan.</p></div></message-content><deep-research-confirmation-widget><button aria-label="Start research">Start research</button></deep-research-confirmation-widget>';
    sim.answers = [{ html: plan }, { html: '<message-content><div class="markdown"><p>The answer.</p></div></message-content>' }];
    const { value } = await drive(ask());
    const result = body(value);
    expect(result.text).toBe('The answer.');
    expect(result.notes).toEqual(expect.arrayContaining(['tool-chip:off:deep-research', 'plan:retried']));
    expect(sim.toolsAtSend[0]).toEqual([]);
  });
  it('a plan twice is `needs_confirmation`, and Start research is never pressed', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Plan.</p></div></message-content><deep-research-confirmation-widget><button aria-label="Start research">Start research</button></deep-research-confirmation-widget>' }];
    const { value } = await drive(ask());
    expect(body(value).error).toBe('needs_confirmation');
    expect(sim.sent).toHaveLength(2);
  });
  it('closes a notice with Escape only, never pressing its buttons', async () => {
    const container = /<mat-dialog-container[\s\S]*<\/mat-dialog-container>/.exec(dialogFixture)![0];
    sim.dialog = { html: container, closes: true };
    const { value } = await drive(ask());
    expect(value.ok).toBe(true);
    expect(body(value).notes).toContain('dialog:closed');
    expect(sim.dialogClicks).toEqual([]);
  });
  it('a notice Escape does not close is `dialog`, and nothing is typed', async () => {
    const container = /<mat-dialog-container[\s\S]*<\/mat-dialog-container>/.exec(dialogFixture)![0];
    sim.dialog = { html: container, closes: false };
    const { value } = await drive(ask());
    expect(body(value)).toMatchObject({ error: 'dialog', message: 'Gemini is showing a notice. Open the tab and close it.' });
    expect(sim.sent).toEqual([]);
    expect(sim.dialogClicks).toEqual([]);
  });
  it('a tab on another Google account is refused, naming it', async () => {
    sim.redirect = '/u/0/app';
    const { value } = await drive(ask());
    expect(body(value).error).toBe('wrong_account');
    expect(body(value).message).toContain('Test User (test@example.com)');
    expect(sim.sent).toEqual([]);
  });
  it('a page without its prompt box fails fast as `selector_drift`, naming the control', async () => {
    sim.noComposer = true;
    const { value, ms } = await drive(ask());
    expect(body(value)).toMatchObject({ error: 'selector_drift', detail: 'composer' });
    expect(ms).toBeLessThan(20_000);
  });
});

describe('pictures', () => {
  it('words instead of a picture are `no_image`, quoting them', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Which style would you like: watercolour or ink?</p></div></message-content>' }];
    const { value } = await drive(ask({ mode: 'image', prompt: 'a fox' }));
    expect(body(value)).toMatchObject({ error: 'no_image', detail: 'Which style would you like: watercolour or ink?' });
  });
  it('a refusal is `refused`, with Gemini\'s first sentence', async () => {
    sim.answers = [{ html: "<message-content><div class=\"markdown\"><p>I can't create that image. It shows a real person.</p></div></message-content>" }];
    const { value } = await drive(ask({ mode: 'image', prompt: 'a fox' }));
    expect(body(value)).toMatchObject({ error: 'refused', detail: "I can't create that image." });
  });
  it('a picture that cannot be fetched keeps its chat, so it opens in Gemini', async () => {
    sim.answers = [{ html: answerOf(imageFixture) }];
    sim.fetched = { images: [], failed: 1, sizes: [] };
    const { value } = await drive(ask({ mode: 'image', prompt: 'a fox' }));
    const result = body(value);
    expect(result.error).toBe('image_unreadable');
    expect(result.chat_url).toMatch(/^https:\/\/gemini\.google\.com\/u\/1\/app\/chat/);
    expect(deletedEverywhere()).toEqual([]);
  });
});

const CHIP = '<message-content><div class="markdown"><p>I made it in Canvas.</p></div></message-content><immersive-entry-chip><div class="title-text">HelloAnimated</div><span>Code</span><button aria-label="Open">Open</button></immersive-entry-chip>';
const PANEL = '<immersive-panel><div class="title-text">HelloAnimated</div><button aria-label="Close panel">close</button><div role="tab" aria-selected="true">HelloAnimated.jsx</div><div class="monaco-editor" data-mode-id="javascript"><div class="line-numbers">1</div><div class="scrollbar vertical"><div class="slider"></div></div><div class="view-lines"><div class="view-line" style="top:0px">export default function HelloAnimated() {</div></div></div></immersive-panel>';
const WHOLE = 'export default function HelloAnimated() {\n  return <h1>Hello</h1>;\n}';

describe('Canvas', () => {
  it('reads the whole file from the editor, returns it as an artifact and keeps the chat for Open in Gemini', async () => {
    sim.answers = [{ html: CHIP, panels: [PANEL] }];
    sim.monaco = [{ path: 'HelloAnimated.jsx', language: 'javascript', code: WHOLE }];
    const { value } = await drive(ask({ prompt: 'Make an animated hello' }));
    const result = body(value);
    expect(result.artifacts).toEqual([expect.objectContaining({ title: 'HelloAnimated', kind: 'react', entry: 'HelloAnimated.jsx', source: 'gemini-canvas', complete: true, read_by: ['monaco'], files: [{ path: 'HelloAnimated.jsx', language: 'javascript', content: WHOLE }] })]);
    expect(result.canvas).toMatchObject({ found: 1, read: 1, complete: true });
    expect(result.kept_chat_id).toMatch(/^chat/);
    expect(result.chat_url).toBe(`https://gemini.google.com/u/1/app/${result.kept_chat_id}`);
    expect(result.text).toContain(`> Made in Gemini Canvas ("HelloAnimated") <${result.chat_url}>: shown here`);
    expect(result.text).toContain(`\`\`\`javascript file="HelloAnimated.jsx"\n${WHOLE}\n\`\`\``);
    expect(deletedEverywhere()).toEqual([]);

    // The next request's sweep leaves the kept chat alone; forgetting it deletes it.
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Plain.</p></div></message-content>' }];
    sim.monaco = null;
    await drive(ask());
    expect(deletedEverywhere()).not.toContain(result.kept_chat_id);
    const forgot = await drive(web.geminiForget(caller, { chat_id: result.kept_chat_id }));
    expect(body(forgot.value)).toMatchObject({ known: true, deleted: true });
    expect(deletedEverywhere()).toContain(result.kept_chat_id);
  });
  it('reads the live page\'s rich-text Canvas (unknown panel, "Canvas editor" area): x.txt with its text, title clean', async () => {
    const chip = /<message-content>[\s\S]*<\/immersive-entry-chip>/.exec(richFixture)![0];
    const panel = /<div class="side-sheet" data-panel>[\s\S]*?<\/div>\n<\/body>/.exec(richFixture)![0].replace(/<\/body>$/, '');
    sim.answers = [{ html: chip, panels: [panel] }];
    const { value } = await drive(ask({ prompt: 'create x.txt with hi' }));
    const result = body(value);
    expect(result.notes ?? []).not.toContain('canvas:unread');
    expect(result.canvas).toMatchObject({ found: 1, read: 1, title: 'x.txt', read_by: ['document'] });
    expect(result.artifacts).toEqual([expect.objectContaining({ title: 'x.txt', files: [{ path: 'x.txt', language: 'text', content: 'hi' }] })]);
    expect(result.text).toContain('```text file="x.txt"\nhi\n```');
  });
  it('a Canvas that cannot be read says so, with the link, and never fails the answer', async () => {
    sim.answers = [{ html: CHIP, panels: ['<immersive-panel><div class="title-text">HelloAnimated</div><iframe title="preview"></iframe></immersive-panel>'] }];
    const { value } = await drive(ask());
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(result.canvas).toMatchObject({ found: 1, read: 0 });
    expect(result.notes).toContain('canvas:unread');
    expect(result.artifacts).toBeUndefined();
    expect(result.text).toContain(`> Made in Gemini Canvas ("HelloAnimated") <${result.chat_url}>, but its content could not be read`);
  });
});

describe('a page that changed', () => {
  it('notes a missing stream indicator, and three in a row is selector drift in the status', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Quiet answer.</p></div></message-content>', noStop: true }];
    for (let round = 0; round < 3; round += 1) expect(body((await drive(ask())).value).notes).toContain('stream-indicator:absent');
    expect(body(await web.geminiStatus()).selector_drift).toEqual([{ note: 'stream-indicator:absent', count: 3 }]);
  });
  it('gemini_health reads the page and types nothing', async () => {
    const { value } = await drive(web.geminiHealthTool(caller, { refresh: true }));
    const result = body(value);
    expect(result.missing).toEqual([]);
    expect(result.controls.composer).toBe('div[role="textbox"][aria-label*="prompt" i]');
    expect(sim.sent).toEqual([]);
  });
});

describe('a restarted service worker', () => {
  it('does not type again a request it had already sent, and answers a finished one from its record', async () => {
    await fake.storage.session.set({ commaGeminiInFlight: [
      { id: 'was-sent', phase: 'sent', at: Date.now(), chatId: 'abc' },
      { id: 'was-done', phase: 'done', at: Date.now(), chatId: '', result: { ok: true, text: '{"text":"kept"}' } },
      { id: 'not-sent', phase: 'started', at: Date.now(), chatId: '' },
    ] });
    expect(body((await drive(web.geminiWeb(caller, { prompt: 'x', request_id: 'was-sent' }))).value).error).toBe('lost_after_send');
    expect((await drive(web.geminiWeb(caller, { prompt: 'x', request_id: 'was-done' }))).value.text).toBe('{"text":"kept"}');
    expect(sim.sent).toEqual([]);
    expect((await drive(web.geminiWeb(caller, { prompt: 'x', request_id: 'not-sent' }))).value.ok).toBe(true);
    expect(sim.sent).toEqual(['x']);
  });
});
