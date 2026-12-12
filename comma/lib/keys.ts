/** Key names and combinations for trusted key presses ("Enter", "ctrl+a", "Shift+Tab", "PageDown"). Pure, so it is tested without a browser. */
export type Stroke = { key: string; code: string; keyCode: number; modifiers: number; text?: string; commands?: string[] };

const MODIFIERS: Record<string, number> = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

/** Named keys: DOM key, code, Windows virtual key code, and the text a press types (if any). */
const NAMED: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' }, return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 }, escape: { key: 'Escape', code: 'Escape', keyCode: 27 }, esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 }, delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 }, arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 }, arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 }, down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 }, right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 }, pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  home: { key: 'Home', code: 'Home', keyCode: 36 }, end: { key: 'End', code: 'End', keyCode: 35 },
};

/** Editing shortcuts only run in the page when the command is named. */
const COMMANDS: Record<string, string> = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' };

/** One key or combination, or an error text. */
export function parseStroke(spec: string): Stroke | string {
  const parts = spec.split('+').filter(Boolean);
  if (spec.endsWith('++')) parts.push('+');
  const name = parts.pop();
  if (!name) return `"${spec}" is not a key.`;
  let modifiers = 0;
  for (const part of parts) {
    const bit = MODIFIERS[part.toLowerCase()];
    if (!bit) return `"${part}" is not a modifier (use ctrl, alt, shift or meta).`;
    modifiers |= bit;
  }
  const named = NAMED[name.toLowerCase()];
  const withoutShortcut = (modifiers & ~8) === 0;
  if (named) return { ...named, modifiers, ...(named.text && withoutShortcut ? { text: named.text } : { text: undefined }) } as Stroke;
  if (/^f([1-9]|1[0-2])$/i.test(name)) return { key: name.toUpperCase(), code: name.toUpperCase(), keyCode: 111 + Number(name.slice(1)), modifiers };
  if (name.length !== 1) return `"${name}" is not a key I know (try Enter, Tab, Escape, Backspace, Delete, Space, arrows, PageUp, PageDown, Home, End, F1-F12, or one character).`;
  const upper = name.toUpperCase();
  const isLetter = /[a-z]/i.test(name);
  const isDigit = /\d/.test(name);
  const stroke: Stroke = { key: name, code: isLetter ? `Key${upper}` : isDigit ? `Digit${name}` : '', keyCode: isLetter || isDigit ? upper.charCodeAt(0) : name.charCodeAt(0), modifiers };
  if (withoutShortcut) stroke.text = name;
  const command = COMMANDS[name.toLowerCase()];
  if ((modifiers & 6) && command) stroke.commands = [command];
  return stroke;
}

/** Whitespace-separated presses, in order. */
export function parseKeys(spec: string): Stroke[] | string {
  const specs = spec.split(/\s+/).filter(Boolean);
  if (!specs.length) return 'key needs "keys", for example "Enter" or "ctrl+a".';
  const strokes: Stroke[] = [];
  for (const item of specs) {
    const stroke = parseStroke(item);
    if (typeof stroke === 'string') return stroke;
    strokes.push(stroke);
  }
  return strokes;
}

export const isEnter = (stroke: Stroke) => stroke.key === 'Enter';
