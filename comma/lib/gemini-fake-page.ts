/**
 * A small stand-in for gemini.google.com, for tests of the whole gemini_web flow: one linkedom document per tab that
 * reacts to the clicks, keys and typing the page scripts do (New chat, the model picker, Send, the chat menu, Delete,
 * Canvas chips, tool chips, dialogs). Answers are scripted per test. Used with fake-chrome and vitest's fake timers.
 */
import { parseHTML } from 'linkedom';
import { fake, scriptRunner } from './fake-chrome';

export type Answer = {
  /** The inside of the new <model-response> once it is finished. */
  html: string;
  /** How long the answer streams (the stop button shows meanwhile). */
  streamMs?: number;
  /** No stop button at all while streaming (a page whose indicator drifted). */
  noStop?: boolean;
  /** Panels the Canvas chips open, by chip index. */
  panels?: string[];
};
type Page = { document: Document; window: Window; location: { href: string; pathname: string; hostname: string }; chats: number; deleted: string[] };

const SHELL = (user: number) => `<html><body>
<side-navigation><a aria-label="New chat" href="/u/${user}/app">New chat</a><div id="chats"></div></side-navigation>
<button aria-label="Open mode picker, currently Auto" data-test-id="bard-mode-menu-button">Auto</button>
<button aria-label="Open upload file menu">add</button>
<a aria-label="Google Account: Test User (test@example.com)" href="#">T</a>
<main id="main"></main>
<div id="tools"></div>
<rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt here"></div></rich-textarea>
<button aria-label="Send message" class="send-button">send</button>
</body></html>`;

const MENU = `<div role="menu" id="picker-menu"><div role="menuitemradio"><span>Auto</span><span>Picks the model for you</span></div><div role="menuitemradio"><span>Deeper analysis</span><span>4 Neon</span></div></div>`;

export class FakeGemini {
  pages = new Map<number, Page>();
  /** Every prompt sent, in order. */
  sent: string[] = [];
  /** Tool chips picked in the prompt box at the moment each prompt was sent. */
  toolsAtSend: string[][] = [];
  /** The next answers, one per prompt; the last one repeats. */
  answers: Answer[] = [{ html: '<message-content><div class="markdown"><p>Hello there.</p></div></message-content>' }];
  /** A dialog shown on the next load, and whether Escape closes it. */
  dialog: { html: string; closes: boolean } | null = null;
  /** Tool chips the prompt box starts with. */
  tools: string[] = [];
  /** Where Google sends a new chat: another account's path (`/u/0/app`) plays a switched account. */
  redirect: string | null = null;
  /** What `geminiFetchImages` returns. */
  fetched: { images: string[]; failed: number; sizes: Array<[number, number]> } = { images: ['data:image/png;base64,iVBORw0KGgo='], failed: 0, sizes: [[1344, 768]] };
  /** The page's own Monaco models (main world), when a test gives some. */
  monaco: Array<{ path: string; language: string; code: string }> | null = null;
  /** Broken selectors: a page without the prompt box (drifted). */
  noComposer = false;
  private answered = 0;
  /** Buttons pressed inside a notice dialog (Comma must never press one). */
  dialogClicks: string[] = [];
  private originalUpdate = fake.tabs.update;
  private originalCreate = fake.tabs.create;

  install() {
    const sim = this;
    // A tab Comma opens has loaded at once.
    fake.tabs.create = (async (info: Parameters<typeof fake.tabs.create>[0]) => {
      const tab = await sim.originalCreate(info);
      await sim.originalUpdate(tab.id, { status: 'complete' } as never);
      return tab;
    }) as typeof fake.tabs.create;
    fake.tabs.update = (async (id: number, info: Record<string, unknown>) => {
      const tab = await sim.originalUpdate(id, info as never);
      if (typeof info.url === 'string') sim.navigate(id, info.url);
      return tab;
    }) as typeof fake.tabs.update;
    scriptRunner.current = async ({ target, func, args = [] }) => {
      const page = sim.page(target.tabId);
      if (func.name === 'geminiFetchImages') return [{ result: structuredClone(sim.fetched) }];
      Object.assign(globalThis, { document: page.document, window: page.window, location: page.location });
      Object.assign(globalThis, { monaco: sim.monaco ? { editor: { getModels: () => sim.monaco!.map(model => ({ uri: { path: `/canvas/${model.path}` }, getLanguageId: () => model.language, getValue: () => model.code })) } } : undefined });
      const result = await func(...args);
      return [{ result: result === undefined ? undefined : structuredClone(result) }];
    };
    return this;
  }

  uninstall() { fake.tabs.update = this.originalUpdate; fake.tabs.create = this.originalCreate; scriptRunner.current = null; }

  /** The tab's page, made on first use from the tab's address. */
  page(tabId: number): Page {
    const known = this.pages.get(tabId);
    if (known) return known;
    const dom = parseHTML(SHELL(1));
    const page: Page = { document: dom.document as unknown as Document, window: dom.window as unknown as Window, location: { href: '', pathname: '', hostname: 'gemini.google.com' }, chats: 0, deleted: [] };
    this.pages.set(tabId, page);
    this.wire(tabId, page);
    this.navigate(tabId, 'https://gemini.google.com/u/1/app');
    return page;
  }

  private setUrl(tabId: number, page: Page, url: string) {
    const parsed = new URL(url);
    Object.assign(page.location, { href: url, pathname: parsed.pathname, hostname: parsed.hostname });
    void this.originalUpdate(tabId, { url, status: 'complete' } as never);
  }

  /** A load of `url`: a chat address shows that chat; the new-chat address shows an empty chat (or another account's). */
  navigate(tabId: number, url: string) {
    const page = this.page(tabId);
    const target = /\/u\/\d+\/app\/?$/.test(new URL(url).pathname) && this.redirect ? `https://gemini.google.com${this.redirect}` : url;
    this.setUrl(tabId, page, target);
    const doc = page.document;
    doc.querySelector('#main')!.innerHTML = '';
    doc.querySelector('#picker-menu')?.remove();
    doc.querySelectorAll('immersive-panel, [data-panel]').forEach(panel => panel.remove());
    const box = doc.querySelector('rich-textarea') as Element | null;
    if (this.noComposer) box?.remove();
    doc.querySelector('#tools')!.innerHTML = this.tools.map(name => `<button aria-label="Deselect ${name}">${name}</button>`).join('');
    if (this.dialog && !doc.querySelector('[role="dialog"]:not(#delete-dialog)')) doc.body.insertAdjacentHTML('beforeend', this.dialog.html);
  }

  private wire(tabId: number, page: Page) {
    const doc = page.document;
    doc.addEventListener('keydown', event => {
      if ((event as KeyboardEvent).key !== 'Escape') return;
      doc.querySelector('#picker-menu')?.remove();
      if (this.dialog?.closes) { doc.querySelector('[role="dialog"]')?.remove(); this.dialog = null; }
    });
    doc.addEventListener('click', event => {
      const el = (event.target as Element).closest('button, a, [role="menuitemradio"], [role="menuitem"]') ?? (event.target as Element);
      const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '';
      if (el.closest('[role="dialog"]') && !el.closest('#delete-dialog')) { this.dialogClicks.push(name); return; }
      if (/^new chat$/i.test(name)) { this.navigate(tabId, `https://gemini.google.com/u/1/app`); return; }
      if (/mode picker/i.test(name)) { if (!doc.querySelector('#picker-menu')) doc.body.insertAdjacentHTML('beforeend', MENU); return; }
      if (el.getAttribute('role') === 'menuitemradio') {
        const picked = el.textContent?.includes('Neon') ? 'Neon' : 'Auto';
        doc.querySelector('[data-test-id="bard-mode-menu-button"]')!.setAttribute('aria-label', `Open mode picker, currently ${picked}`);
        doc.querySelector('#picker-menu')?.remove();
        return;
      }
      if (/^deselect /i.test(name)) { el.remove(); this.tools = this.tools.filter(tool => `Deselect ${tool}` !== name); return; }
      if (/^send message$/i.test(name)) { this.send(tabId, page); return; }
      const more = /^more options for (.+)$/i.exec(name);
      if (more) { doc.body.insertAdjacentHTML('beforeend', `<div role="menu" id="more-menu" data-for="${more[1]}"><button role="menuitem">Delete</button></div>`); return; }
      if (el.getAttribute('role') === 'menuitem' && /^delete$/i.test(name)) { const title = doc.querySelector('#more-menu')?.getAttribute('data-for'); doc.querySelector('#more-menu')?.remove(); doc.body.insertAdjacentHTML('beforeend', `<div role="dialog" id="delete-dialog" data-for="${title}">Delete chat?<button>Cancel</button><button>Delete</button></div>`); return; }
      if (el.closest('#delete-dialog') && /^delete$/i.test(name)) {
        const title = doc.querySelector('#delete-dialog')!.getAttribute('data-for') ?? '';
        const row = [...doc.querySelectorAll('#chats .conversation')].find(item => item.querySelector('a')?.getAttribute('title') === title);
        const id = /\/app\/([\w-]+)$/.exec(row?.querySelector('a')?.getAttribute('href') ?? '')?.[1] ?? '';
        row?.remove();
        doc.querySelector('#delete-dialog')?.remove();
        page.deleted.push(id);
        this.navigate(tabId, 'https://gemini.google.com/u/1/app');
        return;
      }
      const chip = el.closest('immersive-entry-chip');
      if (chip) {
        const chips = [...doc.querySelectorAll('model-response immersive-entry-chip')];
        const panel = this.current?.panels?.[chips.indexOf(chip)];
        doc.querySelectorAll('immersive-panel, [data-panel]').forEach(panel => panel.remove());
        if (panel) doc.body.insertAdjacentHTML('beforeend', panel);
        return;
      }
      if (/^close( panel)?$/i.test(name)) doc.querySelectorAll('immersive-panel, [data-panel]').forEach(panel => panel.remove());
    });
  }

  private current: Answer | null = null;

  private send(tabId: number, page: Page) {
    const doc = page.document;
    const box = doc.querySelector('.ql-editor')!;
    this.sent.push(box.textContent ?? '');
    this.toolsAtSend.push([...this.tools]);
    box.textContent = '';
    const answer = this.answers[Math.min(this.answered, this.answers.length - 1)]!;
    this.answered += 1;
    this.current = answer;
    page.chats += 1;
    const id = `chat${tabId}x${page.chats}`;
    setTimeout(() => {
      this.setUrl(tabId, page, `https://gemini.google.com/u/1/app/${id}`);
      doc.querySelector('#chats')!.insertAdjacentHTML('beforeend', `<div class="conversation"><a href="/u/1/app/${id}" title="Chat ${id}">Chat ${id}</a><button aria-label="More options for Chat ${id}">more_vert</button></div>`);
      doc.querySelector('#main')!.insertAdjacentHTML('beforeend', '<model-response><message-content><div class="markdown"></div></message-content></model-response>');
      if (!answer.noStop) doc.body.insertAdjacentHTML('beforeend', '<button aria-label="Stop response" id="stop">stop</button>');
    }, 300);
    setTimeout(() => {
      const responses = doc.querySelectorAll('model-response');
      const last = responses[responses.length - 1];
      if (last) last.innerHTML = answer.html;
      doc.querySelector('#stop')?.remove();
    }, 300 + (answer.streamMs ?? 1_000));
  }
}

/** Events a test document does not have, as the page scripts use them. */
export function pageEvents(window: { Event: typeof Event }) {
  class Keyboard extends window.Event { key: string; constructor(type: string, init: { key?: string; bubbles?: boolean } = {}) { super(type, init); this.key = init.key ?? ''; } }
  class Input extends window.Event { constructor(type: string, init: { bubbles?: boolean } = {}) { super(type, init); } }
  class Wheel extends window.Event { deltaY: number; constructor(type: string, init: { deltaY?: number; bubbles?: boolean; cancelable?: boolean } = {}) { super(type, init); this.deltaY = init.deltaY ?? 0; } }
  Object.assign(globalThis, { KeyboardEvent: Keyboard, InputEvent: Input, WheelEvent: Wheel });
}
