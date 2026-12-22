// The whole aistudio_chat flow against a scripted AI Studio page (aistudio-fake-page.ts), with fake timers: what is
// typed and set, what is deleted or kept, when the answer counts as done, and the tab and restart rules (plan 7, phase 1).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { fake, fakeTabs, resetFake, scriptRunner } from './fake-chrome';
import { FakeAiStudio } from './aistudio-fake-page';
import { pageEvents } from './gemini-fake-page';
import { probeHashOf } from './chat-registry';

vi.mock('wxt/browser', async () => ({ browser: (await import('./fake-chrome')).fake }));
const web = await import('./aistudio-web');
const tabs = await import('./agent-tabs');
const { setProgressSink } = await import('./gemini-progress');

const caller = { runId: 'caller:asterick', runTitle: 'test' };
let sim: FakeAiStudio;
let clock = Date.UTC(2026, 11, 15, 8);
let ids = 0;

beforeEach(async () => {
  resetFake();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  clock += 2 * 3_600_000;
  vi.setSystemTime(clock);
  await fake.storage.local.set({ commaAllowedSites: { 'aistudio.google.com': null } });
  pageEvents(parseHTML('<html><body></body></html>').window as unknown as { Event: typeof Event });
  await web.aistudioReset({ runId: 'system', runTitle: 'test' });
  sim = new FakeAiStudio().install();
});
afterEach(() => { setProgressSink(null); sim.uninstall(); vi.useRealTimers(); });

/** Runs `work` while fake time moves on, and says how long it took in that time. */
async function drive<T>(work: Promise<T>, until?: () => boolean, limitMs = 900_000): Promise<{ value: T; ms: number; settled: boolean }> {
  let settled = false;
  let value: T | undefined;
  let error: unknown;
  work.then(result => { settled = true; value = result; }, failure => { settled = true; error = failure; });
  const start = Date.now();
  while (!settled && Date.now() - start < limitMs && !(until?.())) await vi.advanceTimersByTimeAsync(50);
  if (!settled) return { value: undefined as T, ms: Date.now() - start, settled: false };
  if (error) throw error;
  return { value: value as T, ms: Date.now() - start, settled: true };
}
const ask = (args: Record<string, unknown> = {}) => web.aistudioChat(caller, { prompt: 'Say hello', request_id: `t-${(ids += 1)}`, ...args });
const body = (result: { text: string }) => JSON.parse(result.text) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const status = async () => body(await web.aistudioStatus());
const registry = async () => ((await fake.storage.local.get('commaAiStudioRegistry')).commaAiStudioRegistry ?? {}) as Record<string, { state: string; failedStep: string; reason: string }>;
async function lanesIdle(limitMs = 120_000) {
  const start = Date.now();
  while (((await status()).lanes.lanes as Array<{ busy: boolean }>).some(lane => lane.busy)) {
    if (Date.now() - start > limitMs) throw new Error('the lanes stayed busy');
    await vi.advanceTimersByTimeAsync(50);
  }
}

describe('a plain answer', () => {
  it('runs in Temporary chat with the model read back, the level and Search set, and returns the 6.1 shape', async () => {
    const stages: string[] = [];
    setProgressSink(message => { if (message.kind === 'progress') stages.push(message.stage); });
    sim.answers = [{ html: '<p>Hello there.</p>', thinkingMs: 2_000, seconds: 7.4 }];
    const { value } = await drive(ask({ model: 'gemini-4-hydrogen', thinking: 'high' }));
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(result).toMatchObject({ text: 'Hello there.', model: 'gemini-4-hydrogen', model_label: 'Gemini 4 Hydrogen', thinking_asked: 'high', thinking_applied: 'high', search_applied: false, ui_seconds: 7.4, finish: 'stop', chat_id: '', chat_url: '', temporary: true });
    expect(result.notes).toContain('temp:on');
    expect(result.timings).toMatchObject({ open: expect.any(Number), settings: expect.any(Number), type: expect.any(Number), send: expect.any(Number), answer: expect.any(Number), read: expect.any(Number), total: expect.any(Number) });
    expect(sim.sent).toEqual(['Say hello']);
    expect(sim.atSend[0]).toMatchObject({ temp: true, model: 'gemini-4-hydrogen', thinking: 'High' });
    // The thought panel is never part of the answer.
    expect(result.text).not.toMatch(/hidden plan/);
    expect(stages).toEqual(['opening', 'typing', 'sent', 'thinking', 'answering']);
    expect(sim.saved.size).toBe(0);
    expect(sim.clipboardWrites).toEqual([]);
  });

  it('reads the answer from "Copy as Markdown" (wrapped, his clipboard untouched) when it says what the page says', async () => {
    sim.answers = [{ html: '<p>Run this:</p><pre><code>print(1)</code></pre>', markdown: 'Run this:\n\n```python\nprint(1)\n```' }];
    const result = body((await drive(ask())).value);
    expect(result.text).toBe('Run this:\n\n```python\nprint(1)\n```');
    expect(result.paths).toContain('read:copy');
    expect(sim.copyClicks).toBe(1);
    expect(sim.clipboardWrites).toEqual([]);
  });

  it('keeps the DOM reading when the copy says something else, and notes it', async () => {
    sim.answers = [{ html: '<p>Hello there.</p>', markdown: 'Something else entirely.' }];
    const result = body((await drive(ask())).value);
    expect(result.text).toBe('Hello there.');
    expect(result.notes).toContain('copy:mismatch');
  });

  it('a repeat request_id types nothing twice', async () => {
    const id = `same-${(ids += 1)}`;
    const first = await drive(web.aistudioChat(caller, { prompt: 'Say hello', request_id: id }));
    const again = await drive(web.aistudioChat(caller, { prompt: 'Say hello', request_id: id }));
    expect(again.value).toEqual(first.value);
    expect(sim.sent).toHaveLength(1);
  });

  it('returns the sources of a grounded answer, with Search on as asked', async () => {
    sim.answers = [{ html: '<p>Paris.</p>', sources: [{ title: 'Paris - Wikipedia', url: 'https://en.wikipedia.org/wiki/Paris' }] }];
    const result = body((await drive(ask({ search: true }))).value);
    expect(result.search_applied).toBe(true);
    expect(result.sources).toEqual([{ title: 'Paris - Wikipedia', url: 'https://en.wikipedia.org/wiki/Paris' }]);
    expect(sim.atSend[0]!.switches['Grounding with Google Search']).toBe(true);
  });
});

describe('the run settings', () => {
  it('an unknown model fails before typing (model_not_found, sent: false)', async () => {
    const result = body((await drive(ask({ model: 'gemini-9-ultra' }))).value);
    expect(result).toMatchObject({ error: 'model_not_found', sent: false });
    expect(sim.sent).toEqual([]);
    expect([...sim.pages.values()].every(page => (page.document.querySelector('textarea') as HTMLTextAreaElement | null)?.value === '')).toBe(true);
  });

  it('a model behind Unlock is model_locked, not retried, and out until the models are read again', async () => {
    expect(body((await drive(ask({ model: 'gemini-4-carbon' }))).value)).toMatchObject({ error: 'model_locked', sent: false });
    expect(sim.dialogClicks).toEqual([]);
    await lanesIdle();
    expect(body((await drive(ask({ model: 'gemini-4-carbon' }))).value).error).toBe('model_locked');
    expect(sim.sent).toEqual([]);
  });

  it('a thinking level not offered is noted, not failed (Neon has no Minimal: off goes to Low)', async () => {
    const { value } = await drive(ask({ model: 'gemini-4-neon', thinking: 'off' }));
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(result).toMatchObject({ thinking_asked: 'off', thinking_applied: 'low' });
    expect(result.notes).toContain('thinking:off->low');
    expect(sim.atSend[0]!.thinking).toBe('Low');
  });

  it('Search left on by the page is switched off when not asked, and so is any other tool that is on', async () => {
    sim.startSwitches = { 'Grounding with Google Search': true, 'Code execution': true };
    const result = body((await drive(ask())).value);
    expect(result.search_applied).toBe(false);
    expect(sim.atSend[0]!.switches).toMatchObject({ 'Grounding with Google Search': false, 'Code execution': false });
    expect(result.notes).toContain('tool:off:code-execution');
  });
});

describe('done needs every sign', () => {
  it('waits for the new turn\'s footer after Stop goes, and reads its seconds', async () => {
    sim.answers = [{ html: '<p>Hello there.</p>', footerDelayMs: 1_000, seconds: 3.2 }];
    const result = body((await drive(ask())).value);
    expect(result.ui_seconds).toBe(3.2);
    expect(result.notes).not.toContain('footer:absent');
  });

  it('with Stop seen and no footer at all: done after 1.5 s of quiet, noted footer:absent', async () => {
    sim.answers = [{ html: '<p>Hello there.</p>', noFooter: true }];
    const result = body((await drive(ask())).value);
    expect(result.text).toBe('Hello there.');
    expect(result.notes).toContain('footer:absent');
  });

  it('a page with no Stop and no footer is not done (only the stall rule ends it)', async () => {
    sim.answers = [{ html: '<p>Hello there.</p>', noStop: true, noFooter: true, streamMs: 500 }];
    const running = ask();
    const early = await drive(running, undefined, 20_000);
    expect(early.settled).toBe(false);
    const { value } = await drive(running);
    expect(body(value).notes).toContain('answer:stalled');
  });
});

describe('cleanup', () => {
  it('without Temporary chat: the caller\'s promise resolves before the first delete click; the prompt goes right after', async () => {
    sim.noTemp = true;
    const { value } = await drive(ask());
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(result.notes).toContain('temp:unavailable');
    expect(result.chat_cleanup).toBe('after');
    expect(sim.firstDeleteAt).toBe(0);
    await lanesIdle();
    expect(sim.deleted).toHaveLength(1);
    expect(Object.values(await registry()).map(record => record.state)).toEqual(['deleted']);
  });

  it('keep_chat keeps the prompt, returns its address, and turns Temporary chat off for it', async () => {
    const result = body((await drive(ask({ keep_chat: true }))).value);
    expect(result.chat_id).toMatch(/^p\d+x\d+abc$/);
    expect(result.chat_url).toBe(`https://aistudio.google.com/u/1/prompts/${result.chat_id}`);
    await lanesIdle();
    expect(sim.deleted).toEqual([]);
    expect((await registry())[result.chat_id]!.state).toBe('kept');
  });

  it('a leaked Temporary chat (it got a prompt id) is registered and deleted', async () => {
    sim.tempLeaks = true;
    const result = body((await drive(ask())).value);
    expect(result.notes).toEqual(expect.arrayContaining(['temp:on', 'temp:leaked']));
    await lanesIdle();
    expect(sim.deleted).toHaveLength(1);
  });

  /** A due prompt of the registry that no tab is on, deleted through aistudio_forget (it loads the prompt first). */
  const duePrompt = async () => {
    sim.saved.set('savedPrompt1', { id: 'savedPrompt1', user: 1, first: 'Say hello', answer: { html: '<p>Old answer.</p>' } });
    await fake.storage.local.set({ commaAiStudioRegistry: { savedPrompt1: { id: 'savedPrompt1', user: 1, owner: 'aistudio:shared:0', state: 'done', reason: '', requestId: 'old', probeHash: probeHashOf('Say hello'), createdAt: Date.now() - 60_000, at: Date.now() - 60_000, tries: 0, nextDeleteAt: 0, failedStep: '' } } });
  };
  it('a due prompt is loaded by its address and deleted after every check', async () => {
    await duePrompt();
    expect(body((await drive(web.aistudioForget(caller, { chat_id: 'savedPrompt1' }))).value)).toMatchObject({ known: true, deleted: true });
    expect(sim.deleted).toEqual(['savedPrompt1']);
  });
  const failedDelete = async (setUp: () => void, step: string) => {
    await duePrompt();
    setUp();
    const reply = body((await drive(web.aistudioForget(caller, { chat_id: 'savedPrompt1' }))).value);
    expect(reply).toMatchObject({ known: true, deleted: false, step });
    expect(sim.deleted).toEqual([]);
    expect(sim.firstDeleteAt).toBe(0);
    // Not forgotten: still in the registry, with the step it stopped at, to be tried again (or listed for him).
    const record = (await registry()).savedPrompt1!;
    expect(record.failedStep).toBe(step);
    expect(record.state).not.toBe('deleted');
    const cleanup = (await status()).cleanup;
    expect(cleanup.pending + cleanup.failed.length).toBe(1);
  };
  it('a delete refuses on a URL mismatch, and the prompt is not forgotten', async () => {
    await failedDelete(() => { sim.redirectPrompt = 'https://aistudio.google.com/u/1/prompts/someoneElse1'; }, 'url');
  });
  it('a delete refuses on a probe mismatch (the first turn is not the prompt Comma typed)', async () => {
    await failedDelete(() => { sim.saved.get('savedPrompt1')!.first = 'A prompt he wrote himself'; }, 'probe');
  });
  it('a delete refuses a dialog that does not say it deletes a prompt, and presses nothing in it', async () => {
    await failedDelete(() => { sim.deleteDialogText = 'Discard unsaved changes?'; }, 'dialog');
    expect(sim.dialogClicks).toEqual([]);
  });
});

describe('tabs and restarts', () => {
  it('a tab that left the site is never navigated back; a new one is opened', async () => {
    await drive(ask());
    await lanesIdle();
    const [first] = fakeTabs();
    await fake.tabs.update(first!.id, { url: 'https://www.primevideo.com/' });
    const { value } = await drive(ask());
    expect(value.ok).toBe(true);
    expect(body(value).paths).toEqual(expect.arrayContaining(['tab:left-site', 'load:open']));
    expect((await fake.tabs.get(first!.id)).url).toBe('https://www.primevideo.com/');
    expect(sim.sent).toEqual(['Say hello', 'Say hello']);
  });

  it('lane A parks on a new chat after its answer; the next request starts there with no load', async () => {
    await drive(ask());
    await lanesIdle();
    expect((await status()).lane_a_warm).toBe(true);
    const result = body((await drive(ask())).value);
    expect(result.paths).toContain('new-chat:warm');
  });

  it('a service-worker restart or an extension reload in phase `sent` returns the answer from the tab, typing nothing (the record is in storage.local)', async () => {
    const entry = await tabs.openTab('aistudio:shared:0', 'https://aistudio.google.com/u/1/prompts/new_chat?model=gemini-4-neon', 'ai studio');
    sim.preload(entry.tabId!, 'Say hello', { html: '<p>The answer from before.</p>', seconds: 5 });
    await fake.storage.local.set({ commaAiStudioInFlight: [{ id: 'was-sent', phase: 'sent', at: Date.now(), chatId: '', owner: 'aistudio:shared:0', user: 1, probe: probeHashOf('Say hello'), tabId: entry.tabId, temp: true }] });
    const { value } = await drive(web.aistudioChat(caller, { prompt: 'Say hello', request_id: 'was-sent' }));
    expect(value.ok).toBe(true);
    expect(body(value).text).toBe('The answer from before.');
    expect(body(value).notes).toContain('recovered');
    expect(sim.sent).toEqual([]);
  });

  it('after a restart, a sent request with a prompt id is read by its address; one with neither is lost, never typed', async () => {
    sim.saved.set('savedPrompt1', { id: 'savedPrompt1', user: 1, first: 'Say hello', answer: { html: '<p>Saved answer.</p>' } });
    await fake.storage.local.set({ commaAiStudioInFlight: [
      { id: 'by-url', phase: 'sent', at: Date.now(), chatId: 'savedPrompt1', owner: 'aistudio:shared:1', user: 1, probe: probeHashOf('Say hello') },
      { id: 'gone', phase: 'sent', at: Date.now(), chatId: '', owner: 'aistudio:shared:1', user: 1, probe: probeHashOf('Say hello') },
    ] });
    expect(body((await drive(web.aistudioChat(caller, { prompt: 'Say hello', request_id: 'by-url' }))).value).text).toBe('Saved answer.');
    expect(body((await drive(web.aistudioChat(caller, { prompt: 'Say hello', request_id: 'gone' }))).value).error).toBe('lost_after_send');
    expect(sim.sent).toEqual([]);
  });

  it('cancel before the send types nothing', async () => {
    const id = `cancel-${(ids += 1)}`;
    const running = web.aistudioChat(caller, { prompt: 'Say hello', request_id: id });
    await web.aistudioCancel({ request_id: id });
    expect(body((await drive(running)).value).error).toBe('cancelled');
    expect(sim.sent).toEqual([]);
  });

  it('cancel while it answers: cancelled at once, and the run is stopped on the page with its Stop', async () => {
    sim.answers = [{ html: '<p>A long answer.</p>', streamMs: 10_000 }];
    const id = `cancel-${(ids += 1)}`;
    const running = web.aistudioChat(caller, { prompt: 'Say hello', request_id: id });
    const started = await drive(running, () => sim.sent.length === 1, 60_000);
    expect(started.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    await web.aistudioCancel({ request_id: id });
    const ended = await drive(running);
    const result = body(ended.value);
    expect(result.error).toBe('cancelled');
    // At once, not at the end of the 15 s watch round (live: a cancel 4 s into the answer came too late).
    expect(ended.ms).toBeLessThan(2_000);
    expect(sim.stopClicks).toBe(1);
    expect(sim.sent).toHaveLength(1);
  });

  it('picture settings outside mode image are refused (aistudio-image.test.ts has pictures), and a rate-limit notice is quota', async () => {
    expect(body(await web.aistudioChat(caller, { prompt: 'a fox', aspect_ratio: '1:1' })).error).toBe('bad_args');
    expect(body(await web.aistudioChat(caller, { prompt: 'a fox', mode: 'image', schema: { type: 'object' } })).error).toBe('bad_args');
    sim.answers = [{ html: '', notice: 'You exceeded your current quota. Try again in 20 minutes.' }];
    const result = body((await drive(ask())).value);
    expect(result).toMatchObject({ error: 'quota', sent: true });
    expect(result.retry_at).toBeTruthy();
  });
});

describe('phase 2: System instructions (2.3), by default', () => {
  it('puts the system text in front of the prompt and types nothing in the field (it would make a saved instruction)', async () => {
    const result = body((await drive(ask({ system: 'Tool protocol.' }))).value);
    expect(sim.sent).toEqual(['Tool protocol.\n\nSay hello']);
    expect(sim.atSend[0]!.system).toBe('');
    expect(sim.systemOpens).toBe(0);
    expect(result).toMatchObject({ system_applied: 'in-prompt' });
    expect(result.paths).toContain('system:prompt');
    expect(result.notes).not.toContain('system:in-prompt');
  });
});

describe('phase 2: System instructions (2.3), in the field (config system: field)', () => {
  beforeEach(async () => { await fake.storage.local.set({ commaAiStudioConfig: { system: 'field' } }); });
  it('puts the system text in the field, not in the prompt, and closes the panel before typing', async () => {
    const result = body((await drive(ask({ system: 'You are terse.\nUse tools.' }))).value);
    expect(sim.sent).toEqual(['Say hello']);
    expect(sim.atSend[0]!.system).toBe('You are terse.\nUse tools.');
    expect(result.system_applied).toBe('field');
    expect(result.paths).toEqual(expect.arrayContaining(['system:script', 'system:set']));
    expect(result.timings).toMatchObject({ system: expect.any(Number) });
    expect(sim.pages.get([...sim.pages.keys()][0]!)!.document.querySelector('#system-panel')).toBeNull();
  });

  it('with no system and an empty field, the panel is not opened; text left from an earlier chat is cleared', async () => {
    await drive(ask());
    expect(sim.systemOpens).toBe(0);
    sim.systemPersists = true;
    await drive(ask({ system: 'Old protocol.' }));
    await lanesIdle();
    const result = body((await drive(ask())).value);
    expect(sim.atSend.map(item => item.system)).toEqual(['', 'Old protocol.', '']);
    expect(result.paths).toContain('system:cleared');
    expect(result.system_applied).toBe('none');
  });

  it('a field that cannot be driven: the system text goes in front of the prompt (system:in-prompt)', async () => {
    sim.noSystemPanel = true;
    const result = body((await drive(ask({ system: 'Be brief.' }))).value);
    expect(sim.sent).toEqual(['Be brief.\n\nSay hello']);
    expect(result.notes).toContain('system:in-prompt');
    expect(result.system_applied).toBe('in-prompt');
  });

  it('never edits a saved instruction of his: the text goes in the prompt instead', async () => {
    sim.systemEntry = 'My writing voice';
    const result = body((await drive(ask({ system: 'Tool protocol.' }))).value);
    expect(sim.atSend[0]!.system).toBe('');
    expect(sim.sent[0]).toBe('Tool protocol.\n\nSay hello');
    expect(result.paths).toContain('system:not-ours');
  });
});

const SCHEMA = { type: 'object', required: ['decision'], propertyOrdering: ['decision'], properties: { decision: { type: 'string', enum: ['reply', 'skip'] } } };
describe('Vider native settings', () => {
  const native = (extra: Record<string, unknown> = {}) => web.aistudioChat({ runId: 'caller:vider', runTitle: 'test' }, {
    request_id: 'vider-' + (++ids), prompt: 'Choose.', mode: 'text', thinking: 'high', model: 'gemini-4-neon',
    system: 'Pick one.', schema: SCHEMA, search: false, keep_chat: false, ...extra,
  });
  it.each(['gemini-4-hydrogen','gemini-pro-latest','gemini-3.8-flash','gemini-3.5-flash-lite'])('verifies the exact selected text model %s', async model => {
    sim.answers = [{ html: '', json: '{"decision":"skip"}' }];
    expect(body((await drive(native({ model }))).value)).toMatchObject({
      model, settings_verified: true, schema_via: 'dialog', thinking_applied: 'high', json: { decision: 'skip' },
    });
    expect(sim.sent).toEqual(['Choose.']);
    expect((await status()).capabilities.native_text_models_v1).toBe(true);
  });
  it('rejects image-only and unknown models without spending a prompt', async () => {
    for (const model of ['gemini-nano-banana-3','gemini-3.1-flash-image','gemini-unknown']) {
      expect(body((await drive(native({ model }))).value)).toMatchObject({ error: 'bad_args' });
    }
    expect(sim.sent).toEqual([]);
  });
  it('does not send if a different text model replaces the requested one during setup', async () => {
    const task = native({model: 'gemini-4-hydrogen'});
    await drive(task, () => sim.schemaOpens > 0);
    for (const page of sim.pages.values()) {
      const card = page.document.querySelector('.model-selector-card');
      if (card) {
        card.querySelector('.title')!.textContent = 'Gemini 4 Neon';
        card.querySelector('[data-test-id="model-name"]')!.textContent = 'gemini-4-neon';
      }
    }
    expect(body((await drive(task)).value)).toMatchObject({ error: 'model_not_found', sent: false });
    expect(sim.sent).toEqual([]);
  });
  it('reads and caches actual options, excluding locked cards, without spending a prompt', async () => {
    sim.locked.add('gemini-4-hydrogen');
    const first = body((await drive(web.aistudioModels(caller, {}))).value);
    expect(first.models).toHaveLength(7);
    expect(first.models).toContainEqual(expect.objectContaining({ id: 'gemini-4-hydrogen', available: false }));
    expect(first.models).toContainEqual(expect.objectContaining({ id: 'gemini-4-neon', available: true,
      thinking: expect.objectContaining({levels: expect.arrayContaining(['High']),closed:true}) }));
    expect(body((await drive(web.aistudioModels(caller, {}))).value)).toMatchObject({cached: true,models:first.models});
    expect(sim.sent).toEqual([]);
  });
  it('reads both fields back and confirms only Structured outputs is on, without changing defaults', async () => {
    sim.answers = [{ html: '', json: '{"decision":"skip"}' }];
    sim.startSwitches = { 'Grounding with Google Search': true, 'Code execution': true };
    const id = 'vider-' + (++ids);
    const result = body((await drive(native({ request_id: id }))).value);
    expect(result).toMatchObject({ request_id: id, settings_verified: true, schema_via: 'dialog', system_applied: 'field',
      thinking_applied: 'high', model_label: 'Gemini 4 Neon', tools_disabled: true, temporary: true, json: { decision: 'skip' } });
    expect(sim.schemaOpens).toBeGreaterThanOrEqual(2);
    expect(sim.systemOpens).toBeGreaterThanOrEqual(2);
    expect(sim.atSend[0]).toMatchObject({ system: 'Pick one.', thinking: 'High', temp: true, switches: {
      'Structured outputs': true, 'Code execution': false, 'Grounding with Google Search': false } });
    expect(JSON.parse(sim.atSend[0]!.schema)).toEqual(SCHEMA);
    expect(body((await drive(native({ request_id: id }))).value)).toEqual(result);
    expect(sim.sent).toEqual(['Choose.']);
    expect((await status()).capabilities.native_settings_v1).toBe(true);
    const normal = body((await drive(ask({ request_id: id, system: 'Other.' }))).value);
    expect(normal.settings_verified).toBeUndefined();
    expect(sim.sent[1]).toBe('Other.\n\nSay hello');
    expect(sim.atSend[1]!.switches['Structured outputs']).toBe(false);
  });
  it.each([
    ['temporary_required', () => { sim.noTemp = true; }],
    ['bad_schema', () => { sim.schemaSaveDisabled = true; }],
    ['system_unverified', () => { sim.systemEntry = 'Existing user instruction'; }],
    ['tools_unverified', () => { sim.startSwitches = { 'Function calling': true }; }],
  ] as const)('does not send on %s', async (code, set) => {
    set();
    const r = body((await drive(native())).value);
    expect(r).toMatchObject({ error: code, sent: false });
    expect(sim.sent).toEqual([]);
    expect(JSON.stringify(r)).not.toContain('Pick one.');
  });
  it('reports a sanitized array error after Save, without typing a prompt or rewriting coordinates', async () => {
    const coords = { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 } };
    const schema = { type: 'object', properties: { path: coords }, required: ['path'] };
    sim.schemaSaveError = 'Array rejected: private-example-name';
    const reply = body((await drive(native({ schema }))).value);
    expect(reply).toMatchObject({ error: 'schema_save_array', detail: 'schema-save', sent: false });
    expect(sim.sent).toEqual([]);
    expect(sim.systemOpens).toBe(0);
    expect(JSON.stringify(reply)).not.toContain('private-example-name');
    expect(JSON.parse([...sim.schemaDraft.values()][0]!)).toEqual(schema);
  });
  it('preserves the flat coordinate schema exactly and leaves the answer grouped as the caller requested', async () => {
    const coords = { type: 'array', items: { type: 'number' } };
    const schema = { type: 'object', properties: { path: coords, profile: coords, spine: coords }, required: ['path'] };
    const answer = { path: [1, 2, 3, 4, 5, 6], profile: [0, 1, 1, 2], spine: [] };
    sim.answers = [{ html: '', json: JSON.stringify(answer) }];
    const reply = body((await drive(native({ schema }))).value);
    expect(JSON.parse(sim.atSend[0]!.schema)).toEqual(schema);
    expect(reply).toMatchObject({ json: answer, schema_via: 'dialog', settings_verified: true });
    expect(sim.sent).toEqual(['Choose.']);
  });
  it('fails if thinking drifts after initial selection', async () => {
    const task = native();
    await drive(task, () => sim.schemaOpens > 0);
    for (const page of sim.pages.values()) {
      const label = page.document.querySelector('mat-select[aria-label="Thinking Level"] .mat-mdc-select-min-line');
      if (label) label.textContent = 'Low';
    }
    expect(body((await drive(task)).value)).toMatchObject({ error: 'thinking_unverified', sent: false });
    expect(sim.sent).toEqual([]);
  });
  it.each(['low', 'medium'])('verifies explicitly requested %s thinking', async thinking => {
    sim.answers = [{ html: '', json: '{"decision":"skip"}' }];
    expect(body((await drive(native({ thinking }))).value)).toMatchObject({ thinking_asked: thinking, thinking_applied: thinking, settings_verified: true });
  });
  // The bridge gives Comma 290 s from a 300 s request. All time here is simulated.
  it.each(['Thinking', 'Stop only'])('waits past 150 s of active High generation (%s) for a verified native answer', async indicator => {
    sim.answers = [{ html: '', ...(indicator === 'Thinking' ? { thinkingMs: 190_000 } : { streamMs: 190_000 }), json: '{"decision":"skip"}' }];
    const { value, ms } = await drive(native({ deadline_ms: 290_000 }));
    expect(body(value)).toMatchObject({ finish: 'stop', settings_verified: true, thinking_applied: 'high', json: { decision: 'skip' } });
    expect(ms).toBeGreaterThan(190_000);
    expect(ms).toBeLessThan(275_000);
    expect(sim.sent).toHaveLength(1);
  });
  it('charges setup to the deadline and reserves time to return even when High never finishes', async () => {
    sim.answers = [{ html: '', thinkingMs: 420_000 }];
    const { value, ms } = await drive(native({ deadline_ms: 290_000 }));
    expect(body(value)).toMatchObject({ error: 'timeout', sent: true });
    expect(ms).toBeGreaterThanOrEqual(275_000);
    expect(ms).toBeLessThan(276_000);
    expect(sim.sent).toHaveLength(1);
  });
  it('never sends after setup exhausts the answer budget', async () => {
    setProgressSink(event => {
      if (event.kind === 'progress' && event.stage === 'typing') vi.setSystemTime(Date.now() + 275_000);
    });
    const { value } = await drive(native({ deadline_ms: 290_000 }));
    expect(body(value)).toMatchObject({ error: 'timeout', sent: false });
    expect(sim.sent).toHaveLength(0);
  });
  it('keeps the hard deadline during a missed read and never repeats the send', async () => {
    const run = scriptRunner.current!;
    const start = Date.now();
    let hung = 0;
    scriptRunner.current = call => {
      if (Date.now() - start >= 270_000 && call.func.name === 'aiWatch' && Number(call.args?.[1]) > 0) {
        hung++;
        return new Promise(() => {});
      }
      return run(call);
    };
    sim.answers = [{ html: '', thinkingMs: 420_000 }];
    const { value, ms } = await drive(native({ deadline_ms: 290_000 }));
    expect(body(value)).toMatchObject({ error: 'timeout', stage: 'answering', sent: true });
    expect(hung).toBe(1);
    expect(ms).toBeGreaterThanOrEqual(275_000);
    expect(ms).toBeLessThan(276_000);
    expect(sim.sent).toHaveLength(1);
  });
  it('still recognizes an explicit quota notice without waiting out the deadline', async () => {
    sim.answers = [{ html: '', notice: 'You exceeded your current quota. Try again in 20 minutes.' }];
    const { value, ms } = await drive(native({ deadline_ms: 290_000 }));
    expect(body(value)).toMatchObject({ error: 'quota', sent: true });
    expect(ms).toBeLessThan(30_000);
    expect(sim.sent).toHaveLength(1);
  });
  it('still cancels during extended High thinking without a resend', async () => {
    sim.answers = [{ html: '', thinkingMs: 240_000 }];
    const id = 'vider-' + (++ids);
    const running = native({ request_id: id, deadline_ms: 290_000 });
    expect((await drive(running, undefined, 180_000)).settled).toBe(false);
    await web.aistudioCancel({ request_id: id }, 'caller:vider');
    const { value, ms } = await drive(running);
    expect(body(value)).toMatchObject({ error: 'cancelled' });
    expect(ms).toBeLessThan(2_000);
    expect(sim.stopClicks).toBe(1);
    expect(sim.sent).toHaveLength(1);
  });
  it.each(['thinking panel', 'empty model turn'])('waits for High JSON when Stop vanishes during a long %s', async scenario => {
    sim.answers = [{ html: '', json: '{"decision":"skip"}', ...(scenario === 'thinking panel' ? { thinkingMs: 190_000 } : { streamMs: 190_000 }) }];
    const running = native({ deadline_ms: 290_000 });
    expect((await drive(running, undefined, 140_000)).settled).toBe(false);
    // Run is visible for several full 15 s watches before JSON arrives.
    for (const page of sim.pages.values()) page.document.querySelector('#run')!.textContent = 'Run';
    const { value } = await drive(running);
    expect(body(value)).toMatchObject({ finish: 'stop', settings_verified: true, json: { decision: 'skip' } });
    expect(sim.sent).toHaveLength(1);
  });
  it('keeps checking High answers when page mutations are faster than the observer debounce', async () => {
    // An update every 25 ms used to postpone the 50 ms check indefinitely.
    vi.stubGlobal('MutationObserver', class {
      timer: ReturnType<typeof setInterval> | undefined;
      constructor(readonly changed: () => void) {}
      observe() { this.timer = setInterval(this.changed, 25); }
      disconnect() { clearInterval(this.timer); }
    });
    try {
      sim.answers = [{ html: '', thinkingMs: 38_000, json: '{"decision":"skip"}' }];
      const { value } = await drive(native({ deadline_ms: 290_000 }));
      expect(body(value)).toMatchObject({ finish: 'stop', json: { decision: 'skip' } });
      expect(sim.sent).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); }
  });
  it.each([true, false])('bounds a stuck High page read and retries only that read once (recovers: %s)', async recovers => {
    const run = scriptRunner.current!;
    let hung = 0;
    let sentAt = 0;
    setProgressSink(event => { if (event.kind === 'progress' && event.stage === 'sent') sentAt = Date.now(); });
    scriptRunner.current = call => {
      if (sentAt && Date.now() - sentAt >= 135_000 && call.func.name === 'aiWatch' && Number(call.args?.[1]) > 0 && (!recovers || hung === 0)) {
        hung++;
        return new Promise(() => {});
      }
      return run(call);
    };
    sim.answers = [{ html: '', thinkingMs: 190_000, json: '{"decision":"skip"}' }];
    const { value, ms } = await drive(native({ deadline_ms: 290_000 }));
    expect(sim.sent).toHaveLength(1);
    if (recovers) {
      expect(body(value)).toMatchObject({ finish: 'stop', json: { decision: 'skip' } });
      expect(hung).toBe(1);
    } else {
      expect(body(value)).toMatchObject({ error: 'tab_unresponsive', stage: 'answering', sent: true });
      expect(hung).toBe(2);
      expect(ms).toBeLessThan(190_000);
    }
  });
  it('restricts watch diagnostics to allowlisted facts about the latest local failure', async () => {
    const failure = { error: 'tab_unresponsive', stage: 'answering', since_send_ms: 160_000,
      timings: { total: 176_000 }, streaming: true, thinking: false, detail: 'private', message: 'private' };
    const entry = { id: '@vider/vider-private', phase: 'done', at: Date.now(), result: { ok: false, text: JSON.stringify(failure) } };
    await fake.storage.local.set({ [web.IN_FLIGHT_KEY]: [entry] });
    const local = async () => body(await web.aistudioStatus('caller:asterick'));
    expect((await local()).capabilities.native_high_watch_v2).toBe(true);
    expect((await local()).capabilities.native_worker_poll).toBe(true);
    expect((await local()).last_native_watch_failure).toEqual({ code: 'tab_unresponsive', age_ms: 0, total_ms: 176_000,
      since_send_ms: 160_000, stop_seen: true, thinking_seen: false });
    expect(body(await web.aistudioStatus('caller:relay')).last_native_watch_failure).toBeUndefined();
    await fake.storage.local.set({ [web.IN_FLIGHT_KEY]: [entry, { ...entry, id: '@vider/vider-later', result: undefined }] });
    expect((await local()).last_native_watch_failure).toBeNull();
    await fake.storage.local.set({ [web.IN_FLIGHT_KEY]: [{ ...entry, result: { ok: false, text: JSON.stringify({ ...failure, error: 'private' }) } }] });
    expect((await local()).last_native_watch_failure).toBeNull();
  });
  it.each(['no deadline', 'medium', 'another caller'])('keeps the 150 s first-word guard for %s', async scenario => {
    sim.answers = [{ html: '', thinkingMs: 230_000 }];
    const running = scenario === 'another caller' ? ask({ thinking: 'high', deadline_ms: 290_000 })
      : native({ thinking: scenario === 'medium' ? 'medium' : 'high', deadline_ms: scenario === 'no deadline' ? 0 : 290_000 });
    const { value, ms } = await drive(running);
    expect(body(value)).toMatchObject({ error: 'stalled', sent: true });
    expect(ms).toBeGreaterThanOrEqual(150_000);
    expect(ms).toBeLessThan(180_000);
  });
  it('isolates cancellations and rejects unsupported settings', async () => {
    const id = 'vider-' + (++ids);
    await web.aistudioCancel({ request_id: id }, 'caller:vider');
    expect(body((await drive(native({ request_id: id }))).value)).toMatchObject({ error: 'cancelled' });
    expect(body(await native({ thinking: 'off' }))).toMatchObject({ error: 'bad_args' });
    expect((await drive(ask({ request_id: id }))).value.ok).toBe(true);
  });
});

describe('phase 2: a schema, by default in the prompt (2.5)', () => {
  it('leaves Structured outputs off, asks for the JSON in the prompt, and reads the first JSON object of the answer', async () => {
    sim.startSwitches = { 'Structured outputs': true };
    sim.answers = [{ html: '<pre><code class="language-json">{"decision": "reply"}</code></pre>', markdown: '```json\n{"decision": "reply"}\n```' }];
    const result = body((await drive(ask({ schema: SCHEMA, system: 'Judge the post.' }))).value);
    expect(sim.schemaOpens).toBe(0);
    expect(sim.atSend[0]!.switches['Structured outputs']).toBe(false);
    expect(sim.sent[0]).toBe(`Judge the post.\n\nSay hello\n\nAnswer with one JSON object that matches this JSON schema, and nothing else:\n\n${JSON.stringify(SCHEMA, null, 2)}`);
    expect(result).toMatchObject({ json: { decision: 'reply' }, schema_applied: true, schema_via: 'prompt' });
    expect(result.notes).toContain('schema:in-prompt');
  });
  it('an answer with no JSON comes back as text, noted json:unread (the bridge answers bad_json)', async () => {
    sim.answers = [{ html: '<p>I would reply.</p>' }];
    const result = body((await drive(ask({ schema: SCHEMA }))).value);
    expect(result.text).toBe('I would reply.');
    expect(result).not.toHaveProperty('json');
    expect(result.notes).toEqual(expect.arrayContaining(['schema:in-prompt', 'json:unread']));
  });
});

describe('phase 2: Structured outputs and the JSON read (2.5), in the dialog (config schema: dialog)', () => {
  beforeEach(async () => { await fake.storage.local.set({ commaAiStudioConfig: { schema: 'dialog' } }); });
  it('switches Structured outputs on, saves the schema in its dialog, and returns the viewer\'s JSON as `json` and `text`', async () => {
    sim.answers = [{ html: '', json: '{\n  "decision": "skip"\n}' }];
    const { value } = await drive(ask({ schema: SCHEMA, model: 'gemini-3.5-flash-lite', thinking: 'off' }));
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(sim.atSend[0]!.switches).toMatchObject({ 'Structured outputs': true, 'Grounding with Google Search': false });
    expect(JSON.parse(sim.atSend[0]!.schema)).toEqual(SCHEMA);
    expect(result).toMatchObject({ json: { decision: 'skip' }, text: '{\n  "decision": "skip"\n}', schema_applied: true });
    expect(result.paths).toEqual(expect.arrayContaining(['structured:on', 'schema:cdp', 'schema:kept', 'json:dom']));
    expect(result.paths).not.toContain('read:copy');
    expect(sim.clipboardWrites).toEqual([]);
  });

  it('does not open the dialog when the schema\'s hash is the one last saved on the tab (settings carried over)', async () => {
    sim.settingsPersist = true;
    sim.answers = [{ html: '', json: '{"decision":"reply"}' }];
    await drive(ask({ schema: SCHEMA }));
    await lanesIdle();
    const second = body((await drive(ask({ schema: SCHEMA }))).value);
    // Opened to type it and once more to read it back; not at all the second time.
    expect(sim.schemaOpens).toBe(2);
    expect(second.paths).toContain('schema:same');
    expect(second.json).toEqual({ decision: 'reply' });
    // Another schema is typed again; a page that reset its settings is typed again too.
    await lanesIdle();
    await drive(ask({ schema: { ...SCHEMA, required: [] } }));
    expect(sim.schemaOpens).toBe(4);
  });

  it('a request with no schema switches Structured outputs off', async () => {
    sim.startSwitches = { 'Structured outputs': true };
    await drive(ask());
    expect(sim.atSend[0]!.switches['Structured outputs']).toBe(false);
  });

  it('a viewer whose DOM text does not parse is read through its copy icon (wrapped: his clipboard untouched)', async () => {
    sim.answers = [{ html: '', json: '{\n  "decision": "reply"\n}', jsonGutter: true }];
    const result = body((await drive(ask({ schema: SCHEMA }))).value);
    expect(result.json).toEqual({ decision: 'reply' });
    expect(result.paths).toContain('json:copy');
    expect(sim.clipboardWrites).toEqual([]);
  });

  it('a schema the dialog will not save does not fail the job: Structured outputs off, the schema in the prompt', async () => {
    sim.schemaSaveDisabled = true;
    sim.answers = [{ html: '<p>{"decision": "skip"}</p>' }];
    const { value } = await drive(ask({ schema: SCHEMA }));
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(sim.atSend[0]!.switches['Structured outputs']).toBe(false);
    expect(sim.sent[0]).toContain('Answer with one JSON object that matches this JSON schema, and nothing else:');
    expect(result).toMatchObject({ json: { decision: 'skip' }, schema_via: 'prompt' });
    expect(result.paths).toContain('schema:dialog-failed(bad_schema)');
    expect(result.notes).toContain('schema:in-prompt');
  });

  it('an answer with no JSON comes back as text, noted json:unread (the bridge answers bad_json)', async () => {
    sim.answers = [{ html: '<p>I would skip it.</p>' }];
    const result = body((await drive(ask({ schema: SCHEMA }))).value);
    expect(result.text).toBe('I would skip it.');
    expect(result).not.toHaveProperty('json');
    expect(result.notes).toContain('json:unread');
    expect(result.notes).not.toContain('schema:in-prompt');
  });
});
