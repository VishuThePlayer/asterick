/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { aiAct, aiHealth, aiRead, aiWatch, type AiSample } from './aistudio-page';
import { AI_IDLE_CONTROLS, AI_REQUIRED_CONTROLS, AISTUDIO_SELECTORS as S } from './aistudio-selectors';
// Real pages from aistudio_snapshot (2026-12-15, personal text blanked to x): a Temporary new chat, the Thinking list
// open (Flash-Lite), Neon at High while it thinks and while it answers, and Hydrogen's grounded answer when done.
import newChat from './fixtures/aistudio-new-chat.html?raw';
import tempChat from './fixtures/aistudio-temp-new-chat.html?raw';
import thinkingOpen from './fixtures/aistudio-flash-lite-thinking.html?raw';
import starting from './fixtures/aistudio-starting.html?raw';
import thinking from './fixtures/aistudio-thinking-running.html?raw';
import answering from './fixtures/aistudio-answering.html?raw';
import done from './fixtures/aistudio-done.html?raw';

const globals = globalThis as Record<string, unknown>;
function load(html: string, path = '/u/1/prompts/new_chat') {
  const dom = parseHTML(`<html>${html.replace(/^<!--[\s\S]*?-->\s*/, '')}</html>`);
  Object.assign(globals, { document: dom.document, window: dom.window, location: { href: `https://aistudio.google.com${path}`, pathname: path, hostname: 'aistudio.google.com' } });
}
afterEach(() => { for (const key of ['document', 'window', 'location']) delete globals[key]; });
const now = () => aiWatch(0, 0, S) as unknown as AiSample;

describe('the live AI Studio page (fixtures of 2026-12-15)', () => {
  it('Temporary chat shows as ms-incognito-mode-indicator, and only while it is on', () => {
    load(tempChat);
    expect(aiHealth(S, [...AI_IDLE_CONTROLS], [...AI_REQUIRED_CONTROLS]).temp).toBe(true);
    expect(aiAct({ op: 'state' }, S).state!.temp).toBe(true);
    load(newChat);
    expect(aiHealth(S, [...AI_IDLE_CONTROLS], [...AI_REQUIRED_CONTROLS]).temp).toBe(false);
  });

  it('the Thinking list is read from its popover inside the mat-select', () => {
    load(thinkingOpen);
    const read = aiAct({ op: 'thinking-options' }, S);
    expect(read.names).toEqual(['Minimal', 'Low', 'Medium', 'High']);
    expect(read.selected).toBe('Minimal');
  });

  it('the first seconds (Pro at Low): a plain agent turn with "Thinking…" is thinking, with no text', () => {
    load(starting);
    expect(now()).toMatchObject({ stop: true, run: false, userTurns: 1, textLength: 0, thinking: true, footer: '1.2s' });
  });

  it('while thinking: the Run button reads Stop (not Run), no answer turn yet, the thoughts turn says thinking', () => {
    load(thinking);
    expect(now()).toMatchObject({ stop: true, run: false, turns: 0, userTurns: 1, textLength: 0, thinking: true });
  });

  it('while answering: the answer turn comes after the thoughts turn and its text grows', () => {
    load(answering);
    const read = now();
    expect(read).toMatchObject({ stop: true, run: false, turns: 1, userTurns: 1, thinking: false, via: 'primary' });
    expect(read.textLength).toBeGreaterThan(100);
  });

  it('done: Run back, the run-time pill of the exchange, the answer read without the thoughts, the sources from their chips', () => {
    load(done);
    expect(now()).toMatchObject({ stop: false, run: true, turns: 1, userTurns: 1, footer: '10.7s', thinking: false });
    const read = aiRead(S);
    expect(read).toMatchObject({ turns: 1, via: 'primary', textVia: 'chunks', thought: true, footer: '10.7s', seconds: 10.7 });
    // The inline citations stay numbers; their links go to the sources list.
    expect(read.text).not.toContain('](');
    expect(read.text).toMatch(/1.*2/);
    expect(read.text).not.toMatch(/\bModel\b|\bAM\b|Rerun|Copy/);
    expect(read.sources).toHaveLength(3);
    for (const source of read.sources) { expect(source.url).toMatch(/^https:\/\/www\.google\.com\/url\?fixture=\d$/); expect(source.title).toMatch(/^x+$/); }
    // The prompt's own text, without the turn's heading or its "3:04 AM".
    const first = aiAct({ op: 'first-turn' }, S);
    expect(first.ok).toBe(true);
    expect(first.text).not.toMatch(/AM|Model|User/);
  });
});
