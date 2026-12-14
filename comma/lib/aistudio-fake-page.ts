/**
 * A small stand-in for aistudio.google.com, for tests of the whole aistudio_chat flow: one linkedom document per tab
 * that reacts to what the page scripts do (the More actions menu, Temporary chat and its notice, the Thinking list, the
 * tool switches, Run, Copy as Markdown, Delete and its dialog). The idle controls are shaped like the 2026-12-15
 * fixtures; the turns, footer, thought panel and sources are the selector table's UNVERIFIED guesses. Answers are
 * scripted per test. Used with fake-chrome and vitest's fake timers.
 */
import { parseHTML } from 'linkedom';
import { fake, scriptRunner } from './fake-chrome';

export type AiAnswer = {
  /** The inside of the answer's text chunk once it is finished. */
  html: string;
  /** What "Copy as Markdown" gives for this turn (default: the turn's text). */
  markdown?: string;
  /** How long it is written (Stop shows meanwhile, unless `noStop`). */
  streamMs?: number;
  /** A thought panel shows first for this long (it stays, collapsed, after). */
  thinkingMs?: number;
  noStop?: boolean;
  noFooter?: boolean;
  /** The footer shows this long after Stop went away. */
  footerDelayMs?: number;
  seconds?: number;
  sources?: Array<{ title: string; url: string }>;
  /** A notice instead of an answer (a rate limit). */
  notice?: string;
};
type Page = { document: Document; window: Window; location: { href: string; pathname: string; hostname: string; search: string }; temp: boolean; model: string; thinking: string; switches: Record<string, boolean>; turns: Array<{ prompt: string; answer: AiAnswer | null }>; navigator: { clipboard: { writeText: (text: string) => Promise<void> } } };
type Saved = { id: string; user: number; first: string; answer: AiAnswer };

const MODELS: Record<string, { label: string; levels: string[]; start: string }> = {
  'gemini-4-neon': { label: 'Gemini 4 Neon', levels: ['Low', 'Medium', 'High', 'Extra High'], start: 'High' },
  'gemini-4-hydrogen': { label: 'Gemini 4 Hydrogen', levels: ['Low', 'Medium', 'High'], start: 'Medium' },
  'gemini-3.5-flash-lite': { label: 'Gemini 3.5 Flash-Lite', levels: ['Minimal', 'Low', 'Medium', 'High'], start: 'Minimal' },
  'gemini-pro-latest': { label: 'Gemini Pro Latest', levels: ['Low', 'High'], start: 'High' },
  'gemini-4-carbon': { label: 'Gemini 4 Carbon', levels: ['High'], start: 'High' },
};
const SWITCHES = ['Structured outputs', 'Code execution', 'Function calling', 'Grounding with Google Search', 'Browse the url context'];
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export class FakeAiStudio {
  pages = new Map<number, Page>();
  /** Every prompt sent, and what the page was set to at that moment. */
  sent: string[] = [];
  atSend: Array<{ temp: boolean; model: string; thinking: string; switches: Record<string, boolean> }> = [];
  /** The next answers, one per prompt; the last one repeats. */
  answers: AiAnswer[] = [{ html: '<p>Hello there.</p>', seconds: 7.4 }];
  /** The More actions menu has no Temporary chat entry. */
  noTemp = false;
  /** Temporary chat that does not hold: the prompt gets an id anyway. */
  tempLeaks = false;
  /** Switches on when a page loads (Search is on by default, as live). */
  startSwitches: Record<string, boolean> = { 'Grounding with Google Search': true };
  /** Models that show the Unlock dialog. */
  locked = new Set<string>(['gemini-4-carbon']);
  /** The text of Delete's confirm dialog; Comma presses Delete only in one that says it deletes a prompt. */
  deleteDialogText = 'Delete prompt? This prompt will be moved to the Google Drive Trash.';
  /** Opening /prompts/<id> lands on this address instead (another prompt, or a new chat). */
  redirectPrompt: string | null = null;
  /** The first turn a saved prompt shows (another prompt than the one typed: the probe check's case). */
  savedFirst: string | null = null;
  /** The prompts saved (not Temporary), by id. */
  saved = new Map<string, Saved>();
  deleted: string[] = [];
  /** Clicks that reached a button in a dialog Comma must not press. */
  dialogClicks: string[] = [];
  /** What the page's own clipboard calls received outside the wrapped copy (must stay empty). */
  clipboardWrites: string[] = [];
  copyClicks = 0;
  /** Time (Date.now) of the first Delete confirm press. */
  firstDeleteAt = 0;
  private answered = 0;
  private ids = 0;
  private originalUpdate = fake.tabs.update;
  private originalCreate = fake.tabs.create;
  private originalReload = fake.tabs.reload;

  install() {
    const sim = this;
    fake.tabs.create = (async (info: Parameters<typeof fake.tabs.create>[0]) => {
      const tab = await sim.originalCreate(info);
      sim.navigate(tab.id, info.url ?? 'about:blank');
      return tab;
    }) as typeof fake.tabs.create;
    fake.tabs.update = (async (id: number, info: Record<string, unknown>) => {
      if (typeof info.url === 'string') { sim.navigate(id, info.url); return fake.tabs.get(id); }
      return sim.originalUpdate(id, info as never);
    }) as typeof fake.tabs.update;
    fake.tabs.reload = (async (id: number) => { const tab = await fake.tabs.get(id); sim.navigate(id, tab.url); }) as typeof fake.tabs.reload;
    scriptRunner.current = async ({ target, func, args = [] }) => {
      const tab = await fake.tabs.get(target.tabId);
      const page = sim.page(target.tabId);
      // A tab on another site runs no AI Studio script (its document is not this one).
      if (!/^https:\/\/aistudio\.google\.com\//.test(tab.url)) {
        const other = parseHTML('<html><body><p>Another site</p></body></html>');
        Object.assign(globalThis, { document: other.document, window: other.window, location: new URL(tab.url) });
      } else Object.assign(globalThis, { document: page.document, window: page.window, location: page.location });
      Object.defineProperty(globalThis, 'navigator', { value: page.navigator, configurable: true, writable: true });
      const result = await func(...args);
      return [{ result: result === undefined ? undefined : structuredClone(result) }];
    };
    return this;
  }

  uninstall() { fake.tabs.update = this.originalUpdate; fake.tabs.create = this.originalCreate; fake.tabs.reload = this.originalReload; scriptRunner.current = null; }

  /** The tab's page, made on first use. */
  page(tabId: number): Page {
    const known = this.pages.get(tabId);
    if (known) return known;
    const dom = parseHTML('<html><body></body></html>');
    const sim = this;
    const page: Page = {
      document: dom.document as unknown as Document, window: dom.window as unknown as Window, location: { href: '', pathname: '', hostname: 'aistudio.google.com', search: '' },
      temp: false, model: 'gemini-4-neon', thinking: 'High', switches: {}, turns: [],
      navigator: { clipboard: { writeText: async (text: string) => { sim.clipboardWrites.push(text); } } },
    };
    this.pages.set(tabId, page);
    this.wire(tabId, page);
    return page;
  }

  /** A load of `url`: a new chat on its model (an unknown id opens Neon, as live), or a saved prompt. */
  navigate(tabId: number, url: string) {
    const page = this.page(tabId);
    let target = url;
    const asked = /\/prompts\/([A-Za-z0-9_-]{6,})$/.exec(new URL(url).pathname)?.[1];
    if (asked && asked !== 'new_chat' && this.redirectPrompt) target = this.redirectPrompt;
    const parsed = new URL(target);
    Object.assign(page.location, { href: target, pathname: parsed.pathname, hostname: parsed.hostname, search: parsed.search });
    void this.originalUpdate(tabId, { url: target, status: 'complete' } as never);
    if (parsed.hostname !== 'aistudio.google.com') return;
    const id = /\/prompts\/([A-Za-z0-9_-]{6,})$/.exec(parsed.pathname)?.[1] ?? '';
    const saved = id && id !== 'new_chat' ? this.saved.get(id) : undefined;
    const wanted = parsed.searchParams.get('model') ?? 'gemini-4-neon';
    page.model = MODELS[wanted] ? wanted : 'gemini-4-neon';
    page.thinking = MODELS[page.model]!.start;
    page.switches = Object.fromEntries(SWITCHES.map(name => [name, this.startSwitches[name] === true]));
    page.turns = saved ? [{ prompt: saved.first, answer: saved.answer }] : [];
    this.render(page);
    if (MODELS[wanted] && this.locked.has(wanted)) this.overlay(page, `<mat-dialog-container role="dialog"><h2>Unlock ${MODELS[wanted]!.label}</h2><p>Upgrade to use this model.</p><button>Unlock</button><button>Cancel</button></mat-dialog-container>`);
  }

  private render(page: Page) {
    const model = MODELS[page.model]!;
    const title = page.temp ? 'Temporary chat Your conversation won’t be saved automatically' : 'Playground';
    const turns = page.turns.map(turn => this.userTurn(turn.prompt) + (turn.answer ? this.modelTurn(turn.answer, 'done') : '')).join('');
    page.document.body.innerHTML = `<ms-app>
<ms-toolbar><h1 class="mode-title">${title}</h1><button aria-label="Share prompt">share</button><button aria-label="View more actions"><span class="material-symbols-outlined">more_vert</span></button></ms-toolbar>
<a aria-label="Google Account: Test User (test@example.com)" href="#">T</a>
<a aria-label="New chat" href="/u/1/prompts/new_chat">New chat</a>
<ms-chat-session><div id="turns">${turns}</div></ms-chat-session>
<ms-prompt-input-wrapper><textarea aria-label="Enter a prompt" formcontrolname="promptText"></textarea>
<ms-run-button><button class="ctrl-enter-submits" aria-disabled="true" id="run"><span class="run-button-label"> Run </span><span class="secondary-key"> Ctrl </span></button></ms-run-button></ms-prompt-input-wrapper>
<ms-run-settings><button aria-label="Close run settings panel">close</button>
<button class="model-selector-card"><span class="title">${model.label}</span><span data-test-id="model-name">${page.model}</span><span data-test-id="model-description">Frontier-level intelligence with fast end-to-end task completion.</span></button>
<mat-select role="combobox" aria-label="Thinking Level"><div class="mat-mdc-select-trigger"><span class="mat-mdc-select-value-text"><span class="mat-mdc-select-min-line">${page.thinking}</span></span></div></mat-select>
<button aria-label="System instructions">System instructions</button>
${SWITCHES.map(name => `<button role="switch" aria-label="${name}" aria-checked="${page.switches[name] ? 'true' : 'false'}"${name === 'Function calling' ? ' disabled=""' : ''}></button>`).join('')}
</ms-run-settings></ms-app>
<div class="cdk-overlay-container"></div>`;
    const box = page.document.querySelector('textarea')!;
    box.addEventListener('input', () => { page.document.querySelector('#run')!.setAttribute('aria-disabled', (box as HTMLTextAreaElement).value ? 'false' : 'true'); });
  }

  private userTurn(prompt: string) { return `<ms-chat-turn><div class="chat-turn-container user" data-turn-role="User"><ms-text-chunk>${esc(prompt)}</ms-text-chunk></div></ms-chat-turn>`; }
  private modelTurn(answer: AiAnswer, phase: 'start' | 'thinking' | 'done' | 'footer') {
    const thought = answer.thinkingMs ? '<ms-thought-chunk><span>Thoughts</span><p>Let me think about the hidden plan.</p></ms-thought-chunk>' : '';
    const text = phase === 'done' || phase === 'footer' ? `<ms-text-chunk>${answer.html}</ms-text-chunk>` : '';
    const footer = (phase === 'footer' || (phase === 'done' && !answer.footerDelayMs)) && !answer.noFooter ? `<div class="turn-footer"><span>· ${answer.seconds ?? 7.4}s</span></div>` : '';
    const sources = text && answer.sources?.length ? `<ms-grounding-sources>${answer.sources.map(source => `<a href="${source.url}">${esc(source.title)}</a>`).join('')}</ms-grounding-sources>` : '';
    return `<ms-chat-turn><div class="chat-turn-container model" data-turn-role="Model">${phase === 'start' ? '' : thought}${text}${footer}${sources}</div></ms-chat-turn>`;
  }

  private overlay(page: Page, html: string) { page.document.querySelector('.cdk-overlay-container')!.innerHTML = `<div class="cdk-overlay-pane">${html}</div>`; }
  private closeOverlay(page: Page) { const box = page.document.querySelector('.cdk-overlay-container'); if (box) box.innerHTML = ''; }

  private wire(tabId: number, page: Page) {
    const doc = page.document;
    doc.addEventListener('keydown', event => { if ((event as KeyboardEvent).key === 'Escape') this.closeOverlay(page); });
    doc.addEventListener('click', event => {
      const el = (event.target as Element).closest('button, a, mat-option, .mat-mdc-select-trigger, mat-select') ?? (event.target as Element);
      const name = el.getAttribute('aria-label') ?? el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const dialog = el.closest('[role="dialog"]');
      if (dialog) {
        const text = dialog.textContent ?? '';
        if (/won.t be saved/i.test(text) && /^continue$/i.test(name)) { page.temp = true; this.closeOverlay(page); this.setTitle(page); return; }
        if (dialog.id === 'delete-dialog' && /^delete$/i.test(name)) { this.deletePrompt(tabId, page); return; }
        this.dialogClicks.push(name);
        return;
      }
      if (/^view more actions$/i.test(name)) {
        const id = this.promptId(page);
        const items = [
          ...(this.noTemp ? [] : ['<button role="menuitem" aria-label="Toggle temporary chat" data-test-incognito-toggle=""><span class="mat-mdc-menu-item-text"><span class="material-symbols-outlined">incognito</span> Temporary chat </span></button>']),
          '<button role="menuitem" aria-label="Save prompt" disabled="true">No changes to save</button>',
          `<button role="menuitem" aria-label="Delete prompt" data-test-delete=""${id ? '' : ' disabled="true"'}><span class="material-symbols-outlined">delete</span> Delete </button>`,
          `<button role="menuitem" data-test-copy-markdown=""${page.turns.some(turn => turn.answer) ? '' : ' disabled="true"'}><span class="material-symbols-outlined">markdown</span> Copy as Markdown </button>`,
          '<button role="menuitem" aria-label="Toggle viewing raw output">Raw Mode</button>',
        ];
        this.overlay(page, `<div role="menu">${items.join('')}</div>`);
        return;
      }
      if (el.getAttribute('role') === 'menuitem') {
        this.closeOverlay(page);
        if (/^toggle temporary chat$/i.test(name)) {
          if (page.temp) { page.temp = false; this.setTitle(page); }
          else this.overlay(page, '<mat-dialog-container role="dialog"><p>Your conversations won\'t be saved and will be deleted when you close the tab.</p><button>Cancel</button><button>Continue</button></mat-dialog-container>');
          return;
        }
        if (/^delete prompt$/i.test(name)) { this.overlay(page, `<mat-dialog-container role="dialog" id="delete-dialog"><p>${this.deleteDialogText}</p><button>Cancel</button><button>Delete</button></mat-dialog-container>`); return; }
        if (el.hasAttribute('data-test-copy-markdown')) {
          this.copyClicks += 1;
          const markdown = page.turns.map(turn => `**User**\n\n${turn.prompt}\n\n**Model**\n\n${turn.answer?.markdown ?? this.plain(turn.answer?.html ?? '')}`).join('\n\n');
          void (globalThis as unknown as { navigator: Page['navigator'] }).navigator.clipboard.writeText(markdown);
        }
        return;
      }
      if (el.matches('.mat-mdc-select-trigger, mat-select')) {
        const levels = MODELS[page.model]!.levels;
        this.overlay(page, `<div role="listbox">${levels.map(level => `<mat-option role="option" aria-selected="${level === page.thinking}"><span class="mdc-list-item__primary-text">${level}</span></mat-option>`).join('')}</div>`);
        return;
      }
      if (el.tagName.toLowerCase() === 'mat-option') {
        page.thinking = el.textContent?.trim() ?? page.thinking;
        doc.querySelector('.mat-mdc-select-min-line')!.textContent = page.thinking;
        this.closeOverlay(page);
        return;
      }
      if (el.getAttribute('role') === 'switch') {
        if (el.hasAttribute('disabled')) return;
        const on = el.getAttribute('aria-checked') !== 'true';
        el.setAttribute('aria-checked', String(on));
        page.switches[name] = on;
        return;
      }
      if (el.id === 'run' && el.getAttribute('aria-disabled') !== 'true') this.send(tabId, page);
    });
  }

  private plain(html: string) { return parseHTML(`<html><body>${html}</body></html>`).document.body.textContent?.replace(/\s+/g, ' ').trim() ?? ''; }
  private promptId(page: Page) { const id = /\/prompts\/([A-Za-z0-9_-]{6,})$/.exec(page.location.pathname)?.[1] ?? ''; return id === 'new_chat' ? '' : id; }
  private setTitle(page: Page) { const title = page.document.querySelector('.mode-title'); if (title) title.textContent = page.temp ? 'Temporary chat Your conversation won’t be saved automatically' : 'Playground'; }

  private deletePrompt(tabId: number, page: Page) {
    const id = this.promptId(page);
    if (!this.firstDeleteAt) this.firstDeleteAt = Date.now();
    this.closeOverlay(page);
    if (!id) return;
    this.saved.delete(id);
    this.deleted.push(id);
    this.navigate(tabId, `https://aistudio.google.com/u/1/prompts/new_chat`);
  }

  /** Lays a finished conversation on a tab (a request a restarted worker left), without a send. */
  preload(tabId: number, prompt: string, answer: AiAnswer, url = 'https://aistudio.google.com/u/1/prompts/new_chat?model=gemini-4-neon') {
    this.navigate(tabId, url);
    const page = this.page(tabId);
    page.temp = true;
    page.turns = [{ prompt, answer }];
    this.render(page);
  }

  private send(tabId: number, page: Page) {
    const doc = page.document;
    const box = doc.querySelector('textarea') as HTMLTextAreaElement;
    const prompt = box.value;
    this.sent.push(prompt);
    this.atSend.push({ temp: page.temp, model: page.model, thinking: page.thinking, switches: { ...page.switches } });
    box.value = '';
    const answer = this.answers[Math.min(this.answered, this.answers.length - 1)]!;
    this.answered += 1;
    const turn = { prompt, answer: null as AiAnswer | null };
    page.turns.push(turn);
    const list = doc.querySelector('#turns')!;
    list.insertAdjacentHTML('beforeend', this.userTurn(prompt));
    const run = doc.querySelector('#run')!;
    if (answer.notice) { setTimeout(() => doc.body.insertAdjacentHTML('beforeend', `<div role="alert">${answer.notice}</div>`), 300); return; }
    if (!page.temp || this.tempLeaks) {
      this.ids += 1;
      const id = `p${tabId}x${this.ids}abc`;
      setTimeout(() => {
        this.saved.set(id, { id, user: 1, first: this.savedFirst ?? prompt, answer });
        Object.assign(page.location, { href: `https://aistudio.google.com/u/1/prompts/${id}`, pathname: `/u/1/prompts/${id}`, search: '' });
        void this.originalUpdate(tabId, { url: page.location.href } as never);
      }, 600);
    }
    const setTurn = (phase: 'start' | 'thinking' | 'done' | 'footer') => {
      const turns = doc.querySelectorAll('[data-turn-role="Model"]');
      const last = turns[turns.length - 1]?.closest('ms-chat-turn');
      const html = this.modelTurn(answer, phase);
      if (phase === 'start' || !last) list.insertAdjacentHTML('beforeend', html); else { last.insertAdjacentHTML('afterend', html); last.remove(); }
    };
    setTimeout(() => {
      setTurn(answer.thinkingMs ? 'thinking' : 'start');
      if (!answer.noStop) run.innerHTML = '<span class="run-button-label"> Stop </span>';
    }, 300);
    const doneAt = 300 + (answer.thinkingMs ?? 0) + (answer.streamMs ?? 1_000);
    setTimeout(() => {
      turn.answer = answer;
      setTurn('done');
      run.innerHTML = '<span class="run-button-label"> Run </span><span class="secondary-key"> Ctrl </span>';
    }, doneAt);
    if (answer.footerDelayMs && !answer.noFooter) setTimeout(() => setTurn('footer'), doneAt + answer.footerDelayMs);
  }
}
