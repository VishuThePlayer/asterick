/// <reference types="vite/client" />
import { afterEach, describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { geminiAct, geminiFetchImages, geminiRead, geminiSample, geminiWatch } from './gemini-page';
import { chatIdOf, classifyNotice, imagePrompt, matchModel, parseGeminiArgs, SlotPool, slotOwner } from './gemini-web-rules';
import done from './fixtures/gemini-done.html?raw';
import streaming from './fixtures/gemini-streaming.html?raw';
import quota from './fixtures/gemini-quota.html?raw';
import image from './fixtures/gemini-image.html?raw';
import captcha from './fixtures/gemini-captcha.html?raw';
import menu from './fixtures/gemini-menu.html?raw';
import picker from './fixtures/gemini-picker.html?raw';

const globals = globalThis as Record<string, unknown>;
function load(html: string, path = '/u/1/app') {
  const dom = parseHTML(html);
  Object.assign(globals, { document: dom.document, window: dom.window, location: { href: `https://gemini.google.com${path}`, pathname: path, hostname: 'gemini.google.com' } });
}
afterEach(() => { for (const key of ['document', 'window', 'location']) delete globals[key]; });

describe('answer-done detector', () => {
  it('sees a stop button as still streaming', () => {
    load(streaming, '/u/1/app/abc');
    const seen = geminiSample();
    expect(seen.streaming).toBe(true);
    expect(seen.chatId).toBe('abc');
  });
  it('finishes once the stop button is gone and the text is stable', async () => {
    load(done, '/u/1/app/bbb222');
    const result = await geminiWatch(0, 3_000, 50);
    expect(result.reason).toBe('done');
    expect(result.sample.streaming).toBe(false);
  });
  it('does not finish while streaming; times out', async () => {
    load(streaming);
    expect((await geminiWatch(0, 600, 50)).reason).toBe('timeout');
  });
  it('does not take an old answer for the new one', async () => {
    load(done);
    expect((await geminiWatch(1, 600, 50)).reason).toBe('timeout');
  });
  it('reports an error notice', async () => {
    load(quota);
    const result = await geminiWatch(0, 4_000, 50);
    expect(result.reason).toBe('notice');
    expect(classifyNotice(result.sample.notice)?.code).toBe('quota');
  });
});

describe('answer extractor', () => {
  it('turns the last answer into markdown and finds only the generated picture', () => {
    load(done);
    const { text, images } = geminiRead();
    expect(text).toContain('## Ownership');
    expect(text).toContain('Rust has **one owner** per value, see [the book](https://doc.rust-lang.org).');
    expect(text).toContain('- move\n- borrow\n  - shared');
    expect(text).toContain('```rust\nfn main() {}\n```');
    expect(text).toContain('| a | b |\n| --- | --- |\n| 1 | 2 |');
    expect(text).not.toContain('content_copy');
    expect(images).toEqual(['https://lh3.googleusercontent.com/gg/abc=s512']);
  });
});

describe('Google CAPTCHA', () => {
  it('is reported as blocked, and a normal page is not', () => {
    load(captcha);
    expect(geminiSample().blocked).toBe(true);
    load(done);
    expect(geminiSample().blocked).toBe(false);
  });
});

describe('generated pictures', () => {
  it('finds the picture inside its button and leaves the follow-up suggestions out of the text', () => {
    load(image);
    const read = geminiRead();
    expect(read.images).toEqual(['blob:https://gemini.google.com/f559ed60']);
    expect(read.text).toBe('');
  });
});

describe('chat deletion targeting', () => {
  it('finds the More options button of exactly the chat id given', () => {
    load(done, '/u/1/app/aaa111');
    expect(geminiAct({ op: 'chat-menu', chatId: 'aaa111' })).toMatchObject({ ok: true, text: 'More options for Old trip plan' });
  });
  it('never targets a chat whose id is unknown, even if another chat has the same title', () => {
    load(done, '/u/1/app/zzz999');
    expect(geminiAct({ op: 'chat-menu', chatId: 'zzz999' }).ok).toBe(false);
    expect(geminiAct({ op: 'click', kind: 'more' }).ok).toBe(false);
  });
  it('with two chats of the same title, picks the one in its own row', () => {
    load(done, '/u/1/app/ccc333');
    const button = (document.querySelector('a[href$="ccc333"]') as Element).parentElement!.querySelector('button')!;
    let clicked = '';
    for (const other of document.querySelectorAll('button')) (other as HTMLElement).click = () => { clicked = other === button ? 'own' : 'other'; };
    expect(geminiAct({ op: 'click', kind: 'more' }).ok).toBe(true);
    expect(clicked).toBe('own');
  });
  it('finds Delete in the menu without its icon text, and the dialog Delete (not Cancel)', () => {
    load(menu, '/u/1/app/x');
    expect(geminiAct({ op: 'point', kind: 'menu-delete' }).ok).toBe(true);
    let pressed = '';
    for (const button of document.querySelectorAll('[role=dialog] button')) (button as HTMLElement).click = () => { pressed = button.textContent ?? ''; };
    geminiAct({ op: 'click', kind: 'dialog-delete' });
    expect(pressed).toBe('Delete');
  });
  it('reads picker names by their first line', () => {
    load(picker);
    const read = geminiAct({ op: 'picker-names' });
    expect(read.names).toEqual(['Auto', 'Hydrogen', 'Neon']);
    expect(read.titles).toEqual(['Auto', 'Everyday help', 'Deeper analysis']);
    expect(geminiAct({ op: 'picker-current' }).text).toBe('Neon');
    expect(geminiAct({ op: 'point', kind: 'option', name: 'Carbon' }).ok).toBe(false);
    expect(geminiAct({ op: 'point', kind: 'option', name: 'Deeper analysis' }).ok).toBe(true);
  });
});

describe('injected page functions', () => {
  // chrome.scripting copies a function's source into the page, so it must work with nothing but the page's globals.
  const alone = <T,>(fn: unknown) => (0, eval)(`(${String(fn)})`) as T;
  it('run when rebuilt from their source alone', () => {
    load(done, '/u/1/app/bbb222');
    expect(alone<typeof geminiWatch>(geminiWatch)(0, 0).responses).toBe(1);
    expect(alone<typeof geminiRead>(geminiRead)().text).toContain('## Ownership');
    expect(alone<typeof geminiAct>(geminiAct)({ op: 'picker-names' }).ok).toBe(false);
    expect(typeof alone<typeof geminiFetchImages>(geminiFetchImages)).toBe('function');
  });
});

describe('rules', () => {
  it('parses arguments and bounds the pool', () => {
    expect(parseGeminiArgs({})).toBe('prompt is required.');
    expect(parseGeminiArgs({ prompt: 'hi', pool: 99 })).toMatchObject({ pool: 8, mode: 'text', user: 1, keepChat: false });
    expect(parseGeminiArgs({ prompt: 'hi', mode: 'video' })).toMatch(/mode/);
    expect(parseGeminiArgs({ prompt: 'hi', images: [3] })).toMatch(/images/);
  });
  it('reads chat ids', () => {
    expect(chatIdOf('https://gemini.google.com/u/1/app/abc123')).toBe('abc123');
    expect(chatIdOf('https://gemini.google.com/u/1/app')).toBe('');
  });
  it('matches model names and lists them when missing', () => {
    expect(matchModel(['Fast', 'Neon', 'Thinking'], 'neon')).toBe('Neon');
    expect(matchModel(['Fast', 'Neon'], 'Pro')).toBeNull();
  });
  it('recognises refusals and quota', () => {
    expect(classifyNotice('', "I can't help with that.")?.code).toBe('refused');
    expect(classifyNotice('Try again later', '')?.code).toBe('quota');
    expect(classifyNotice('', 'Here is the answer.')).toBeNull();
  });
  it('asks for a picture when the prompt does not', () => {
    expect(imagePrompt('a red fox', false)).toBe('Create an image: a red fox');
    expect(imagePrompt('draw a fox', false)).toBe('draw a fox');
  });
  it('keeps slots apart per caller', () => { expect(slotOwner('caller:relay', 2)).toBe('gemini-web:relay:2'); });
  it('runs at most `limit` at once and queues the rest', async () => {
    const pool = new SlotPool(2);
    const a = await pool.acquire(); const b = await pool.acquire();
    expect([a, b]).toEqual([0, 1]);
    let third = -1;
    const waiting = pool.acquire().then(slot => { third = slot; });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(third).toBe(-1); expect(pool.queued).toBe(1);
    pool.release(a);
    await waiting;
    expect(third).toBe(0);
  });
});
