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
  const escape = () => {
    for (const target of [document.activeElement, document.body]) target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit));
  };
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
    await sleep(200);
    const closed = !pick(sel['thinking-option']).length;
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
  const escape = () => {
    for (const target of [document.activeElement, document.body]) target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit));
  };
  const overlayItems = () => document.querySelectorAll('.cdk-overlay-container [role="menu"], .cdk-overlay-container [role="listbox"], .cdk-overlay-container mat-option, .cdk-overlay-container [role="dialog"]').length;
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
  const walker = document.createTreeWalker(root, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    let inPersonal = false;
    try { inPersonal = !!parent?.closest(personal); } catch { inPersonal = false; }
    // Buttons keep their names (the selectors match them), except inside a turn or a library row.
    if (inPersonal && (!parent?.closest(safeAncestor) || parent.closest('ms-chat-turn, [role="row"], mat-row, .mat-mdc-row'))) node.textContent = blank(node.textContent ?? '');
    node.textContent = (node.textContent ?? '').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, 'someone@example.com');
  }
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
      let next = value.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, 'someone@example.com')
        .replace(/\/prompts\/(?!new_chat\b)[A-Za-z0-9_-]{6,}/g, '/prompts/fixture')
        .replace(/\/apps\/[0-9a-f-]{36}/gi, '/apps/fixture');
      if ((name === 'title' || name === 'aria-label') && el.closest('ms-chat-turn, [role="row"], mat-row, .mat-mdc-row, ms-prompt-title')) next = blank(next);
      if (/^google account/i.test(next)) next = 'Google Account: Test User (someone@example.com)';
      if (next !== value) el.setAttribute(name, next);
    }
  }
  const path = location.pathname.replace(/\/prompts\/(?!new_chat\b)[A-Za-z0-9_-]{6,}/, '/prompts/fixture').replace(/\/apps\/[0-9a-f-]{36}/i, '/apps/fixture');
  const html = `<!-- captured ${new Date().toISOString().slice(0, 10)} from ${path}${opened ? ` with ${opened} open` : ''} -->\n${root.outerHTML}`;
  let closed = true;
  if (pressed) {
    escape();
    await sleep(200);
    closed = overlayItems() === 0;
  }
  return { html, opened, pressed, closed };
}

// ---- phase 1: driving a chat (aiAct), watching the answer (aiWatch), reading it (aiRead, aiCopyMarkdown) ----

/** The controls aiAct presses: each found only through the selector table, never by free text. */
export type AiClick = 'more-actions' | 'temp-toggle' | 'temp-continue' | 'thinking' | 'thinking-option' | 'tool-switch' | 'run' | 'delete' | 'delete-confirm' | 'settings-open';
export type AiOp =
  | { op: 'state' } | { op: 'click'; kind: AiClick; name?: string } | { op: 'point'; kind: AiClick | 'composer'; name?: string }
  | { op: 'type'; text: string } | { op: 'composer-text' } | { op: 'composer-clear' }
  | { op: 'thinking-options' } | { op: 'menu-items' } | { op: 'dialog' } | { op: 'first-turn' } | { op: 'escape' } | { op: 'show-code' };
export type AiSwitch = { name: string; checked: boolean; disabled: boolean };
/** What a new-chat page shows, read in one call before anything is set. */
export type AiState = {
  url: string; promptId: string; composer: boolean; run: boolean; runEnabled: boolean; stop: boolean;
  model: { label: string; id: string }; thinking: string; temp: boolean; switches: AiSwitch[];
  /** The text of a dialog over the page ('' when none); `locked` when it offers to unlock a model. */
  dialog: string; locked: boolean; login: boolean; blocked: boolean;
  turns: number; userTurns: number; account: string; missing: string[];
};
export type AiActResult = { ok: boolean; text: string; x?: number; y?: number; names?: string[]; selected?: string; state?: AiState };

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
  const optionText = (el: Element) => norm(el.querySelector('.mdc-list-item__primary-text')?.textContent ?? label(el));
  const options = () => pick('thinking-option');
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
  const target = (kind: AiClick | 'composer', name?: string): Element | null => {
    switch (kind) {
      case 'composer': return composer();
      case 'more-actions': return pick('more-actions')[0] ?? null;
      case 'temp-toggle': return pick('temp-toggle')[0] ?? null;
      case 'temp-continue': { const box = dialogSaying(/won.t be saved|temporary chat/i); return box ? (pick('temp-continue', box)[0] ?? null) : null; }
      case 'thinking': { const select = pick('thinking')[0]; return select ? (select.querySelector('.mat-mdc-select-trigger, .mat-select-trigger') ?? select) : null; }
      case 'thinking-option': return options().find(el => optionText(el).toLowerCase() === (name ?? '').toLowerCase()) ?? null;
      case 'tool-switch': return switches().find(item => item.name.toLowerCase() === (name ?? '').toLowerCase())?.el ?? null;
      case 'run': return pick('run')[0] ?? null;
      case 'delete': return pick('delete').find(el => !disabled(el)) ?? null;
      case 'delete-confirm': { const box = dialogSaying(/delete (this |the )?prompt|prompt.{0,40}(deleted|trash)|move.{0,20}trash/i); return box ? (pick('delete-confirm', box)[0] ?? null) : null; }
      case 'settings-open': return pick('settings-open')[0] ?? null;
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
        dialog: text, locked: /\bunlock\b/i.test(text),
        login: location.hostname === 'accounts.google.com' || (!composer() && pick('login-link').length > 0),
        blocked: pick('captcha').length > 0 || /\/sorry\//.test(location.href) || (!composer() && /unusual traffic|not a robot/i.test(document.body?.textContent ?? '')),
        turns: pick('turn').length, userTurns: pick('user-turn').length,
        account: (() => { const el = pick('account')[0]; return el ? named(el) : ''; })(), missing,
      };
      return { ok: true, text: state.model.id, state };
    }
    case 'type': {
      const box = composer();
      if (!box) return { ok: false, text: 'no composer' };
      box.focus?.();
      // The value through the element's own setter (Angular's form control listens to the input event).
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')?.set;
      if (setter) setter.call(box, action.text); else box.value = action.text;
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: action.text } as InputEventInit));
      return { ok: true, text: 'value' };
    }
    case 'composer-text': return { ok: true, text: composer()?.value ?? '' };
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
    case 'menu-items': { const items = [...document.querySelectorAll('.cdk-overlay-container [role="menuitem"]')].filter(shown); return { ok: items.length > 0, text: '', names: items.map(named) }; }
    case 'dialog': return { ok: dialogs().length > 0, text: dialogText() };
    case 'first-turn': { const turn = pick('user-turn')[0]; return { ok: !!turn, text: turn ? norm((turn as HTMLElement).innerText ?? turn.textContent) : '' }; }
    case 'show-code': {
      const last = pick('turn').at(-1);
      const buttons = last ? pick('code-show', last) : [];
      for (const button of buttons) (button as HTMLElement).click();
      return { ok: true, text: String(buttons.length) };
    }
    case 'escape': {
      for (const el of [document.activeElement, document.body]) el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit));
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
};
export type AiWatchReason = 'done' | 'timeout' | 'notice' | 'login' | 'blocked' | 'empty' | 'stage';
export type AiWatchOutcome = { reason: AiWatchReason; sample: AiSample; sawIndicator: boolean; sawText: boolean; firstTextAt: number; footerAbsent: boolean; stage: string };
export type AiWatchOptions = { quietMs?: number; bareQuietMs?: number; emptyMs?: number; indicatorBefore?: boolean; stage?: string };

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
  const sample = (): AiSample => {
    const turns = pick('turn');
    const last = turns.els.at(-1) ?? null;
    const skip = last ? [...pick('thought', last).els, ...pick('turn-footer', last).els] : [];
    const chunks = last ? pick('turn-text', last).els.filter(el => !skip.some(other => other.contains(el))) : [];
    const textOf = (el: Element): string => {
      if (skip.includes(el) || el.matches('button, mat-icon, svg, script, style')) return '';
      return [...el.childNodes].map(node => (node.nodeType === 3 ? node.textContent ?? '' : node.nodeType === 1 ? textOf(node as Element) : '')).join(' ');
    };
    const text = last ? norm((chunks.length ? chunks : [last]).map(textOf).join(' ')) : '';
    const footer = last ? norm(pick('turn-footer', last).els.map(el => el.textContent).join(' ')) : '';
    const thought = !!last && pick('thought', last).els.length > 0;
    const composer = pick('composer').els.length > 0;
    const id = /\/prompts\/([A-Za-z0-9_-]{6,})\/?$/.exec(location.pathname)?.[1] ?? '';
    return {
      url: location.href, promptId: id === 'new_chat' ? '' : id,
      composer, login: location.hostname === 'accounts.google.com' || (!composer && pick('login-link').els.length > 0),
      blocked: pick('captcha').els.length > 0 || (!composer && /unusual traffic|not a robot/i.test(document.body?.textContent ?? '')),
      stop: pick('stop').els.length > 0, run: pick('run').els.length > 0, turns: turns.els.length, userTurns: pick('user-turn').els.length,
      text: text.slice(0, 400), textLength: text.length, thinking: thought && !text, footer,
      notice: norm(pick('notice').els.map(el => el.textContent).join(' ')).slice(0, 300),
      dialog: norm(pick('dialog').els.map(el => el.textContent).join(' ')).slice(0, 300),
      via: turns.index === 0 ? 'primary' : turns.index > 0 ? 'fallback' : 'none',
    };
  };
  if (timeoutMs <= 0) return sample() as never;
  const quietMs = opts.quietMs ?? 500;
  const bareQuietMs = opts.bareQuietMs ?? 1_500;
  const emptyMs = opts.emptyMs ?? 10_000;
  return new Promise(resolve => {
    const startedAt = Date.now();
    let lastLength = -1;
    let stableSince = Date.now();
    let observer: MutationObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let sawIndicator = opts.indicatorBefore === true;
    let sawText = false;
    let firstTextAt = 0;
    const finish = (reason: AiWatchReason, now: AiSample, extra: { footerAbsent?: boolean; stage?: string } = {}) => {
      observer?.disconnect();
      if (timer) clearTimeout(timer);
      timer = null;
      resolve({ reason, sample: now, sawIndicator, sawText, firstTextAt, footerAbsent: extra.footerAbsent === true, stage: extra.stage ?? '' });
    };
    let ended = false;
    const check = () => {
      if (ended) return;
      timer = null;
      const now = sample();
      const answered = now.turns > baseline;
      const end = (reason: AiWatchReason, extra: { footerAbsent?: boolean; stage?: string } = {}) => { ended = true; finish(reason, now, extra); };
      if (now.stop || (answered && now.thinking)) sawIndicator = true;
      if (answered && now.textLength > 0) { sawText = true; firstTextAt ||= Date.now(); }
      if (now.login) return end('login');
      if (now.blocked) return end('blocked');
      const stage = answered ? (now.thinking ? 'thinking' : now.textLength > 0 ? 'answering' : '') : '';
      if (stage && opts.stage !== undefined && stage !== opts.stage) return end('stage', { stage });
      if (now.textLength !== lastLength || now.stop) { lastLength = now.textLength; stableSince = Date.now(); }
      const quiet = Date.now() - stableSince;
      if (answered && !now.stop && now.run) {
        if (now.textLength > 0 && now.footer && quiet >= quietMs) return end('done');
        if (now.textLength > 0 && !now.footer && sawIndicator && quiet >= bareQuietMs) return end('done', { footerAbsent: true });
        if (!now.textLength && !now.thinking && (now.footer || sawIndicator) && quiet >= emptyMs) return end(now.notice ? 'notice' : 'empty');
      }
      if (!now.stop && now.notice && !now.textLength && Date.now() - startedAt > 1_500) return end('notice');
      if (Date.now() - startedAt > timeoutMs) return end('timeout');
      timer = setTimeout(check, 250);
    };
    if (typeof MutationObserver !== 'undefined') {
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
  const thoughts = pick('thought', last).els;
  const footers = pick('turn-footer', last).els;
  const holders = pick('sources', last).els;
  const skip = new Set<Element>([...thoughts, ...footers, ...holders]);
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
      case 'a': { const href = el.getAttribute('href'); const text = kids().trim(); return href && text && /^https?:/i.test(href) ? `[${text}](${href})` : text; }
      case 'code': return el.closest('pre') ? (el.textContent ?? '') : `\`${el.textContent ?? ''}\``;
      case 'pre': { const code = el.querySelector('code'); const lang = /language-([\w+-]+)/.exec(code?.className ?? '')?.[1] ?? ''; return `\n\n\`\`\`${lang}\n${(code ?? el).textContent?.replace(/\n$/, '') ?? ''}\n\`\`\`\n\n`; }
      case 'ms-code-block': { const pres = [...el.querySelectorAll('pre')]; return pres.length ? pres.map(pre => walk(pre, listDepth)).join('') : kids(); }
      case 'blockquote': return `\n\n${kids().trim().split('\n').map(line => `> ${line}`).join('\n')}\n\n`;
      case 'ul': case 'ol': {
        const items = [...el.children].filter(child => child.tagName.toLowerCase() === 'li');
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
  const footer = norm(footers.map(el => el.textContent).join(' '));
  const seconds = /(\d+(?:\.\d+)?)\s?s\b/.exec(footer)?.[1];
  const seen = new Set<string>();
  const sources: AiSource[] = [];
  for (const link of holders.flatMap(holder => [...holder.querySelectorAll('a[href]')])) {
    const url = link.getAttribute('href') ?? '';
    if (!/^https?:\/\//i.test(url) || seen.has(url) || sources.length >= 12) continue;
    seen.add(url);
    let host = '';
    try { host = new URL(url).hostname; } catch { continue; }
    sources.push({ title: (norm(link.getAttribute('aria-label')) || norm(link.textContent) || host).slice(0, 200), url });
  }
  return { text, turns: turns.els.length, via, textVia: chunks.length ? 'chunks' : 'turn', thought: thoughts.length > 0, footer, seconds: seconds === undefined ? null : Number(seconds), sources };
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
  const escape = () => { for (const el of [document.activeElement, document.body]) el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true } as KeyboardEventInit)); };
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
