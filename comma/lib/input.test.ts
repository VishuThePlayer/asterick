/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, pageReacts, resetFake } from './fake-chrome';
import { detachNow, trustedKey, trustedType, trustedWheel } from './cdp';
import { installPage, removePage } from './dom';
import { knownArgsJson, messageBoxAllowed, unknownArgs } from './message-box';
import knownArgs from '../known-args.json?raw';
import { pageFocusRef, pageMessageBox, pageScrollerAt, pageText, webSearchUrl } from './page-scripts';

beforeEach(resetFake);
afterEach(removePage);

type El = HTMLElement & { scrollTop: number; scrollHeight: number; clientHeight: number };

describe('trusted scroll', () => {
  /** A virtualized list: only five rows exist at a time, drawn for the current scroll position, inside a pane that scrolls on its own. */
  function virtualList() {
    const dom = installPage('<body><div id="app"><div id="pane" aria-label="Chats"></div></div></body>');
    const pane = dom.document.getElementById('pane') as unknown as El;
    Object.assign(pane, { scrollTop: 0, scrollHeight: 5000, clientHeight: 800 });
    const w = globalThis as unknown as { getComputedStyle: (el: Element) => unknown; document: Document };
    w.getComputedStyle = (el: Element) => ({ overflowY: el.id === 'pane' ? 'auto' : 'visible', display: 'block', visibility: 'visible' });
    w.document.elementFromPoint = () => pane;
    const render = () => { pane.textContent = ''; for (let i = 0; i < 5; i += 1) { const row = dom.document.createElement('div'); row.textContent = `Chat ${Math.floor(pane.scrollTop / 100) + i}`; pane.append(row); } };
    render();
    // The real wheel moves the pane the pointer is over, never the page.
    pageReacts.current = (method, params) => { if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseWheel') { pane.scrollTop = Math.min(4200, Math.max(0, pane.scrollTop + (params.deltaY as number))); render(); } return {}; };
    return pane;
  }

  it('names the inner pane under the point and its position, not the page', () => {
    virtualList();
    const found = JSON.parse(pageScrollerAt(300, 400).text);
    expect(found).toMatchObject({ label: 'Chats', top: 0, max: 4200, page: false, view: 800 });
  });

  it('a real wheel moves the pane, new rows appear, and the position is reported', async () => {
    const pane = virtualList();
    await trustedWheel(1, 300, 400, 640);
    expect(commands.map(c => c.params.type)).toContain('mouseWheel');
    expect(commands.at(-1)?.params).toMatchObject({ type: 'mouseWheel', x: 300, y: 400, deltaY: 640 });
    expect(pane.scrollTop).toBe(640);
    expect(pane.textContent).toContain('Chat 6');
    expect(JSON.parse(pageScrollerAt(300, 400).text).top).toBe(640);
  });

  it('stops at the end of the pane, which is how "did not move" shows', async () => {
    const pane = virtualList();
    pane.scrollTop = 4200;
    await trustedWheel(1, 300, 400, 640);
    expect(JSON.parse(pageScrollerAt(300, 400).text).top).toBe(4200);
  });
});

describe('trusted typing and keys', () => {
  it('inserts the text into the focused field and the page sees input events', async () => {
    const dom = installPage('<body><input id="q" type="search"></body>');
    const input = dom.document.getElementById('q') as unknown as HTMLInputElement;
    const seen: string[] = [];
    input.addEventListener('input', () => seen.push(input.value));
    pageReacts.current = (method, params) => { if (method === 'Input.insertText') { input.value += params.text as string; input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); } return {}; };
    await trustedType(1, 'hel');
    await trustedType(1, 'lo');
    expect(seen).toEqual(['hel', 'hello']);
  });

  it('sends non-ASCII text whole: no per-character splitting that would cut an emoji or a Devanagari cluster', async () => {
    const text = '\u00b7 \u00e9 \u2014 \u{1F642} \u0928\u092e\u0938\u094d\u0924\u0947';
    await trustedType(1, text);
    const inserts = commands.filter(c => c.method === 'Input.insertText');
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.params.text).toBe(text);
    // It survives the JSON the debugger protocol carries it in.
    expect((JSON.parse(JSON.stringify(inserts[0]?.params)) as { text: string }).text).toBe(text);
  });

  it('presses a key with its modifiers, the editing command and the text it types', async () => {
    await trustedKey(1, 'ctrl+a');
    expect(commands.filter(c => c.method === 'Input.dispatchKeyEvent').map(c => c.params)).toMatchObject([
      { type: 'rawKeyDown', key: 'a', modifiers: 2, commands: ['selectAll'] }, { type: 'keyUp', key: 'a', modifiers: 2 },
    ]);
    commands.length = 0;
    await trustedKey(1, 'Enter');
    expect(commands.find(c => c.params.type === 'keyDown')?.params).toMatchObject({ key: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await expect(trustedKey(1, 'Bogus')).rejects.toThrow(/not a key/);
  });

  it('detaches at once after a one-off capture', async () => {
    await trustedKey(1, 'Tab');
    await detachNow(1);
    commands.length = 0;
    await trustedKey(1, 'Tab'); // attaches again: nothing is left over
    expect(commands.length).toBeGreaterThan(0);
  });

  it('knows which fields take typed text', () => {
    installPage('<body><button id="b" data-asterick-ref="r1">Go</button><div data-asterick-ref="r2" contenteditable="true"></div></body>');
    expect(pageFocusRef('r1')).toMatchObject({ ok: false, text: 'not-editable' });
    expect(pageFocusRef('r2').ok).toBe(true);
  });
});

describe('message boxes', () => {
  const box = (html: string, ref = 'r1') => { installPage(`<body>${html}</body>`); return pageMessageBox(ref); };

  it('recognises the WhatsApp composer and X reply box', () => {
    expect(box('<div contenteditable="true" role="textbox" aria-label="Type a message" data-asterick-ref="r1"></div>').ok).toBe(true);
    expect(box('<div contenteditable="true" role="textbox" aria-label="Post your reply" data-asterick-ref="r1"></div>').ok).toBe(true);
    expect(box('<textarea placeholder="Add a comment..." data-asterick-ref="r1"></textarea>').ok).toBe(true);
  });

  it('lets search boxes and plain inputs through', () => {
    expect(box('<div contenteditable="true" role="textbox" aria-label="Search input textbox" data-asterick-ref="r1"></div>').ok).toBe(false);
    expect(box('<input type="search" aria-label="Search messages" data-asterick-ref="r1">').ok).toBe(false);
    expect(box('<input type="text" aria-label="Message subject" data-asterick-ref="r1">').ok).toBe(false);
    expect(box('<textarea aria-label="Postal code" data-asterick-ref="r1"></textarea>').ok).toBe(false);
  });

  it('checks the focused element when no ref is given', () => {
    const dom = installPage('<body><div id="m" contenteditable="true" aria-label="Write a message"></div></body>');
    (dom.document as unknown as { activeElement: Element }).activeElement = dom.document.getElementById('m')!;
    expect(pageMessageBox(null).ok).toBe(true);
  });

  it('is open only to the autopilot on X\'s own composer', () => {
    expect(messageBoxAllowed('https://x.com/intent/post?text=hi', 'caller:asterick-auto')).toBe(true);
    expect(messageBoxAllowed('https://x.com/intent/post?text=hi', 'caller:other')).toBe(false);
    expect(messageBoxAllowed('https://web.whatsapp.com/', 'caller:asterick-auto')).toBe(false);
  });
});

describe('arguments', () => {
  it('names an argument a tool does not take instead of silently ignoring it', () => {
    expect(unknownArgs('key', { key: 'Enter' })).toBeNull();
    expect(unknownArgs('key', { keys: 'Enter', tab: 't1' })).toBeNull();
    expect(unknownArgs('key', { shortcut: 'Enter' })).toMatch(/does not take "shortcut"/);
    expect(unknownArgs('click', { anything: 1 })).toBeNull();
  });

  // Relay (Rust) checks the calls it builds against a checked-in copy of these lists: both copies must be current.
  // Fix a failure with `node scripts/known-args.mjs`, then commit comma/known-args.json and Relay's src/comma_known_args.json.
  it('the checked-in JSON of the argument lists is not stale, here or in Relay', () => {
    // Line endings aside: a checkout with core.autocrlf (as Relay's) turns them into CRLF.
    const lf = (text: string) => text.replace(/\r\n/g, '\n');
    expect(lf(knownArgs)).toBe(knownArgsJson());
    const relay = Object.values(import.meta.glob<string>('../../../relay/src/comma_known_args.json', { query: '?raw', import: 'default', eager: true }));
    for (const copy of relay) expect(lf(copy)).toBe(knownArgsJson());
  });
});

describe('web_search', () => {
  it('asks DuckDuckGo in English (us-en) unless a region is named', () => {
    const params = (url: string) => new URL(url).searchParams;
    expect(params(webSearchUrl('three.js bloom')).get('kl')).toBe('us-en');
    expect(params(webSearchUrl('react jobs', 'week', 'in-en')).get('kl')).toBe('in-en');
    expect(params(webSearchUrl('react jobs', 'week', 'in-en')).get('df')).toBe('w');
    expect(params(webSearchUrl('x', '', 'korean please')).get('kl')).toBe('us-en');
  });
});

describe('get_page_text', () => {
  const long = Array.from({ length: 400 }, (_, i) => `Line number ${i} with some words`).join('\n');
  const read = (max: number, from: number) => { const dom = installPage('<body><main></main></body>'); Object.defineProperty(dom.document.querySelector('main')!, 'innerText', { value: long }); return pageText(max, from).text; };

  it('cuts at a line, says where to continue, and the rest can be read with from', () => {
    const first = read(1000, 0);
    expect(first).toMatch(/…\(cut: \d+ more characters; call get_page_text again with from: (\d+)\)$/);
    expect(first).not.toMatch(/Line number \d+ with some wor…/);
    const from = Number(first.match(/from: (\d+)\)/)![1]);
    const second = read(1000, from);
    expect(second.startsWith('Line number')).toBe(true);
    expect(`${first.split('\n…')[0]}\n${second}`).toContain('Line number 0 ');
  });

  it('returns a short page whole', () => {
    expect(read(100_000, 0)).toBe(long);
  });
});
