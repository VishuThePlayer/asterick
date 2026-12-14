/**
 * Page scripts for gemini.google.com. Each function is injected on its own (chrome.scripting), so it must not
 * use anything outside itself: every selector comes in as the `sel` argument (gemini-selectors.ts), and each function
 * carries its own small helpers. They drive the page from script (events, click(), MutationObserver); the
 * orchestrator falls back to real CDP input only where a script action is ignored.
 */
import type { Control, GeminiSelectors } from './gemini-selectors';

export type GeminiSample = {
  url: string; chatId: string;
  composer: boolean; loginNeeded: boolean;
  streaming: boolean; thinking: boolean;
  responses: number; textLength: number; text: string;
  attached: number; notice: string;
  /** Pictures Gemini made in the last answer, and whether a picture frame is there still waiting for its picture. */
  pictures: number; picturePending: boolean;
  /** Google is asking for a CAPTCHA ("unusual traffic"): a person has to solve it in the tab. */
  blocked: boolean;
  /** Canvas chips in the last answer, and whether its panel is still being written. */
  canvasChips: number; canvasBusy: boolean;
  /** A Deep Research plan waiting for "Start research" in the last answer. */
  plan: boolean;
  /** The text of a modal over the page (a promo or notice; Gemini's own Delete dialog is not counted). */
  dialog: string;
  /** Which response selector found the answers: Gemini's own element, a looser fallback, or none. */
  responseVia: 'primary' | 'fallback' | 'none';
  /** Whether the page has any Gemini control besides the prompt box (the model picker or New chat). */
  appShown: boolean;
  /** The last answer's action row (copy, rate) is there: Gemini shows it once an answer is finished. */
  actions: boolean;
};
export type WatchReason = 'done' | 'timeout' | 'notice' | 'login' | 'empty' | 'words' | 'no_picture';
/** `markAt`: when a picture request last showed a drawing mark (the picture frame, Stop or thinking), 0 for never. */
export type WatchOutcome = { done: boolean; reason: WatchReason; sample: GeminiSample; sawIndicator: boolean; sawText: boolean; firstTextAt?: number; markAt?: number };

/**
 * Without `timeoutMs` (0): what the page shows right now. With it: resolves when an answer after `baseline` responses
 * is finished: nothing streaming, thinking or writing a Canvas, and the text unchanged for `quietMs` (with
 * `wantPicture`, a picture is there). Also ends on an error notice, a login, an answer that stays empty for `emptyMs`
 * (`empty`), or, when a picture was wanted, words and no picture frame for 15 s (`words`). With `drawSince` (the
 * clock time of a picture request's send): no drawing mark and no picture 45 s after it, or the mark gone 15 s with no
 * picture, is `no_picture` (`markBefore` carries the last mark of an earlier round). Watches with a MutationObserver and
 * a slow tick, so it never needs screenshots.
 */
export function geminiWatch(baseline: number, timeoutMs: number, quietMs: number, wantPicture: boolean, sel: GeminiSelectors, emptyMs = 10_000, actionQuietMs = 0, indicatorBefore = false, drawSince = 0, markBefore = 0): GeminiSample & Promise<WatchOutcome> {
  const geminiSample = (): GeminiSample => {
    // A page without layout (a test document) shows everything; a real one hides what has no size.
    const laidOut = document.documentElement.getBoundingClientRect().width > 0;
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); return !laidOut || (r.width > 0 && r.height > 0); };
    const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
    const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
    const named = (el: Element) => norm(el.getAttribute('aria-label')) || label(el);
    const pick = (name: Control, root: ParentNode = document) => {
      const list = sel[name] ?? [];
      for (let index = 0; index < list.length; index += 1) {
        const candidate = list[index]!;
        let found: Element[] = [];
        try { found = [...root.querySelectorAll(candidate.css)]; } catch { continue; }
        if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
        if (found.length) return { els: found, index };
      }
      return { els: [] as Element[], index: -1 };
    };
    const composer = pick('composer').els[0] ?? null;
    const responses = pick('response');
    const list = responses.els;
    const last = list.at(-1) ?? null;
    const body = (last && pick('response-body', last).els[0]) ?? last;
    const text = norm(body?.textContent);
    const streaming = pick('stop').els.some(visible);
    const thinking = !!last && pick('thinking-mark', last).els.length > 0;
    const notice = norm(pick('notice').els.map(el => el.textContent).join(' '));
    const loginNeeded = location.hostname === 'accounts.google.com' || (!composer && pick('login-link').els.length > 0);
    const attached = pick('attachment').els.length;
    const pictures = last ? pick('picture', last).els.length : 0;
    const picturePending = !!last && pick('picture-pending', last).els.some(el => !el.querySelector('img'));
    const blocked = /unusual traffic|not a robot/i.test(document.body?.innerText ?? document.body?.textContent ?? '') && !composer || pick('captcha').els.length > 0;
    const chips = last ? pick('canvas-chip', last).els.filter((el, _, all) => !all.some(other => other !== el && other.contains(el))) : [];
    /** The open Canvas panel: a known panel tag, else the nearest ancestor of the "Canvas editor" area holding its buttons. */
    const panelOf = (): Element | null => {
      const matched = pick('canvas-panel').els[0] ?? null;
      const anchor = pick('canvas-anchor').els[0] ?? null;
      if (!anchor || matched?.contains(anchor)) return matched;
      for (let at: Element | null = anchor.parentElement, up = 0; at && up < 6 && !pick('response', at).els.length; at = at.parentElement, up += 1) {
        if ([...at.querySelectorAll('button')].some(b => /^(close|export|share)\b/i.test(norm(b.getAttribute('aria-label')) || norm(b.textContent)))) return at;
      }
      return anchor.parentElement ?? anchor;
    };
    const panel = panelOf();
    // Words of an element with its parts kept apart ("Snake game" "Generating"), as textContent runs them together.
    const words = (el: Element) => [...el.querySelectorAll('*')].filter(child => !child.children.length).map(child => norm(child.textContent)).filter(Boolean).join(' ') || norm(el.textContent);
    const chipBusy = chips.some(chip => /\b(generating|creating|writing|loading)\b/i.test(words(chip)) || chip.getAttribute('aria-busy') === 'true');
    const canvasBusy = chipBusy || (!!panel && pick('canvas-busy', panel).els.some(visible));
    const plan = !!last && pick('research-plan', last).els.length > 0;
    const dialog = norm(pick('dialog').els.filter(visible).map(el => el.textContent ?? '').filter(words => !/delete chat/i.test(words)).join(' ')).slice(0, 300);
    const appShown = pick('picker').els.length > 0 || pick('new-chat').els.length > 0;
    const turn = last ? (last.closest('.conversation-container') ?? last) : null;
    const actions = !!turn && pick('answer-actions', turn).els.length > 0;
    return {
      blocked, pictures, picturePending, url: location.href, chatId: /\/app\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname)?.[1] ?? '', composer: !!composer, loginNeeded, streaming, thinking,
      responses: list.length, textLength: text.length, text: text.slice(0, 400), attached, notice, canvasChips: chips.length, canvasBusy, plan, dialog,
      responseVia: responses.index === 0 ? 'primary' : responses.index > 0 ? 'fallback' : 'none', appShown, actions,
    };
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
    // Whether the new answer ever had words (an empty answer that had some is not retried).
    let sawText = false;
    // When the new answer's first words showed (the clock time), for the request's timings.
    let firstTextAt = 0;
    // When a picture request last showed a drawing mark (its frame, Stop, or the thinking mark).
    let markAt = markBefore;
    const finish = (reason: WatchReason, sample: GeminiSample) => {
      observer?.disconnect();
      if (timer) clearTimeout(timer);
      resolve({ done: reason === 'done', reason, sample, sawIndicator, sawText, firstTextAt, markAt });
    };
    const check = () => {
      timer = null;
      const sample = geminiSample();
      if (sample.streaming || sample.thinking) sawIndicator = true;
      const drawing = sample.picturePending || sample.streaming || sample.thinking;
      if (wantPicture && drawing) markAt = Date.now();
      // The picture stall rule (polish 4.6 for pictures): no mark at all for 45 s, or the mark gone for 15 s, and no picture.
      if (wantPicture && drawSince > 0 && sample.pictures === 0 && !drawing && (markAt ? Date.now() - markAt >= 15_000 : Date.now() - drawSince >= 45_000)) return finish('no_picture', sample);
      if (sample.responses > baseline && sample.textLength > 0) { sawText = true; firstTextAt ||= Date.now(); }
      if (sample.loginNeeded) return finish('login', sample);
      const answered = sample.responses > baseline;
      // A Canvas still being written, or a picture frame still waiting for its picture, is not an end.
      const busy = sample.streaming || sample.thinking || sample.canvasBusy || (wantPicture && sample.picturePending && sample.pictures === 0);
      const content = sample.textLength > 0 || sample.pictures > 0 || sample.canvasChips > 0 || sample.plan;
      if (sample.textLength !== lastLength || busy) { lastLength = sample.textLength; stableSince = Date.now(); }
      const quiet = Date.now() - stableSince;
      if (answered && !busy) {
        const ready = wantPicture ? sample.pictures > 0 : content;
        // Two positive signals: the stop button (or thinking mark) was seen and is gone, and the action row is there.
        if (ready && actionQuietMs > 0 && sample.actions && (sawIndicator || indicatorBefore) && quiet >= actionQuietMs) return finish('done', sample);
        if (ready && quiet >= quietMs) return finish('done', sample);
        if (wantPicture && sample.pictures === 0 && !sample.picturePending && sample.textLength > 0 && quiet >= Math.max(quietMs, 15_000)) return finish('words', sample);
        if (!content && quiet >= emptyMs) return finish('empty', sample);
      }
      if (!answered && !sample.streaming && sample.notice && Date.now() - startedAt > 1_500) return finish('notice', sample);
      if (Date.now() - startedAt > timeoutMs) return finish('timeout', sample);
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, 400);
    };
    if (typeof MutationObserver !== 'undefined') { observer = new MutationObserver(() => { if (!timer) check(); }); observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'aria-busy'] }); }
    check();
  }) as never;
}

/** What the page shows right now, for tests and callers that only look. */
export const geminiSample = (sel: GeminiSelectors): GeminiSample => geminiWatch(0, 0, 0, false, sel);

/** A source Gemini grounded its answer on: the link under a footnote or in the sources panel. */
export type GeminiSource = { title: string; url: string };
/** `thinking`: Gemini shows its thinking mark; `sources`: the links its answer cites, unique by address, at most 12. */
/** `sourcesVia`: the sources came from Gemini's own holders, or (none there) from the links in the answer's text. */
export type GeminiReading = { text: string; images: string[]; stopped: boolean; plan: boolean; video: number; audio: number; responseVia: 'primary' | 'fallback' | 'none'; responses?: number; thinking?: boolean; sources?: GeminiSource[]; sourcesVia?: 'holder' | 'links' };

/**
 * The last answer as markdown, and the addresses of the pictures in it. With `scope` "canvas-doc", the open Canvas
 * panel's document is walked the same way instead (a text Canvas becomes markdown, not flat text).
 */
export function geminiRead(sel: GeminiSelectors, scope: 'answer' | 'canvas-doc' = 'answer'): GeminiReading {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const pick = (name: Control, root: ParentNode = document) => {
    const list = sel[name] ?? [];
    for (let index = 0; index < list.length; index += 1) {
      const candidate = list[index]!;
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(norm(el.getAttribute('aria-label')) || norm(el.textContent))); }
      if (found.length) return { els: found, index };
    }
    return { els: [] as Element[], index: -1 };
  };
  /** The open Canvas panel: a known panel tag, else the nearest ancestor of the "Canvas editor" area holding its buttons. */
  const panelOf = (): Element | null => {
    const matched = pick('canvas-panel').els[0] ?? null;
    const anchor = pick('canvas-anchor').els[0] ?? null;
    if (!anchor || matched?.contains(anchor)) return matched;
    for (let at: Element | null = anchor.parentElement, up = 0; at && up < 6 && !pick('response', at).els.length; at = at.parentElement, up += 1) {
      if ([...at.querySelectorAll('button')].some(b => /^(close|export|share)\b/i.test(norm(b.getAttribute('aria-label')) || norm(b.textContent)))) return at;
    }
    return anchor.parentElement ?? anchor;
  };
  const responses = pick('response');
  const responseVia = responses.index === 0 ? 'primary' : responses.index > 0 ? 'fallback' : 'none';
  const nothing: GeminiReading = { text: '', images: [], stopped: false, plan: false, video: 0, audio: 0, responseVia, responses: responses.els.length };
  let last: Element | null;
  let body: Element | null;
  if (scope === 'canvas-doc') {
    const panel = panelOf();
    last = panel;
    body = panel ? (pick('canvas-doc', panel).els[0] ?? null) : null;
    if (!body) return nothing;
  } else {
    last = responses.els.at(-1) ?? null;
    if (!last) return nothing;
    body = pick('response-body', last).els[0] ?? last;
  }
  // An answer Gemini stopped or broke off says so in the response itself.
  const stopped = scope === 'answer' && (pick('response-error', last!).els.length > 0 || /(you stopped this response|response was stopped|something went wrong|an error occurred)/i.test(last!.textContent ?? ''));
  const walk = (node: Node, listDepth: number): string => {
    if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (el.getAttribute('role') === 'tooltip') return '';
    if (['script', 'style', 'button', 'mat-icon', 'svg', 'img', 'source-footnote', 'sources-carousel-inline', 'elicitations', 'generated-image', 'immersive-entry-chip', 'deep-research-confirmation-widget'].includes(tag)) return '';
    const kids = () => [...el.childNodes].map(child => walk(child, listDepth)).join('');
    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return `\n\n${'#'.repeat(Number(tag[1]))} ${kids().trim()}\n\n`;
      case 'p': return `\n\n${kids().trim()}\n\n`;
      case 'br': return '\n';
      case 'hr': return '\n\n---\n\n';
      case 'strong': case 'b': return `**${kids().trim()}**`;
      case 'em': case 'i': return `*${kids().trim()}*`;
      case 'a': { const href = el.getAttribute('href'); const text = kids().trim(); return href && text ? `[${text}](${href})` : text; }
      case 'code': return el.closest('pre') ? (el.textContent ?? '') : `\`${el.textContent ?? ''}\``;
      case 'pre': { const code = el.querySelector('code'); const lang = /language-([\w+-]+)/.exec(code?.className ?? '')?.[1] ?? el.closest('code-block')?.querySelector('.code-block-decoration span')?.textContent?.trim().toLowerCase() ?? ''; return `\n\n\`\`\`${lang}\n${(code ?? el).textContent?.replace(/\n$/, '') ?? ''}\n\`\`\`\n\n`; }
      // Only the code itself: the header that names the language ("JavaScript") and its buttons are not text. The pre case reads the language from there.
      case 'code-block': { const pres = [...el.querySelectorAll('pre')]; return pres.length ? pres.map(pre => walk(pre, listDepth)).join('') : kids(); }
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
  if (scope === 'canvas-doc') return { ...nothing, text };
  const images = [...last!.querySelectorAll('img')]
    // Gemini puts a made picture in <generated-image> (the picture is inside a button there); anything else must be a real picture, not a control.
    .filter(img => /^(https?:|blob:|data:image)/.test(img.getAttribute('src') ?? '') && (img.closest('generated-image, single-image') || (!img.closest('button') && !/avatar|logo|icon/i.test(`${img.className} ${img.alt}`) && (img.naturalWidth || 256) >= 128)))
    .map(img => img.getAttribute('src') as string);
  // Gemini's own grounding: the links under its footnotes and carousels, and in the answer's sources panel (every
  // `sources` candidate that matches). Kept out of the text. None there: external links in the answer body stand in.
  const seen = new Set<string>();
  const sources: GeminiSource[] = [];
  const holders: Element[] = [];
  for (const candidate of sel.sources ?? []) { try { holders.push(...last!.querySelectorAll(candidate.css)); } catch { /* a bad candidate is skipped */ } }
  const add = (link: Element, external: boolean) => {
    const url = link.getAttribute('href') ?? '';
    if (!/^https?:\/\//i.test(url) || seen.has(url) || sources.length >= 12) return;
    let host = '';
    try { const parsed = new URL(url); host = parsed.hostname.toLowerCase(); if (external && (host === location.hostname || host === 'accounts.google.com' || (/(^|\.)google\.[a-z.]+$/.test(host) && /^\/(search|url)\b/.test(parsed.pathname)))) return; } catch { return; }
    seen.add(url);
    const title = norm(link.getAttribute('aria-label')) || norm(link.textContent) || host || url;
    sources.push({ title: title.slice(0, 200), url });
  };
  for (const link of holders.flatMap(holder => [...holder.querySelectorAll('a[href]')])) add(link, false);
  const sourcesVia: 'holder' | 'links' | 'none' = sources.length ? 'holder' : 'none';
  if (!sources.length) for (const link of [...body!.querySelectorAll('a[href]')]) if (!link.closest('button')) add(link, true);
  const thinking = pick('thinking-mark').els.length > 0;
  return { text, images: [...new Set(images)], stopped, plan: pick('research-plan', last!).els.length > 0, video: pick('video', last!).els.length, audio: pick('audio', last!).els.length, responseVia, responses: responses.els.length, thinking, ...(sources.length ? { sources, sourcesVia: sourcesVia === 'none' ? 'links' : sourcesVia } : {}) };
}

/** A file of a Canvas artifact: its name (from the panel or the title), language and code. */
export type CanvasFile = { path: string; language: string; code: string };
/**
 * Gemini's Canvas (its "immersive" side panel) for the last answer, as the DOM shows it. `found` when the answer has a
 * Canvas chip or the panel is open; `open` when the panel is there to read. `partial` when only the editor's visible
 * lines could be read. `hint` is the first lines on screen (to pick the right editor model), `kind` what the panel holds.
 */
export type GeminiCanvas = { found: boolean; open: boolean; title: string; files: CanvasFile[]; partial: boolean; busy: boolean; kind: 'code' | 'document' | ''; hint: string[]; copy: boolean; chips: Array<{ title: string; kind: 'code' | 'document' | '' }> };

/** Reads the Canvas of the last answer from the page. Self-contained, like every injected function. */
export function geminiCanvas(sel: GeminiSelectors): GeminiCanvas {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const pick = (name: Control, root: ParentNode = document) => {
    for (const candidate of sel[name] ?? []) {
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(norm(el.getAttribute('aria-label')) || norm(el.textContent))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const outermost = (list: Element[]) => list.filter((el, _, all) => !all.some(other => other !== el && other.contains(el)));
  const last = pick('response').at(-1) ?? null;
  const chipEls = last ? outermost(pick('canvas-chip', last)) : [];
  /** The open Canvas panel: a known panel tag, else the nearest ancestor of the "Canvas editor" area holding its buttons. */
  const panelOf = (): Element | null => {
    const matched = pick('canvas-panel')[0] ?? null;
    const anchor = pick('canvas-anchor')[0] ?? null;
    if (!anchor || matched?.contains(anchor)) return matched;
    for (let at: Element | null = anchor.parentElement, up = 0; at && up < 6 && !pick('response', at).length; at = at.parentElement, up += 1) {
      if ([...at.querySelectorAll('button')].some(b => /^(close|export|share)\b/i.test(norm(b.getAttribute('aria-label')) || norm(b.textContent)))) return at;
    }
    return anchor.parentElement ?? anchor;
  };
  const panel = panelOf();
  // A title's own words: the panel's header also holds its buttons (Export, Share ...), whose text would run on ("x.txtExport").
  const BUTTON_WORDS = /\s*(Export|Share|Copy prompt|Copy|Close|Fullscreen|Full screen|Expand|Edit|Changes saved|Saved|Previous version|Next version|More options)$/;
  const plain = (el: Element) => {
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll('button, [role="button"], [role="tooltip"], mat-icon, .mat-icon, svg').forEach(part => part.remove());
    let text = norm(clone.textContent);
    for (let next = text.replace(BUTTON_WORDS, '').trim(); next && next !== text; next = text.replace(BUTTON_WORDS, '').trim()) text = next;
    return text;
  };
  const titleIn = (root: Element | null) => (root ? pick('canvas-title', root).map(plain).find(Boolean) ?? '' : '');
  const kindOf = (words: string): 'code' | 'document' | '' => /\b(code|app|html|jsx|tsx|react|component|page|game|script)\b/i.test(words) ? 'code' : /\b(document|doc|essay|report|article|story|plan|letter)\b/i.test(words) ? 'document' : '';
  // Words of an element with its parts kept apart ("HelloAnimated" "Code"), as textContent runs them together.
  const words = (el: Element) => [...el.querySelectorAll('*')].filter(child => !child.children.length && !/^(mat-icon|svg|button)$/i.test(child.tagName)).map(child => norm(child.textContent)).filter(Boolean).join(' ') || norm(el.textContent);
  const chips = chipEls.map(chip => ({ title: titleIn(chip) || words(chip), kind: kindOf(words(chip)) }));
  const title = titleIn(panel) || chips[0]?.title || '';
  const extOf = (lang: string) => ({ javascript: 'js', jsx: 'jsx', typescript: 'ts', tsx: 'tsx', python: 'py', html: 'html', css: 'css', json: 'json', markdown: 'md', rust: 'rs', shell: 'sh', bash: 'sh', svg: 'svg', xml: 'xml' } as Record<string, string>)[lang] ?? '';
  const langOf = (el: Element | null, name: string) => {
    const mode = el?.closest('[data-mode-id]')?.getAttribute('data-mode-id') ?? el?.querySelector('[data-mode-id]')?.getAttribute('data-mode-id') ?? '';
    const cls = /language-([\w+-]+)/.exec(el?.className?.toString?.() ?? '')?.[1] ?? '';
    const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
    return (mode || cls || ext).toLowerCase();
  };
  // A title that is a file name ("x.txt", "app.py") names the file as it is.
  const fileTitle = /^[^\s/\\]+\.[a-z0-9]{1,8}$/i.test(title) ? title : '';
  const nameOf = (tab: string, lang: string) => {
    if (/\.[a-z0-9]+$/i.test(tab)) return tab;
    if (!tab && fileTitle) return fileTitle;
    const base = (tab || title || 'canvas').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'canvas';
    return `${base}.${extOf(lang) || (lang && lang.length <= 5 ? lang : 'txt')}`;
  };
  const files: CanvasFile[] = [];
  let partial = false;
  let kind: GeminiCanvas['kind'] = '';
  const hint: string[] = [];
  const laidOut = document.documentElement.getBoundingClientRect().width > 0;
  const visible = (el: Element) => { const r = el.getBoundingClientRect(); return !laidOut || (r.width > 0 && r.height > 0); };
  const busy = !!panel && pick('canvas-busy', panel).some(visible);
  const copy = !!panel && pick('canvas-copy', panel).length > 0;
  if (panel) {
    const tab = norm([...panel.querySelectorAll('[role="tab"][aria-selected="true"], [role="tab"].active, .tab.active')].map(el => el.textContent).find(text => norm(text) && !/^(code|preview)$/i.test(norm(text))));
    const editors = outermost(pick('canvas-editor', panel));
    if (editors.length) kind = 'code';
    for (const editor of editors) {
      const area = editor.querySelector('textarea') as HTMLTextAreaElement | null;
      const lines = [...editor.querySelectorAll('.view-lines .view-line')];
      let code = '';
      const top = (el: Element) => Number.parseFloat((el as HTMLElement).style?.top ?? '') || 0;
      const sorted = lines.sort((a, b) => top(a) - top(b)).map(line => (line.textContent ?? '').replace(/ /g, ' '));
      if (!hint.length) hint.push(...sorted.map(line => line.trim()).filter(Boolean).slice(0, 3));
      if (area?.value && area.value.split('\n').length > lines.length) code = area.value;
      else if (lines.length) {
        code = sorted.join('\n');
        // The editor draws only the lines in view: a long file is cut unless its first line is drawn and nothing scrolls.
        const first = norm(editor.querySelector('.line-numbers')?.textContent);
        if ((first && first !== '1') || editor.querySelector('.scrollbar.vertical .slider')) partial = true;
      } else code = editor.textContent ?? '';
      if (!code.trim()) continue;
      const lang = langOf(editor, tab);
      files.push({ path: nameOf(editors.length > 1 ? '' : tab, lang), language: lang, code: code.replace(/\s+$/, '') });
    }
    // A rich-text document with prose around its code blocks is a document (its blocks become fenced code); one that is
    // only code blocks is code.
    const doc = editors.length ? null : pick('canvas-doc', panel)[0] ?? null;
    const prose = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('pre, button, [role="tooltip"]').forEach(part => part.remove()); return norm(clone.textContent); };
    const isDocument = !!doc && (!doc.querySelector('pre') || prose(doc) !== '');
    if (!files.length && !isDocument) {
      for (const pre of panel.querySelectorAll('pre')) {
        const code = (pre.querySelector('code') ?? pre).textContent ?? '';
        if (!code.trim()) continue;
        kind = 'code';
        const lang = langOf(pre.querySelector('code') ?? pre, tab);
        files.push({ path: nameOf(tab, lang), language: lang, code: code.replace(/\s+$/, '') });
      }
    }
    if (!files.length && !editors.length) {
      // A document Canvas: its text, as markdown (the orchestrator walks it with geminiRead for real markdown).
      // Its tooltip ("Edit directly or with Gemini ...") and buttons are not its text.
      const bare = doc?.querySelector('[role="tooltip"], button') ? (() => { const clone = doc.cloneNode(true) as Element; clone.querySelectorAll('[role="tooltip"], button').forEach(part => part.remove()); return clone; })() : doc;
      const text = (bare ? (bare as HTMLElement).innerText ?? bare.textContent ?? '' : '').trim();
      if (doc) kind = 'document';
      const ext = /\.([a-z0-9]+)$/i.exec(fileTitle)?.[1]?.toLowerCase() ?? '';
      if (text) files.push({ path: nameOf(tab, 'md'), language: !ext || /^(md|markdown)$/.test(ext) ? 'markdown' : ext === 'txt' ? 'text' : langOf(null, fileTitle), code: text });
    }
  }
  return { found: !!(chipEls.length || panel), open: !!panel, title, files, partial, busy, kind, hint, copy, chips };
}

/**
 * The Canvas editor's whole files, from Monaco's models in the page's own world (none when Gemini keeps them hidden).
 * With `hint` (the first lines on screen), only the models holding those lines: several panels opened one after the
 * other leave several models behind.
 */
export function geminiCanvasModels(hint: string[] = []): CanvasFile[] {
  type Model = { uri?: { path?: string }; getLanguageId?: () => string; getValue?: () => string; isDisposed?: () => boolean };
  const monaco = (globalThis as { monaco?: { editor?: { getModels?: () => Model[] } } }).monaco;
  try {
    const all = (monaco?.editor?.getModels?.() ?? [])
      .filter(model => !model.isDisposed?.())
      .map(model => ({ path: (model.uri?.path ?? '').split('/').pop() ?? '', language: model.getLanguageId?.() ?? '', code: model.getValue?.() ?? '' }))
      .filter(file => file.code.trim() !== '');
    const wanted = hint.map(line => line.trim()).filter(Boolean);
    if (!wanted.length) return all;
    const matching = all.filter(file => wanted.every(line => file.code.includes(line)));
    return matching.length ? matching : all.length === 1 ? all : [];
  } catch { return []; }
}

/**
 * Reads the open Canvas through its own Copy button, in the page's world: `navigator.clipboard.writeText` / `write`
 * (and a `document.execCommand('copy')`) are wrapped for this one click, the string is taken, and the real functions
 * are put back. The user's clipboard is never written.
 */
export async function geminiCanvasCopy(sel: GeminiSelectors): Promise<{ ok: boolean; text: string; reason: string }> {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const pick = (name: Control, root: ParentNode = document) => {
    for (const candidate of sel[name] ?? []) {
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(norm(el.getAttribute('aria-label')) || norm(el.textContent))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  /** The open Canvas panel: a known panel tag, else the nearest ancestor of the "Canvas editor" area holding its buttons. */
  const panelOf = (): Element | null => {
    const matched = pick('canvas-panel')[0] ?? null;
    const anchor = pick('canvas-anchor')[0] ?? null;
    if (!anchor || matched?.contains(anchor)) return matched;
    for (let at: Element | null = anchor.parentElement, up = 0; at && up < 6 && !pick('response', at).length; at = at.parentElement, up += 1) {
      if ([...at.querySelectorAll('button')].some(b => /^(close|export|share)\b/i.test(norm(b.getAttribute('aria-label')) || norm(b.textContent)))) return at;
    }
    return anchor.parentElement ?? anchor;
  };
  const panel = panelOf();
  if (!panel) return { ok: false, text: '', reason: 'no-panel' };
  const button = pick('canvas-copy', panel)[0] as HTMLElement | undefined;
  if (!button) return { ok: false, text: '', reason: 'no-copy-button' };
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
        for (const item of items ?? []) {
          if (item.types?.includes('text/plain') && item.getType) { take(await (await item.getType('text/plain')).text()); return; }
        }
        take('');
      };
    }
    if (exec) (document as { execCommand: (command: string, ...rest: unknown[]) => boolean }).execCommand = (command: string, ...rest: unknown[]) => {
      if (/^copy$/i.test(command)) { take(window.getSelection?.()?.toString() ?? ''); return true; }
      return exec.call(document, command, ...rest as [boolean?, string?]);
    };
    button.click();
    const text = await Promise.race([taken, new Promise<null>(resolve => setTimeout(() => resolve(null), 3_000))]);
    if (text === null) return { ok: false, text: '', reason: 'copy-not-called' };
    return { ok: text.trim().length > 0, text, reason: text.trim() ? '' : 'copy-empty' };
  } finally {
    if (clip && before && owned) {
      if (owned.writeText) clip.writeText = before.writeText; else delete clip.writeText;
      if (owned.write) clip.write = before.write; else delete clip.write;
    }
    if (exec) (document as { execCommand: unknown }).execCommand = exec;
  }
}

/**
 * Reads the open Canvas editor by scrolling it and collecting lines by their offset (the editor draws only the lines in
 * view). Slow and fragile, so last: `complete` only when the lines run 1..N with no gap and further scrolling adds none.
 */
export async function geminiCanvasScroll(sel: GeminiSelectors): Promise<{ ok: boolean; code: string; lines: number; complete: boolean; language: string }> {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const pick = (name: Control, root: ParentNode = document) => {
    for (const candidate of sel[name] ?? []) {
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(norm(el.getAttribute('aria-label')) || norm(el.textContent))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const none = { ok: false, code: '', lines: 0, complete: false, language: '' };
  /** The open Canvas panel: a known panel tag, else the nearest ancestor of the "Canvas editor" area holding its buttons. */
  const panelOf = (): Element | null => {
    const matched = pick('canvas-panel')[0] ?? null;
    const anchor = pick('canvas-anchor')[0] ?? null;
    if (!anchor || matched?.contains(anchor)) return matched;
    for (let at: Element | null = anchor.parentElement, up = 0; at && up < 6 && !pick('response', at).length; at = at.parentElement, up += 1) {
      if ([...at.querySelectorAll('button')].some(b => /^(close|export|share)\b/i.test(norm(b.getAttribute('aria-label')) || norm(b.textContent)))) return at;
    }
    return anchor.parentElement ?? anchor;
  };
  const panel = panelOf();
  const editor = panel ? pick('canvas-editor', panel)[0] : undefined;
  if (!editor) return none;
  const language = (editor.closest('[data-mode-id]')?.getAttribute('data-mode-id') ?? editor.querySelector('[data-mode-id]')?.getAttribute('data-mode-id') ?? '').toLowerCase();
  const target = (editor.querySelector('.monaco-scrollable-element') ?? editor) as HTMLElement;
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const got = new Map<number, string>();
  const collect = () => {
    let added = 0;
    for (const line of editor.querySelectorAll('.view-lines .view-line')) {
      const style = (line as HTMLElement).style;
      const top = Number.parseFloat(style?.top ?? '');
      const height = Number.parseFloat(style?.height ?? '') || Number.parseFloat((line.parentElement as HTMLElement | null)?.style?.lineHeight ?? '') || 19;
      const number = Number.isFinite(top) ? Math.round(top / height) + 1 : NaN;
      if (!Number.isFinite(number) || number < 1) continue;
      if (!got.has(number)) added += 1;
      got.set(number, (line.textContent ?? '').replace(/ /g, ' '));
    }
    return added;
  };
  const wheel = (deltaY: number) => {
    const event = typeof WheelEvent === 'function' ? new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }) : Object.assign(new Event('wheel', { bubbles: true, cancelable: true }), { deltaY });
    target.dispatchEvent(event);
    if (target.scrollHeight > target.clientHeight) target.scrollTop += deltaY;
  };
  collect();
  const step = Math.max(200, (target.clientHeight || 400) * 0.8);
  let still = 0;
  for (let turn = 0; turn < 600 && still < 3; turn += 1) {
    wheel(step);
    await wait(60);
    still = collect() ? 0 : still + 1;
  }
  wheel(-1e7);
  const numbers = [...got.keys()].sort((a, b) => a - b);
  const count = numbers.at(-1) ?? 0;
  const gapless = numbers.length === count && numbers[0] === 1;
  const code = Array.from({ length: count }, (_, index) => got.get(index + 1) ?? '').join('\n').replace(/\s+$/, '');
  return { ok: code.trim().length > 0, code, lines: count, complete: gapless && still >= 3, language };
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

export type GeminiHealth = { controls: Record<string, string>; missing: string[]; required_missing: string[]; url: string };

/**
 * Which candidate of each control matches on the page now, read only: nothing is typed, clicked or sent. Controls that
 * show only while answering are "not-shown" when absent; one an idle page must have is "missing".
 */
export function geminiHealth(sel: GeminiSelectors, idle: string[], required: string[]): GeminiHealth {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const controls: Record<string, string> = {};
  for (const [name, list] of Object.entries(sel)) {
    let via = '';
    for (const candidate of list) {
      let found: Element[] = [];
      try { found = [...document.querySelectorAll(candidate.css)]; } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(norm(el.getAttribute('aria-label')) || norm(el.textContent))); }
      if (found.length) { via = candidate.name ? `${candidate.css} ~ /${candidate.name}/` : candidate.css; break; }
    }
    controls[name] = via || (idle.includes(name) ? 'missing' : 'not-shown');
  }
  // The send button may only appear once something is typed: with an empty prompt box its absence proves nothing.
  if (controls.send === 'missing' && controls.composer !== 'missing') {
    const box = document.querySelector(controls.composer?.split(' ~ ')[0] ?? 'body');
    if (!norm(box?.textContent)) controls.send = 'not-shown';
  }
  const missing = Object.keys(controls).filter(name => controls[name] === 'missing');
  return { controls, missing, required_missing: missing.filter(name => required.includes(name)), url: location.href };
}

export type ClickKind = 'upload-menu' | 'upload-item' | 'picker' | 'more' | 'menu-delete' | 'dialog-delete' | 'option' | 'new-chat' | 'thinking' | 'thinking-option' | 'canvas' | 'canvas-off' | 'canvas-close' | 'canvas-code-tab' | 'tool-off' | 'tools-menu' | 'tool-item' | 'temp-toggle' | 'sidebar-toggle' | 'mode-chat';
type Op = { op: 'type'; text: string } | { op: 'composer-clear' } | { op: 'send' } | { op: 'click'; kind: ClickKind; name?: string } | { op: 'point'; kind: ClickKind | 'composer' | 'send'; name?: string } | { op: 'composer-text' } | { op: 'picker-names' } | { op: 'picker-current' } | { op: 'chat-menu'; chatId: string } | { op: 'chat-listed'; chatId: string } | { op: 'thinking-names' } | { op: 'thinking-current' } | { op: 'escape' } | { op: 'tool-chips' } | { op: 'account' } | { op: 'temp-state' } | { op: 'first-turn' } | { op: 'sidebar-state' } | { op: 'prepare' } | { op: 'mode-state' };
/** What a fresh new-chat page shows, read in one page call (`prepare`) instead of one call per control. */
export type GeminiPrepared = { label: string; temp: string; account: string; tools: string[]; dialog: boolean; composer: boolean; blocked: boolean; mode: 'chat' | 'task' | 'absent' };
export type GeminiActResult = { ok: boolean; text: string; x?: number; y?: number; names?: string[]; titles?: string[]; prepare?: GeminiPrepared };

/** One small action on the page. `click` presses from script; `point` says where a real click would land. */
export function geminiAct(action: Op, sel: GeminiSelectors): GeminiActResult {
  const norm = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const laidOut = document.documentElement.getBoundingClientRect().width > 0;
  const shown = (el: Element) => { const r = el.getBoundingClientRect(); return !laidOut || (r.width > 0 && r.height > 0); };
  /** Text of a control without its icon ligature ("delete" inside a mat-icon). */
  const label = (el: Element) => { const clone = el.cloneNode(true) as Element; clone.querySelectorAll('mat-icon, .mat-icon, svg').forEach(icon => icon.remove()); return norm(clone.textContent); };
  const named = (el: Element) => norm(el.getAttribute('aria-label')) || label(el);
  const pick = (name: Control, root: ParentNode = document) => {
    for (const candidate of sel[name] ?? []) {
      let found: Element[] = [];
      try { found = [...root.querySelectorAll(candidate.css)].filter(shown); } catch { continue; }
      if (candidate.name) { const test = new RegExp(candidate.name, 'i'); found = found.filter(el => test.test(named(el))); }
      if (found.length) return found;
    }
    return [] as Element[];
  };
  const all = (selector: string) => [...document.querySelectorAll(selector)].filter(shown);
  const composer = () => (pick('composer')[0] ?? null) as HTMLElement | null;
  const menuItems = () => pick('menu-item');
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
  const models = () => pick('model-item').filter(el => !isLevel(el)).map(el => {
    const leaves = [...el.querySelectorAll('*')].filter(child => !child.children.length);
    const icon = (child: Element) => /^(mat-icon|svg)$/i.test(child.tagName) || /icon|symbol/i.test(child.className?.toString?.() ?? '');
    const lines = leaves.filter(child => !icon(child)).map(child => norm(child.textContent)).filter(Boolean);
    const [title = '', subtitle = ''] = lines.length ? lines : [titleOf(el)];
    const name = /^\d+(\.\d+)*\s+(\S.*)$/.exec(subtitle)?.[2] ?? title;
    const locked = leaves.some(child => icon(child) && /^lock/i.test(`${norm(child.textContent)} ${child.getAttribute('data-mat-icon-name') ?? ''}`.trim()));
    return { el, title, subtitle, name, locked };
  });
  /** The "Thinking level" entry at the bottom of the model picker (it exists for some models only). */
  const thinkingTrigger = () => pick('thinking-item')[0] ?? null;
  /** The levels of its submenu, with the one that is ticked. */
  const levels = () => all('[role="menuitemradio"], [role="menuitem"], [role="option"], gem-menu-item').filter(isLevel).filter((el, _, list) => !list.some(other => other !== el && el.contains(other))).map(el => ({ el, name: levelName(el), checked: el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true' || !!el.querySelector('[class*="check"], [data-mat-icon-name="check"]') || [...el.querySelectorAll('mat-icon, .mat-icon')].some(icon => /^check/i.test(norm(icon.textContent))) }));
  const pickerButton = () => pick('picker')[0] ?? null;
  /** Gemini's own "Delete chat?" confirm, told apart from any other dialog by its text. */
  const dialog = () => all('[role="dialog"], [role="alertdialog"], mat-dialog-container').find(el => /delete (this )?(chat|conversation)/i.test(el.textContent ?? '')) ?? null;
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
  /** The prompt box's picked tools, by the name their deselect button gives ("Deselect Deep Research" -> "Deep Research"). */
  // "Turn off temporary chat" (the Temporary toggle while on) reads like a chip's deselect button, but is not a tool.
  const toolChips = () => pick('tool-chip').filter(el => !/temporary chat/i.test(named(el))).map(el => ({ el, name: named(el).replace(/^(deselect|turn off)\s*/i, '').trim() || label(el) })).filter(chip => chip.name);
  /** The open Canvas panel: a known panel tag, else the nearest ancestor of the "Canvas editor" area holding its buttons. */
  const panelOf = (): Element | null => {
    const matched = pick('canvas-panel')[0] ?? null;
    const anchor = pick('canvas-anchor')[0] ?? null;
    if (!anchor || matched?.contains(anchor)) return matched;
    for (let at: Element | null = anchor.parentElement, up = 0; at && up < 6 && !pick('response', at).length; at = at.parentElement, up += 1) {
      if ([...at.querySelectorAll('button')].some(b => /^(close|export|share)\b/i.test(norm(b.getAttribute('aria-label')) || norm(b.textContent)))) return at;
    }
    return anchor.parentElement ?? anchor;
  };
  const panel = panelOf;
  /** 'on' needs both signals (the toggle offers to turn it off, and the page's marker); one alone is not enough. */
  const tempState = () => {
    const toggle = pick('temp-toggle')[0];
    if (!toggle) return 'absent';
    const on = /turn off temporary chat/i.test(named(toggle));
    const marker = pick('temp-marker').length > 0;
    return on && marker ? 'on' : on ? 'toggle-only' : marker ? 'marker-only' : 'off';
  };
  /** The Chat | Task toggle: which side is pressed ('absent' when the page has no toggle). */
  const modeState = (): 'chat' | 'task' | 'absent' => {
    const chat = pick('mode-chat')[0]; const task = pick('mode-task')[0];
    if (!chat && !task) return 'absent';
    if (task?.getAttribute('aria-pressed') === 'true') return 'task';
    return 'chat';
  };
  const pickerLabel = () => { const button = pickerButton(); const text = button ? named(button) : ''; return /currently (.+)$/i.exec(text)?.[1]?.trim() ?? text; };
  const target = (kind: string, name?: string, chatId = ''): Element | null => {
    switch (kind) {
      case 'composer': return composer();
      case 'send': return pick('send')[0] ?? null;
      case 'new-chat': return pick('new-chat')[0] ?? null;
      case 'upload-menu': return pick('upload')[0] ?? null;
      case 'upload-item': return first(menuItems(), el => /upload (files?|from computer)|^files?$/i.test(label(el)));
      case 'picker': return pickerButton();
      case 'thinking': return thinkingTrigger();
      case 'thinking-option': return levels().find(l => l.name.toLowerCase() === (name ?? '').toLowerCase())?.el ?? null;
      case 'option': return models().find(m => !m.locked && [m.name, m.title, m.subtitle].some(text => text.toLowerCase() === (name ?? '').toLowerCase()))?.el ?? null;
      case 'more': return moreFor(chatId);
      case 'menu-delete': return first(menuItems(), el => /^delete$/i.test(label(el)));
      case 'dialog-delete': { const box = dialog(); return box ? (pick('delete-confirm', box)[0] ?? null) : null; }
      case 'temp-toggle': return pick('temp-toggle')[0] ?? null;
      case 'mode-chat': return pick('mode-chat')[0] ?? null;
      case 'sidebar-toggle': return pick('sidebar-toggle')[0] ?? null;
      case 'canvas': {
        // A Canvas chip of the last answer (the `name`-th, from 0) opens its panel.
        const last = pick('response').at(-1);
        const chips = last ? pick('canvas-chip', last).filter((el, _, list) => !list.some(other => other !== el && other.contains(el))) : [];
        const chip = chips[Number(name ?? 0) || 0] ?? null;
        return chip?.querySelector('button, [role="button"]') ?? chip;
      }
      // The Canvas tool picked in the prompt box shows as a chip with a deselect button.
      case 'canvas-off': return toolChips().find(chip => /^canvas$/i.test(chip.name))?.el ?? null;
      case 'canvas-close': { const open = panel(); return open ? (pick('canvas-close', open)[0] ?? null) : null; }
      case 'canvas-code-tab': { const open = panel(); return open ? (pick('canvas-code-tab', open).find(el => el.getAttribute('aria-selected') !== 'true') ?? null) : null; }
      case 'tool-off': return toolChips().find(chip => chip.name.toLowerCase() === (name ?? '').toLowerCase())?.el ?? null;
      case 'tools-menu': return pick('tools-menu')[0] ?? null;
      case 'tool-item': return first(pick('tool-item'), el => new RegExp(`^${(name ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i').test(label(el)));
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
    // Empties the prompt box before a second try at typing (the page's own delete, else plain emptying).
    case 'composer-clear': {
      const box = composer();
      if (!box) return { ok: false, text: 'no composer' };
      box.focus();
      const selection = window.getSelection?.();
      if (selection) { selection.removeAllRanges(); const range = document.createRange(); range.selectNodeContents(box); selection.addRange(range); }
      const deleted = document.execCommand?.('delete', false) ?? false;
      if (!deleted || norm(box.textContent)) { box.textContent = ''; box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); }
      return { ok: !norm(box.textContent), text: deleted ? 'execCommand' : 'emptied' };
    }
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
    case 'picker-current': return { ok: !!pickerButton(), text: pickerLabel() };
    case 'thinking-names': { const found = levels(); return { ok: found.length > 0, text: found.map(l => l.name).join(', '), names: found.map(l => l.name) }; }
    case 'thinking-current': { const found = levels(); return { ok: found.length > 0, text: found.find(l => l.checked)?.name ?? '', names: found.map(l => l.name) }; }
    case 'chat-menu': return { ok: !!moreFor(action.chatId), text: moreFor(action.chatId)?.getAttribute('aria-label') ?? '' };
    case 'chat-listed': return { ok: !!chatLink(action.chatId), text: '' };
    case 'tool-chips': { const names = toolChips().map(chip => chip.name); return { ok: true, text: names.join(', '), names }; }
    case 'mode-state': return { ok: modeState() !== 'absent', text: modeState() };
    case 'temp-state': { const state = tempState(); return { ok: state !== 'absent', text: state }; }
    // One read of everything a request looks at before it types: the picker's label, Temporary chat, the account, the
    // picked tools, a notice over the page, the prompt box and a CAPTCHA. `ok` once the model picker is there.
    case 'prepare': {
      const account = pick('account-button')[0];
      const dialog = pick('dialog').some(el => !/delete (this )?(chat|conversation)/i.test(el.textContent ?? ''));
      const blocked = pick('captcha').length > 0 || (!composer() && /unusual traffic|not a robot/i.test(document.body?.textContent ?? ''));
      const prepared = { label: pickerLabel(), temp: tempState(), account: account ? named(account) : '', tools: toolChips().map(chip => chip.name), dialog, composer: !!composer(), blocked, mode: modeState() };
      return { ok: !!pickerButton(), text: prepared.label, prepare: prepared };
    }
    case 'first-turn': {
      const turn = pick('user-turn')[0];
      if (!turn) return { ok: false, text: '' };
      // Gemini heads each prompt with a label only screen readers see ("You said"): it is not part of what was typed.
      let text = norm((turn as HTMLElement).innerText ?? turn.textContent);
      for (const hidden of [...turn.querySelectorAll('.cdk-visually-hidden, [class*="visually-hidden"], [class*="screen-reader"], .sr-only')].map(el => norm(el.textContent)).filter(Boolean)) {
        if (text.toLowerCase().startsWith(hidden.toLowerCase())) text = text.slice(hidden.length).trim();
      }
      return { ok: true, text };
    }
    // Whether the sidebar (with the chat rows) is open: its "Close sidebar" button shows, or a chat row is on screen.
    case 'sidebar-state': {
      const open = pick('sidebar-close').length > 0 || [...document.querySelectorAll('a[href*="/app/"]')].some(shown);
      return { ok: true, text: open ? 'open' : pick('sidebar-toggle').length ? 'closed' : 'unknown' };
    }
    case 'account': { const button = pick('account-button')[0]; return { ok: !!button, text: button ? named(button) : '' }; }
    case 'escape': {
      const press = (el: EventTarget | null) => el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      press(document.activeElement ?? document.body);
      return { ok: true, text: '' };
    }
  }
}

/**
 * The page as a fixture: a copy of its HTML with scripts, styles and frames removed and the personal parts blanked
 * (answers, prompts, chat titles, account names and e-mail addresses, picture addresses, chat ids), so a drift fix
 * can start from the real page: capture, add a failing test, extend a candidate list. Reads only.
 */
export function geminiSnapshot(): string {
  const root = document.documentElement.cloneNode(true) as Element;
  root.querySelectorAll('script, style, link, meta, noscript, template').forEach(el => el.remove());
  root.querySelectorAll('svg').forEach(el => { el.innerHTML = ''; });
  root.querySelectorAll('iframe').forEach(el => { const src = el.getAttribute('src') ?? ''; for (const name of [...el.getAttributeNames()]) el.removeAttribute(name); if (/recaptcha/.test(src)) el.setAttribute('src', 'https://www.google.com/recaptcha/fixture'); });
  const blank = (text: string) => text.replace(/[^\s]/g, 'x');
  const personal = 'model-response, user-query, message-content, rich-textarea, [contenteditable], conversations-list, [data-test-id="conversation"], .conversation, immersive-panel .view-lines, .ProseMirror';
  const walker = document.createTreeWalker(root, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent?.closest(personal) && !parent.closest('button, [role="button"], [role="tab"]')) node.textContent = blank(node.textContent ?? '');
    node.textContent = (node.textContent ?? '').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, 'someone@example.com');
  }
  for (const el of root.querySelectorAll('*')) {
    for (const name of [...el.getAttributeNames()]) {
      const value = el.getAttribute(name) ?? '';
      if (/^on/i.test(name)) { el.removeAttribute(name); continue; }
      if (name === 'style') { const keep = value.split(';').filter(part => /^\s*(top|height|width|display|visibility)\s*:/.test(part)).join(';'); if (keep) el.setAttribute(name, keep); else el.removeAttribute(name); continue; }
      if (name === 'src' || name === 'srcset') { el.setAttribute(name, value.startsWith('blob:') ? 'blob:https://gemini.google.com/fixture' : value.startsWith('data:') ? 'data:image/png;base64,' : value ? 'https://lh3.googleusercontent.com/fixture=s512' : ''); continue; }
      let next = value.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, 'someone@example.com').replace(/\/app\/[A-Za-z0-9_-]{6,}/g, '/app/fixture');
      if (name === 'title' && el.closest(personal)) next = blank(next);
      if (/^more options for /i.test(next)) next = `More options for ${blank(next.slice(17))}`;
      if (/^google account/i.test(next)) next = 'Google Account: Test User (someone@example.com)';
      if (next !== value) el.setAttribute(name, next);
    }
  }
  return `<!-- captured ${new Date().toISOString().slice(0, 10)} from ${location.pathname.replace(/\/app\/[A-Za-z0-9_-]+/, '/app/fixture')} -->\n${root.outerHTML}`;
}
