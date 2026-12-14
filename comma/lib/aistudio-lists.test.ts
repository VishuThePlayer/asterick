/// <reference types="vite/client" />
import { afterEach, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { aiRead } from './aistudio-page';
import { AISTUDIO_SELECTORS as S } from './aistudio-selectors';
// Neon's answer to "In 3 short numbered lines…" from an Asterick chat (2026-12-15, text blanked to x): the list items sit in
// ms-cmark-node wrappers, `ol > ms-cmark-node > li`. Reading only the ol's own li children read the answer as empty.
import doneList from './fixtures/aistudio-done-list.html?raw';

const globals = globalThis as Record<string, unknown>;
afterEach(() => { for (const key of ['document', 'window', 'location']) delete globals[key]; });

it('a numbered answer is read through the ms-cmark-node wrappers, one line per item', () => {
  const dom = parseHTML(`<html>${doneList}</html>`);
  Object.assign(globals, { document: dom.document, window: dom.window, location: { href: 'https://aistudio.google.com/u/1/prompts/new_chat', pathname: '/u/1/prompts/new_chat', hostname: 'aistudio.google.com' } });
  const lines = aiRead(S).text.split('\n');
  expect(lines).toHaveLength(3);
  expect(lines.map(line => line.slice(0, 3))).toEqual(['1. ', '2. ', '3. ']);
  expect(lines.every(line => /x{4}/.test(line))).toBe(true);
});
