/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { aiHealth, aiSnapshot, aiThinking } from './aistudio-page';
import { AI_IDLE_CONTROLS, AI_REQUIRED_CONTROLS, AISTUDIO_SELECTORS as S, SNAPSHOT_OPENERS } from './aistudio-selectors';
// Hand-made placeholders from the live accessibility names; replaced by real aistudio_snapshot fixtures later.
import newChat from './fixtures/aistudio-new-chat.html?raw';
import drift from './fixtures/aistudio-health-drift.html?raw';

const globals = globalThis as Record<string, unknown>;
function load(html: string, path = '/u/1/prompts/new_chat') {
  // A snapshot starts with a comment and <body> (no <html>), which linkedom would leave out of the document.
  const dom = parseHTML(/<html[\s>]/i.test(html) ? html : `<html>${html.replace(/^<!--[\s\S]*?-->\s*/, '')}</html>`);
  // Angular adds the cdk overlay on first use: the real new-chat page has none yet.
  if (!dom.document.querySelector('.cdk-overlay-container')) dom.document.body.insertAdjacentHTML('beforeend', '<div class="cdk-overlay-container"></div>');
  // linkedom has no KeyboardEvent: a plain Event with a key is enough for the Escape the page scripts send.
  class KeyboardEvent extends (dom.window.Event as unknown as typeof Event) { key: string; constructor(type: string, init: KeyboardEventInit = {}) { super(type, init); this.key = init.key ?? ''; } }
  Object.assign(globals, { document: dom.document, window: dom.window, KeyboardEvent, location: { href: `https://aistudio.google.com${path}`, pathname: path, hostname: 'aistudio.google.com' } });
  return dom.document as unknown as Document;
}
afterEach(() => { for (const key of ['document', 'window', 'location', 'KeyboardEvent']) delete globals[key]; });
const health = () => aiHealth(S, [...AI_IDLE_CONTROLS], [...AI_REQUIRED_CONTROLS]);
// chrome.scripting copies a function's source into the page, so it must work with nothing but the page's globals.
const alone = <T,>(fn: unknown) => (0, eval)(`(${String(fn)})`) as T;

/** A menu or list that opens into the cdk overlay on a click of `trigger`, and closes on Escape, as Angular's do. */
function portal(doc: Document, trigger: Element, inner: string) {
  const overlay = doc.querySelector('.cdk-overlay-container')!;
  trigger.addEventListener('click', () => { overlay.innerHTML = `<div class="cdk-overlay-pane">${inner}</div>`; });
  doc.body.addEventListener('keydown', event => { if ((event as KeyboardEvent).key === 'Escape') overlay.innerHTML = ''; });
}
const MORE_MENU = '<div role="menu"><button role="menuitem" aria-label="Toggle temporary chat">Temporary chat</button><button role="menuitem">No changes to save</button><button role="menuitem">Make a copy</button><button role="menuitem">Delete</button><button role="menuitem">Copy as Markdown</button><button role="menuitem">Raw Mode</button></div>';
const LEVELS = '<div role="listbox"><mat-option role="option">Minimal</mat-option><mat-option role="option">Low</mat-option><mat-option role="option">Medium</mat-option><mat-option role="option">High</mat-option></div>';

describe('aistudio health on a new chat', () => {
  it('finds every idle control, reads the model and its id back, and the Thinking level', () => {
    load(newChat);
    const read = health();
    expect(read.missing).toEqual([]);
    expect(read.required_missing).toEqual([]);
    expect(read.controls.composer).toBe('textarea ~ /^enter a prompt/');
    expect(read.controls.run).toBe('button ~ /^run\\b/');
    expect(read.controls.thinking).toBe('mat-select ~ /^thinking level/');
    expect(read.controls['model-label']).toBe('button.model-selector-card');
    // Only answering shows a turn: not missing on a new chat.
    expect(read.controls.turn).toBe('not-shown');
    expect(read.model).toEqual({ label: 'Gemini 4 Neon', id: 'gemini-4-neon' });
    expect(read.thinking).toBe('High');
    expect(read).toMatchObject({ url_kind: 'new-chat', login: false, captcha: false, temp: false });
  });
  it('names the missing prompt box as drift', () => {
    load(drift);
    const read = health();
    expect(read.missing).toEqual(['composer']);
    expect(read.required_missing).toEqual(['composer']);
  });
  it('sees Temporary chat by the toolbar title', () => {
    const doc = load(newChat);
    expect(health().temp).toBe(false);
    doc.querySelector('.mode-title')!.textContent = 'Temporary chat Your conversation won’t be saved automatically';
    expect(health().temp).toBe(true);
  });
  it('tells a sign-in page and the library apart', () => {
    load(newChat, '/u/1/library');
    expect(health().url_kind).toBe('library');
    load('<html><body><a href="https://accounts.google.com/ServiceLogin?continue=x">Sign in</a></body></html>');
    expect(health().login).toBe(true);
  });
});

describe('aistudio thinking read', () => {
  it('opens the Thinking list, reads its levels and closes it again', async () => {
    const doc = load(newChat);
    portal(doc, doc.querySelector('.mat-mdc-select-trigger')!, LEVELS);
    const read = await aiThinking(S);
    expect(read).toMatchObject({ kind: 'levels', current: 'High', levels: ['Minimal', 'Low', 'Medium', 'High'], closed: true });
  });
  it('reads a budget when there is no level list', async () => {
    load('<html><body><button role="switch" aria-label="Set thinking budget" aria-checked="true"></button><ms-thinking-budget-setting>Dynamic <input type="number" min="128" max="32768" value="8192"></ms-thinking-budget-setting><div class="cdk-overlay-container"></div></body></html>');
    const read = await aiThinking(S);
    expect(read).toMatchObject({ kind: 'budget', budget: { toggle: true, min: 128, max: 32768, dynamic: true } });
  });
});

describe('aistudio snapshot', () => {
  it('keeps the controls, blanks turns, prompts and the account, and keeps the cdk overlay', async () => {
    const doc = load(newChat);
    doc.querySelector('ms-app')!.insertAdjacentHTML('beforeend', '<ms-chat-turn><div class="chat-turn-container user">my secret plan</div></ms-chat-turn><ms-chat-turn><div class="chat-turn-container model">an answer for alice@example.org</div></ms-chat-turn>');
    (doc.querySelector('textarea') as HTMLTextAreaElement).textContent = 'typed draft';
    // Live 2026-12-15: the avatar's alt named its owner.
    doc.querySelector('ms-app')!.insertAdjacentHTML('beforeend', '<img class="avatar" alt="Jane Roe" title="Jane Roe" src="https://lh3.googleusercontent.com/a/x">');
    const shot = await aiSnapshot(S, '', [...SNAPSHOT_OPENERS]);
    expect(shot.html).toContain('aria-label="Enter a prompt"');
    expect(shot.html).toContain('aria-label="View more actions"');
    expect(shot.html).toContain('class="cdk-overlay-container"');
    for (const secret of ['my secret plan', 'an answer', 'alice@example.org', 'typed draft', 'test@example.com', 'Test User (test', 'Jane Roe']) expect(shot.html).not.toContain(secret);
    expect(shot.html).toContain('Google Account: Test User (someone@example.com)');
    expect(shot.pressed).toBe(false);
  });
  it('presses one allow-listed opener, reads its portaled menu, then Escape', async () => {
    const doc = load(newChat);
    portal(doc, doc.querySelector('[aria-label="View more actions"]')!, MORE_MENU);
    const shot = await aiSnapshot(S, 'more-actions', [...SNAPSHOT_OPENERS]);
    expect(shot).toMatchObject({ opened: 'more-actions', pressed: true, closed: true });
    expect(shot.html).toContain('aria-label="Toggle temporary chat"');
    expect(shot.html).toContain('with more-actions open');
    expect(doc.querySelector('.cdk-overlay-container')!.innerHTML).toBe('');
  });
  it('presses nothing that is not an opener of the table', async () => {
    const doc = load(newChat);
    let shared = false;
    doc.querySelector('[aria-label="Share prompt"]')!.addEventListener('click', () => { shared = true; });
    for (const open of ['Share prompt', 'share', 'run', 'delete']) {
      const shot = await aiSnapshot(S, open, [...SNAPSHOT_OPENERS]);
      expect(shot.pressed).toBe(false);
    }
    expect(shared).toBe(false);
  });
  it('the page functions run when rebuilt from their source alone', async () => {
    const doc = load(newChat);
    expect(alone<typeof aiHealth>(aiHealth)(S, [...AI_IDLE_CONTROLS], [...AI_REQUIRED_CONTROLS]).model.id).toBe('gemini-4-neon');
    portal(doc, doc.querySelector('.mat-mdc-select-trigger')!, LEVELS);
    expect((await alone<typeof aiThinking>(aiThinking)(S)).levels).toHaveLength(4);
    expect((await alone<typeof aiSnapshot>(aiSnapshot)(S, '', [])).html).toContain('Enter a prompt');
  });
});
