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
