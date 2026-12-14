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
  const modelText = seen['model-label']?.[0] ? named(seen['model-label'][0]) : '';
  const words = modelText.split(' ').filter(Boolean);
  const at = words.findIndex(word => /^[a-z0-9][a-z0-9.-]{1,60}$/.test(word) && word.includes('-') && /[a-z]/.test(word));
  const model = at < 0 ? { label: words.join(' '), id: '' } : { label: words.slice(0, at).join(' '), id: words[at]! };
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
