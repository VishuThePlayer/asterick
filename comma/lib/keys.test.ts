import { describe, expect, it } from 'vitest';
import { parseKeys, parseStroke } from './keys';

describe('key parsing', () => {
  it('knows the named keys with their codes and the text Enter types', () => {
    expect(parseStroke('Enter')).toMatchObject({ key: 'Enter', keyCode: 13, text: '\r', modifiers: 0 });
    for (const [name, code] of [['PageDown', 34], ['PageUp', 33], ['Home', 36], ['End', 35], ['Delete', 46], ['ArrowLeft', 37], ['ArrowRight', 39], ['Space', 32]] as const) expect(parseStroke(name)).toMatchObject({ keyCode: code });
    expect(parseStroke('space')).toMatchObject({ key: ' ', text: ' ' });
  });

  it('adds modifiers as bits and names the editing command for select all', () => {
    expect(parseStroke('ctrl+a')).toMatchObject({ key: 'a', code: 'KeyA', modifiers: 2, commands: ['selectAll'] });
    expect(parseStroke('ctrl+a')!).not.toHaveProperty('text');
    expect(parseStroke('Shift+Tab')).toMatchObject({ key: 'Tab', modifiers: 8 });
    expect(parseStroke('ctrl+shift+End')).toMatchObject({ modifiers: 10, keyCode: 35 });
  });

  it('types printable characters, and shift keeps the text', () => {
    expect(parseStroke('x')).toMatchObject({ text: 'x', code: 'KeyX', keyCode: 88 });
    expect(parseStroke('shift+X')).toMatchObject({ text: 'X', modifiers: 8 });
    expect(parseStroke('F5')).toMatchObject({ keyCode: 116 });
  });

  it('splits a sequence and reports what it cannot read', () => {
    expect((parseKeys('Tab Tab Enter') as unknown[]).length).toBe(3);
    expect(parseKeys('')).toMatch(/needs "keys"/);
    expect(parseKeys('Hyper+a')).toMatch(/not a modifier/);
    expect(parseKeys('Bogus')).toMatch(/not a key I know/);
  });
});

describe('the page-script fallback for keys', () => {
  it('presses ctrl+z as key "z" with ctrlKey set, and a plain key with no flags', async () => {
    const { parseHTML } = await import('linkedom');
    const { pageKey } = await import('./page-scripts');
    const dom = parseHTML('<html><body><button id="b">b</button></body></html>');
    class Keyboard extends dom.window.Event {
      key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean;
      constructor(type: string, init: Record<string, unknown> = {}) {
        super(type, init);
        this.key = String(init.key ?? ''); this.code = String(init.code ?? '');
        this.ctrlKey = init.ctrlKey === true; this.shiftKey = init.shiftKey === true; this.altKey = init.altKey === true; this.metaKey = init.metaKey === true;
      }
    }
    const globals = globalThis as Record<string, unknown>;
    Object.assign(globals, { document: dom.document, window: dom.window, KeyboardEvent: Keyboard, HTMLInputElement: dom.window.HTMLInputElement, HTMLElement: dom.window.HTMLElement });
    const seen: Array<Record<string, unknown>> = [];
    dom.document.addEventListener('keydown', (event: Event) => { const key = event as unknown as Keyboard; seen.push({ key: key.key, code: key.code, ctrlKey: key.ctrlKey, shiftKey: key.shiftKey, altKey: key.altKey, metaKey: key.metaKey }); });
    try {
      expect(pageKey('ctrl+z').ok).toBe(true);
      pageKey('Ctrl+Shift+Z Escape');
      expect(seen).toEqual([
        { key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false },
        { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false },
        { key: 'Escape', code: 'Escape', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false },
      ]);
    } finally { for (const name of ['document', 'window', 'KeyboardEvent', 'HTMLInputElement', 'HTMLElement']) delete globals[name]; }
  });
});
