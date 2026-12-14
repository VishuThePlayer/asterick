/**
 * Page scripts for gemini.google.com. Each function is injected on its own (chrome.scripting), so it must not
 * use anything outside itself. They drive the page from script (events, click(), MutationObserver); the
 * orchestrator falls back to real CDP input only where a script action is ignored.
 * The selectors follow Gemini's accessible names, which change less often than its class names.
 */

export type GeminiSample = {
  url: string; chatId: string;
  composer: boolean; loginNeeded: boolean;
  streaming: boolean; thinking: boolean;
  responses: number; textLength: number; text: string;
  attached: number; notice: string;
  /** Pictures Gemini made in the last answer. */
  pictures: number;
  /** Google is asking for a CAPTCHA ("unusual traffic"): a person has to solve it in the tab. */
  blocked: boolean;
};

/**
 * Without `timeoutMs` (0): what the page shows right now. With it: resolves when an answer after `baseline` responses
 * is finished: the stop button gone, nothing thinking and the text unchanged for `quietMs` (or, with `wantPicture`, a picture is there; or the page shows an
 * error notice, or needs a login). Watches with a MutationObserver and a slow tick, so it never needs screenshots.
 * One self-contained function, because an injected function cannot call another one.
 */
export function geminiWatch(baseline: number, timeoutMs: number, quietMs = 1_500, wantPicture = false): GeminiSample & Promise<{ done: boolean; reason: 'done' | 'timeout' | 'notice' | 'login'; sample: GeminiSample; sawIndicator: boolean }> {
  const geminiSample = (): GeminiSample => {
    // A page without layout (a test document) shows everything; a real one hides what has no size.
    const laidOut = document.documentElement.getBoundingClientRect().width > 0;
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); return !laidOut || (r.width > 0 && r.height > 0); };
    const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
    const composer = document.querySelector('div[role="textbox"][aria-label*="prompt" i], rich-textarea [contenteditable="true"], .ql-editor[contenteditable="true"]');
    const responses = [...document.querySelectorAll('model-response')];
    const list = responses.length ? responses : [...document.querySelectorAll('message-content')];
    const last = list.at(-1) ?? null;
    const body = last?.querySelector('.markdown, .model-response-text') ?? last;
    const text = norm(body?.textContent);
    const streaming = [...document.querySelectorAll('button[aria-label*="Stop" i], button.stop')].some(visible);
    const thinking = !!last?.querySelector('[aria-label*="thinking" i][aria-busy="true"], .thinking-indicator, [class*="loading-indicator"], [class*="progress-indicator"], mat-progress-bar, .avatar_spinner_animation');
    const notice = norm([...document.querySelectorAll('[role="alert"], snack-bar-container, simple-snack-bar, .error-message, [data-test-id="error-message"]')].map(el => el.textContent).join(' '));
    const loginNeeded = location.hostname === 'accounts.google.com' || (!composer && !!document.querySelector('a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/signin"]'));
    const attached = document.querySelectorAll('uploader-file-preview, [data-test-id="file-preview"], .attachment-preview, button[aria-label*="Remove file" i]').length;
    const pictures = last ? last.querySelectorAll('generated-image img, single-image img').length : 0;
    const blocked = /unusual traffic|not a robot/i.test(document.body?.innerText ?? document.body?.textContent ?? '') && !composer || !!document.querySelector('iframe[src*="recaptcha"], .g-recaptcha');
    return { blocked, pictures, url: location.href, chatId: /\/app\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname)?.[1] ?? '', composer: !!composer, loginNeeded, streaming, thinking, responses: list.length, textLength: text.length, text: text.slice(0, 400), attached, notice };
  };
  if (timeoutMs <= 0) return geminiSample() as never;
  return new Promise(resolve => {
    const startedAt = Date.now();
    let lastLength = -1;
    let stableSince = Date.now();
    let observer: MutationObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Whether the stop button or a thinking indicator was ever seen: without one, "quiet" proves little.
    let sawIndicator = false;
    const finish = (reason: 'done' | 'timeout' | 'notice' | 'login', sample: GeminiSample) => {
      observer?.disconnect();
      if (timer) clearTimeout(timer);
      resolve({ done: reason === 'done', reason, sample, sawIndicator });
    };
    const check = () => {
      timer = null;
      const sample = geminiSample();
      if (sample.streaming || sample.thinking) sawIndicator = true;
      if (sample.loginNeeded) return finish('login', sample);
      const answered = sample.responses > baseline;
      if (sample.textLength !== lastLength || sample.streaming || sample.thinking) { lastLength = sample.textLength; stableSince = Date.now(); }
      if (answered && !sample.streaming && !sample.thinking && (wantPicture ? sample.pictures > 0 : sample.textLength > 0) && Date.now() - stableSince >= quietMs) return finish('done', sample);
      if (!answered && !sample.streaming && sample.notice && Date.now() - startedAt > 1_500) return finish('notice', sample);
      if (Date.now() - startedAt > timeoutMs) return finish('timeout', sample);
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, 400);
    };
    if (typeof MutationObserver !== 'undefined') { observer = new MutationObserver(() => { if (!timer) check(); }); observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'aria-busy'] }); }
    check();
  }) as never;
}

/** The same, for tests and callers that only look. */
export const geminiSample = (): GeminiSample => geminiWatch(0, 0);

/** The last answer as markdown, and the addresses of the pictures in it. */
export function geminiRead(): { text: string; images: string[]; stopped: boolean } {
  const responses = [...document.querySelectorAll('model-response')];
  const list = responses.length ? responses : [...document.querySelectorAll('message-content')];
  const last = list.at(-1);
  if (!last) return { text: '', images: [], stopped: false };
  // An answer Gemini stopped or broke off says so in the response itself.
  const stopped = !!last.querySelector('.response-error, [data-test-id*="error" i], [class*="stopped-response"]') || /(you stopped this response|response was stopped|something went wrong|an error occurred)/i.test(last.textContent ?? '');
  const body = last.querySelector('.markdown, .model-response-text') ?? last;
  const walk = (node: Node, listDepth: number): string => {
    if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (['script', 'style', 'button', 'mat-icon', 'svg', 'img', 'source-footnote', 'sources-carousel-inline', 'elicitations', 'generated-image'].includes(tag)) return '';
    const kids = () => [...el.childNodes].map(child => walk(child, listDepth)).join('');
    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return `\n\n${'#'.repeat(Number(tag[1]))} ${kids().trim()}\n\n`;
      case 'p': return `\n\n${kids().trim()}\n\n`;
      case 'br': return '\n';
      case 'hr': return '\n\n---\n\n';
      case 'strong': case 'b': return `**${kids().trim()}**`;
      case 'em': case 'i': return `*${kids().trim()}*`;
      case 'a': { const href = el.getAttribute('href'); const label = kids().trim(); return href && label ? `[${label}](${href})` : label; }
      case 'code': return el.closest('pre') ? (el.textContent ?? '') : `\`${el.textContent ?? ''}\``;
      case 'pre': { const code = el.querySelector('code'); const lang = /language-([\w+-]+)/.exec(code?.className ?? '')?.[1] ?? el.closest('code-block')?.querySelector('.code-block-decoration span')?.textContent?.trim().toLowerCase() ?? ''; return `\n\n\`\`\`${lang}\n${(code ?? el).textContent?.replace(/\n$/, '') ?? ''}\n\`\`\`\n\n`; }
      case 'code-block': return [...el.childNodes].map(child => walk(child, listDepth)).join('');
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
  const text = walk(body, 0).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const images = [...last.querySelectorAll('img')]
    // Gemini puts a made picture in <generated-image> (the picture is inside a button there); anything else must be a real picture, not a control.
    .filter(img => /^(https?:|blob:|data:image)/.test(img.getAttribute('src') ?? '') && (img.closest('generated-image, single-image') || (!img.closest('button') && !/avatar|logo|icon/i.test(`${img.className} ${img.alt}`) && (img.naturalWidth || 256) >= 128)))
    .map(img => img.getAttribute('src') as string);
  return { text, images: [...new Set(images)], stopped };
}

/** A file of a Canvas artifact: its name (from the panel or the title), language and code. */
export type CanvasFile = { path: string; language: string; code: string };
/**
 * Gemini's Canvas (its "immersive" side panel) for the last answer. `found` when the answer has a Canvas chip or the panel
 * is open; `open` when the panel is there to read. `partial` when only the editor's visible lines could be read.
 */
export type GeminiCanvas = { found: boolean; open: boolean; title: string; files: CanvasFile[]; partial: boolean };

/** Reads the Canvas of the last answer from the page. Self-contained, like every injected function. */
export function geminiCanvas(): GeminiCanvas {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const responses = [...document.querySelectorAll('model-response')];
  const last = (responses.length ? responses : [...document.querySelectorAll('message-content')]).at(-1) ?? null;
  const chip = last?.querySelector('immersive-entry-chip, [data-test-id*="immersive" i], [class*="immersive-entry"]') ?? null;
  const panel = document.querySelector('immersive-panel, code-immersive-panel, [data-test-id="immersive-panel"], [class*="immersive-panel"], extended-response-panel');
  const titleIn = (root: Element | null) => {
    if (!root) return '';
    const el = root.querySelector('[data-test-id*="title" i], .title-text, .immersive-title, [class*="title"], h1, h2');
    return norm(el?.textContent);
  };
  const title = titleIn(panel) || titleIn(chip) || norm(chip?.textContent);
  const extOf = (lang: string) => ({ javascript: 'js', jsx: 'jsx', typescript: 'ts', tsx: 'tsx', python: 'py', html: 'html', css: 'css', json: 'json', markdown: 'md', rust: 'rs', shell: 'sh', bash: 'sh' } as Record<string, string>)[lang] ?? '';
  const langOf = (el: Element | null, name: string) => {
    const mode = el?.closest('[data-mode-id]')?.getAttribute('data-mode-id') ?? el?.querySelector('[data-mode-id]')?.getAttribute('data-mode-id') ?? '';
    const cls = /language-([\w+-]+)/.exec(el?.className?.toString?.() ?? '')?.[1] ?? '';
    const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
    return (mode || cls || ext).toLowerCase();
  };
  const nameOf = (tab: string, lang: string) => {
    if (/\.[a-z0-9]+$/i.test(tab)) return tab;
    const base = (tab || title || 'canvas').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'canvas';
    return `${base}.${extOf(lang) || (lang && lang.length <= 5 ? lang : 'txt')}`;
  };
  const files: CanvasFile[] = [];
  let partial = false;
  if (panel) {
    const tab = norm([...panel.querySelectorAll('[role="tab"][aria-selected="true"], [role="tab"].active, .tab.active')].map(el => el.textContent).find(text => norm(text)));
    const editors = [...panel.querySelectorAll('.monaco-editor, [class*="code-editor"], xap-code-editor')].filter((el, _, list) => !list.some(other => other !== el && other.contains(el)));
    for (const editor of editors) {
      const area = editor.querySelector('textarea') as HTMLTextAreaElement | null;
      const lines = [...editor.querySelectorAll('.view-lines .view-line')];
      let code = '';
      if (area?.value && area.value.split('\n').length > lines.length) code = area.value;
      else if (lines.length) {
        const top = (el: Element) => Number.parseFloat((el as HTMLElement).style?.top ?? '') || 0;
        code = lines.sort((a, b) => top(a) - top(b)).map(line => (line.textContent ?? '').replace(/\u00a0/g, ' ')).join('\n');
        // The editor draws only the lines in view: a long file is cut unless its first line is drawn and nothing scrolls.
        const first = norm(editor.querySelector('.line-numbers')?.textContent);
        if ((first && first !== '1') || editor.querySelector('.scrollbar.vertical .slider')) partial = true;
      } else code = editor.textContent ?? '';
      if (!code.trim()) continue;
      const lang = langOf(editor, tab);
      files.push({ path: nameOf(editors.length > 1 ? '' : tab, lang), language: lang, code: code.replace(/\s+$/, '') });
    }
    if (!files.length) {
      for (const pre of panel.querySelectorAll('pre')) {
        const code = (pre.querySelector('code') ?? pre).textContent ?? '';
        if (!code.trim()) continue;
        const lang = langOf(pre.querySelector('code') ?? pre, tab);
        files.push({ path: nameOf(tab, lang), language: lang, code: code.replace(/\s+$/, '') });
      }
    }
    if (!files.length) {
      // A document Canvas: its text, as markdown.
      const doc = panel.querySelector('.ProseMirror, [contenteditable="true"], immersive-editor, .markdown');
      const text = ((doc as HTMLElement | null)?.innerText ?? doc?.textContent ?? '').trim();
      if (text) files.push({ path: nameOf(tab, 'md'), language: 'markdown', code: text });
    }
  }
  return { found: !!(chip || panel), open: !!panel, title, files, partial };
}

/** The Canvas editor's whole files, from Monaco's models in the page's own world (none when Gemini keeps them hidden). */
export function geminiCanvasModels(): CanvasFile[] {
  type Model = { uri?: { path?: string }; getLanguageId?: () => string; getValue?: () => string };
  const monaco = (globalThis as { monaco?: { editor?: { getModels?: () => Model[] } } }).monaco;
  try {
    return (monaco?.editor?.getModels?.() ?? [])
      .map(model => ({ path: (model.uri?.path ?? '').split('/').pop() ?? '', language: model.getLanguageId?.() ?? '', code: model.getValue?.() ?? '' }))
      .filter(file => file.code.trim() !== '');
  } catch { return []; }
}

/** Fetches pictures with the page's own session (blob: and googleusercontent addresses) as data URLs. */
export async function geminiFetchImages(srcs: string[]): Promise<{ images: string[]; failed: number; sizes: Array<[number, number]> }> {
  const toData = (blob: Blob) => new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('read failed')); reader.readAsDataURL(blob); });
  const images: string[] = [];
  const sizes: Array<[number, number]> = [];
  let failed = 0;
  for (const src of srcs) {
    // Gemini shows a small copy; the same address with =s0 is the original size.
    const full = /^https:\/\/[^/]*googleusercontent\.com\/.*=s\d+/.test(src) ? src.replace(/=s\d+[^/]*$/, '=s0') : src;
    let got = false;
    for (const url of full === src ? [src] : [full, src]) {
      try {
        const response = await fetch(url, { credentials: 'include' });
        if (!response.ok) continue;
        const blob = await response.blob();
        if (!blob.type.startsWith('image/') || blob.size < 1_000) continue;
        images.push(await toData(blob));
        // The real width and height of the picture read (0 when the page cannot decode it).
        sizes.push(await createImageBitmap(blob).then(bitmap => { const size: [number, number] = [bitmap.width, bitmap.height]; bitmap.close(); return size; }).catch(() => [0, 0] as [number, number]));
        got = true; break;
      } catch { /* try the next address */ }
    }
    if (!got) failed += 1;
  }
  return { images, failed, sizes };
}

type Op = { op: 'type'; text: string } | { op: 'send' } | { op: 'click'; kind: 'upload-menu' | 'upload-item' | 'picker' | 'more' | 'menu-delete' | 'dialog-delete' | 'option' | 'new-chat' | 'thinking' | 'thinking-option' | 'canvas' | 'canvas-off'; name?: string } | { op: 'point'; kind: 'composer' | 'send' | 'new-chat' | 'upload-menu' | 'upload-item' | 'picker' | 'more' | 'menu-delete' | 'dialog-delete' | 'option' | 'thinking' | 'thinking-option' | 'canvas' | 'canvas-off'; name?: string } | { op: 'composer-text' } | { op: 'picker-names' } | { op: 'picker-current' } | { op: 'chat-menu'; chatId: string } | { op: 'chat-listed'; chatId: string } | { op: 'thinking-names' } | { op: 'thinking-current' } | { op: 'escape' };
export type GeminiActResult = { ok: boolean; text: string; x?: number; y?: number; names?: string[]; titles?: string[] };

/** One small action on the page. `click` presses from script; `point` says where a real click would land. */
export function geminiAct(action: Op): GeminiActResult {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const laidOut = document.documentElement.getBoundingClientRect().width > 0;
  const shown = (el: Element) => { const r = el.getBoundingClientRect(); return !laidOut || (r.width > 0 && r.height > 0); };
  /** Text of a control without its icon ligature ("delete" inside a mat-icon). */
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || label(el);
  const all = (selector: string) => [...document.querySelectorAll(selector)].filter(shown);
  const composer = () => document.querySelector('div[role="textbox"][aria-label*="prompt" i], rich-textarea [contenteditable="true"], .ql-editor[contenteditable="true"]') as HTMLElement | null;
  const menuItems = () => all('[role="menuitem"], [role="menuitemradio"], [role="option"], button.bard-mode-list-button, .mat-mdc-menu-item');
  const first = (found: Element[], test: (el: Element) => boolean) => found.find(test) ?? null;
  const titleOf = (item: Element) => {
    const part = [...item.querySelectorAll('span, div')].map(label).find(Boolean);
    const lines = part ? [part] : ((item as HTMLElement).innerText ?? label(item)).split('\n');
    return norm(lines.find(line => norm(line)) ?? '');
  };
  /**
   * The models in the picker menu (its radio items only, never the upload or other menus). An item shows a title
   * ("Deeper analysis"), a second line ("4 Neon": version and model name; or a description for Auto) and maybe a badge
   * ("New") or a lock. The bare model name is the second line without its version number.
   */
  const levelName = (el: Element) => { const leaf = [...el.querySelectorAll('*')].filter(child => !child.children.length && !/^(mat-icon|svg)$/i.test(child.tagName)).map(child => norm(child.textContent)).find(Boolean); return leaf ?? label(el); };
  const isLevel = (el: Element) => /^(low|medium|high)$/i.test(levelName(el));
  const models = () => all('gem-menu [role="menuitemradio"], [role="menu"] [role="menuitemradio"]').filter(el => !isLevel(el)).map(el => {
    const leaves = [...el.querySelectorAll('*')].filter(child => !child.children.length);
    const icon = (child: Element) => /^(mat-icon|svg)$/i.test(child.tagName) || /icon|symbol/i.test(child.className?.toString?.() ?? '');
    const lines = leaves.filter(child => !icon(child)).map(child => norm(child.textContent)).filter(Boolean);
    const [title = '', subtitle = ''] = lines.length ? lines : [titleOf(el)];
    const name = /^\d+(\.\d+)*\s+(\S.*)$/.exec(subtitle)?.[2] ?? title;
    const locked = leaves.some(child => icon(child) && /^lock/i.test(`${norm(child.textContent)} ${child.getAttribute('data-mat-icon-name') ?? ''}`.trim()));
    return { el, title, subtitle, name, locked };
  });
  /** The "Thinking level" entry at the bottom of the model picker (it exists for some models only). */
  const thinkingTrigger = () => first(all('gem-menu [role="menuitem"], gem-menu gem-menu-item, [role="menu"] [role="menuitem"], gem-menu-item'), el => /^thinking level/i.test(label(el)));
  /** The levels of its submenu, with the one that is ticked. */
  const levels = () => all('[role="menuitemradio"], [role="menuitem"], [role="option"], gem-menu-item').filter(isLevel).filter((el, _, list) => !list.some(other => other !== el && el.contains(other))).map(el => ({ el, name: levelName(el), checked: el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true' || !!el.querySelector('[class*="check"], [data-mat-icon-name="check"]') || [...el.querySelectorAll('mat-icon, .mat-icon')].some(icon => /^check/i.test(norm(icon.textContent))) }));
  const pickerButton = () => first(all('button'), el => /mode picker|model picker|choose.*model|select.*model|switch model/i.test(el.getAttribute('aria-label') ?? '') || el.getAttribute('data-test-id') === 'bard-mode-menu-button');
  const upload = () => first(all('button'), el => /upload|add files?|open upload/i.test(el.getAttribute('aria-label') ?? ''));
  const dialog = () => all('[role="dialog"], mat-dialog-container').find(el => /delete chat/i.test(el.textContent ?? '')) ?? null;
  const chatLink = (id: string) => [...document.querySelectorAll('a[href]')].find(a => new RegExp(`/app/${id}/?$`).test(a.getAttribute('href') ?? '')) ?? null;
  /** The "More options for <title>" button of exactly this chat's sidebar entry, or null. */
  const moreFor = (id: string) => {
    const link = id ? chatLink(id) : null;
    if (!link) return null;
    const title = norm(link.getAttribute('title') ?? '') || label(link);
    if (!title) return null;
    const wanted = `more options for ${title}`.toLowerCase();
    const row = link.closest('[data-test-id="conversation"], .conversation-items-container, conversations-list > *, .conversation') ?? link.parentElement;
    const inRow = [...(row?.querySelectorAll('button[aria-label]') ?? [])].find(button => norm(button.getAttribute('aria-label')).toLowerCase() === wanted);
    return inRow ?? [...document.querySelectorAll('button[aria-label]')].find(button => norm(button.getAttribute('aria-label')).toLowerCase() === wanted && (button.closest('[data-test-id="conversation"], .conversation') ?? link.parentElement)?.contains(link)) ?? null;
  };
  const target = (kind: string, name?: string, chatId = ''): Element | null => {
    switch (kind) {
      case 'composer': return composer();
      case 'send': return first(all('button'), el => /^send message$/i.test(el.getAttribute('aria-label') ?? '') || el.classList.contains('send-button'));
      case 'new-chat': return first(all('a, button'), el => /^new chat$/i.test(named(el)) || el.getAttribute('data-test-id') === 'new-chat-button');
      case 'upload-menu': return upload();
      case 'upload-item': return first(menuItems(), el => /upload (files?|from computer)|^files?$/i.test(label(el)));
      case 'picker': return pickerButton();
      case 'thinking': return thinkingTrigger();
      case 'thinking-option': return levels().find(l => l.name.toLowerCase() === (name ?? '').toLowerCase())?.el ?? null;
      case 'option': return models().find(m => !m.locked && [m.name, m.title, m.subtitle].some(text => text.toLowerCase() === (name ?? '').toLowerCase()))?.el ?? null;
      case 'more': return moreFor(chatId);
      case 'menu-delete': return first(menuItems(), el => /^delete$/i.test(label(el)));
      case 'dialog-delete': return first([...(dialog()?.querySelectorAll('button') ?? [])], el => /^delete$/i.test(label(el)));
      case 'canvas': {
        // The last answer's Canvas chip opens its panel.
        const answers = [...document.querySelectorAll('model-response')];
        const chip = answers.at(-1)?.querySelector('immersive-entry-chip, [data-test-id*="immersive" i], [class*="immersive-entry"]') ?? null;
        return chip?.querySelector('button, [role="button"]') ?? chip;
      }
      // The Canvas tool picked in the prompt box shows as a chip with a deselect button.
      case 'canvas-off': return first(all('button'), el => /^(deselect|remove|turn off)\b.*\bcanvas\b/i.test(named(el)));
      default: return null;
    }
  };
  switch (action.op) {
    case 'type': {
      const box = composer();
      if (!box) return { ok: false, text: 'no composer' };
      box.focus();
      const selection = window.getSelection?.();
      if (selection) { selection.removeAllRanges(); const range = document.createRange(); range.selectNodeContents(box); selection.addRange(range); }
      const inserted = document.execCommand?.('insertText', false, action.text) ?? false;
      if (!inserted && !norm(box.textContent)) { box.textContent = action.text; box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: action.text })); }
      return { ok: true, text: inserted ? 'execCommand' : 'input event' };
    }
    case 'composer-text': return { ok: true, text: norm(composer()?.textContent) };
    case 'send': {
      const button = target('send') as HTMLElement | null;
      if (!button || button.getAttribute('aria-disabled') === 'true' || (button as HTMLButtonElement).disabled) return { ok: false, text: 'send button missing or disabled' };
      button.click();
      return { ok: true, text: 'clicked' };
    }
    case 'click': {
      const chatId = /\/app\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname)?.[1] ?? '';
      const el = target(action.kind, action.name, chatId) as HTMLElement | null;
      if (!el) return { ok: false, text: `no ${action.kind}` };
      el.click();
      return { ok: true, text: 'clicked' };
    }
    case 'point': {
      const chatId = /\/app\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname)?.[1] ?? '';
      const el = target(action.kind, action.name, chatId) as HTMLElement | null;
      if (!el) return { ok: false, text: `no ${action.kind}` };
      el.scrollIntoView?.({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { ok: true, text: 'found', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    }
    case 'picker-names': {
      const open = models().filter(m => !m.locked);
      return { ok: open.length > 0, text: open.map(m => m.name).join(', '), names: open.map(m => m.name), titles: open.map(m => m.title) };
    }
    case 'picker-current': {
      const button = pickerButton();
      const text = button ? named(button) : '';
      return { ok: !!button, text: /currently (.+)$/i.exec(text)?.[1]?.trim() ?? text };
    }
    case 'thinking-names': { const found = levels(); return { ok: found.length > 0, text: found.map(l => l.name).join(', '), names: found.map(l => l.name) }; }
    case 'thinking-current': { const found = levels(); return { ok: found.length > 0, text: found.find(l => l.checked)?.name ?? '', names: found.map(l => l.name) }; }
    case 'chat-menu': return { ok: !!moreFor(action.chatId), text: moreFor(action.chatId)?.getAttribute('aria-label') ?? '' };
    case 'chat-listed': return { ok: !!chatLink(action.chatId), text: '' };
    case 'escape': { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); return { ok: true, text: '' }; }
  }
}
