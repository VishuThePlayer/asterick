/// <reference types="vite/client" />
// The whole gemini_web flow against a scripted Gemini page (gemini-fake-page.ts), with fake timers: what is typed,
// what is deleted or kept, the stages reported, and every way a request ends.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { fake, fakeTabs, resetFake } from './fake-chrome';
import { FakeGemini, pageEvents } from './gemini-fake-page';
import imageFixture from './fixtures/gemini-image.html?raw';
import dialogFixture from './fixtures/gemini-dialog.html?raw';
import richFixture from './fixtures/gemini-canvas-richtext.html?raw';

vi.mock('wxt/browser', async () => ({ browser: (await import('./fake-chrome')).fake }));
const web = await import('./gemini-web');
const { setProgressSink } = await import('./gemini-progress');

const caller = { runId: 'caller:asterick', runTitle: 'test' };
let sim: FakeGemini;
let clock = Date.UTC(2026, 11, 14, 8);
let ids = 0;

beforeEach(async () => {
  resetFake();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  // Each test starts two hours on: any back-off a test left behind has run out.
  clock += 2 * 3_600_000;
  vi.setSystemTime(clock);
  await fake.storage.local.set({ commaAllowedSites: { 'gemini.google.com': null }, commaGeminiConfig: { temp: 'off' }, commaGeminiAdopted: 1 });
  pageEvents(parseHTML('<html><body></body></html>').window as unknown as { Event: typeof Event });
  // Each test starts with free lanes, whatever the one before left running.
  await web.geminiReset({ runId: 'system', runTitle: 'test' });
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
const status = async () => body(await web.geminiStatus());
/** Moves fake time on until both lanes are free (the cleanup after an answer holds its lane a moment). */
async function lanesIdle(limitMs = 120_000) {
  const start = Date.now();
  while (((await status()).lanes.lanes as Array<{ busy: boolean }>).some(lane => lane.busy)) {
    if (Date.now() - start > limitMs) throw new Error('the lanes stayed busy');
    await vi.advanceTimersByTimeAsync(50);
  }
}

describe('a plain answer', () => {
  it('is typed once, returned with what really ran, and its chat is deleted', async () => {
    const { value } = await drive(ask({ model: 'Neon' }));
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(result).toMatchObject({ text: 'Hello there.', finish: 'stop', model: 'Neon', model_after: 'Neon', account: 1, account_label: 'Test User (test@example.com)', chat_cleanup: 'after', kept_chat_id: '' });
    expect(result.notes).toEqual([]);
    expect(result.queued_ms).toBeGreaterThanOrEqual(0);
    expect(sim.sent).toEqual(['Say hello']);
    // The answer is returned before the first delete click; the chat goes right after.
    expect(deletedEverywhere()).toHaveLength(0);
    await lanesIdle();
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
    setProgressSink(message => { if (message.kind === 'progress') stages.push(message.stage); });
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
    await lanesIdle();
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
  it('an answer with a bare <img> and button text returns the picture (the `words` exit reads the answer first)', async () => {
    sim.answers = [{ html: '<img src="https://lh3.googleusercontent.com/bare=s512" alt="a fox"><button aria-label="Share">Share</button>' }];
    const { value } = await drive(ask({ mode: 'image', prompt: 'a fox' }));
    expect(value.ok).toBe(true);
    expect(value.images).toHaveLength(1);
    expect(body(value).notes).toContain('picture:fallback');
  });
  it('nothing said and nothing drawn is `selector_drift: picture`, not "no picture"', async () => {
    // Live 2026-12-14: the answer held only button labels (they count as text in the watch, not in the answer read).
    sim.answers = [{ html: '<div class="mystery-frame"><button aria-label="Share image">Share image</button></div>', noActions: true }];
    const failed = body((await drive(ask({ mode: 'image', prompt: 'a fox' }))).value);
    expect(failed).toMatchObject({ error: 'selector_drift', detail: 'picture', sent: true });
  });
  it('no drawing mark and no picture 45 s after the send is `no_image`, with what the page said', async () => {
    // Words that keep coming with no Stop button and no picture frame: the `words` exit never sees 15 s of quiet.
    const steps = Array.from({ length: 30 }, (_, index) => `<message-content><div class="markdown"><p>${'Thinking about the fox. '.repeat(index + 1)}</p></div></message-content>`);
    sim.answers = [{ html: steps.at(-1)!, steps, streamMs: 180_000, noStop: true }];
    const { value, ms } = await drive(ask({ mode: 'image', prompt: 'a fox', deadline_ms: 320_000 }));
    expect(body(value)).toMatchObject({ error: 'no_image' });
    expect(ms).toBeGreaterThanOrEqual(45_000);
    expect(ms).toBeLessThan(75_000);
  });
  it('a page with Temporary on gets New chat before a picture is sent', async () => {
    sim.startTemp = true;
    sim.tempSticky = 1;
    sim.answers = [{ html: answerOf(imageFixture) }];
    const { value } = await drive(ask({ mode: 'image', prompt: 'a red fox' }));
    expect(value.ok).toBe(true);
    expect(sim.tempAtSend).toEqual([false]);
    expect(body(value).paths).toContain('temp:on-before-image');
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
    await lanesIdle();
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

describe('a lane is always given back (the stuck "busy" of 2026-12-14)', () => {
  const lanesBusy = async () => ((await status()).lanes.lanes as Array<{ busy: boolean }>).filter(lane => lane.busy).length;
  it('a reused tab whose scripts never return is closed and replaced before anything is typed (`tab:replaced-stuck`)', async () => {
    await drive(ask());
    await lanesIdle();
    const [stuck] = sim.pages.keys();
    sim.frozen.add(stuck!);
    sim.stuck = true;
    const { value, ms } = await drive(ask());
    expect(value.ok).toBe(true);
    expect(body(value).paths).toEqual(expect.arrayContaining(['tab:replaced-stuck', 'load:open']));
    expect(ms).toBeLessThan(30_000);
    expect(fakeTabs().some(tab => tab.id === stuck)).toBe(false);
    expect(sim.sent).toEqual(['Say hello', 'Say hello']);
  });
  it('health and snapshot replace a stuck tab too, and answer in seconds', async () => {
    await drive(ask());
    await lanesIdle();
    const [stuck] = sim.pages.keys();
    sim.frozen.add(stuck!);
    sim.stuck = true;
    const { value, ms } = await drive(web.geminiHealthTool(caller, { refresh: true }));
    expect(value.ok).toBe(true);
    expect(body(value).paths).toContain('tab:replaced-stuck');
    expect(ms).toBeLessThan(30_000);
    expect(fakeTabs().some(tab => tab.id === stuck)).toBe(false);
  });
  it('a page that freezes mid-answer: the watch gives up on its own, and the lane is free', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Slow.</p></div></message-content>', streamMs: 600_000 }];
    const running = ask({ deadline_ms: 120_000 });
    await drive(running, () => sim.sent.length === 1);
    await vi.advanceTimersByTimeAsync(2_000);
    sim.frozen.add([...sim.pages.keys()][0]!);
    sim.stuck = true;
    const { value } = await drive(running);
    expect(body(value).error).toBe('tab_unresponsive');
    // The stuck tab is closed, so the next request starts on a fresh one.
    expect(body(value).error && fakeTabs().some(tab => sim.frozen.has(tab.id))).toBe(false);
    await lanesIdle();
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Back.</p></div></message-content>' }];
    expect((await drive(ask())).value.ok).toBe(true);
  });
  it('a timeout frees the lane', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Never done.</p></div></message-content>', streamMs: 900_000 }];
    const { value } = await drive(ask({ deadline_ms: 60_000 }));
    expect(body(value).error).toBe('timeout');
    await lanesIdle();
  });
  it('cancel frees a lane whose page stopped answering', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Slow.</p></div></message-content>', streamMs: 600_000 }];
    const id = `stuck-${(ids += 1)}`;
    const running = web.geminiWeb(caller, { prompt: 'Say hello', request_id: id });
    await drive(running, () => sim.sent.length === 1);
    sim.frozen.add([...sim.pages.keys()][0]!);
    sim.stuck = true;
    expect(body(await web.geminiCancel({ request_id: id })).known).toBe(true);
    const { ms } = await drive(running);
    expect(ms).toBeLessThan(40_000);
    await lanesIdle(40_000);
  });
  it('the tab closed mid-answer: the request ends, and the lane is free', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Slow.</p></div></message-content>', streamMs: 600_000 }];
    const running = ask();
    await drive(running, () => sim.sent.length === 1);
    await fake.tabs.remove([...sim.pages.keys()][0]!);
    const { value } = await drive(running);
    expect(value.ok).toBe(false);
    await lanesIdle();
    // A failure backs its path off a minute; then the next request opens a fresh tab.
    await vi.advanceTimersByTimeAsync(61_000);
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Back.</p></div></message-content>' }];
    expect((await drive(ask())).value.ok).toBe(true);
  });
  it('gemini_reset frees a stuck lane at once and empties the queue; only the laptop route may send it', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Slow.</p></div></message-content>', streamMs: 600_000 }];
    const running = ask();
    await drive(running, () => sim.sent.length === 1);
    sim.frozen.add([...sim.pages.keys()][0]!);
    sim.stuck = true;
    expect(body(await web.geminiReset(caller)).error).toBe('forbidden_caller');
    const reset = body(await web.geminiReset({ runId: 'system', runTitle: 'admin' }));
    expect(reset.freed).toEqual([expect.objectContaining({ lane: 'A' })]);
    expect(await lanesBusy()).toBe(0);
    const { value } = await drive(running);
    expect(body(value).error).toBe('cancelled');
    sim.stuck = false;
    sim.frozen.clear();
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Back.</p></div></message-content>' }];
    expect((await drive(ask())).value.ok).toBe(true);
  });
  it('health and snapshot never hold a lane after they answer, even on a frozen tab', async () => {
    await drive(ask());
    await lanesIdle();
    sim.frozen.add([...sim.pages.keys()][0]!);
    sim.stuck = true;
    await drive(web.geminiSnapshotTool(caller));
    await drive(web.geminiHealthTool(caller, { refresh: true }));
    expect(await lanesBusy()).toBe(0);
  });
  it('the status names who holds a lane', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Slow.</p></div></message-content>', streamMs: 30_000 }];
    const running = ask({ request_id: 'seen-1' });
    await drive(running, () => sim.sent.length === 1);
    expect((await status()).lanes.lanes[0]).toMatchObject({ lane: 'A', busy: true, id: 'seen-1', kind: 'request', class: 'user' });
    await drive(running);
  });
});

describe('lane A is reused right after an answer', () => {
  it('a second one-shot a second after the first waits for lane A (its cleanup stops) instead of opening lane B', async () => {
    const first = await drive(ask());
    expect(body(first.value).paths).toContain('lane:A');
    await vi.advanceTimersByTimeAsync(1_000);
    const second = await drive(ask());
    expect(body(second.value).paths).toContain('lane:A');
    expect(body(second.value).paths).not.toContain('load:open');
    await lanesIdle();
    // The first chat's delete waited for the second request; both are gone in the end.
    expect(deletedEverywhere()).toHaveLength(2);
  });
});

describe('an answer that stands still', () => {
  const silent = '<message-content><div class="markdown"><p>Never.</p></div></message-content>';
  // An answer that never gets a word, with no Stop button and no thinking mark (a Canvas chip still "Generating" keeps
  // the watch from calling it empty).
  const nothing = { html: silent, streamMs: 900_000, noStop: true, startHtml: '<message-content><div class="markdown"></div></message-content><immersive-entry-chip aria-busy="true">Generating</immersive-entry-chip>' };
  it('no first word 60 s after the send ends as `stalled`, long before the deadline, and backs the path off with retry_at', async () => {
    sim.answers = [nothing];
    const { value, ms } = await drive(ask({ deadline_ms: 320_000 }));
    expect(body(value).error).toBe('stalled');
    expect(ms).toBeGreaterThanOrEqual(60_000);
    expect(ms).toBeLessThan(90_000);
    await lanesIdle();
    // The next call is refused at once, with when to try again and no seconds in its words.
    const refused = body((await drive(ask())).value);
    expect(refused.error).toBe('backoff');
    expect(refused.message).toBe('Gemini failed a moment ago.');
    expect(Date.parse(refused.retry_at)).toBeGreaterThan(Date.now());
  });
  it('at thinking High the first word may take up to 150 s', async () => {
    sim.answers = [nothing];
    const { value, ms } = await drive(ask({ thinking: 'high', deadline_ms: 320_000 }));
    expect(body(value).error).toBe('stalled');
    expect(ms).toBeGreaterThanOrEqual(150_000);
    expect(ms).toBeLessThan(180_000);
  });
  it('a Stop button with no text is not a stall at 61 s, and is one at 151 s', async () => {
    sim.answers = [{ html: silent, streamMs: 900_000 }];
    const { value, ms } = await drive(ask({ deadline_ms: 320_000 }));
    expect(body(value).error).toBe('stalled');
    expect(ms).toBeGreaterThanOrEqual(150_000);
    expect(ms).toBeLessThan(180_000);
  });
  it('a thinking mark seen once keeps the long limit, even after it goes', async () => {
    sim.answers = [{ ...nothing, thinkingMs: 2_000 }];
    const { value, ms } = await drive(ask({ deadline_ms: 320_000 }));
    expect(body(value).error).toBe('stalled');
    expect(ms).toBeGreaterThanOrEqual(150_000);
  });
  it('High shown in the tab keeps the long limit for a request that asked for no level', async () => {
    sim.answers = [nothing];
    sim.startLabel = 'Neon High';
    const { value, ms } = await drive(ask({ model: 'Neon', deadline_ms: 320_000 }));
    expect(body(value).error).toBe('stalled');
    expect(ms).toBeGreaterThanOrEqual(150_000);
  });
  it('a failure reply holds what the request knew: stage, paths, timings, and that it was sent', async () => {
    sim.answers = [nothing];
    const failed = body((await drive(ask({ deadline_ms: 320_000 }))).value);
    expect(failed).toMatchObject({ error: 'stalled', sent: true, stage: 'answering', streaming: false, thinking: false, prompt_chars: 9, type_via: 'script', composer_chars: 9 });
    expect(failed.paths).toEqual(expect.arrayContaining(['answer:stalled']));
    expect(failed.timings).toMatchObject({ type: expect.any(Number), send: expect.any(Number), total: expect.any(Number) });
    expect(failed.since_send_ms).toBeGreaterThanOrEqual(60_000);
  });
  it('a failure before the send says `sent: false`', async () => {
    sim.noComposer = true;
    const failed = body((await drive(ask())).value);
    expect(failed).toMatchObject({ error: 'selector_drift', sent: false, stage: 'opening' });
    expect(failed.timings.total).toBeGreaterThanOrEqual(0);
  });
  it('an answer that comes in time is not cut', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Late but whole.</p></div></message-content>', streamMs: 40_000 }];
    const result = body((await drive(ask({ deadline_ms: 320_000 }))).value);
    expect(result.text).toBe('Late but whole.');
    expect(result.timings.type_via).toBe('script');
  });
});

describe('the answer so far, while it streams', () => {
  const steps = ['<p>First block.</p>', '<p>First block.</p><p>Second bl</p>', '<p>First block.</p><p>Second block.</p><pre><code>let a', '<p>First block.</p><p>Second block.</p><pre><code>let a = 1;</code></pre><p>Tail</p>'].map(html => `<message-content><div class="markdown">${html}</div></message-content>`);
  const final = '<message-content><div class="markdown"><p>First block.</p><p>Second block.</p><pre><code>let a = 1;</code></pre><p>Tail done.</p></div></message-content>';
  it('sends only finished blocks, cumulative and growing, each a prefix of the final answer', async () => {
    const partials: Array<{ seq: number; text: string }> = [];
    setProgressSink(message => { if (message.kind === 'partial' && 'text' in message) partials.push({ seq: message.seq, text: message.text }); });
    sim.answers = [{ html: final, streamMs: 4_000, steps }];
    const result = body((await drive(ask())).value);
    expect(partials.length).toBeGreaterThanOrEqual(2);
    expect(partials.map(item => item.seq)).toEqual(partials.map((_, index) => index + 1));
    for (const [index, item] of partials.entries()) {
      expect(result.text.startsWith(item.text)).toBe(true);
      if (index) expect(item.text.startsWith(partials[index - 1]!.text) && item.text.length > partials[index - 1]!.text.length).toBe(true);
    }
    expect(partials[0]!.text).toBe('First block.');
    // The block still being written (an open code fence, a half paragraph) is never sent.
    expect(partials.some(item => item.text.includes('let a\n'))).toBe(false);
    expect(partials.some(item => item.text.includes('Second bl') && !item.text.includes('Second block.'))).toBe(false);
  });
  it('nothing listening: the page is not read for partials, and the answer is the same', async () => {
    sim.answers = [{ html: final, streamMs: 4_000, steps }];
    expect(body((await drive(ask())).value).text).toContain('Tail done.');
  });
  it('a sink that throws never fails the request, and a cancel stops the partials', async () => {
    let sent = 0;
    setProgressSink(message => { if (message.kind === 'partial') { sent += 1; throw new Error('socket gone'); } });
    sim.answers = [{ html: final, streamMs: 4_000, steps }];
    expect((await drive(ask())).value.ok).toBe(true);
    expect(sent).toBeGreaterThan(0);
    sent = 0;
    sim.answers = [{ html: final, streamMs: 60_000, steps }];
    const id = `partial-cancel-${(ids += 1)}`;
    const running = web.geminiWeb(caller, { prompt: 'Say hello', request_id: id });
    await drive(running, () => sim.sent.length === 2);
    await vi.advanceTimersByTimeAsync(1_000);
    await web.geminiCancel({ request_id: id });
    const before = sent;
    await drive(running);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent - before).toBeLessThanOrEqual(1);
  });
  it('a bridge that asks for suffixes gets only what was added; joined they are the whole stable text', async () => {
    const parts: Array<Record<string, unknown>> = [];
    setProgressSink(message => { if (message.kind === 'partial') parts.push({ ...message }); });
    sim.answers = [{ html: final, streamMs: 4_000, steps }];
    const result = body((await drive(ask({ partials: 'suffix' }))).value);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    let joined = '';
    for (const part of parts) {
      expect(part).not.toHaveProperty('text');
      expect(part.at).toBe(joined.length);
      joined += part.add as string;
    }
    expect(result.text.startsWith(joined)).toBe(true);
    expect(result.timings).toMatchObject({ partials: parts.length, partial_rewrites: 0, partial_fails: 0, partial_first_ms: expect.any(Number) });
  });
  const rewritten = ['<ol><li>One.</li></ol><p>First block.</p>', '<ol><li>Uno.</li></ol><p>First block.</p><p>Second block.</p>', '<ol><li>Uno.</li></ol><p>First block.</p><p>Second block.</p><p>Third block.</p>', '<ol><li>Uno.</li></ol><p>First block.</p><p>Second block.</p><p>Third block.</p><p>Fourth</p>'].map(html => `<message-content><div class="markdown">${html}</div></message-content>`);
  const rewrittenFinal = '<message-content><div class="markdown"><ol><li>Uno.</li></ol><p>First block.</p><p>Second block.</p><p>Third block.</p><p>Fourth block.</p></div></message-content>';
  it('a page that rewrites an early character: a reset with the whole text, then later partials again', async () => {
    const parts: Array<Record<string, unknown>> = [];
    setProgressSink(message => { if (message.kind === 'partial') parts.push({ ...message }); });
    sim.answers = [{ html: rewrittenFinal, streamMs: 8_000, steps: rewritten }];
    const result = body((await drive(ask({ partials: 'suffix' }))).value);
    const reset = parts.findIndex(part => part.reset === true);
    expect(reset).toBeGreaterThan(0);
    expect(parts[reset]).toMatchObject({ at: 0, add: expect.stringContaining('Uno.') });
    // After the reset the stream goes on: the next part extends the reset's text.
    expect(parts.length).toBeGreaterThan(reset + 1);
    expect(parts[reset + 1]!.at).toBe((parts[reset]!.add as string).length);
    expect(result.timings.partial_rewrites).toBeGreaterThanOrEqual(1);
  });
  it('the old shape skips a rewrite, as before (a bridge that does not ask for suffixes)', async () => {
    const texts: string[] = [];
    setProgressSink(message => { if (message.kind === 'partial' && 'text' in message) texts.push(message.text); });
    sim.answers = [{ html: rewrittenFinal, streamMs: 8_000, steps: rewritten }];
    await drive(ask());
    expect(texts.length).toBeGreaterThanOrEqual(1);
    expect(texts.every(text => text.startsWith(texts[0]!))).toBe(true);
    expect(texts.some(text => text.includes('Uno.'))).toBe(false);
  });
  it('a picture request sends no partials', async () => {
    const partials: unknown[] = [];
    setProgressSink(message => { if (message.kind === 'partial') partials.push(message); });
    sim.answers = [{ html: answerOf(imageFixture) }];
    await drive(ask({ mode: 'image', prompt: 'a red fox' }));
    expect(partials).toEqual([]);
  });
});

describe('the picker, read from its label first', () => {
  it('a label that already names the model: no picker click; another model: the picker opens once', async () => {
    const first = body((await drive(ask({ model: 'Neon' }))).value);
    expect(first.model).toBe('Neon');
    expect(sim.pickerOpens).toBe(1);
    await lanesIdle();
    const again = body((await drive(ask({ model: 'Neon' }))).value);
    expect(again).toMatchObject({ model: 'Neon', model_after: 'Neon' });
    expect(again.paths).toContain('model:same');
    expect(sim.pickerOpens).toBe(1);
    await lanesIdle();
    expect(body((await drive(ask({ model: 'Auto' }))).value).model).toBe('Auto');
    expect(sim.pickerOpens).toBe(2);
  });
  it('a label the lane\'s hint disagrees with: the label wins (the page reset the model)', async () => {
    await drive(ask({ model: 'Neon' }));
    await lanesIdle();
    sim.setLabel('Auto');
    const again = body((await drive(ask({ model: 'Neon' }))).value);
    expect(again.paths).not.toContain('model:same');
    expect(sim.pickerOpens).toBe(2);
    expect(again.model).toBe('Neon');
  });
  it('a model asked for by its title is matched to the label through the hint; the level in the label skips the submenu', async () => {
    await drive(ask({ model: 'Deeper analysis' }));
    await lanesIdle();
    sim.setLabel('Neon High');
    const same = body((await drive(ask({ model: 'Deeper analysis', thinking: 'high' }))).value);
    expect(same.paths).toEqual(expect.arrayContaining(['model:same', 'thinking:same-label']));
    expect(same.thinking_set).toBe(true);
    expect(sim.pickerOpens).toBe(1);
    await lanesIdle();
    // Another level only: the model stays, the picker opens for the level (this page has no level submenu).
    const other = body((await drive(ask({ model: 'Neon', thinking: 'low' }))).value);
    expect(other.paths).toEqual(expect.arrayContaining(['model:same', 'thinking:absent']));
    expect(sim.pickerOpens).toBe(2);
  });
});

describe('when an answer is done', () => {
  const html = '<message-content><div class="markdown"><p>Done soon.</p></div></message-content>';
  const answerMs = async (answer: Record<string, unknown>) => {
    sim.answers = [{ html, streamMs: 1_000, ...answer }];
    const result = body((await drive(ask())).value);
    await lanesIdle();
    return result.timings.chat_id + result.timings.answer as number;
  };
  it('stop seen and gone plus the action row: 500 ms of quiet; no action row: 1.5 s; no indicator at all: 6 s', async () => {
    const fast = await answerMs({});
    const plain = await answerMs({ noActions: true });
    const blind = await answerMs({ noStop: true });
    // The answer is finished 1.3 s after the send in every case.
    expect(fast).toBeGreaterThanOrEqual(1_300 + 500);
    expect(fast).toBeLessThan(1_300 + 1_000);
    expect(plain).toBeGreaterThanOrEqual(1_300 + 1_500);
    expect(plain).toBeLessThan(1_300 + 2_200);
    expect(blind).toBeGreaterThanOrEqual(1_300 + 6_000);
  });
});

describe('lane A pre-warmed after an answer', () => {
  it('the next request starts on the fresh new chat with no New chat click; the checks still run', async () => {
    await drive(ask());
    await lanesIdle();
    expect((await status()).lane_a_warm).toBe(true);
    const clicks = sim.newChatClicks;
    const again = body((await drive(ask())).value);
    expect(again.paths).toContain('new-chat:warm');
    expect(sim.newChatClicks).toBe(clicks);
    expect(again).toMatchObject({ text: 'Hello there.', account: 1 });
  });
  it('a CAPTCHA on the pre-warmed tab is still seen before anything is typed', async () => {
    await drive(ask());
    await lanesIdle();
    for (const page of sim.pages.values()) page.document.body.insertAdjacentHTML('beforeend', '<iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>');
    expect(body((await drive(ask())).value).error).toBe('captcha');
    expect(sim.sent).toHaveLength(1);
    await web.geminiReset({ runId: 'system', runTitle: 'test' });
    await fake.storage.local.remove('commaGeminiPause');
  });
  it('not after a failure that backs its path off, and not while a job waits for the lane', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"></div></message-content>' }];
    await drive(ask());
    await lanesIdle();
    expect((await status()).lane_a_warm).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Hello there.</p></div></message-content>' }];
    const first = ask({ pool: 1 });
    await drive(first, () => sim.sent.length >= 3);
    const second = ask({ pool: 1 });
    const done = await drive(second);
    expect(body(done.value).paths).not.toContain('new-chat:warm');
    await drive(first);
  });
});

describe('the chat id, beside the watch', () => {
  const quick = '<message-content><div class="markdown"><p>Quick.</p></div></message-content>';
  it('a short answer is returned before its chat id shows; the id is registered after and the chat deleted', async () => {
    sim.answers = [{ html: quick, streamMs: 500, idDelayMs: 6_000 }];
    const { value, ms } = await drive(ask());
    expect(body(value)).toMatchObject({ text: 'Quick.', chat_cleanup: 'after' });
    expect(ms).toBeLessThan(5_000);
    await lanesIdle();
    expect(deletedEverywhere()).toEqual(['chat1x1']);
  });
  it('a kept chat waits for its id, so "Open in Gemini" has it', async () => {
    sim.answers = [{ html: quick, streamMs: 500, idDelayMs: 4_000 }];
    const result = body((await drive(ask({ keep_chat: true }))).value);
    expect(result).toMatchObject({ kept_chat_id: 'chat1x1', chat_cleanup: 'kept' });
  });
  it('an id that never shows leaves nothing behind and does not hold the answer', async () => {
    sim.answers = [{ html: quick, streamMs: 500, idDelayMs: 60_000 }];
    const { ms } = await drive(ask());
    expect(ms).toBeLessThan(5_000);
    await lanesIdle();
    expect((await status()).cleanup.pending).toBe(0);
  });
});

describe('timings', () => {
  it('every step of an answer is timed, and the steps add up to the total', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Timed.</p></div></message-content>', streamMs: 2_000 }];
    const result = body((await drive(ask({ model: 'Neon' }))).value);
    const timings = result.timings as Record<string, number>;
    for (const step of ['queued', 'pace', 'open', 'temp', 'model', 'thinking', 'tools', 'type', 'send', 'chat_id', 'answer', 'read', 'total']) expect(timings[step], step).toBeGreaterThanOrEqual(0);
    // `type_via` says how the prompt went in; it is not a step.
    expect(timings.type_via as unknown).toBe('script');
    const steps = Object.entries(timings).filter(([key, ms]) => key !== 'total' && key !== 'first_text' && key !== 'stalled_ms' && !key.startsWith('partial') && typeof ms === 'number').reduce((sum, [, ms]) => sum + ms, 0);
    expect(Math.abs(steps - timings.total!)).toBeLessThanOrEqual(5);
    expect(timings.first_text).toBeGreaterThan(0);
    expect(timings.first_text).toBeLessThanOrEqual(timings.chat_id! + timings.answer! + 5);
  });
  it('a 20,000-character prompt that shows 1.5 s after the insert types fine (the wait grows with its length)', async () => {
    sim.typeDelayMs = 1_500;
    const prompt = `Long ${'word\n'.repeat(4_000)}end`;
    const result = body((await drive(ask({ prompt }))).value);
    expect(result.text).toBe('Hello there.');
    expect(result.timings.type_via).toBe('cdp');
    expect(result.paths).not.toContain('type:retype');
  });
  it('a prompt the box never shows is typed once more, then fails before the send', async () => {
    sim.typeDelayMs = 60_000;
    const failed = body((await drive(ask({ prompt: 'x'.repeat(5_000) }))).value);
    expect(failed).toMatchObject({ error: 'failed', sent: false, stage: 'typing', prompt_chars: 5_000, type_via: 'cdp', composer_chars: 0 });
    expect(failed.paths).toContain('type:retype');
    expect(sim.sent).toEqual([]);
  });
  it('the status names every field the bridge passes on', async () => {
    const { STATUS_PASSTHROUGH } = await import('./gemini-web-rules');
    const word = await status();
    for (const key of STATUS_PASSTHROUGH) expect(word[key], key).toBeDefined();
    expect(word.cleanup).toMatchObject({ kept: [], failed: [] });
  });
});

describe('priorities and lane B', () => {
  it('a user chat does not wait behind the autopilot: it gets lane B', async () => {
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Long.</p></div></message-content>', streamMs: 120_000 }];
    const auto = web.geminiWeb({ runId: 'caller:asterick-auto', runTitle: 'auto' }, { prompt: 'autopilot', request_id: 'auto-1' });
    await drive(auto, () => sim.sent.length === 1);
    sim.answers = [{ html: '<message-content><div class="markdown"><p>Quick.</p></div></message-content>' }];
    const user = await drive(web.geminiWeb({ runId: 'caller:asterick', runTitle: 'user' }, { prompt: 'user chat', request_id: 'user-1' }));
    expect(body(user.value).paths).toContain('lane:B');
    expect(user.ms).toBeLessThan(30_000);
    await drive(auto);
  });
});

describe('Temporary chat for plain text (live test T4)', () => {
  beforeEach(async () => { await fake.storage.local.set({ commaGeminiConfig: { temp: 'auto' } }); });
  it('a plain text one-shot runs in Temporary chat: no chat id, nothing to delete', async () => {
    const { value } = await drive(ask());
    expect(body(value)).toMatchObject({ text: 'Hello there.', temporary: true, chat_cleanup: 'temporary', kept_chat_id: '' });
    await lanesIdle();
    expect(deletedEverywhere()).toEqual([]);
    expect((await status()).cleanup.pending).toBe(0);
  });
  it('Canvas, pictures and kept chats use a normal chat', async () => {
    const kept = body((await drive(ask({ keep_chat: true }))).value);
    expect(kept).toMatchObject({ temporary: false, chat_cleanup: 'kept' });
    sim.answers = [{ html: answerOf(imageFixture) }];
    expect(body((await drive(ask({ mode: 'image', prompt: 'a fox' }))).value).temporary).toBe(false);
  });
  it('a toggle without its marker is not trusted: a normal chat, deleted, noted `temp:unavailable`', async () => {
    sim.tempNoMarker = true;
    const { value } = await drive(ask());
    expect(body(value)).toMatchObject({ temporary: false, chat_cleanup: 'after' });
    expect(body(value).notes).toContain('temp:unavailable');
    await lanesIdle();
    expect(deletedEverywhere()).toHaveLength(1);
  });
  it('a Temporary chat that got an id anyway is registered and deleted (`temp:leaked`)', async () => {
    sim.tempLeaks = true;
    const { value } = await drive(ask());
    expect(body(value).notes).toContain('temp:leaked');
    await lanesIdle();
    expect(deletedEverywhere()).toHaveLength(1);
  });
});

describe('deleting only what Comma made, safely', () => {
  it('a chat whose first prompt is not the one Comma typed is never deleted, and is listed for the owner', async () => {
    const { value } = await drive(ask({ keep_chat: true }));
    const id = body(value).kept_chat_id as string;
    // He reused the chat for something of his own: its first prompt is no longer the one Comma typed.
    sim.firstPrompts.set(id, 'Something he typed himself');
    for (const tab of sim.pages.keys()) sim.navigate(tab, 'https://gemini.google.com/u/1/app');
    await web.geminiForget(caller, { chat_id: id });
    await lanesIdle();
    expect(deletedEverywhere()).toEqual([]);
    expect((await status()).cleanup.failed).toEqual([expect.objectContaining({ id, reason: 'suspect', step: 'probe' })]);
  });
  it('an unknown confirm dialog is never pressed; the chat is not forgotten but tried again later', async () => {
    sim.deleteDialogText = 'Something else entirely?';
    await drive(ask());
    await lanesIdle();
    expect(deletedEverywhere()).toEqual([]);
    expect((await status()).cleanup.pending).toBe(1);
    const registry = (await fake.storage.local.get('commaGeminiRegistry')).commaGeminiRegistry as Record<string, { state: string; failedStep: string; tries: number }>;
    expect(Object.values(registry)).toEqual([expect.objectContaining({ state: 'done', failedStep: 'dialog', tries: 1 })]);
    // Once the dialog is back to normal, the next cleanup (after the retry time) deletes it.
    sim.deleteDialogText = 'Delete chat?';
    await vi.advanceTimersByTimeAsync(61_000);
    await drive(ask());
    await lanesIdle();
    expect(deletedEverywhere()).toHaveLength(2);
  });
  it('a chat whose page heads the prompt with "You said" (hidden, as live) is still recognised and deleted', async () => {
    sim.turnLabel = 'hidden';
    const { value } = await drive(ask({ keep_chat: true, prompt: 'Make a small HTML page that says hello' }));
    const id = body(value).kept_chat_id as string;
    for (const tab of sim.pages.keys()) sim.navigate(tab, 'https://gemini.google.com/u/1/app');
    await lanesIdle();
    const forgot = await drive(web.geminiForget(caller, { chat_id: id }));
    expect(body(forgot.value)).toMatchObject({ known: true, deleted: true });
    expect(deletedEverywhere()).toEqual([id]);
  });
  it('the label as plain text before the prompt is also recognised (the registry scans past it)', async () => {
    sim.turnLabel = 'plain';
    await drive(ask({ mode: 'image', prompt: 'a flat elephant', keep_chat: true }));
    const kept = (await status()).cleanup.kept as Array<{ id: string; reason: string }>;
    expect(kept).toEqual([expect.objectContaining({ reason: 'caller' })]);
    await lanesIdle();
    const forgot = await drive(web.geminiForget(caller, { chat_id: kept[0]!.id }));
    expect(body(forgot.value)).toMatchObject({ deleted: true });
  });
  it('a collapsed sidebar is opened to find the chat\'s row, and the chat is deleted', async () => {
    sim.sidebarCollapsed = true;
    await drive(ask());
    await lanesIdle();
    expect(sim.sidebarOpens).toBe(1);
    expect(deletedEverywhere()).toHaveLength(1);
  });
  it('the owner\'s three test chats are adopted once and deleted through the same path; his other chats are never touched', async () => {
    await fake.storage.local.set({ commaGeminiAdopted: 0 });
    sim.ownChats = { '7a8ec42e80e769d7': 'Keeper of the Light', c527763fcd93c53b: 'The Last Light', a1bfa05a15fb9dae: 'The Fog Bell', beefbeefbeefbeef: 'His own chat' };
    await drive(ask());
    await lanesIdle();
    // One cleanup pass deletes at most 3; the request's own chat and two of the three go first.
    await drive(ask());
    await lanesIdle();
    const deleted = deletedEverywhere();
    expect(deleted).toEqual(expect.arrayContaining(['7a8ec42e80e769d7', 'c527763fcd93c53b', 'a1bfa05a15fb9dae']));
    expect(deleted).not.toContain('beefbeefbeefbeef');
    expect((await fake.storage.local.get('commaGeminiAdopted')).commaGeminiAdopted).toBe(1);
  });
});
