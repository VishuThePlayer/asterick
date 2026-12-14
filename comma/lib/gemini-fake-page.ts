/**
 * A small stand-in for gemini.google.com, for tests of the whole gemini_web flow: one linkedom document per tab that
 * reacts to the clicks, keys and typing the page scripts do (New chat, the model picker, Send, the chat menu, Delete,
 * Canvas chips, tool chips, dialogs). Answers are scripted per test. Used with fake-chrome and vitest's fake timers.
 */
import { parseHTML } from 'linkedom';
import { fake, pageReacts, scriptRunner } from './fake-chrome';

export type Answer = {
  /** The inside of the new <model-response> once it is finished. */
  html: string;
  /** How long the answer streams (the stop button shows meanwhile). */
  streamMs?: number;
  /** The chat id shows in the address this long after the answer starts (live: 5 to 7 s after the send). */
  idDelayMs?: number;
  /** No action row (copy, rate) under the finished answer (a page where it drifted). */
  noActions?: boolean;
  /** No stop button at all while streaming (a page whose indicator drifted). */
  noStop?: boolean;
  /** What the answer shows while it streams, in order, spread over `streamMs` (each the inside of <model-response>). */
  steps?: string[];
  /** Panels the Canvas chips open, by chip index. */
  panels?: string[];
  /** The answer element (and its stop button) shows this long after the send (default 300 ms). */
  startMs?: number;
  /** A thinking mark shows in the answer from its start for this long, then goes again (a mark that flickers off). */
  thinkingMs?: number;
  /** The inside of the answer element when it first shows (default: an empty markdown body). */
  startHtml?: string;
};
type Page = { document: Document; window: Window; location: { href: string; pathname: string; hostname: string }; chats: number; deleted: string[]; temp: boolean; chatsEl: Element };

const SHELL = (user: number) => `<html><body>
<side-navigation><button aria-label="Main menu" id="side-toggle">menu</button><a aria-label="New chat" href="/u/${user}/app">New chat</a><div id="chats"></div></side-navigation>
<button aria-label="Open mode picker, currently Auto" data-test-id="bard-mode-menu-button">Auto</button>
<button aria-label="Turn on temporary chat" id="temp-toggle">temp</button>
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
  /** Temporary chat: the toggle flips but the page never shows its marker (a drifted marker). */
  tempNoMarker = false;
  /** Temporary chat that does not hold: the chat gets an id anyway (the leak guard's case). */
  tempLeaks = false;
  /** What the model picker's label says on a new page (a lane another chat left on High: "Neon High"). */
  startLabel = '';
  /** Every page starts in Temporary chat (a tab left so by hand). */
  startTemp = false;
  /** Page loads (New chat included) that Temporary chat survives, unlike the live page. */
  tempSticky = 0;
  /** Whether Temporary chat was on at each send. */
  tempAtSend: boolean[] = [];
  /** How long a CDP Input.insertText takes to show in the prompt box (a long prompt shows late). */
  typeDelayMs = 0;
  /** The tab the last page script ran in (CDP input goes there). */
  private lastTab = -1;
  /** The confirm dialog of Delete says something else (an unknown dialog): Comma must press nothing in it. */
  deleteDialogText = 'Delete chat?';
  /** How the page heads a prompt: Gemini's screen-reader label "You said" (hidden, as live), the same label as plain text, or none. */
  turnLabel: '' | 'hidden' | 'plain' = '';
  /** The sidebar starts collapsed: its chat rows are not in the page until "Main menu" is pressed. */
  sidebarCollapsed = false;
  /** Times the model picker was opened. */
  pickerOpens = 0;
  /** Times New chat was pressed. */
  newChatClicks = 0;
  /** Times "Main menu" was pressed. */
  sidebarOpens = 0;
  /** Chats the owner made himself, listed in the sidebar of every page (id -> title). */
  ownChats: Record<string, string> = {};
  private answered = 0;
  /** Buttons pressed inside a notice dialog (Comma must never press one). */
  dialogClicks: string[] = [];
  private originalUpdate = fake.tabs.update;
  private originalCreate = fake.tabs.create;
  private originalReload = fake.tabs.reload;
  /** Tabs whose page scripts never return (a tab the browser froze); a reload wakes one up. */
  frozen = new Set<number>();
  /** When set, a reload does not wake a frozen tab (a page that stays stuck). */
  stuck = false;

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
    fake.tabs.reload = (async (id: number) => { const tab = await fake.tabs.get(id); if (!sim.stuck) sim.frozen.delete(id); sim.navigate(id, tab.url); }) as typeof fake.tabs.reload;
    // A real insert (Input.insertText) fills the prompt box of the tab last scripted, `typeDelayMs` later.
    pageReacts.current = (method, params) => {
      if (method !== 'Input.insertText' || sim.lastTab < 0) return {};
      const box = sim.page(sim.lastTab).document.querySelector('.ql-editor');
      const text = String(params.text ?? '');
      if (box) setTimeout(() => { box.textContent = text; }, sim.typeDelayMs);
      return {};
    };
    scriptRunner.current = async ({ target, func, args = [] }) => {
      // A closed tab runs no script (as in Chrome); a frozen one never answers (`frozen`).
      await fake.tabs.get(target.tabId);
      sim.lastTab = target.tabId;
      if (sim.frozen.has(target.tabId)) return new Promise(() => undefined);
      const page = sim.page(target.tabId);
      if (func.name === 'geminiFetchImages') return [{ result: structuredClone(sim.fetched) }];
      Object.assign(globalThis, { document: page.document, window: page.window, location: page.location });
      Object.assign(globalThis, { monaco: sim.monaco ? { editor: { getModels: () => sim.monaco!.map(model => ({ uri: { path: `/canvas/${model.path}` }, getLanguageId: () => model.language, getValue: () => model.code })) } } : undefined });
      const result = await func(...args);
      return [{ result: result === undefined ? undefined : structuredClone(result) }];
    };
    return this;
  }

  uninstall() { fake.tabs.update = this.originalUpdate; fake.tabs.create = this.originalCreate; fake.tabs.reload = this.originalReload; scriptRunner.current = null; pageReacts.current = null; }

  /** The tab's page, made on first use from the tab's address. */
  page(tabId: number): Page {
    const known = this.pages.get(tabId);
    if (known) return known;
    const dom = parseHTML(SHELL(1));
    const chatsEl = dom.document.querySelector('#chats') as unknown as Element;
    const page: Page = { document: dom.document as unknown as Document, window: dom.window as unknown as Window, location: { href: '', pathname: '', hostname: 'gemini.google.com' }, chats: 0, deleted: [], temp: false, chatsEl };
    if (this.sidebarCollapsed) chatsEl.remove();
    for (const [id, title] of Object.entries(this.ownChats)) chatsEl.insertAdjacentHTML('beforeend', `<div class="conversation"><a href="/u/1/app/${id}" title="${title}">${title}</a><button aria-label="More options for ${title}">more_vert</button></div>`);
    this.pages.set(tabId, page);
    this.wire(tabId, page);
    this.navigate(tabId, 'https://gemini.google.com/u/1/app');
    if (this.startTemp) this.setTemp(page, true);
    if (this.startLabel) page.document.querySelector('[data-test-id="bard-mode-menu-button"]')!.setAttribute('aria-label', `Open mode picker, currently ${this.startLabel}`);
    return page;
  }

  private setTemp(page: Page, on: boolean) {
    const doc = page.document;
    page.temp = on;
    doc.querySelector('#temp-toggle')?.setAttribute('aria-label', on ? 'Turn off temporary chat' : 'Turn on temporary chat');
    doc.querySelector('#temp-heading')?.remove();
    if (on && !this.tempNoMarker) doc.querySelector('#main')!.insertAdjacentHTML('afterbegin', '<h1 id="temp-heading">Just stopping by?</h1>');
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
    // Temporary chat turns off on New chat and on a reload (live test T4), unless a test makes it stick.
    const sticky = page.temp && this.tempSticky > 0;
    if (sticky) this.tempSticky -= 1;
    this.setTemp(page, sticky);
    // An open chat shows its first prompt (the delete check reads it).
    const open = /\/app\/([\w-]+)$/.exec(new URL(target).pathname)?.[1];
    const first = open ? this.firstPrompts.get(open) : undefined;
    if (first !== undefined) doc.querySelector('#main')!.insertAdjacentHTML('beforeend', `<user-query><div class="query-text">${this.label()}${first}</div></user-query><model-response><message-content><div class="markdown"><p>Old answer.</p></div></message-content></model-response>`);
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
      doc.querySelector('#more-menu')?.remove();
      doc.querySelector('#delete-dialog')?.remove();
      if (this.dialog?.closes) { doc.querySelector('[role="dialog"]')?.remove(); this.dialog = null; }
    });
    doc.addEventListener('click', event => {
      const el = (event.target as Element).closest('button, a, [role="menuitemradio"], [role="menuitem"]') ?? (event.target as Element);
      const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '';
      if (el.closest('[role="dialog"]') && !el.closest('#delete-dialog')) { this.dialogClicks.push(name); return; }
      if (/^main menu$/i.test(name)) { this.sidebarOpens += 1; if (!page.chatsEl.parentNode) doc.querySelector('side-navigation')!.appendChild(page.chatsEl); return; }
      if (/^new chat$/i.test(name)) { this.newChatClicks += 1; }
      if (/^new chat$/i.test(name)) { this.navigate(tabId, `https://gemini.google.com/u/1/app`); return; }
      if (/^turn (on|off) temporary chat$/i.test(name)) {
        page.temp = !page.temp;
        el.setAttribute('aria-label', page.temp ? 'Turn off temporary chat' : 'Turn on temporary chat');
        doc.querySelector('#temp-heading')?.remove();
        if (page.temp && !this.tempNoMarker) doc.querySelector('#main')!.insertAdjacentHTML('afterbegin', '<h1 id="temp-heading">Just stopping by?</h1>');
        return;
      }
      if (/mode picker/i.test(name)) { this.pickerOpens += 1; if (!doc.querySelector('#picker-menu')) doc.body.insertAdjacentHTML('beforeend', MENU); return; }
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
      if (el.getAttribute('role') === 'menuitem' && /^delete$/i.test(name)) { const title = doc.querySelector('#more-menu')?.getAttribute('data-for'); doc.querySelector('#more-menu')?.remove(); doc.body.insertAdjacentHTML('beforeend', `<div role="dialog" id="delete-dialog" data-for="${title}">${this.deleteDialogText}<button>Cancel</button><button>Delete</button></div>`); return; }
      if (el.closest('#delete-dialog') && /^delete$/i.test(name)) {
        const title = doc.querySelector('#delete-dialog')!.getAttribute('data-for') ?? '';
        const row = [...page.chatsEl.querySelectorAll('.conversation')].find(item => item.querySelector('a')?.getAttribute('title') === title);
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

  /** What the picker's label says on every tab (the page can reset the model by itself). */
  setLabel(text: string) { for (const page of this.pages.values()) page.document.querySelector('[data-test-id="bard-mode-menu-button"]')!.setAttribute('aria-label', `Open mode picker, currently ${text}`); }

  private label() { return this.turnLabel === 'hidden' ? '<span class="cdk-visually-hidden">You said </span>' : this.turnLabel === 'plain' ? '<span>You said </span>' : ''; }

  private current: Answer | null = null;
  /** The first prompt of each chat made here (and of the owner's own chats when a test sets one). */
  firstPrompts = new Map<string, string>();

  private send(tabId: number, page: Page) {
    const doc = page.document;
    const box = doc.querySelector('.ql-editor')!;
    this.sent.push(box.textContent ?? '');
    this.toolsAtSend.push([...this.tools]);
    this.tempAtSend.push(page.temp);
    box.textContent = '';
    const answer = this.answers[Math.min(this.answered, this.answers.length - 1)]!;
    this.answered += 1;
    this.current = answer;
    page.chats += 1;
    const id = `chat${tabId}x${page.chats}`;
    const temp = page.temp && !this.tempLeaks;
    doc.querySelector('#main')!.insertAdjacentHTML('beforeend', `<user-query><div class="query-text">${this.label()}${this.sent[this.sent.length - 1] ?? ''}</div></user-query>`);
    if (!temp) this.firstPrompts.set(id, this.sent[this.sent.length - 1] ?? '');
    doc.querySelector('#temp-heading')?.remove();
    setTimeout(() => {
      // A Temporary chat keeps the new-chat address and is never listed.
      if (!temp) {
        this.setUrl(tabId, page, `https://gemini.google.com/u/1/app/${id}`);
        page.chatsEl.insertAdjacentHTML('beforeend', `<div class="conversation"><a href="/u/1/app/${id}" title="Chat ${id}">Chat ${id}</a><button aria-label="More options for Chat ${id}">more_vert</button></div>`);
      }
    }, 300 + (answer.idDelayMs ?? 0));
    const startAt = answer.startMs ?? 300;
    setTimeout(() => {
      const mark = answer.thinkingMs ? '<div class="thinking-indicator" id="thinking-mark"></div>' : '';
      doc.querySelector('#main')!.insertAdjacentHTML('beforeend', `<model-response>${answer.startHtml ?? '<message-content><div class="markdown"></div></message-content>'}${mark}</model-response>`);
      if (!answer.noStop) doc.body.insertAdjacentHTML('beforeend', '<button aria-label="Stop response" id="stop">stop</button>');
    }, startAt);
    if (answer.thinkingMs) setTimeout(() => doc.querySelector('#thinking-mark')?.remove(), startAt + answer.thinkingMs);
    for (const [index, html] of (answer.steps ?? []).entries()) {
      setTimeout(() => { const all = doc.querySelectorAll('model-response'); const last = all[all.length - 1]; if (last) last.innerHTML = html; }, 300 + Math.round(((index + 0.5) * (answer.streamMs ?? 1_000)) / (answer.steps!.length + 1)));
    }
    setTimeout(() => {
      const responses = doc.querySelectorAll('model-response');
      const last = responses[responses.length - 1];
      if (last) last.innerHTML = answer.html + (answer.noActions ? '' : '<message-actions><button aria-label="Copy response">copy</button></message-actions>');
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
