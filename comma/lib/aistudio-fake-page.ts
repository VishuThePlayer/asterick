/**
 * A small stand-in for aistudio.google.com, for tests of the whole aistudio_chat flow: one linkedom document per tab
 * that reacts to what the page scripts do (the More actions menu, Temporary chat and its notice, the Thinking list, the
 * tool switches, Run, Copy as Markdown, Delete and its dialog). Shaped like the live page of 2026-12-15 (fixtures
 * aistudio-new-chat.html, aistudio-done.html): the Temporary chat indicator, the Thinking list in a popover inside its
 * mat-select, the Run button that reads Stop while running, the thoughts as a turn of their own with the run-time pill
 * (a live timer), the answer turn. Still guesses: the pill's place when a model does not think, the sources list, and
 * the delete dialog. Answers are scripted per test. Used with fake-chrome and vitest's fake timers.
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
  /** The run-time pill shows only this long after Stop went away (live it shows, as a timer, from the start). */
  footerDelayMs?: number;
  seconds?: number;
  sources?: Array<{ title: string; url: string }>;
  /** A notice instead of an answer (a rate limit). */
  notice?: string;
  /** A structured answer: this JSON text in a code viewer (ms-code-block) with its copy icon. */
  json?: string;
  /** The viewer's DOM text carries line numbers (so it does not parse; the copy icon gives the clean JSON). */
  jsonGutter?: boolean;
};
type Page = { document: Document; window: Window; location: { href: string; pathname: string; hostname: string; search: string }; temp: boolean; model: string; thinking: string; switches: Record<string, boolean>; system: string; schema: string; loaded: boolean; turns: Array<{ prompt: string; answer: AiAnswer | null }>; navigator: { clipboard: { writeText: (text: string) => Promise<void> } } };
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
  atSend: Array<{ temp: boolean; model: string; thinking: string; switches: Record<string, boolean>; system: string; schema: string }> = [];
  /** System instructions keep their text across new chats on a tab (probe U4/U8). */
  systemPersists = false;
  /** Run settings (the switches and the saved schema) carry over to the next new chat on a tab (probe U8). */
  settingsPersist = false;
  /** The Run settings card has no System instructions button. */
  noSystemPanel = false;
  /** The saved-instruction picker's value in the System instructions panel. */
  systemEntry = '+ Create new instruction';
  /** The schema dialog's Save stays disabled (a schema it does not take). */
  schemaSaveDisabled = false;
  systemOpens = 0;
  schemaOpens = 0;
  /** The next answers, one per prompt; the last one repeats. */
  answers: AiAnswer[] = [{ html: '<p>Hello there.</p>', seconds: 7.4 }];
  /** The More actions menu has no Temporary chat entry. */
  noTemp = false;
  /** Turning Temporary chat on asks first in a dialog (live it did not: the toggle took effect at once). */
  tempDialog = false;
  /** Presses of Stop (the Run button while it runs). */
  stopClicks = 0;
  /** Per tab, how to stop the run in progress. */
  private running = new Map<number, () => void>();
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
      temp: false, model: 'gemini-4-neon', thinking: 'High', switches: {}, turns: [], system: '', schema: '', loaded: false,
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
    if (!this.settingsPersist || !page.loaded) { page.switches = Object.fromEntries(SWITCHES.map(name => [name, this.startSwitches[name] === true])); page.schema = ''; }
    if (!this.systemPersists) page.system = '';
    page.loaded = true;
    page.turns = saved ? [{ prompt: saved.first, answer: saved.answer }] : [];
    this.render(page);
    if (MODELS[wanted] && this.locked.has(wanted)) this.overlay(page, `<mat-dialog-container role="dialog"><h2>Unlock ${MODELS[wanted]!.label}</h2><p>Upgrade to use this model.</p><button>Unlock</button><button>Cancel</button></mat-dialog-container>`);
  }

  private render(page: Page) {
    const model = MODELS[page.model]!;
    const turns = page.turns.map(turn => this.userTurn(turn.prompt) + (turn.answer ? this.modelTurn(turn.answer, 'done') : '')).join('');
    page.document.body.innerHTML = `<ms-app>
<ms-toolbar><div class="title-host">${this.title(page)}</div><button aria-label="Share prompt">share</button><button aria-label="View more actions"><span class="material-symbols-outlined">more_vert</span></button></ms-toolbar>
<a aria-label="Google Account: Test User (test@example.com)" href="#">T</a>
<a aria-label="New chat" href="/u/1/prompts/new_chat">New chat</a>
<ms-chat-session><div id="turns">${turns}</div></ms-chat-session>
<ms-prompt-input-wrapper><textarea aria-label="Enter a prompt" formcontrolname="promptText"></textarea>
<ms-run-button><button class="ctrl-enter-submits" aria-disabled="true" id="run"><span class="run-button-label"> Run </span><span class="secondary-key"> Ctrl </span></button></ms-run-button></ms-prompt-input-wrapper>
<ms-run-settings><button aria-label="Close run settings panel">close</button>
<button class="model-selector-card"><span class="title">${model.label}</span><span data-test-id="model-name">${page.model}</span><span data-test-id="model-description">Frontier-level intelligence with fast end-to-end task completion.</span></button>
<mat-select role="combobox" aria-label="Thinking Level"><div class="mat-mdc-select-trigger"><span class="mat-mdc-select-value-text"><span class="mat-mdc-select-min-line">${page.thinking}</span></span></div><div class="list-host"></div></mat-select>
${this.noSystemPanel ? '' : `<ms-system-instructions-panel>${this.systemCard(page)}</ms-system-instructions-panel>`}
<button class="edit-button" aria-label="Edit JSON schema" data-test-id="editJsonSchemaButton" aria-disabled="${page.switches['Structured outputs'] ? 'false' : 'true'}"> Edit </button>
${SWITCHES.map(name => `<button role="switch" aria-label="${name}" aria-checked="${page.switches[name] ? 'true' : 'false'}"${name === 'Function calling' ? ' disabled=""' : ''}></button>`).join('')}
</ms-run-settings></ms-app>
<div class="cdk-overlay-container"></div>`;
    const box = page.document.querySelector('textarea')!;
    box.addEventListener('input', () => { page.document.querySelector('#run')!.setAttribute('aria-disabled', (box as HTMLTextAreaElement).value ? 'false' : 'true'); });
  }

  /** The System instructions card: its subtitle is the placeholder while the field is empty, else the text (a guess). */
  private systemCard(page: Page) {
    return `<button aria-label="System instructions" data-test-system-instructions-card="" class="system-instructions-card"><span class="title">System instructions</span><span class="subtitle">${page.system ? esc(page.system.slice(0, 80)) : 'Optional tone and style instructions for the model'}</span></button>`;
  }
  /** While on, the toolbar's title is replaced by the Temporary chat indicator (seen live). */
  private title(page: Page) {
    return page.temp
      ? '<ms-incognito-mode-indicator><span aria-hidden="true" class="incognito-icon material-symbols-outlined"> incognito </span><span data-test-id="main-text" class="main-text">Temporary chat</span><span data-test-id="subtitle" class="subtitle"> Your conversation won’t be saved automatically </span></ms-incognito-mode-indicator>'
      : '<h1 class="mode-title">Playground</h1>';
  }
  private strip(label: string) {
    return `<div class="turn-action-strip" role="toolbar" aria-label="${label} actions"><span class="turn-action-strip-meta"><span>2:56 AM</span></span><button class="copy-turn-button" aria-label="Copy"><span class="material-symbols-outlined">content_copy</span></button><ms-chat-turn-options><button aria-label="Open options"><span class="material-symbols-outlined">more_vert</span></button></ms-chat-turn-options></div>`;
  }
  private userTurn(prompt: string) {
    return `<ms-chat-turn class="text-chunk-host user-turn"><div class="chat-turn-container render user"><div class="virtual-scroll-container user-prompt-container" data-turn-role="User"><div class="turn-content"><ms-prompt-chunk class="text-chunk user-prompt"><ms-text-chunk><div class="markdown-wrapper"><ms-cmark-node class="cmark-node user-chunk"><p>${esc(prompt)}</p></ms-cmark-node></div></ms-text-chunk></ms-prompt-chunk></div></div>${this.strip('User')}</div></ms-chat-turn>`;
  }
  /** The run-time pill: a live timer while it runs, the run's seconds once done. */
  private pill(text: string) { return `<div class="turn-footer"><span class="xap-inline-dialog model-run-time-pill hover-or-edit"> ${text} </span></div>`; }
  /** The thoughts' own turn, before the answer turn; it carries the exchange's run-time pill. */
  private thoughtTurn(footer: string) {
    return `<ms-chat-turn class="text-chunk-host agent-turn thought-activity-host"><div class="chat-turn-container model render activity-trace-turn"><div class="virtual-scroll-container model-prompt-container" data-turn-role="Model"><div class="turn-content"><div class="author-label turn-label" role="heading">Model <span class="timestamp">2:56 AM</span></div><ms-prompt-chunk class="text-chunk"><ms-agent-activity-steps><div class="agent-activity-steps-container"><button class="steps-header" aria-expanded="false"><span class="header-title">Weighing the hidden plan</span></button></div></ms-agent-activity-steps></ms-prompt-chunk></div></div>${footer}</div></ms-chat-turn>`;
  }
  private modelTurn(answer: AiAnswer, phase: 'start' | 'thinking' | 'done' | 'footer') {
    const code = answer.json === undefined ? '' : answer.jsonGutter
      ? `<ms-code-block><pre><code>${answer.json.split('\n').map((line, index) => `<span class="line-number">${index + 1}</span>${esc(line)}`).join('\n')}</code></pre><button aria-label="Copy to clipboard"><span class="material-symbols-outlined">content_copy</span></button></ms-code-block>`
      : `<ms-code-block><pre><code>${esc(answer.json)}</code></pre><button aria-label="Copy to clipboard"><span class="material-symbols-outlined">content_copy</span></button></ms-code-block>`;
    const text = phase === 'done' || phase === 'footer' ? `<ms-text-chunk><div class="markdown-wrapper"><ms-cmark-node class="cmark-node">${answer.html}</ms-cmark-node>${code}</div></ms-text-chunk>` : '';
    const final = (phase === 'footer' || (phase === 'done' && !answer.footerDelayMs)) && !answer.noFooter;
    const running = phase !== 'done' && phase !== 'footer' && !answer.footerDelayMs && !answer.noFooter;
    const footer = final ? this.pill(`${answer.seconds ?? 7.4}s`) : running ? this.pill('2s') : '';
    const sources = text && answer.sources?.length ? `<ms-grounding-sources>${answer.sources.map(source => `<a href="${source.url}">${esc(source.title)}</a>`).join('')}</ms-grounding-sources>` : '';
    // A thinking model: the thoughts' turn holds the pill; the answer turn comes once the thoughts are done.
    if (answer.thinkingMs) return this.thoughtTurn(footer) + (phase === 'thinking' ? '' : `<ms-chat-turn class="text-chunk-host agent-turn"><div class="chat-turn-container model render"><div class="virtual-scroll-container model-prompt-container" data-turn-role="Model"><div class="turn-content"><ms-prompt-chunk class="text-chunk">${text}</ms-prompt-chunk>${sources}</div></div>${this.strip('Model')}</div></ms-chat-turn>`);
    // UNVERIFIED: with no thoughts, the pill is taken to sit in the answer turn's own footer.
    return `<ms-chat-turn class="text-chunk-host agent-turn"><div class="chat-turn-container model render"><div class="virtual-scroll-container model-prompt-container" data-turn-role="Model"><div class="turn-content"><div class="author-label turn-label" role="heading">Model <span class="timestamp">2:56 AM</span></div><ms-prompt-chunk class="text-chunk">${text}</ms-prompt-chunk>${sources}</div></div>${footer}${phase === 'done' || phase === 'footer' ? this.strip('Model') : ''}</div></ms-chat-turn>`;
  }

  private overlay(page: Page, html: string) { page.document.querySelector('.cdk-overlay-container')!.innerHTML = `<div class="cdk-overlay-pane">${html}</div>`; }
  private closeOverlay(page: Page) { for (const box of page.document.querySelectorAll('.cdk-overlay-container, .list-host')) box.innerHTML = ''; }

  private wire(tabId: number, page: Page) {
    const doc = page.document;
    // As the cdk: Escape (by keyCode) or a click on a menu's transparent backdrop closes it.
    doc.addEventListener('keydown', event => { if ((event as KeyboardEvent).key === 'Escape') this.closeOverlay(page); });
    doc.addEventListener('click', event => {
      if ((event.target as Element).classList?.contains('cdk-overlay-transparent-backdrop')) { this.closeOverlay(page); return; }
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
      if (el.matches('button[data-test-system-instructions-card]')) {
        this.systemOpens += 1;
        this.overlay(page, `<mat-dialog-container id="system-panel"><span class="title">System instructions</span><button aria-label="Close panel" data-test-close-button="">close</button><ms-system-instructions><mat-select role="combobox" class="entry"><span class="mat-mdc-select-value-text"><span class="mat-mdc-select-min-line">${esc(this.systemEntry)}</span></span></mat-select><input placeholder="Title"><button aria-label="Delete system instruction" aria-disabled="true">delete</button><textarea aria-label="System instructions" placeholder="Optional tone and style instructions for the model"></textarea></ms-system-instructions></mat-dialog-container>`);
        const box = doc.querySelector('#system-panel textarea') as HTMLTextAreaElement;
        box.value = page.system;
        box.addEventListener('input', () => { page.system = box.value; });
        return;
      }
      if (el.closest('#system-panel')) {
        if (/^close panel$/i.test(name)) { this.closeOverlay(page); this.renderSystemCard(page); return; }
        this.dialogClicks.push(name);
        return;
      }
      if (/^edit json schema$/i.test(name)) {
        if (el.getAttribute('aria-disabled') === 'true') return;
        this.schemaOpens += 1;
        this.overlay(page, `<mat-dialog-container id="schema-dialog"><h2>Structured output</h2><textarea aria-label="Enter a JSON schema"></textarea><button aria-label="Save the current schema"${this.schemaSaveDisabled ? ' aria-disabled="true"' : ''}>Save</button><button aria-label="Cancel">Cancel</button></mat-dialog-container>`);
        (doc.querySelector('#schema-dialog textarea') as HTMLTextAreaElement).value = page.schema;
        return;
      }
      if (el.closest('#schema-dialog')) {
        if (/^save the current schema$/i.test(name) && el.getAttribute('aria-disabled') !== 'true') { page.schema = (doc.querySelector('#schema-dialog textarea') as HTMLTextAreaElement).value; this.closeOverlay(page); return; }
        if (!/^save the current schema$/i.test(name)) this.dialogClicks.push(name);
        return;
      }
      if (/^copy to clipboard$/i.test(name) && el.closest('ms-code-block')) {
        const answer = page.turns.at(-1)?.answer;
        void (globalThis as unknown as { navigator: Page['navigator'] }).navigator.clipboard.writeText(answer?.json ?? '');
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
          if (page.temp || !this.tempDialog) { page.temp = !page.temp; this.setTitle(page); }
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
        // Live, the list opens in a popover inside the mat-select itself, not in the cdk overlay container.
        doc.querySelector('.list-host')!.innerHTML = `<div popover="manual" class="cdk-overlay-popover"><div class="cdk-overlay-backdrop cdk-overlay-transparent-backdrop"></div><div class="cdk-overlay-pane"><div role="listbox" class="mat-mdc-select-panel">${levels.map(level => `<mat-option role="option" aria-selected="${level === page.thinking}"><span class="mdc-list-item__primary-text">${level}</span></mat-option>`).join('')}</div></div></div>`;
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
        if (name === 'Structured outputs') doc.querySelector('[data-test-id="editJsonSchemaButton"]')?.setAttribute('aria-disabled', on ? 'false' : 'true');
        return;
      }
      // While running, the same button reads Stop: a press stops the run (the answer never comes).
      if (el.id === 'run' && /\bstop\b/i.test(el.textContent ?? '')) { this.stopClicks += 1; this.running.get(tabId)?.(); return; }
      if (el.id === 'run' && el.getAttribute('aria-disabled') !== 'true') this.send(tabId, page);
    });
  }

  private plain(html: string) { return parseHTML(`<html><body>${html}</body></html>`).document.body.textContent?.replace(/\s+/g, ' ').trim() ?? ''; }
  private promptId(page: Page) { const id = /\/prompts\/([A-Za-z0-9_-]{6,})$/.exec(page.location.pathname)?.[1] ?? ''; return id === 'new_chat' ? '' : id; }
  private renderSystemCard(page: Page) { const host = page.document.querySelector('ms-system-instructions-panel'); if (host) host.innerHTML = this.systemCard(page); }
  private setTitle(page: Page) { const host = page.document.querySelector('.title-host'); if (host) host.innerHTML = this.title(page); }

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
    this.atSend.push({ temp: page.temp, model: page.model, thinking: page.thinking, switches: { ...page.switches }, system: page.system, schema: page.schema });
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
    // This exchange's model turns (the thoughts' and the answer's) are redrawn after the user turn at each phase.
    const setTurn = (phase: 'start' | 'thinking' | 'done' | 'footer') => {
      const users = doc.querySelectorAll('ms-chat-turn.user-turn');
      const user = users[users.length - 1]!;
      while (user.nextElementSibling) user.nextElementSibling.remove();
      user.insertAdjacentHTML('afterend', this.modelTurn(answer, phase));
    };
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    timers.push(setTimeout(() => {
      setTurn(answer.thinkingMs ? 'thinking' : 'start');
      if (!answer.noStop) run.innerHTML = '<span class="spin material-symbols-outlined" aria-hidden="true">progress_activity</span><span> Stop </span>';
    }, 300));
    const doneAt = 300 + (answer.thinkingMs ?? 0) + (answer.streamMs ?? 1_000);
    const runAgain = () => { run.innerHTML = '<span class="run-button-label"> Run </span><span class="secondary-key"> Ctrl </span>'; };
    this.running.set(tabId, () => { for (const timer of timers) clearTimeout(timer); this.running.delete(tabId); runAgain(); });
    timers.push(setTimeout(() => {
      this.running.delete(tabId);
      turn.answer = answer;
      setTurn('done');
      runAgain();
    }, doneAt));
    if (answer.footerDelayMs && !answer.noFooter) setTimeout(() => setTurn('footer'), doneAt + answer.footerDelayMs);
  }
}
