/**
 * Page scripts for aistudio.google.com, shaped like gemini-page.ts. Each function is injected on its own
 * (chrome.scripting), so it must not use anything outside itself: the selector table comes in as an argument
 * (aistudio-selectors.ts) and each function carries its own small helpers. Phase 0: they read, and aiSnapshot and
 * aiThinking press only an opener from the table (a menu or a panel), then Escape. Nothing is typed, run or saved.
 */
import type { AiSelectors } from './aistudio-selectors';

export type AiHealth = {
  controls: Record<string, string>; missing: string[]; required_missing: string[];
  url: string; url_kind: string;
  login: boolean; captcha: boolean;
  /** Temporary chat is on (the toolbar title says so). */
  temp: boolean;
  /** The model in Run settings: its label and the API id read back from the same button ('' when not shown). */
  model: { label: string; id: string };
  /** The Thinking level shown ('' when there is none). */
  thinking: string;
};

/**
 * Which candidate of each control matches on the page now, read only: nothing is typed, clicked or sent. Controls
 * that show only while answering are "not-shown" when absent; one an idle page must have is "missing". Also the page's
 * kind, sign-in and CAPTCHA signs, the Temporary chat marker, the model read back and the Thinking level.
 */
export function aiHealth(sel: AiSelectors, idle: string[], required: string[]): AiHealth {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .material-icons, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const byIds = (el: Element) => norm((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent ?? '').join(' '));
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || byIds(el) || label(el);
  const find = (list: Array<{ css: string; name?: string }>) => {
    for (const candidate of list) {
      let found: Element[] = [];
      try { found = [...document.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return { found, via: candidate.name ? `${candidate.css} ~ /${candidate.name}/` : candidate.css };
    }
    return { found: [] as Element[], via: '' };
  };
  const controls: Record<string, string> = {};
  const seen: Record<string, Element[]> = {};
  for (const [name, list] of Object.entries(sel)) {
    const { found, via } = find(list);
    seen[name] = found;
    controls[name] = via || (idle.includes(name) ? 'missing' : 'not-shown');
  }
  const missing = Object.keys(controls).filter(name => controls[name] === 'missing');
  const href = location.href;
  let kind = 'other';
  try {
    const u = new URL(href);
    const path = u.pathname.replace(/^\/u\/\d+/, '').replace(/\/$/, '');
    if (u.host === 'accounts.google.com') kind = 'login';
    else if (u.host !== 'aistudio.google.com') kind = 'off-site';
    else if (path === '/prompts/new_chat') kind = 'new-chat';
    else if (/^\/prompts\/[A-Za-z0-9_-]{6,}$/.test(path)) kind = 'prompt';
    else if (path === '/library') kind = 'library';
    else if (path === '/apps') kind = 'apps';
    else if (/^\/apps\/[0-9a-f-]{36}$/i.test(path)) kind = 'app';
  } catch { kind = 'off-site'; }
  // The card's parts (span.title, span[data-test-id="model-name"]) are read on their own: textContent runs them together.
  const card = seen['model-label']?.[0];
  const idSpan = card?.querySelector('[data-test-id="model-name"]');
  const titleSpan = card?.querySelector('.title');
  const leafWords = (el: Element) => [...el.querySelectorAll('*')].filter(child => !child.children.length).map(child => norm(child.textContent)).filter(Boolean).join(' ') || norm(el.textContent);
  const modelText = card ? (norm(card.getAttribute('aria-label')) || leafWords(card)) : '';
  const words = modelText.split(' ').filter(Boolean);
  const at = words.findIndex(word => /^[a-z0-9][a-z0-9.-]{1,60}$/.test(word) && word.includes('-') && /[a-z]/.test(word));
  const model = idSpan && norm(idSpan.textContent)
    ? { label: titleSpan ? norm(titleSpan.textContent) : (at < 0 ? '' : words.slice(0, at).join(' ')), id: norm(idSpan.textContent) }
    : at < 0 ? { label: words.join(' '), id: '' } : { label: words.slice(0, at).join(' '), id: words[at]! };
  const select = seen.thinking?.[0];
  const shown = select?.querySelector('.mat-mdc-select-value-text, .mat-select-value-text, .mat-mdc-select-min-line');
  const thinking = select ? norm(shown?.textContent ?? label(select)) : '';
  return {
    controls, missing, required_missing: missing.filter(name => required.includes(name)), url: href, url_kind: kind,
    login: kind === 'login' || (seen['login-link']?.length ?? 0) > 0,
    captcha: (seen.captcha?.length ?? 0) > 0 || /\/sorry\//.test(href),
    temp: (seen['temp-marker']?.length ?? 0) > 0,
    model, thinking,
  };
}

/** What aiThinking read: the levels offered in the open Thinking list, or a budget control, or neither. */
export type AiThinkingRead = {
  kind: 'levels' | 'budget' | 'none'; current: string; levels: string[];
  budget?: { toggle: boolean; min: number; max: number; dynamic: boolean };
  /** The list closed again after it was read (Escape). */
  closed: boolean;
};

/**
 * The thinking control of the model on the page: for a level list, its options (the mat-select is opened, its
 * mat-options read from the cdk overlay, then Escape); for a budget, its toggle and range. Presses only the control
 * the table names `thinking`; picks nothing.
 */
export async function aiThinking(sel: AiSelectors): Promise<AiThinkingRead> {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .material-icons, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const byIds = (el: Element) => norm((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent ?? '').join(' '));
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || byIds(el) || label(el);
  const pick = (list: Array<{ css: string; name?: string }>) => {
    for (const candidate of list) {
      let found: Element[] = [];
      try { found = [...document.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  // Chrome drops keyCode from a KeyboardEvent's init and the cdk reads keyCode (seen live: the synthetic Escape closed
  // nothing), so it is defined on the event; then a menu's or a select's transparent backdrop is clicked, which closes it.
  const escape = () => { const target = document.activeElement ?? document.body; const event = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit); for (const key of ['keyCode', 'which']) { try { Object.defineProperty(event, key, { get: () => 27 }); } catch { /* read-only here */ } } target?.dispatchEvent(event); const backdrop = [...document.querySelectorAll('.cdk-overlay-transparent-backdrop')].at(-1) as HTMLElement | undefined; backdrop?.click(); };
  const select = pick(sel.thinking)[0] as HTMLElement | undefined;
  if (select) {
    const shown = select.querySelector('.mat-mdc-select-value-text, .mat-select-value-text, .mat-mdc-select-min-line');
    const current = norm(shown?.textContent ?? label(select));
    const trigger = (select.querySelector('.mat-mdc-select-trigger, .mat-select-trigger') ?? select) as HTMLElement;
    trigger.click();
    let options: Element[] = [];
    for (let waited = 0; waited < 1_500 && !options.length; waited += 100) { await sleep(100); options = pick(sel['thinking-option']); }
    const levels = options.map(option => label(option)).filter(Boolean);
    escape();
    // The list leaves with an animation: closed once its options are gone (within a second).
    let closed = false;
    for (let waited = 0; waited < 1_000 && !closed; waited += 100) { await sleep(100); closed = !pick(sel['thinking-option']).length; }
    return { kind: 'levels', current, levels, closed };
  }
  const box = pick(sel['thinking-budget'])[0] as HTMLInputElement | undefined;
  if (box) {
    const toggle = pick(sel['thinking-budget-toggle'])[0];
    const min = Number(box.getAttribute('min') ?? box.getAttribute('aria-valuemin') ?? 0);
    const max = Number(box.getAttribute('max') ?? box.getAttribute('aria-valuemax') ?? 0);
    const scope = box.closest('ms-thinking-budget-setting') ?? box.parentElement;
    const dynamic = /\bdynamic\b|\bauto\b/i.test(norm(scope?.textContent));
    return { kind: 'budget', current: box.value ?? '', levels: [], budget: { toggle: !!toggle, min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0, dynamic }, closed: true };
  }
  return { kind: 'none', current: '', levels: [], closed: true };
}

export type AiSnapshot = { html: string; opened: string; pressed: boolean; closed: boolean };

/**
 * The page as a fixture: `document.body` (with the cdk overlay, where AI Studio's menus live) with scripts, styles and
 * frames removed and the personal parts blanked (turn texts, prompts, prompt titles, the system instructions, account
 * names and e-mail addresses, picture addresses, prompt and app ids). With `open`, one control from `openers` is
 * pressed first (found only through the table, never by free text) to reveal its portaled menu, read 600 ms later,
 * then Escape is pressed. Nothing is typed, run or saved.
 */
export async function aiSnapshot(sel: AiSelectors, open: string, openers: string[]): Promise<AiSnapshot> {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .material-icons, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const byIds = (el: Element) => norm((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent ?? '').join(' '));
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || byIds(el) || label(el);
  const pick = (list: Array<{ css: string; name?: string }> | undefined) => {
    for (const candidate of list ?? []) {
      let found: Element[] = [];
      try { found = [...document.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  // Chrome drops keyCode from a KeyboardEvent's init and the cdk reads keyCode (seen live: the synthetic Escape closed
  // nothing), so it is defined on the event; then a menu's or a select's transparent backdrop is clicked, which closes it.
  const escape = () => { const target = document.activeElement ?? document.body; const event = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit); for (const key of ['keyCode', 'which']) { try { Object.defineProperty(event, key, { get: () => 27 }); } catch { /* read-only here */ } } target?.dispatchEvent(event); const backdrop = [...document.querySelectorAll('.cdk-overlay-transparent-backdrop')].at(-1) as HTMLElement | undefined; backdrop?.click(); };
  // A mat-select's list opens in a popover inside the select itself (seen live), the menus in the cdk overlay container.
  const overlayItems = () => document.querySelectorAll('.cdk-overlay-container [role="menu"], .cdk-overlay-container [role="listbox"], .cdk-overlay-container mat-option, .cdk-overlay-container [role="dialog"], .mat-mdc-select-panel mat-option').length;
  let pressed = false;
  const opened = open && openers.includes(open) ? open : '';
  if (opened) {
    const control = pick((sel as Record<string, Array<{ css: string; name?: string }>>)[opened])[0] as HTMLElement | undefined;
    if (control) {
      const target = (control.querySelector('.mat-mdc-select-trigger, .mat-select-trigger') ?? control) as HTMLElement;
      target.click();
      pressed = true;
      await sleep(600);
    }
  }

  const root = document.body.cloneNode(true) as Element;
  // The cdk overlay is a child of body in Angular; kept even if a page ever moves it out.
  const overlay = document.querySelector('.cdk-overlay-container');
  if (overlay && !document.body.contains(overlay)) root.appendChild(overlay.cloneNode(true));
  root.querySelectorAll('script, style, link, meta, noscript, template').forEach(el => el.remove());
  root.querySelectorAll('svg').forEach(el => { el.innerHTML = ''; });
  root.querySelectorAll('iframe').forEach(el => { const src = el.getAttribute('src') ?? ''; for (const name of [...el.getAttributeNames()]) el.removeAttribute(name); if (/recaptcha/.test(src)) el.setAttribute('src', 'https://www.google.com/recaptcha/fixture'); });
  const blank = (text: string) => text.replace(/[^\s]/g, 'x');
  const turnCss = [...(sel.turn ?? []), ...(sel['user-turn'] ?? []), ...(sel.thought ?? [])].map(candidate => candidate.css);
  // Turns, the prompt and system boxes, prompt titles (toolbar, library rows, history), a Build chat's messages.
  const personal = [...turnCss, 'ms-chat-turn', 'ms-prompt-chunk', 'ms-thought-chunk', 'textarea', '[contenteditable]', 'ms-library-table td', '[role="row"]', 'mat-row', '.mat-mdc-row', 'ms-prompt-title', '.prompt-title', 'h1.mode-title', 'ms-system-instructions'].join(', ');
  const safeAncestor = 'button, [role="button"], [role="tab"], [role="menuitem"], [role="switch"], mat-option';
  // Inside a turn, kept as they are (none says what was asked or answered): the run-time pill, the "Model 2:56 AM"
  // heading and meta, and icon names.
  const keepInTurn = '.model-run-time-pill, .turn-action-strip-meta, .author-label, .material-symbols-outlined, mat-icon, .source-index';
  const walker = document.createTreeWalker(root, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    let inPersonal = false;
    try { inPersonal = !!parent?.closest(personal); } catch { inPersonal = false; }
    // Buttons keep their names (the selectors match them), except inside a turn or a library row.
    // A citation's number in a link ("[1]") is kept too, so the fixture shows how citations are told apart.
    const kept = (!!parent?.closest(keepInTurn) || (/^\s*\d{1,3}\s*$/.test(node.textContent ?? '') && !!parent?.closest('a'))) && !parent?.closest('[role="row"], mat-row, .mat-mdc-row');
    if (inPersonal && !kept && (!parent?.closest(safeAncestor) || parent.closest('ms-chat-turn, [role="row"], mat-row, .mat-mdc-row'))) node.textContent = blank(node.textContent ?? '');
    node.textContent = (node.textContent ?? '').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, 'someone@example.com');
  }
  // A link's query inside a turn is cut (a search chip's query is made from the prompt); the same link keeps one number.
  const hrefs = new Map<string, number>();
  for (const el of root.querySelectorAll('*')) {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') el.removeAttribute('value');
    // An avatar or account picture names its owner in alt and title (live 2026-12-15: the avatar's alt leaked his name).
    // Every picture's alt and title go (no selector reads them), not only the avatar's.
    if (el.tagName === 'IMG') {
      if (el.getAttribute('alt')) el.setAttribute('alt', /avatar|account|profile/i.test(el.getAttribute('class') ?? '') ? 'Test User' : 'image');
      if (el.hasAttribute('title')) el.setAttribute('title', 'image');
    }
    for (const name of [...el.getAttributeNames()]) {
      const value = el.getAttribute(name) ?? '';
      if (/^on/i.test(name)) { el.removeAttribute(name); continue; }
      if (name === 'style') { const keep = value.split(';').filter(part => /^\s*(top|height|width|display|visibility)\s*:/.test(part)).join(';'); if (keep) el.setAttribute(name, keep); else el.removeAttribute(name); continue; }
      if (name === 'src' || name === 'srcset') { el.setAttribute(name, value.startsWith('blob:') ? 'blob:https://aistudio.google.com/fixture' : value.startsWith('data:') ? 'data:image/png;base64,' : value ? 'https://lh3.googleusercontent.com/fixture=s512' : ''); continue; }
      if (name === 'href' && /^https?:/i.test(value) && /\?/.test(value) && el.closest('ms-chat-turn')) { const seen = hrefs.get(value) ?? hrefs.size + 1; hrefs.set(value, seen); el.setAttribute(name, value.replace(/\?.*$/, `?fixture=${seen}`)); continue; }
      let next = value.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, 'someone@example.com')
        .replace(/\/prompts\/(?!new_chat\b)[A-Za-z0-9_-]{6,}/g, '/prompts/fixture')
        .replace(/\/apps\/[0-9a-f-]{36}/gi, '/apps/fixture');
      // A turn's buttons and toolbars keep their names (Edit, Copy, Open options…); any other label in a turn is blanked.
      const control = /^(BUTTON)$/.test(el.tagName) || /^(button|toolbar|menuitem)$/.test(el.getAttribute('role') ?? '');
      if ((name === 'title' || name === 'aria-label') && el.closest('ms-chat-turn, [role="row"], mat-row, .mat-mdc-row, ms-prompt-title') && !(control && el.closest('ms-chat-turn'))) next = blank(next);
      if (/^google account/i.test(next)) next = 'Google Account: Test User (someone@example.com)';
      if (next !== value) el.setAttribute(name, next);
    }
  }
  const path = location.pathname.replace(/\/prompts\/(?!new_chat\b)[A-Za-z0-9_-]{6,}/, '/prompts/fixture').replace(/\/apps\/[0-9a-f-]{36}/i, '/apps/fixture');
  const html = `<!-- captured ${new Date().toISOString().slice(0, 10)} from ${path}${opened ? ` with ${opened} open` : ''} -->\n${root.outerHTML}`;
  let closed = true;
  if (pressed) {
    escape();
    closed = false;
    for (let waited = 0; waited < 1_000 && !closed; waited += 100) { await sleep(100); closed = overlayItems() === 0; }
  }
  return { html, opened, pressed, closed };
}

// ---- phase 1: driving a chat (aiAct), watching the answer (aiWatch), reading it (aiRead, aiCopyMarkdown) ----

/** The controls aiAct presses: each found only through the selector table, never by free text. */
export type AiClick = 'more-actions' | 'temp-toggle' | 'temp-continue' | 'thinking' | 'thinking-option' | 'tool-switch' | 'run' | 'stop' | 'delete' | 'delete-confirm' | 'settings-open'
  | 'system' | 'system-close' | 'schema-edit' | 'schema-save'
  | 'image-aspect' | 'image-resolution' | 'select-option' | 'image-background' | 'image-output' | 'picture-download' | 'upload';
/** The text boxes Comma types into: the prompt, System instructions (2.3) and the JSON schema dialog (2.5). */
export type AiBox = 'composer' | 'system-box' | 'schema-box';
export type AiOp =
  | { op: 'state' } | { op: 'click'; kind: AiClick; name?: string } | { op: 'point'; kind: AiClick | AiBox; name?: string }
  | { op: 'type'; text: string } | { op: 'composer-text' } | { op: 'composer-clear' }
  | { op: 'fill'; box: AiBox; text: string } | { op: 'box-text'; box: AiBox } | { op: 'box-clear'; box: AiBox } | { op: 'system-entry' }
  | { op: 'schema-select' | 'schema-commit' | 'schema-focused' | 'schema-status' | 'schema-rejection' }
  | { op: 'thinking-options' } | { op: 'menu-items' } | { op: 'dialog' } | { op: 'first-turn' } | { op: 'escape' } | { op: 'show-code' }
  | { op: 'select-options' } | { op: 'image-settings' } | { op: 'attached' } | { op: 'picture-point' };
export type AiSwitch = { name: string; checked: boolean; disabled: boolean };
/** What a new-chat page shows, read in one call before anything is set. */
export type AiState = {
  url: string; promptId: string; composer: boolean; run: boolean; runEnabled: boolean; stop: boolean;
  model: { label: string; id: string }; thinking: string; temp: boolean; switches: AiSwitch[];
  /** The System instructions card's subtitle (the placeholder while the field is empty); null when the card shows none. */
  systemCard: string | null;
  /** The text of a dialog over the page ('' when none); `locked` when it offers to unlock a model. */
  dialog: string; locked: boolean; login: boolean; blocked: boolean;
  turns: number; userTurns: number; account: string; missing: string[];
};
/** A radio group of Run settings (Background, Output format): the checked one's value (data-value, else its words) and label, and every option. */
export type AiRadios = { value: string; label: string; values: string[]; labels: string[] };
/** An image model's Run settings as shown: a select's shown text, a radio group; null when the page has no such control. */
export type AiImageSettings = { aspect: string | null; resolution: string | null; background: AiRadios | null; output: AiRadios | null };
export type AiActResult = { ok: boolean; text: string; x?: number; y?: number; names?: string[]; selected?: string; state?: AiState; image?: AiImageSettings; count?: number };

/**
 * One small action on an AI Studio page. `click` presses from script; `point` says where a real click would land. The
 * dialogs it presses in are told apart by their text: Continue only in the Temporary chat notice, Delete only in a
 * dialog that says it deletes a prompt. Nothing else in a dialog is ever pressed.
 */
export function aiAct(action: AiOp, sel: AiSelectors, required: string[] = []): AiActResult {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const laidOut = document.documentElement.getBoundingClientRect().width > 0;
  const shown = (el: Element) => { const r = el.getBoundingClientRect(); return !laidOut || (r.width > 0 && r.height > 0); };
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .material-icons, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const byIds = (el: Element) => norm((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent ?? '').join(' '));
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || byIds(el) || label(el);
  const pick = (name: string, root: ParentNode = document) => {
    for (const candidate of (sel as Record<string, Array<{ css: string; name?: string }>>)[name] ?? []) {
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)].filter(shown); } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const disabled = (el: Element) => el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled') || (el as HTMLButtonElement).disabled === true;
  const dialogs = () => pick('dialog');
  const dialogText = () => norm(dialogs().map(el => el.textContent ?? '').join(' ')).slice(0, 300);
  const dialogSaying = (test: RegExp) => dialogs().find(el => test.test(norm(el.textContent))) ?? null;
  const composer = () => (pick('composer')[0] ?? null) as HTMLTextAreaElement | null;
  const boxOf = (box: AiBox) => {
    if (box === 'composer') return composer();
    const el = pick(box)[0] as HTMLTextAreaElement | undefined;
    if (box === 'schema-box' && el) {
      const panel = el.closest('mat-dialog-container, [role="dialog"]');
      if (!panel || (!/^enter a json schema/i.test(named(el)) && !panel.querySelector('button[aria-label="Save the current schema"]'))) return null;
    }
    return el ?? null;
  };
  /** The value through the element's own setter (Angular's form control listens to the input event). */
  const fill = (box: HTMLTextAreaElement, text: string) => {
    box.focus?.();
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')?.set;
    if (setter) setter.call(box, text); else box.value = text;
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: text ? 'insertText' : 'deleteContentBackward', data: text } as InputEventInit));
  };
  const optionText = (el: Element) => norm(el.querySelector('.mdc-list-item__primary-text')?.textContent ?? label(el));
  const options = () => pick('thinking-option');
  // Picture settings (phase 3): a select's shown text, a radio's words (span.toggle-label) and value (data-value).
  const selectShown = (el: Element) => norm(el.querySelector('.mat-mdc-select-min-line, .mat-mdc-select-value-text, .mat-select-value-text')?.textContent ?? label(el));
  const radioLabel = (el: Element) => norm(el.querySelector('.toggle-label')?.textContent) || label(el);
  const radioValue = (el: Element) => norm(el.getAttribute('data-value')) || radioLabel(el);
  const radios = (kind: string): AiRadios | null => {
    const list = pick(kind);
    if (!list.length) return null;
    const on = list.find(el => el.getAttribute('aria-checked') === 'true');
    return { value: on ? radioValue(on) : '', label: on ? radioLabel(on) : '', values: list.map(radioValue), labels: list.map(radioLabel) };
  };
  /** The exchange's last answer turn (after the last user turn), or null. */
  const lastAnswer = () => {
    const users = pick('user-turn');
    const answers = pick('turn');
    const last = answers.at(-1) ?? null;
    const user = users.at(-1);
    if (!last || !user) return last;
    return user.compareDocumentPosition && (user.compareDocumentPosition(last) & 4) === 0 ? null : last;
  };
  const answerPictures = () => {
    const turn = lastAnswer();
    if (!turn) return [] as Element[];
    const thoughts = pick('thought', turn);
    return pick('picture', turn).filter(el => !thoughts.some(other => other.contains(el)));
  };
  const switches = (): Array<AiSwitch & { el: Element }> => pick('tool-switch').map(el => ({ el, name: named(el), checked: el.getAttribute('aria-checked') === 'true', disabled: disabled(el) }));
  const modelOf = () => {
    const card = pick('model-label')[0];
    if (!card) return { label: '', id: '' };
    const idSpan = card.querySelector('[data-test-id="model-name"]');
    const titleSpan = card.querySelector('.title');
    if (idSpan && norm(idSpan.textContent)) return { label: titleSpan ? norm(titleSpan.textContent) : '', id: norm(idSpan.textContent) };
    const words = ([...card.querySelectorAll('*')].filter(child => !child.children.length).map(child => norm(child.textContent)).filter(Boolean).join(' ') || named(card)).split(' ').filter(Boolean);
    const at = words.findIndex(word => /^[a-z0-9][a-z0-9.-]{1,60}$/.test(word) && word.includes('-') && /[a-z]/.test(word));
    return at < 0 ? { label: words.join(' '), id: '' } : { label: words.slice(0, at).join(' '), id: words[at]! };
  };
  const thinkingNow = () => {
    const select = pick('thinking')[0];
    if (!select) return '';
    return norm(select.querySelector('.mat-mdc-select-min-line, .mat-mdc-select-value-text, .mat-select-value-text')?.textContent ?? label(select));
  };
  const promptId = () => { const id = /\/prompts\/([A-Za-z0-9_-]{6,})\/?$/.exec(location.pathname)?.[1] ?? ''; return id === 'new_chat' ? '' : id; };
  const target = (kind: AiClick | AiBox, name?: string): Element | null => {
    switch (kind) {
      case 'composer': case 'system-box': case 'schema-box': return boxOf(kind);
      case 'system': return pick('system')[0] ?? null;
      case 'system-close': return pick('system-close')[0] ?? null;
      // Disabled until Structured outputs is on: not a target then.
      case 'schema-edit': return pick('schema-edit').find(el => !disabled(el)) ?? null;
      case 'schema-save': {
        const editor = boxOf('schema-box');
        const pane = editor?.closest('mat-dialog-container, [role="dialog"]');
        return pane ? pick('schema-save', pane)[0] ?? pane.querySelector('button[aria-label="Save the current schema"]') : null;
      }
      case 'more-actions': return pick('more-actions')[0] ?? null;
      case 'temp-toggle': return pick('temp-toggle')[0] ?? null;
      case 'temp-continue': { const box = dialogSaying(/won.t be saved|temporary chat/i); return box ? (pick('temp-continue', box)[0] ?? null) : null; }
      case 'thinking': { const select = pick('thinking')[0]; return select ? (select.querySelector('.mat-mdc-select-trigger, .mat-select-trigger') ?? select) : null; }
      case 'thinking-option': return options().find(el => optionText(el).toLowerCase() === (name ?? '').toLowerCase()) ?? null;
      case 'tool-switch': return switches().find(item => item.name.toLowerCase() === (name ?? '').toLowerCase())?.el ?? null;
      case 'run': return pick('run')[0] ?? null;
      case 'stop': return pick('stop')[0] ?? null;
      case 'delete': return pick('delete').find(el => !disabled(el)) ?? null;
      case 'delete-confirm': { const box = dialogSaying(/delete (this |the )?prompt|prompt.{0,40}(deleted|trash)|move.{0,20}trash/i); return box ? (pick('delete-confirm', box)[0] ?? null) : null; }
      case 'settings-open': return pick('settings-open')[0] ?? null;
      case 'image-aspect': case 'image-resolution': { const select = pick(kind)[0]; return select ? (select.querySelector('.mat-mdc-select-trigger, .mat-select-trigger') ?? select) : null; }
      case 'select-option': return pick('select-option').find(el => optionText(el).toLowerCase() === (name ?? '').toLowerCase()) ?? null;
      case 'image-background': case 'image-output': return pick(kind).find(el => radioValue(el).toLowerCase() === (name ?? '').toLowerCase() || radioLabel(el).toLowerCase() === (name ?? '').toLowerCase()) ?? null;
      // The answer's own Download, never one in the thoughts or in an earlier turn.
      case 'picture-download': { const turn = lastAnswer(); if (!turn) return null; const thoughts = pick('thought', turn); return pick('picture-download', turn).find(el => !thoughts.some(other => other.contains(el))) ?? null; }
      case 'upload': return pick('upload')[0] ?? null;
      default: return null;
    }
  };
  switch (action.op) {
    case 'state': {
      const text = dialogText();
      const missing = required.filter(name => !pick(name).length);
      const run = pick('run')[0];
      const state: AiState = {
        url: location.href, promptId: promptId(), composer: !!composer(), run: !!run, runEnabled: !!run && !disabled(run), stop: pick('stop').length > 0,
        model: modelOf(), thinking: thinkingNow(), temp: pick('temp-marker').length > 0,
        switches: switches().map(({ name, checked, disabled: off }) => ({ name, checked, disabled: off })),
        systemCard: (() => { const sub = pick('system')[0]?.querySelector('.subtitle'); return sub ? norm(sub.textContent) : null; })(),
        dialog: text, locked: /\bunlock\b/i.test(text),
        login: location.hostname === 'accounts.google.com' || (!composer() && pick('login-link').length > 0),
        blocked: pick('captcha').length > 0 || /\/sorry\//.test(location.href) || (!composer() && /unusual traffic|not a robot/i.test(document.body?.textContent ?? '')),
        turns: pick('turn').length, userTurns: pick('user-turn').length,
        account: (() => { const el = pick('account')[0]; return el ? named(el) : ''; })(), missing,
      };
      return { ok: true, text: state.model.id, state };
    }
    case 'type': case 'fill': {
      const box = boxOf(action.op === 'fill' ? action.box : 'composer');
      if (!box) return { ok: false, text: `no ${action.op === 'fill' ? action.box : 'composer'}` };
      fill(box, action.text);
      // A dialog's editor may take its text on change or blur (the schema dialog kept its example without them, live
      // 2026-12-15): both are sent, with the page's own event classes.
      if (action.op === 'fill' && action.box !== 'composer') {
        try {
          const view = (box.ownerDocument?.defaultView ?? window) as unknown as { Event: typeof Event; FocusEvent?: typeof FocusEvent };
          const keys = (view as unknown as { KeyboardEvent?: typeof KeyboardEvent }).KeyboardEvent ?? view.Event;
          box.dispatchEvent(new keys('keyup', { bubbles: true, key: 'End', code: 'End' } as KeyboardEventInit));
          box.dispatchEvent(new view.Event('change', { bubbles: true }));
        } catch { /* a page without these events: the input event was sent */ }
      }
      return { ok: true, text: 'value' };
    }
    case 'composer-text': return { ok: true, text: composer()?.value ?? '' };
    case 'schema-status': case 'schema-rejection': {
      // No page words, user property names, or schema values leave the tab.
      const editor = boxOf('schema-box');
      const panel = editor?.closest('mat-dialog-container, [role="dialog"]');
      const save = target('schema-save');
      if (!editor || !panel || !save) return { ok: false, text: 'missing' };
      if (action.op === 'schema-status' && !disabled(save)) return { ok: true, text: 'ready' };
      const errors = [...panel.querySelectorAll('mat-error,[role=alert],.error,[class*=error-message],[class*=validation],.error-text,[class*=error]:not(button)'), ...pick('notice')].filter(shown);
      // Ignore the editor, embedded examples and form controls when matching validation text.
      const clone = panel.cloneNode(true) as Element;
      clone.querySelectorAll('textarea,pre,code,input,button,script,style').forEach(n => n.remove());
      // Syntax highlighting can duplicate the entire JSON as ordinary text behind
      // a textarea. Compare against diagnostics only, never field names in that mirror.
      const diagnostic = (s: string) => norm(s).replace(/\{.*\}/g, ' ').replace(/^.*?API documentation for examples\.?/i, '');
      const explicit = diagnostic(errors.map(e => e.textContent).join(' '));
      const warning = explicit.length > 8 ? explicit : diagnostic(clone.textContent ?? '');
      const hints: [string, RegExp][] = [
        ['fields', /(?:only|up to|at most|exceed\w*|maximum|limit)\D{0,32}\d+\D{0,12}(?:fields?|properties|parameters|nodes|elements)/i],
        ['nested_arrays', /nested arrays?|arrays? of arrays?|array.{0,45}(?:nested|contain.*?array)/i],
        ['complex', /complex|state budget|too many states|constraint limit/i],
        ['duplicate', /duplicate|must be unique/i],
        ['name', /property name|field name|name must|invalid name|reserved|unsupported key/i],
        ['integer', /int64|int32|expected.*integer|integer.*(?:must|expected)/i],
        ['length', /too (?:large|long)|character limit|maximum (?:length|size)|exceeds? .{0,12}(?:characters|bytes)|(?:more than|at most) [\d,]+ characters/i],
        ['depth', /too deep|depth|nested (?:arrays?|objects?)|nesting|levels? of/i],
        ['properties', /too many|property count|number of (?:fields|properties)|(?:more than|at most) \d+ (?:properties|fields)|maximum.*properties/i],
        ['bounds', /minItems|maxItems|min_items|max_items/i],
        ['array', /\bitems\b|array/i],
        ['reserved', /invalid (?:value|key)|identifier/i],
        ['limit', /limit|exceeded|must be less|too (?:many|long|large)|maximum/i],
        ['enum', /\benum(?:s|eration)?\b/i],
        ['ordering', /propertyOrdering|property_ordering/i],
        ['required', /\brequired\b/i],
        ['unsupported', /not (?:supported|allowed|permitted|recognized)|unknown (?:key|property|field)|unsupported|unrecognized/i],
        ['type', /\btype\b|array items|expected (?:a |an )?(?:string|integer|object|array)/i],
        ['json', /invalid json|parse error|syntax error|unexpected (?:end|token)/i],
      ];
      const hits = hints.filter(([, pattern]) => pattern.test(warning)).map(([category]) => category);
      return { ok: false, text: hits.slice(0, 3).join('_') || (errors.length ? 'invalid' : disabled(save) ? 'disabled' : 'open') };
    }
    case 'schema-select': case 'schema-commit': case 'schema-focused': {
      const editor = boxOf('schema-box');
      if (!editor || !editor.closest('mat-dialog-container, [role="dialog"]') || disabled(editor) || editor.readOnly)
        return { ok: false, text: '' };
      if (action.op === 'schema-focused') return { ok: document.activeElement === editor && editor.selectionStart === editor.value.length, text: '' };
      if (action.op === 'schema-select') {
        editor.focus();
        editor.select?.();
        return { ok: !laidOut || document.activeElement === editor, text: '' };
      }
      editor.dispatchEvent(new window.Event('change', { bubbles: true }));
      editor.blur?.();
      return { ok: true, text: '' };
    }
    case 'box-text': { const box = boxOf(action.box); return box ? { ok: true, text: box.value ?? '' } : { ok: false, text: '' }; }
    case 'box-clear': { const box = boxOf(action.box); if (!box) return { ok: false, text: `no ${action.box}` }; fill(box, ''); return { ok: !box.value, text: 'emptied' }; }
    // The saved-instruction picker's shown value ("+ Create new instruction" while none is chosen).
    case 'system-entry': { const select = pick('system-entry')[0]; return select ? { ok: true, text: norm(select.querySelector('.mat-mdc-select-min-line, .mat-mdc-select-value-text')?.textContent ?? select.textContent) } : { ok: false, text: '' }; }
    case 'composer-clear': {
      const box = composer();
      if (!box) return { ok: false, text: 'no composer' };
      box.value = '';
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' } as InputEventInit));
      return { ok: !box.value, text: 'emptied' };
    }
    case 'click': {
      const el = target(action.kind, action.name) as HTMLElement | null;
      if (!el) return { ok: false, text: `no ${action.kind}` };
      if (action.kind === 'run' && disabled(el)) return { ok: false, text: 'run disabled' };
      if (action.kind === 'schema-save' && disabled(el)) return { ok: false, text: 'save disabled' };
      el.click();
      return { ok: true, text: 'clicked' };
    }
    case 'point': {
      const el = target(action.kind, action.name) as HTMLElement | null;
      if (!el) return { ok: false, text: `no ${action.kind}` };
      el.scrollIntoView?.({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { ok: true, text: 'found', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
    case 'thinking-options': {
      const found = options();
      const picked = found.find(el => el.getAttribute('aria-selected') === 'true');
      return { ok: found.length > 0, text: thinkingNow(), names: found.map(optionText), selected: picked ? optionText(picked) : '' };
    }
    // An open mat-select's options (Aspect ratio, Resolution), read as the Thinking list is.
    case 'select-options': {
      const found = pick('select-option');
      const picked = found.find(el => el.getAttribute('aria-selected') === 'true');
      return { ok: found.length > 0, text: picked ? optionText(picked) : '', names: found.map(optionText), selected: picked ? optionText(picked) : '' };
    }
    case 'image-settings': {
      const shownOf = (kind: string) => { const select = pick(kind)[0]; return select ? selectShown(select) : null; };
      const image: AiImageSettings = { aspect: shownOf('image-aspect'), resolution: shownOf('image-resolution'), background: radios('image-background'), output: radios('image-output') };
      return { ok: true, text: '', image };
    }
    case 'attached': { const count = pick('attachment').length; return { ok: count > 0, text: String(count), count }; }
    // Where the answer's picture is, so a real pointer can rest on it (a Download that shows only on hover).
    case 'picture-point': {
      const el = answerPictures().at(-1) as HTMLElement | undefined;
      if (!el) return { ok: false, text: 'no picture' };
      el.scrollIntoView?.({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { ok: true, text: 'found', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
    case 'menu-items': { const items = [...document.querySelectorAll('.cdk-overlay-container [role="menuitem"]')].filter(shown); return { ok: items.length > 0, text: '', names: items.map(named) }; }
    case 'dialog': return { ok: dialogs().length > 0, text: dialogText() };
    // The prompt's own text (its chunk), without the turn's heading and action strip.
    case 'first-turn': { const turn = pick('user-turn')[0]; const chunk = turn ? (pick('turn-text', turn)[0] ?? turn) : null; return { ok: !!turn, text: chunk ? norm((chunk as HTMLElement).innerText ?? chunk.textContent) : '' }; }
    case 'show-code': {
      const last = pick('turn').at(-1);
      const buttons = last ? pick('code-show', last) : [];
      for (const button of buttons) (button as HTMLElement).click();
      return { ok: true, text: String(buttons.length) };
    }
    case 'escape': {
      { const target = document.activeElement ?? document.body; const event = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit); for (const key of ['keyCode', 'which']) { try { Object.defineProperty(event, key, { get: () => 27 }); } catch { /* read-only here */ } } target?.dispatchEvent(event); const backdrop = [...document.querySelectorAll('.cdk-overlay-transparent-backdrop')].at(-1) as HTMLElement | undefined; backdrop?.click(); }
      return { ok: true, text: '' };
    }
  }
}

/** What the page shows while an answer is written. `footer` is the new turn's run time ("· 7.4s"), '' while absent. */
export type AiSample = {
  url: string; promptId: string; composer: boolean; login: boolean; blocked: boolean;
  stop: boolean; run: boolean; turns: number; userTurns: number;
  text: string; textLength: number; thinking: boolean; footer: string; notice: string; dialog: string;
  via: 'primary' | 'fallback' | 'none';
  /** Pictures in the exchange's answer turns (not the thoughts' drafts), and a picture frame still waiting for its picture. */
  pictures: number; picturePending: boolean;
};
export type AiWatchReason = 'done' | 'timeout' | 'notice' | 'login' | 'blocked' | 'empty' | 'stage' | 'no_picture' | 'words';
/** `markAt`: when a picture request last showed a drawing mark (Stop, thinking, a picture frame), 0 for never. */
export type AiWatchOutcome = { reason: AiWatchReason; sample: AiSample; sawIndicator: boolean; sawText: boolean; firstTextAt: number; footerAbsent: boolean; stage: string; markAt: number };
/**
 * `picture`: a picture request (plan 3 item 4), sent at `since`: done once a picture shows in the answer, Stop gone and
 * nothing pending, quiet for `quietMs`; no drawing mark and no picture `startMs` after the send, or the mark gone
 * `goneMs` with no picture, is `no_picture`; words and no picture, quiet `goneMs`, is `words`. `markBefore` carries
 * the last mark of an earlier round.
 */
export type AiPictureWatch = { since: number; markBefore: number; startMs: number; goneMs: number };
/** One read without waiting for a page timer. The worker carries quiet time across reads. */
export type AiWatchTick = { startedAt: number; lastLength: number; stableSince: number };
export type AiWatchOptions = { quietMs?: number; bareQuietMs?: number; emptyMs?: number; indicatorBefore?: boolean; stage?: string; picture?: AiPictureWatch; workerTick?: AiWatchTick };

/**
 * Without `timeoutMs` (0): what the page shows now. With it: resolves when the answer after `baseline` model turns is
 * done. Done needs every sign (plan 2.7): Stop gone, Run back, the new turn's footer, and the text quiet for `quietMs`
 * (500 ms). With no footer, Stop must have been seen and the text quiet for `bareQuietMs` (1.5 s): `footerAbsent`. A
 * page with neither Stop nor a footer is never done here (the service worker's stall rule ends it). Also ends on a
 * notice, a login, a CAPTCHA, an answer that stays empty, and a change of stage (thinking, answering) so the worker can
 * say it. A MutationObserver drives it, with a slow tick as the fallback.
 */
export function aiWatch(baseline: number, timeoutMs: number, sel: AiSelectors, opts: AiWatchOptions = {}): AiSample & Promise<AiWatchOutcome> {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const laidOut = document.documentElement.getBoundingClientRect().width > 0;
  const shown = (el: Element) => { const r = el.getBoundingClientRect(); return !laidOut || (r.width > 0 && r.height > 0); };
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .material-icons, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || label(el);
  const pick = (name: string, root: ParentNode = document) => {
    const list = (sel as Record<string, Array<{ css: string; name?: string }>>)[name] ?? [];
    for (let index = 0; index < list.length; index += 1) {
      const candidate = list[index]!;
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)].filter(shown); } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return { els: found, index };
    }
    return { els: [] as Element[], index: -1 };
  };
  /**
   * The last exchange: the turns, thoughts and footers after the last user turn, in page order (querySelectorAll of a
   * selector list keeps document order). A thinking model's thoughts are a turn of their own before the answer, and
   * the run-time pill sits in the exchange's first model turn, so neither is looked for inside the answer turn.
   */
  const exchange = () => {
    const groups = { user: pick('user-turn').els, turn: pick('turn').els, thought: pick('thought').els, footer: pick('turn-footer').els };
    const all = new Set<Element>(Object.values(groups).flat());
    const css = [...new Set(['user-turn', 'turn', 'thought', 'turn-footer'].flatMap(name => ((sel as Record<string, Array<{ css: string }>>)[name] ?? []).map(candidate => candidate.css)))].join(', ');
    let ordered: Element[] = [];
    try { ordered = [...document.querySelectorAll(css)].filter(el => all.has(el)); } catch { ordered = [...all]; }
    const lastUser = ordered.map(el => groups.user.includes(el)).lastIndexOf(true);
    const tail = ordered.slice(lastUser + 1);
    return { groups, tail, has: (kind: keyof typeof groups) => tail.filter(el => groups[kind].includes(el)) };
  };
  const sample = (): AiSample => {
    const turns = pick('turn');
    const ex = exchange();
    const answer = ex.has('turn').at(-1) ?? null;
    const last = turns.els.at(-1) ?? null;
    const chrome = last ? pick('turn-chrome', last).els : [];
    const skip = last ? [...pick('thought', last).els, ...chrome] : [];
    const chunks = last ? pick('turn-text', last).els.filter(el => !skip.some(other => other.contains(el))) : [];
    const textOf = (el: Element): string => {
      if (skip.includes(el) || el.matches('button, mat-icon, svg, script, style')) return '';
      return [...el.childNodes].map(node => (node.nodeType === 3 ? node.textContent ?? '' : node.nodeType === 1 ? textOf(node as Element) : '')).join(' ');
    };
    const text = last ? norm((chunks.length ? chunks : [last]).map(textOf).join(' ')) : '';
    const footer = norm(ex.has('footer').at(-1)?.textContent);
    // Thinking: this exchange shows thoughts and no answer turn yet (or an answer turn that is still empty).
    const thought = ex.has('thought').length > 0 || (!!answer && pick('thought', answer).els.length > 0);
    const composer = pick('composer').els.length > 0;
    const id = /\/prompts\/([A-Za-z0-9_-]{6,})\/?$/.exec(location.pathname)?.[1] ?? '';
    // Pictures in the exchange's answer turns, outside their thoughts (a thinking image model may draw drafts there).
    let pictures = 0;
    let picturePending = false;
    for (const turn of ex.has('turn')) {
      const thoughts = pick('thought', turn).els;
      const outside = (el: Element) => !thoughts.some(other => other.contains(el));
      pictures += pick('picture', turn).els.filter(el => outside(el) && !((el as HTMLImageElement).naturalWidth > 0 && (el as HTMLImageElement).naturalWidth < 64)).length;
      picturePending ||= pick('picture-pending', turn).els.some(el => outside(el) && !el.querySelector('img'));
    }
    // A picture answer has no text: its frame or its picture ends the thinking as text does.
    const thinkingNow = thought && (!answer || (!text && pictures === 0 && !picturePending));
    return {
      url: location.href, promptId: id === 'new_chat' ? '' : id,
      composer, login: location.hostname === 'accounts.google.com' || (!composer && pick('login-link').els.length > 0),
      blocked: pick('captcha').els.length > 0 || (!composer && /unusual traffic|not a robot/i.test(document.body?.textContent ?? '')),
      stop: pick('stop').els.length > 0, run: pick('run').els.length > 0, turns: turns.els.length, userTurns: pick('user-turn').els.length,
      text: opts.workerTick ? '' : text.slice(0, 400), textLength: text.length, thinking: thinkingNow, footer,
      notice: norm(pick('notice').els.map(el => el.textContent).join(' ')).slice(0, 300),
      dialog: norm(pick('dialog').els.map(el => el.textContent).join(' ')).slice(0, 300),
      via: turns.index === 0 ? 'primary' : turns.index > 0 ? 'fallback' : 'none',
      pictures, picturePending,
    };
  };
  if (timeoutMs <= 0) return sample() as never;
  // Stop goes when the model is done, but the page then types the text out for a second or two (seen live): 1 s of quiet.
  const quietMs = opts.quietMs ?? 1_000;
  const bareQuietMs = opts.bareQuietMs ?? 1_500;
  const emptyMs = opts.emptyMs ?? 10_000;
  return new Promise(resolve => {
    const startedAt = opts.workerTick?.startedAt ?? Date.now();
    let lastLength = opts.workerTick?.lastLength ?? -1;
    let stableSince = opts.workerTick?.stableSince ?? Date.now();
    let observer: MutationObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let sawIndicator = opts.indicatorBefore === true;
    let sawText = false;
    let firstTextAt = 0;
    const picture = opts.picture;
    let markAt = picture?.markBefore ?? 0;
    let lastPictures = opts.workerTick ? 0 : -1;
    const finish = (reason: AiWatchReason, now: AiSample, extra: { footerAbsent?: boolean; stage?: string } = {}) => {
      observer?.disconnect();
      if (timer) clearTimeout(timer);
      timer = null;
      resolve({ reason, sample: now, sawIndicator, sawText, firstTextAt, footerAbsent: extra.footerAbsent === true, stage: extra.stage ?? '', markAt });
    };
    let ended = false;
    const check = () => {
      if (ended) return;
      timer = null;
      const now = sample();
      const answered = now.turns > baseline;
      const end = (reason: AiWatchReason, extra: { footerAbsent?: boolean; stage?: string } = {}) => { ended = true; finish(reason, now, extra); };
      if (now.stop || now.thinking) sawIndicator = true;
      if (answered && now.textLength > 0) { sawText = true; firstTextAt ||= Date.now(); }
      if (now.login) return end('login');
      if (now.blocked) return end('blocked');
      // A picture request: the picture stall rule (plan 3 item 4), as Gemini web's.
      // Stop shows through the whole run here (it is the Run button), so a thinking mark with Run back is a stale one.
      const drawing = now.picturePending || now.stop || (now.thinking && !now.run);
      if (picture && drawing) markAt = Date.now();
      if (picture && now.pictures === 0 && !drawing && (markAt ? Date.now() - markAt >= picture.goneMs : Date.now() - picture.since >= picture.startMs)) return end('no_picture');
      // The thoughts come as a turn of their own before the answer turn: thinking shows before `answered`.
      const stage = now.thinking ? 'thinking' : picture ? (now.stop || now.picturePending ? 'drawing' : '') : answered && now.textLength > 0 ? 'answering' : '';
      if (stage && opts.stage !== undefined && stage !== opts.stage) return end('stage', { stage });
      if (now.textLength !== lastLength || now.stop || now.pictures !== lastPictures || now.picturePending) { lastLength = now.textLength; lastPictures = now.pictures; stableSince = Date.now(); }
      const quiet = Date.now() - stableSince;
      if (picture) {
        if (answered && !now.stop && now.run && !now.picturePending) {
          if (now.pictures > 0 && quiet >= quietMs) return end('done');
          if (now.pictures === 0 && now.textLength > 0 && quiet >= Math.max(quietMs, picture.goneMs)) return end('words');
        }
      } else if (answered && !now.stop && now.run) {
        if (now.textLength > 0 && now.footer && quiet >= quietMs) return end('done');
        if (now.textLength > 0 && !now.footer && sawIndicator && quiet >= bareQuietMs) return end('done', { footerAbsent: true });
        // Native JSON may remain blank while Studio replaces its thinking panel.
        // Its worker enforces an absolute deadline, and notices still end the watch.
        if (!opts.workerTick && !now.textLength && !now.thinking && (now.footer || sawIndicator) && quiet >= emptyMs) return end(now.notice ? 'notice' : 'empty');
      }
      if (!now.stop && now.notice && !now.textLength && Date.now() - startedAt > 1_500) return end('notice');
      if (opts.workerTick || Date.now() - startedAt > timeoutMs) return end('timeout');
      timer = setTimeout(check, 250);
    };
    // A busy activity panel can mutate faster than the observer's 50 ms debounce.
    // Background timers can also be delayed, so the native High worker owns its tick.
    if (!opts.workerTick && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => { if (ended || !timer) return; clearTimeout(timer); timer = setTimeout(check, 50); });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'aria-disabled', 'aria-checked'] });
    }
    check();
  }) as never;
}

export type AiSource = { title: string; url: string };
/** The last model turn as Markdown (the thought panel, footer and buttons left out), its run time and its sources. */
export type AiReading = { text: string; turns: number; via: 'primary' | 'fallback' | 'none'; textVia: 'chunks' | 'turn' | 'none'; thought: boolean; footer: string; seconds: number | null; sources: AiSource[] };

/** Reads the last model turn into Markdown. The Thought panel is never part of the answer. */
export function aiRead(sel: AiSelectors): AiReading {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const pick = (name: string, root: ParentNode = document) => {
    const list = (sel as Record<string, Array<{ css: string; name?: string }>>)[name] ?? [];
    for (let index = 0; index < list.length; index += 1) {
      const candidate = list[index]!;
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(norm(el.getAttribute('aria-label')) || norm(el.textContent))); }
      if (found.length) return { els: found, index };
    }
    return { els: [] as Element[], index: -1 };
  };
  const turns = pick('turn');
  const via = turns.index === 0 ? 'primary' : turns.index > 0 ? 'fallback' : 'none';
  const last = turns.els.at(-1) ?? null;
  if (!last) return { text: '', turns: 0, via, textVia: 'none', thought: false, footer: '', seconds: null, sources: [] };
  // The exchange after the last user turn, in page order: the thoughts' own turn and the run-time pill sit outside the
  // answer turn (seen live 2026-12-15).
  const groups = { user: pick('user-turn').els, thought: pick('thought').els, footer: pick('turn-footer').els };
  const known = new Set<Element>([...groups.user, ...groups.thought, ...groups.footer]);
  const listCss = [...new Set(['user-turn', 'thought', 'turn-footer'].flatMap(name => ((sel as Record<string, Array<{ css: string }>>)[name] ?? []).map(candidate => candidate.css)))].join(', ');
  let ordered: Element[] = [];
  try { ordered = [...document.querySelectorAll(listCss)].filter(el => known.has(el)); } catch { ordered = [...known]; }
  const tail = ordered.slice(ordered.map(el => groups.user.includes(el)).lastIndexOf(true) + 1);
  const thoughts = [...pick('thought', last).els, ...tail.filter(el => groups.thought.includes(el))];
  const footers = tail.filter(el => groups.footer.includes(el));
  const holders = pick('sources', last).els;
  const skip = new Set<Element>([...thoughts, ...footers, ...holders, ...pick('turn-chrome', last).els]);
  // A grounded answer numbers its sources inline ("2026[1][2]", each number a link to the source's redirect, seen
  // live): the number stays as text, the link goes (the sources list carries it).
  const sourceUrls = new Set(holders.flatMap(holder => [...holder.querySelectorAll('a[href]')].map(link => link.getAttribute('href') ?? '')));
  const citation = (href: string, text: string) => /^\d{1,3}$/.test(text) && (sourceUrls.has(href) || /grounding-api-redirect/.test(href));
  const walk = (node: Node, listDepth: number): string => {
    if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    if (skip.has(el) || el.getAttribute('role') === 'tooltip' || el.getAttribute('aria-hidden') === 'true') return '';
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'button', 'mat-icon', 'svg', 'img', 'mat-menu', 'ms-thought-chunk'].includes(tag)) return '';
    const kids = () => [...el.childNodes].map(child => walk(child, listDepth)).join('');
    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return `\n\n${'#'.repeat(Number(tag[1]))} ${kids().trim()}\n\n`;
      case 'p': return `\n\n${kids().trim()}\n\n`;
      case 'br': return '\n';
      case 'hr': return '\n\n---\n\n';
      case 'strong': case 'b': return `**${kids().trim()}**`;
      case 'em': case 'i': return `*${kids().trim()}*`;
      case 'a': { const href = el.getAttribute('href'); const text = kids().trim(); return href && text && /^https?:/i.test(href) && !citation(href, text) ? `[${text}](${href})` : text; }
      case 'code': return el.closest('pre') ? (el.textContent ?? '') : `\`${el.textContent ?? ''}\``;
      case 'pre': { const code = el.querySelector('code'); const lang = /language-([\w+-]+)/.exec(code?.className ?? '')?.[1] ?? ''; return `\n\n\`\`\`${lang}\n${(code ?? el).textContent?.replace(/\n$/, '') ?? ''}\n\`\`\`\n\n`; }
      case 'ms-code-block': { const pres = [...el.querySelectorAll('pre')]; return pres.length ? pres.map(pre => walk(pre, listDepth)).join('') : kids(); }
      case 'blockquote': return `\n\n${kids().trim().split('\n').map(line => `> ${line}`).join('\n')}\n\n`;
      case 'ul': case 'ol': {
        // The items sit in ms-cmark-node wrappers (`ol > ms-cmark-node > li`, seen live): every li whose own list is this one.
        const items = [...el.querySelectorAll('li')].filter(item => item.parentElement?.closest('ol, ul') === el);
        const lines = items.map((item, index) => `${'  '.repeat(listDepth)}${tag === 'ol' ? `${index + 1}.` : '-'} ${[...item.childNodes].map(child => walk(child, listDepth + 1)).join('').trim().replace(/\n{2,}/g, '\n')}`);
        return `\n${lines.join('\n')}\n${listDepth === 0 ? '\n' : ''}`;
      }
      case 'table': {
        const rows = [...el.querySelectorAll('tr')].map(row => [...row.children].map(cell => (cell.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')));
        if (!rows.length) return '';
        const width = Math.max(...rows.map(row => row.length));
        const pad = (row: string[]) => `| ${[...row, ...Array(width - row.length).fill('')].join(' | ')} |`;
        return `\n\n${[pad(rows[0]!), `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map(pad)].join('\n')}\n\n`;
      }
      default: return kids();
    }
  };
  const all = pick('turn-text', last).els;
  const chunks = all.filter(el => ![...skip].some(other => other.contains(el)) && !all.some(other => other !== el && other.contains(el)));
  const raw = chunks.length ? chunks.map(chunk => walk(chunk, 0)).join('\n\n') : walk(last, 0);
  const text = raw.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const footer = norm(footers.at(-1)?.textContent);
  // "41.2s", and for a long run perhaps "1m 5s" (UNVERIFIED): minutes counted in.
  const time = /(?:(\d+)\s?m\s?)?(\d+(?:\.\d+)?)\s?s\b/.exec(footer) ?? /(\d+)\s?m\b/.exec(footer);
  const seconds = time ? (time.length > 2 ? Number(time[1] ?? 0) * 60 + Number(time[2]) : Number(time[1]) * 60) : undefined;
  const seen = new Set<string>();
  const sources: AiSource[] = [];
  for (const link of holders.flatMap(holder => [...holder.querySelectorAll('a[href]')])) {
    const url = link.getAttribute('href') ?? '';
    if (!/^https?:\/\//i.test(url) || seen.has(url) || sources.length >= 12) continue;
    seen.add(url);
    let host = '';
    try { host = new URL(url).hostname; } catch { continue; }
    // A source chip: span.source-index ("1") and span.source-label (the site, "wikipedia.org"), seen live.
    sources.push({ title: (norm(link.querySelector('.source-label')?.textContent) || norm(link.getAttribute('aria-label')) || norm(link.textContent) || host).slice(0, 200), url });
  }
  return { text, turns: turns.els.length, via, textVia: chunks.length ? 'chunks' : 'turn', thought: thoughts.length > 0, footer, seconds: seconds === undefined || !Number.isFinite(seconds) ? null : Math.round(seconds * 10) / 10, sources };
}

/**
 * The prompt's "Copy as Markdown" (More actions menu) read through a wrapped copy, in the page's own world: for the one
 * click, `navigator.clipboard.writeText`, `write` and `execCommand('copy')` hand their text to this function instead of
 * the clipboard, then are put back. His clipboard is never written. Presses only `more-actions` and `copy-markdown`.
 */
export async function aiCopyMarkdown(sel: AiSelectors): Promise<{ ok: boolean; text: string; reason: string }> {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .material-icons, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || label(el);
  const pick = (name: string) => {
    for (const candidate of (sel as Record<string, Array<{ css: string; name?: string }>>)[name] ?? []) {
      let found: Element[] = [];
      try { found = [...document.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const escape = () => { const target = document.activeElement ?? document.body; const event = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit); for (const key of ['keyCode', 'which']) { try { Object.defineProperty(event, key, { get: () => 27 }); } catch { /* read-only here */ } } target?.dispatchEvent(event); const backdrop = [...document.querySelectorAll('.cdk-overlay-transparent-backdrop')].at(-1) as HTMLElement | undefined; backdrop?.click(); };
  const more = pick('more-actions')[0] as HTMLElement | undefined;
  if (!more) return { ok: false, text: '', reason: 'no-more-actions' };
  more.click();
  let item: HTMLElement | undefined;
  for (let waited = 0; waited < 1_500 && !item; waited += 100) { await sleep(100); item = pick('copy-markdown')[0] as HTMLElement | undefined; }
  if (!item) { escape(); return { ok: false, text: '', reason: 'no-copy-item' }; }
  if (item.getAttribute('aria-disabled') === 'true' || item.hasAttribute('disabled')) { escape(); return { ok: false, text: '', reason: 'copy-disabled' }; }
  type Clip = { writeText?: ((text: string) => Promise<void>) | undefined; write?: ((items: Array<{ types?: string[]; getType?: (type: string) => Promise<Blob> }>) => Promise<void>) | undefined };
  const clip = (typeof navigator !== 'undefined' ? (navigator as unknown as { clipboard?: Clip }).clipboard : undefined) ?? null;
  const owned = clip ? { writeText: Object.prototype.hasOwnProperty.call(clip, 'writeText'), write: Object.prototype.hasOwnProperty.call(clip, 'write') } : null;
  const before = clip ? { writeText: clip.writeText, write: clip.write } : null;
  const exec = typeof document.execCommand === 'function' ? document.execCommand : null;
  let take: (text: string) => void = () => undefined;
  const taken = new Promise<string>(resolve => { take = resolve; });
  try {
    if (clip) {
      clip.writeText = async (text: string) => { take(String(text)); };
      clip.write = async items => {
        for (const entry of items ?? []) if (entry.types?.includes('text/plain') && entry.getType) { take(await (await entry.getType('text/plain')).text()); return; }
        take('');
      };
    }
    if (exec) (document as { execCommand: (command: string, ...rest: unknown[]) => boolean }).execCommand = (command: string, ...rest: unknown[]) => {
      if (/^copy$/i.test(command)) { take(window.getSelection?.()?.toString() ?? ''); return true; }
      return exec.call(document, command, ...rest as [boolean?, string?]);
    };
    item.click();
    const text = await Promise.race([taken, new Promise<null>(resolve => setTimeout(() => resolve(null), 3_000))]);
    if (text === null) return { ok: false, text: '', reason: 'copy-not-called' };
    return { ok: text.trim().length > 0, text, reason: text.trim() ? '' : 'copy-empty' };
  } finally {
    if (clip && before && owned) {
      if (owned.writeText) clip.writeText = before.writeText; else delete clip.writeText;
      if (owned.write) clip.write = before.write; else delete clip.write;
    }
    if (exec) (document as { execCommand: unknown }).execCommand = exec;
    if (document.querySelector('.cdk-overlay-container [role="menu"]')) escape();
  }
}

/** What aiJson read: the structured answer's text, and where it came from. */
export type AiJsonRead = { text: string; via: 'dom' | 'copy' | 'text' | 'none'; reason: string };

/**
 * A structured answer's JSON (2.5), from the last model turn: the code viewer's own DOM text when it parses, else its
 * copy icon read through a wrapped copy (as aiCopyMarkdown: his clipboard is never written), else the turn's text for
 * the worker to search. Runs in the page's own world. Presses only `code-show` and `code-copy` inside the answer turn.
 */
export async function aiJson(sel: AiSelectors): Promise<AiJsonRead> {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .material-icons, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || label(el) || norm(el.textContent);
  const pick = (name: string, root: ParentNode = document) => {
    for (const candidate of (sel as Record<string, Array<{ css: string; name?: string }>>)[name] ?? []) {
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const parses = (text: string) => { try { JSON.parse(text); return true; } catch { return false; } };
  const turn = pick('turn').at(-1);
  if (!turn) return { text: '', via: 'none', reason: 'no-turn' };
  const thoughts = pick('thought', turn);
  const inThought = (el: Element) => thoughts.some(other => other.contains(el));
  for (const button of pick('code-show', turn)) (button as HTMLElement).click();
  if (pick('code-show', turn).length) await sleep(200);
  // Outer blocks first: a pre holds its code, and a line-number gutter (if any) makes the outer text fail to parse.
  const blocks = pick('json-code', turn).filter(el => !inThought(el));
  for (const block of blocks) {
    const text = (block.textContent ?? '').trim();
    if (text && parses(text)) return { text, via: 'dom', reason: '' };
  }
  const copy = pick('code-copy', turn).filter(el => !inThought(el))[0] as HTMLElement | undefined;
  if (copy) {
    type Clip = { writeText?: ((text: string) => Promise<void>) | undefined; write?: ((items: Array<{ types?: string[]; getType?: (type: string) => Promise<Blob> }>) => Promise<void>) | undefined };
    const clip = (typeof navigator !== 'undefined' ? (navigator as unknown as { clipboard?: Clip }).clipboard : undefined) ?? null;
    const owned = clip ? { writeText: Object.prototype.hasOwnProperty.call(clip, 'writeText'), write: Object.prototype.hasOwnProperty.call(clip, 'write') } : null;
    const before = clip ? { writeText: clip.writeText, write: clip.write } : null;
    const exec = typeof document.execCommand === 'function' ? document.execCommand : null;
    let take: (text: string) => void = () => undefined;
    const taken = new Promise<string>(resolve => { take = resolve; });
    try {
      if (clip) {
        clip.writeText = async (text: string) => { take(String(text)); };
        clip.write = async items => {
          for (const entry of items ?? []) if (entry.types?.includes('text/plain') && entry.getType) { take(await (await entry.getType('text/plain')).text()); return; }
          take('');
        };
      }
      if (exec) (document as { execCommand: (command: string, ...rest: unknown[]) => boolean }).execCommand = (command: string, ...rest: unknown[]) => {
        if (/^copy$/i.test(command)) { take(window.getSelection?.()?.toString() ?? ''); return true; }
        return exec.call(document, command, ...rest as [boolean?, string?]);
      };
      copy.click();
      const text = await Promise.race([taken, new Promise<null>(resolve => setTimeout(() => resolve(null), 3_000))]);
      if (text !== null && text.trim()) return { text: text.trim(), via: 'copy', reason: parses(text.trim()) ? '' : 'copy-not-json' };
    } finally {
      if (clip && before && owned) {
        if (owned.writeText) clip.writeText = before.writeText; else delete clip.writeText;
        if (owned.write) clip.write = before.write; else delete clip.write;
      }
      if (exec) (document as { execCommand: unknown }).execCommand = exec;
    }
  }
  const chunks = pick('turn-text', turn).filter(el => !inThought(el));
  const text = (blocks[0]?.textContent ?? '').trim() || chunks.map(el => (el as HTMLElement).innerText ?? el.textContent ?? '').join('\n').trim();
  // What the turn held, for the path log: how many blocks and how long, and its custom elements (the viewer's own name).
  const tags = [...new Set([...turn.querySelectorAll('*')].map(el => el.tagName.toLowerCase()).filter(tag => tag.startsWith('ms-')))].slice(0, 8).join('+');
  const seen = `blocks=${blocks.length};len=${blocks.slice(0, 3).map(block => (block.textContent ?? '').length).join('/')};text=${text.length};copy=${copy ? named(copy).slice(0, 30).replace(/[^a-z ]/gi, '') : 'none'};tags=${tags}`;
  return { text, via: text ? 'text' : 'none', reason: `${copy ? 'copy-failed' : 'no-copy'};${seen}` };
}

// ---- phase 3: the picture (aiPictures finds it, aiFetchPictures reads its bytes in the page) ----

/** The answer's pictures: their addresses and sizes as drawn, whether a frame still waits, and the thoughts' drafts left out. */
export type AiPictures = { srcs: string[]; sizes: Array<[number, number]>; pending: boolean; drafts: number; download: boolean };

/**
 * The pictures of the last exchange's answer turns (after the last user turn), outside their thoughts: a thinking image
 * model may draw drafts in its thoughts, and an input picture sits in the user turn. Tiny images (icons) are left out.
 * Reads only.
 */
export function aiPictures(sel: AiSelectors): AiPictures {
  const srcs: string[] = [];
  const sizes: Array<[number, number]> = [];
  let pending = false;
  let drafts = 0;
  let download = false;
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .material-icons, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || label(el);
  const pick = (name: string, root: ParentNode = document) => {
    for (const candidate of (sel as Record<string, Array<{ css: string; name?: string }>>)[name] ?? []) {
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const users = pick('user-turn');
  const turns = pick('turn');
  const thoughtTurns = pick('thought');
  const known = new Set<Element>([...users, ...turns, ...thoughtTurns]);
  const css = [...new Set(['user-turn', 'turn', 'thought'].flatMap(name => ((sel as Record<string, Array<{ css: string }>>)[name] ?? []).map(candidate => candidate.css)))].join(', ');
  let ordered: Element[] = [];
  try { ordered = [...document.querySelectorAll(css)].filter(el => known.has(el)); } catch { ordered = [...known]; }
  const tail = ordered.slice(ordered.map(el => users.includes(el)).lastIndexOf(true) + 1);
  const answers = tail.filter(el => turns.includes(el));
  // The exchange's thoughts (a turn of their own): their pictures are drafts, counted and never read.
  for (const thought of tail.filter(el => thoughtTurns.includes(el) && !answers.some(turn => turn.contains(el)))) drafts += pick('picture', thought).length;
  for (const turn of answers) {
    const thoughts = pick('thought', turn);
    const inThought = (el: Element) => thoughts.some(other => other.contains(el));
    for (const img of pick('picture', turn) as HTMLImageElement[]) {
      if (inThought(img)) { drafts += 1; continue; }
      const src = img.currentSrc || img.getAttribute('src') || '';
      const size: [number, number] = [img.naturalWidth || Number(img.getAttribute('width')) || 0, img.naturalHeight || Number(img.getAttribute('height')) || 0];
      if (!src || srcs.includes(src) || (img.naturalWidth > 0 && img.naturalWidth < 64)) continue;
      srcs.push(src);
      sizes.push(size);
    }
    pending ||= pick('picture-pending', turn).some(el => !inThought(el) && !el.querySelector('img'));
    download ||= pick('picture-download', turn).some(el => !inThought(el));
  }
  return { srcs, sizes, pending, drafts, download };
}

/**
 * Reads pictures with the page's own session (blob:, data: and googleusercontent addresses) as data URLs, with their
 * real width and height, as geminiFetchImages does; a picture that cannot be fetched is drawn from its own img into a
 * canvas (a PNG). Says why each one that could not be read failed.
 */
export async function aiFetchPictures(srcs: string[]): Promise<{ images: string[]; sizes: Array<[number, number]>; failed: number; reasons: string[] }> {
  const toData = async (blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return `data:${blob.type || 'image/png'};base64,${btoa(binary)}`;
  };
  const sizeOf = async (blob: Blob): Promise<[number, number]> => {
    try { const bitmap = await createImageBitmap(blob); const size: [number, number] = [bitmap.width, bitmap.height]; bitmap.close(); return size; } catch { return [0, 0]; }
  };
  const images: string[] = [];
  const sizes: Array<[number, number]> = [];
  const reasons: string[] = [];
  let failed = 0;
  for (const src of srcs) {
    let reason = '';
    try {
      const response = await fetch(src, { credentials: 'include' });
      if (!response.ok) reason = `http ${response.status}`;
      else {
        const blob = await response.blob();
        if (!blob.type.startsWith('image/')) reason = `not a picture (${blob.type || 'no type'})`;
        else if (blob.size < 1_000) reason = `too small (${blob.size} bytes)`;
        else { images.push(await toData(blob)); sizes.push(await sizeOf(blob)); continue; }
      }
    } catch (error) { reason = `fetch failed (${String(error).slice(0, 80)})`; }
    const img = [...document.querySelectorAll('img')].find(el => (el as HTMLImageElement).currentSrc === src || el.getAttribute('src') === src) as HTMLImageElement | undefined;
    if (img?.complete && img.naturalWidth > 0) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d')!.drawImage(img, 0, 0);
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
        if (blob && blob.size >= 1_000) { images.push(await toData(blob)); sizes.push([img.naturalWidth, img.naturalHeight]); continue; }
        reason += '; the canvas copy was empty';
      } catch (error) { reason += `; no canvas copy (${String(error).slice(0, 60)})`; }
    }
    failed += 1;
    reasons.push(reason || 'unread');
  }
  return { images, sizes, failed, reasons };
}
