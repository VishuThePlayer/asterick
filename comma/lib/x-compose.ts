import { browser } from 'wxt/browser';
import { prepareTrustedInput, trustedClick, trustedType } from './cdp';
import { composerHolds, expectedComposerText, SEND_CONTROL, isComposerUrl, type ComposeArgs } from './x-compose-rules';

type ComposeOp =
  | { op: 'text' }
  | { op: 'fill'; text: string }
  | { op: 'button'; name: string }
  | { op: 'gif-search' }
  | { op: 'gif-result' }
  | { op: 'attachment' }
  | { op: 'describe' };

type Located = { ok: boolean; text: string; x?: number; y?: number };

/**
 * Injected into the composer page, so it is self-contained. `sendSource` is SEND_CONTROL's pattern:
 * every element it would touch is checked against it, whatever the caller asked for.
 */
export function pageCompose(sendSource: string, request: ComposeOp): Located {
  const sends = new RegExp(sendSource, 'i');
  const shown = (el: Element) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const nameOf = (el: Element) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('title') || el.querySelector('img')?.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
  const control = (el: Element) => el.closest('button, [role=button], [role=option], a') ?? el;
  const sending = (el: Element) => sends.test(nameOf(el)) || sends.test(nameOf(control(el)));

  const boxes = [...document.querySelectorAll('textarea')].filter(shown);
  const box = boxes.find(item => item.closest('[role=dialog]')) ?? boxes.at(-1) ?? null;
  const composer: ParentNode = box?.closest('[role=dialog]') ?? document;
  // The GIF picker may open as a layer above the composer.
  const dialogs = [...document.querySelectorAll('[role=dialog]')].filter(shown);
  const top: ParentNode = dialogs.at(-1) ?? composer;

  const point = (el: Element, label: string): Located => {
    if (sending(el)) return { ok: false, text: `Refused: "${nameOf(control(el)) || label}" sends the post.` };
    (el as HTMLElement).scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior });
    const rect = el.getBoundingClientRect();
    return { ok: rect.width > 0 && rect.height > 0, text: label, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };
  const photos = (root: ParentNode) => [...root.querySelectorAll('img, video')].filter(item => shown(item) && item.getBoundingClientRect().width > 60 && !/profile_images/.test(item.getAttribute('src') ?? ''));

  switch (request.op) {
    case 'text': return box ? { ok: true, text: box.value } : { ok: false, text: 'The composer is not on the page.' };
    case 'fill': {
      if (!box) return { ok: false, text: 'The composer is not on the page.' };
      box.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, request.text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true, text: '' };
    }
    case 'button': {
      const hit = [...composer.querySelectorAll('button, [role=button]')].find(item => shown(item) && nameOf(item) === request.name);
      return hit ? point(hit, request.name) : { ok: false, text: `No "${request.name}" button.` };
    }
    case 'gif-search': {
      const field = [...top.querySelectorAll('input')].find(item => shown(item) && !['file', 'hidden', 'checkbox'].includes(item.type));
      return field ? point(field, nameOf(field) || 'GIF search') : { ok: false, text: 'No GIF search field.' };
    }
    case 'gif-result': {
      const first = photos(top).map(control).find(item => item !== top);
      return first ? point(first, nameOf(first) || 'first GIF') : { ok: false, text: 'No GIF results yet.' };
    }
    case 'attachment': return { ok: photos(composer).length > 0, text: '' };
    case 'describe': {
      const items = [...top.querySelectorAll('button, [role=button], input, [role=option], img')].filter(shown).slice(0, 25)
        .map(item => `${item.tagName.toLowerCase()}${item.getAttribute('role') ? `[${item.getAttribute('role')}]` : ''} "${nameOf(item).slice(0, 40)}"`);
      return { ok: true, text: items.join(', ') };
    }
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export type ComposeOutcome = { ok: boolean; gif_attached: boolean; note: string };

/**
 * Writes the post into the composer already open in `tabId` and attaches the GIF. It stops there:
 * the user presses Post.
 */
export async function fillComposer(tabId: number, args: ComposeArgs): Promise<ComposeOutcome> {
  const page = async (request: ComposeOp): Promise<Located> => {
    const tab = await browser.tabs.get(tabId);
    if (!isComposerUrl(tab.url ?? '')) return { ok: false, text: `The tab is on ${tab.url ?? 'another page'}, not the X composer.` };
    const [result] = await browser.scripting.executeScript({ target: { tabId }, func: pageCompose, args: [SEND_CONTROL.source, request] });
    return (result?.result as Located | undefined) ?? { ok: false, text: 'The page did not answer.' };
  };
  const until = async (request: ComposeOp, seconds: number) => {
    let last = await page(request);
    for (let waited = 0; !last.ok && waited < seconds * 1000; waited += 400) { await sleep(400); last = await page(request); }
    return last;
  };
  const click = async (request: ComposeOp) => {
    const target = await until(request, 5);
    if (!target.ok || target.x === undefined || target.y === undefined) return target;
    await trustedClick(tabId, target.x, target.y);
    return target;
  };

  const box = await until({ op: 'text' }, 10);
  if (!box.ok) return { ok: false, gif_attached: false, note: `The composer did not open: ${box.text}` };
  if (!composerHolds(box.text, args)) {
    await page({ op: 'fill', text: expectedComposerText(args) });
    await sleep(300);
    const again = await page({ op: 'text' });
    if (!composerHolds(again.text, args)) return { ok: false, gif_attached: false, note: 'X changed the text and it could not be put back; check the composer.' };
  }
  if (!args.gifQuery) return { ok: true, gif_attached: false, note: 'Text is in the composer.' };

  const stage = async (): Promise<string | null> => {
    await prepareTrustedInput(tabId);
    const open = await click({ op: 'button', name: 'Add GIF' });
    if (!open.ok) return `The Add GIF button was not found (${open.text})`;
    const search = await click({ op: 'gif-search' });
    if (!search.ok) return `The GIF search did not open (${search.text})`;
    await trustedType(tabId, args.gifQuery);
    const result = await click({ op: 'gif-result' });
    if (!result.ok) return `No GIF results for "${args.gifQuery}" (${result.text})`;
    return (await until({ op: 'attachment' }, 6)).ok ? null : 'The GIF was clicked but no attachment appeared';
  };
  const failure = await stage().catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
  if (failure === null) return { ok: true, gif_attached: true, note: `Text and GIF "${args.gifQuery}" are in the composer.` };
  const seen = (await page({ op: 'describe' })).text;
  return { ok: true, gif_attached: false, note: `Text is in the composer, but the GIF was not attached: ${failure}. Page showed: ${seen}` };
}
