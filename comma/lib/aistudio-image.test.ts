/// <reference types="vite/client" />
// Phase 3 (docs/design/aistudio-swap-plan.md 3): the picture rules, the picture pages (fixtures), and aistudio_chat in
// mode image against the scripted page (aistudio-fake-page.ts): the settings read back, the input picture, the picture
// watch, the in-page read and its size check, the Download of a preview, and a picture that could not be read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { commands, fake, pageReacts, resetFake } from './fake-chrome';
import { FakeAiStudio } from './aistudio-fake-page';
import { pageEvents } from './gemini-fake-page';
import { aiAct, aiPictures, aiWatch, type AiSample } from './aistudio-page';
import { downloadedPath, isPreview, matchAspect, matchResolution, parseAiChatArgs, resolutionFor, sameSetting, type AiChatArgs } from './aistudio-rules';
import { AISTUDIO_SELECTORS as S } from './aistudio-selectors';
import settingsPage from './fixtures/aistudio-image-settings.html?raw';
import donePage from './fixtures/aistudio-image.html?raw';
import pendingPage from './fixtures/aistudio-image-pending.html?raw';

vi.mock('wxt/browser', async () => ({ browser: (await import('./fake-chrome')).fake }));
const web = await import('./aistudio-web');
const { setProgressSink } = await import('./gemini-progress');

// The page's createImageBitmap, for Node: a PNG's size from its header (the fake page's pictures are header-only PNGs).
Object.assign(globalThis, { createImageBitmap: async (blob: Blob) => { const view = new DataView(await blob.arrayBuffer()); return { width: view.getUint32(16), height: view.getUint32(20), close() {} }; } });

describe('the picture rules', () => {
  it('matches the asked ratio to the page\'s list, else takes the nearest (by the ratio\'s log), and Auto when none is asked', () => {
    const list = ['Auto', '1:1', '3:4', '4:3', '9:16', '16:9', '21:9'];
    expect(matchAspect('16:9', list)).toEqual({ label: '16:9', nearest: false });
    expect(matchAspect('4:5', list)).toEqual({ label: '3:4', nearest: true });
    expect(matchAspect('3:2', list)).toEqual({ label: '4:3', nearest: true });
    expect(matchAspect('2:3', list)).toEqual({ label: '3:4', nearest: true });
    expect(matchAspect('', list)).toEqual({ label: 'Auto', nearest: false });
    // Words around the ratio, as a list may write them.
    expect(matchAspect('16:9', ['Square (1:1)', 'Landscape (16:9)'])).toEqual({ label: 'Landscape (16:9)', nearest: false });
    expect(matchAspect('16:9', ['Auto'])).toBeNull();
    expect(matchAspect('', ['1:1'])).toBeNull();
  });
  it('asks 2K only of Nano Banana 3, and finds 1K or 2K in the list (else the next one up)', () => {
    expect(resolutionFor('2K', 'gemini-nano-banana-3')).toEqual({ want: '2K', noted: '' });
    expect(resolutionFor('2K', 'gemini-3.1-flash-image')).toEqual({ want: '1K', noted: 'resolution:2K->1K' });
    expect(matchResolution('1K', ['1K', '2K', '4K'])).toEqual({ label: '1K', nearest: false });
    expect(matchResolution('2K', ['1K (1024 px)', '2K (2048 px)'])).toEqual({ label: '2K (2048 px)', nearest: false });
    expect(matchResolution('1K', ['0.5K', '2K'])).toEqual({ label: '2K', nearest: true });
    expect(matchResolution('1K', ['Auto'])).toBeNull();
  });
  it('a picture smaller than its resolution is a preview: the long side under 1,024 px at 1K, 2,048 at 2K', () => {
    expect(isPreview([1024, 1024], '1K')).toBe(false);
    expect(isPreview([1376, 768], '1K')).toBe(false);
    expect(isPreview([512, 512], '1K')).toBe(true);
    expect(isPreview([1376, 768], '2K')).toBe(true);
    expect(isPreview([2752, 1536], '2K')).toBe(false);
    expect(isPreview([0, 0], '1K')).toBe(true);
  });
  it('compares settings by their words, their ratio or their K; reads the path of a download', () => {
    expect(sameSetting('16:9', 'Landscape (16:9)')).toBe(true);
    expect(sameSetting('2K', '2K (2048 px)')).toBe(true);
    expect(sameSetting('Auto', '1:1')).toBe(false);
    expect(sameSetting('1K', '2K')).toBe(false);
    expect(downloadedPath('Downloaded C:\\Users\\x\\Downloads\\image (1).png (3000000 bytes)')).toBe('C:\\Users\\x\\Downloads\\image (1).png');
    expect(downloadedPath('No download started.')).toBe('');
  });
  it('a picture request takes its settings (Nano Banana 3, 1K, auto by default; never Search); text mode refuses them', () => {
    const args = parseAiChatArgs({ prompt: 'a fox', mode: 'image', aspect_ratio: '16:9', search: true, images: ['C:\\in\\a.png'] }) as AiChatArgs;
    expect(args).toMatchObject({ mode: 'image', model: 'gemini-nano-banana-3', aspect: '16:9', resolution: '1K', background: 'auto', search: false, images: ['C:\\in\\a.png'] });
    expect(parseAiChatArgs({ prompt: 'a fox', mode: 'image', resolution: '2K', background: 'transparent', model: 'gemini-3.1-flash-image' })).toMatchObject({ resolution: '2K', background: 'transparent', model: 'gemini-3.1-flash-image' });
    // Input pictures are read in text mode too (Asterick's vision fallback); only the picture settings are refused.
    expect(parseAiChatArgs({ prompt: 'describe it', images: ['C:\\in\\a.png'] })).toMatchObject({ mode: 'text', images: ['C:\\in\\a.png'] });
    expect(parseAiChatArgs({ prompt: 'hi', images: ['C:\\in\\a.png'], background: 'opaque' })).toMatchObject({ code: 'bad_args', message: 'background is for mode "image" only.' });
    expect(parseAiChatArgs({ prompt: 'hi', aspect_ratio: '1:1', resolution: '1K' })).toMatchObject({ code: 'bad_args' });
    expect(parseAiChatArgs({ prompt: 'hi', images: [] })).toMatchObject({ mode: 'text', images: [] });
    expect(parseAiChatArgs({ prompt: 'hi', chat_id: 'abc' })).toMatchObject({ code: 'not_built' });
  });
});

const globals = globalThis as Record<string, unknown>;
function load(html: string, path = '/u/1/prompts/new_chat') {
  const dom = parseHTML(`<html>${html.replace(/^<!--[\s\S]*?-->\s*/, '')}</html>`);
  Object.assign(globals, { document: dom.document, window: dom.window, location: { href: `https://aistudio.google.com${path}`, pathname: path, hostname: 'aistudio.google.com' } });
  return dom.document as unknown as Document;
}

describe('the picture pages (fixtures)', () => {
  afterEach(() => { for (const key of ['document', 'window', 'location']) delete globals[key]; });
  it('Nano Banana 3\'s Run settings (live 2026-12-14): two selects, Background and Output format as radio groups, the upload button and the file input', () => {
    const doc = load(settingsPage);
    expect(aiAct({ op: 'image-settings' }, S).image).toEqual({
      aspect: 'Auto', resolution: '2K',
      background: { value: 'auto', label: 'Auto', values: ['auto', 'opaque', 'transparent'], labels: ['Auto', 'Opaque', 'Transparent'] },
      output: { value: '2', label: 'Images & text', values: ['2', '3'], labels: ['Images & text', 'Images only'] },
    });
    for (const [kind, name] of [['image-background', 'transparent'], ['image-output', 'Images only'], ['image-aspect', undefined], ['image-resolution', undefined], ['upload', undefined]] as const) {
      expect(aiAct({ op: 'point', kind, ...(name ? { name } : {}) }, S).ok, kind).toBe(true);
    }
    expect(doc.querySelector(S['file-input'][0]!.css)).toBeTruthy();
    expect(aiAct({ op: 'state' }, S).state!.switches.map(item => item.name)).toEqual(['Grounding with Google Search', 'Image search']);
  });
  it('a done picture (PLACEHOLDER fixture): one picture in the answer, the thoughts\' draft left out, the answer\'s own Download', () => {
    const doc = load(donePage);
    expect(aiWatch(0, 0, S) as unknown as AiSample).toMatchObject({ stop: false, run: true, turns: 1, userTurns: 1, pictures: 1, picturePending: false });
    const found = aiPictures(S);
    expect(found).toMatchObject({ pending: false, drafts: 1, download: true, sizes: [[512, 512]] });
    expect(found.srcs).toHaveLength(1);
    let pressed: Element | null = null;
    doc.addEventListener('click', event => { pressed = (event.target as Element).closest('ms-chat-turn'); });
    expect(aiAct({ op: 'click', kind: 'picture-download' }, S).ok).toBe(true);
    expect((pressed as Element | null)?.classList.contains('thought-activity-host')).toBe(false);
  });
  it('a picture being drawn (PLACEHOLDER fixture): Stop, a frame with no picture, no picture counted', () => {
    load(pendingPage);
    expect(aiWatch(0, 0, S) as unknown as AiSample).toMatchObject({ stop: true, run: false, turns: 1, pictures: 0, picturePending: true });
    expect(aiPictures(S)).toMatchObject({ srcs: [], pending: true, drafts: 1 });
  });
});

// ---- the flow ----
const caller = { runId: 'caller:asterick', runTitle: 'test' };
let sim: FakeAiStudio;
let clock = Date.UTC(2026, 11, 15, 8);
let ids = 0;

/** chrome.downloads as watchDownloads reads it: a download the fake page's Download starts, done 200 ms later. */
function fakeDownloads() {
  const created = new Set<(item: { id: number; filename: string; state: string }) => void>();
  const changed = new Set<(delta: { id: number; state?: { current?: string } }) => void>();
  const items = new Map<number, { id: number; filename: string; state: string; fileSize: number }>();
  let next = 1;
  const api = {
    onCreated: { addListener: (fn: never) => created.add(fn), removeListener: (fn: never) => created.delete(fn) },
    onChanged: { addListener: (fn: never) => changed.add(fn), removeListener: (fn: never) => changed.delete(fn) },
    search: async ({ id }: { id: number }) => (items.has(id) ? [items.get(id)!] : []),
  };
  const start = (filename: string, bytes: number) => {
    const id = next++;
    items.set(id, { id, filename, state: 'in_progress', fileSize: bytes });
    for (const fn of created) fn({ id, filename, state: 'in_progress' });
    setTimeout(() => { items.get(id)!.state = 'complete'; for (const fn of changed) fn({ id, state: { current: 'complete' } }); }, 200);
  };
  return { api, start };
}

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
afterEach(() => { setProgressSink(null); sim.uninstall(); vi.useRealTimers(); delete (fake as Record<string, unknown>).downloads; });

async function drive<T>(work: Promise<T>, limitMs = 900_000): Promise<T> {
  let settled = false;
  let value: T | undefined;
  let error: unknown;
  work.then(result => { settled = true; value = result; }, failure => { settled = true; error = failure; });
  const start = Date.now();
  while (!settled && Date.now() - start < limitMs) await vi.advanceTimersByTimeAsync(50);
  if (!settled) throw new Error('the request did not end');
  if (error) throw error;
  return value as T;
}
const draw = (args: Record<string, unknown> = {}) => web.aistudioChat(caller, { prompt: 'A paper fox sticker', mode: 'image', request_id: `img-${(ids += 1)}`, ...args });
const body = (result: { text: string }) => JSON.parse(result.text) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const registry = async () => ((await fake.storage.local.get('commaAiStudioRegistry')).commaAiStudioRegistry ?? {}) as Record<string, { state: string; reason: string }>;

describe('aistudio_chat, mode image', () => {
  it('sets the picture settings and reads them back, Search and Image search off, and returns the picture read in the page', async () => {
    const stages: string[] = [];
    setProgressSink(message => { if (message.kind === 'progress') stages.push(message.stage); });
    sim.startSwitches = { 'Grounding with Google Search': true, 'Image search': true };
    sim.answers = [{ html: '', thinkingMs: 1_500, streamMs: 4_000, picture: { width: 1376, height: 768 }, draft: true }];
    const value = await drive(draw({ aspect_ratio: '16:9', resolution: '1K', background: 'transparent' }));
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(sim.atSend[0]).toMatchObject({ temp: true, model: 'gemini-nano-banana-3', image: { aspect: '16:9', resolution: '1K', background: 'transparent', output: 'Images only' } });
    expect(sim.atSend[0]!.switches).toMatchObject({ 'Grounding with Google Search': false, 'Image search': false });
    expect(value.images).toHaveLength(1);
    expect(value.images![0]).toMatch(/^data:image\/png;base64,/);
    expect(result).toMatchObject({
      model: 'gemini-nano-banana-3', picture: { via: 'fetch', width: 1376, height: 768, count: 1 }, sizes: [[1376, 768]], downloads: [],
      aspect_applied: '16:9', resolution_applied: '1K', background_applied: 'transparent', output_applied: '3', temporary: true,
    });
    expect(result.notes).not.toContain('aspect:nearest');
    // The thoughts' draft is not the picture, and its Download is never pressed.
    expect(result.paths).toContain('picture:drafts:1');
    expect(sim.downloadClicks).toBe(0);
    expect(stages).toEqual(expect.arrayContaining(['sent', 'thinking', 'drawing', 'picture-seen', 'fetching']));
    expect(result.timings).toMatchObject({ image: expect.any(Number), answer: expect.any(Number) });
  });

  it('a ratio the list does not have takes the nearest one (aspect:nearest); 2K and a background on Nano Banana 2 are noted, not failed', async () => {
    sim.answers = [{ html: '', streamMs: 2_000, picture: { width: 896, height: 1152 } }];
    const near = body(await drive(draw({ aspect_ratio: '4:5' })));
    expect(near.notes).toContain('aspect:nearest');
    expect(near.aspect_applied).toBe('3:4');
    sim.answers = [{ html: '', streamMs: 2_000, picture: { width: 1024, height: 1024 } }];
    const two = body(await drive(draw({ model: 'gemini-3.1-flash-image', aspect_ratio: '1:1', resolution: '2K', background: 'transparent' })));
    expect(two.picture).toMatchObject({ via: 'fetch', width: 1024 });
    expect(two.notes).toEqual(expect.arrayContaining(['resolution:2K->1K', 'background:absent']));
    // An image model without a Thinking control is not drift.
    expect(two.notes).not.toContain('thinking:absent');
    expect(sim.atSend.at(-1)).toMatchObject({ model: 'gemini-3.1-flash-image', image: { aspect: '1:1', resolution: '1K' } });
  });

  it('a preview-sized picture takes the Download path: the file is returned for the bridge to move, no bytes', async () => {
    const downloads = fakeDownloads();
    Object.assign(fake, { downloads: downloads.api });
    sim.onDownload = () => downloads.start('C:\\Users\\x\\Downloads\\image.png', 3_100_000);
    sim.answers = [{ html: '', streamMs: 2_000, picture: { width: 512, height: 512 } }];
    const value = await drive(draw({ aspect_ratio: '1:1' }));
    const result = body(value);
    expect(value.ok).toBe(true);
    expect(value.images).toBeUndefined();
    expect(result).toMatchObject({ picture: { via: 'download', preview: [512, 512] }, downloads: ['C:\\Users\\x\\Downloads\\image.png'] });
    expect(result.notes).toContain('picture:download');
    expect(result.paths).toEqual(expect.arrayContaining(['picture:preview:512x512', 'picture-download:script']));
    expect(sim.downloadClicks).toBe(1);
  });

  it('a picture that could not be read, in Temporary chat: image_unreadable says why, and that there is no chat to keep', async () => {
    Object.assign(fake, { downloads: fakeDownloads().api });
    sim.answers = [{ html: '', streamMs: 2_000, picture: { width: 1024, height: 1024, src: 'blob' } }];
    const value = await drive(draw());
    const result = body(value);
    expect(value.ok).toBe(false);
    expect(result).toMatchObject({ error: 'image_unreadable', sent: true });
    expect(result.message).toMatch(/in-page read failed .*Download did not work.*Temporary chat, so there is no chat to keep/);
    expect(result.paths).toEqual(expect.arrayContaining(['picture:fetch-failed', 'picture-download:failed', 'picture:unread-temporary']));
    expect(result.chat_url).toBeUndefined();
  });

  it('a picture that could not be read in a saved chat (no Temporary chat): the chat is kept 7 days, its address in the error', async () => {
    Object.assign(fake, { downloads: fakeDownloads().api });
    sim.noTemp = true;
    sim.answers = [{ html: '', streamMs: 2_000, picture: { width: 1024, height: 1024, src: 'blob' } }];
    const result = body(await drive(draw()));
    expect(result).toMatchObject({ error: 'image_unreadable', chat_url: expect.stringMatching(/^https:\/\/aistudio\.google\.com\/u\/1\/prompts\/p\d+x\d+abc$/) });
    expect(result.message).toMatch(/kept 7 days/);
    const kept = Object.values(await registry());
    expect(kept).toEqual([expect.objectContaining({ state: 'kept', reason: 'image' })]);
    expect(sim.deleted).toEqual([]);
  });

  it('an input picture goes into the page\'s file input over CDP before anything is typed', async () => {
    pageReacts.current = (method, params) => {
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') return { nodeId: String(params.selector).includes('data-test-upload-file-input') ? 7 : 0 };
      if (method === 'DOM.setFileInputFiles') { for (const page of sim.pages.values()) page.document.querySelector('.attachments')!.innerHTML = '<ms-image-chunk><img src="blob:x" width="80" height="80"></ms-image-chunk>'; }
      return {};
    };
    sim.answers = [{ html: '', streamMs: 2_000, picture: { width: 1024, height: 1024 } }];
    const result = body(await drive(draw({ images: ['C:\\data\\aistudio\\asterick\\in\\fox.png'] })));
    expect(commands.find(command => command.method === 'DOM.setFileInputFiles')?.params).toEqual({ nodeId: 7, files: ['C:\\data\\aistudio\\asterick\\in\\fox.png'] });
    expect(result.paths).toContain('attach:input');
    expect(result.paths).not.toContain('attach:unconfirmed');
    expect(sim.atSend[0]!.attached).toBe(1);
    expect(result.picture).toMatchObject({ via: 'fetch' });
  });

  it('a text request whose picture never shows in the page fails upload_failed before anything is typed (no made-up description)', async () => {
    pageReacts.current = (method, params) => {
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') return { nodeId: String(params.selector).includes('data-test-upload-file-input') ? 7 : 0 };
      return {}; // the file is set, but no chip ever appears
    };
    sim.answers = [{ html: '<p>A woman in a teal dress.</p>', streamMs: 500 }];
    const result = body(await drive(web.aistudioChat(caller, { prompt: 'Describe this picture', mode: 'text', request_id: `see-${(ids += 1)}`, images: ['C:\\data\\aistudio\\asterick\\in\\fox.png'] })));
    expect(result).toMatchObject({ error: 'upload_failed', sent: false });
    expect(sim.atSend).toHaveLength(0);
  });

  it('words and no picture are no_image (the picture watch ends it, not the deadline)', async () => {
    sim.answers = [{ html: '<p>I cannot draw that.</p>', streamMs: 1_000 }];
    const started = Date.now();
    const result = body(await drive(draw()));
    expect(result).toMatchObject({ error: 'no_image', sent: true });
    expect(result.paths).toContain('picture:mark-gone');
    expect(Date.now() - started).toBeLessThan(60_000);
  });
});
