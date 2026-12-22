import { browser } from 'wxt/browser';
import { prepareTrustedInput, trustedClick, trustedType } from './cdp';
import { chipSays, composerHolds, expectedComposerText, isComposerUrl, monthIndexOf, schedulerLabels, SCHEDULE_CONTROL, SEND_CONTROL, type ComposeArgs, type Grant } from './x-compose-rules';

type ComposeOp =
  | { op: 'text' }
  | { op: 'fill'; text: string }
  | { op: 'button'; name: string }
  | { op: 'gif-search' }
  | { op: 'gif-result' }
  | { op: 'attachment' }
  | { op: 'upload'; name: string; mime: string; base64: string }
  | { op: 'describe' }
  | { op: 'sched-open' }
  | { op: 'sched-month' }
  | { op: 'sched-nav'; direction: 'Next month' | 'Previous month' }
  | { op: 'sched-day'; label: string }
  | { op: 'sched-time'; label: string }
  | { op: 'sched-confirm' }
  | { op: 'sched-chip' }
  | { op: 'final'; name: string }
  | { op: 'closed' }
  | { op: 'notice'; name: string };

type Located = { ok: boolean; text: string; x?: number; y?: number };

/**
 * Injected into the composer page, so it is self-contained. `sendSource` and `scheduleSource` are the
 * patterns of the controls that send or schedule: every element it would touch is checked against
 * them, whatever the caller asked for. `allowSource` is what the call's grant lifts, empty without one.
 */
function pageCompose(sendSource: string, scheduleSource: string, allowSource: string, request: ComposeOp): Located {
  const sends = new RegExp(sendSource, 'i');
  const schedules = new RegExp(scheduleSource, 'i');
  const allowed = allowSource ? new RegExp(allowSource, 'i') : null;
  const tidy = (value: string) => value.replace(/\s+/g, ' ').trim();
  const shown = (el: Element) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const nameOf = (el: Element) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('title') || el.querySelector('img')?.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
  const control = (el: Element) => el.closest('button, [role=button], [role=option], a') ?? el;
  const gated = (name: string) => (sends.test(name) || schedules.test(name)) && !allowed?.test(name);
  const sending = (el: Element) => gated(nameOf(el)) || gated(nameOf(control(el)));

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
    case 'upload': {
      // X's own file input in the composer; putting a file in it is what "Add photos" does.
      const input = [...composer.querySelectorAll('input[type=file]')].find(item => (item as HTMLInputElement).accept === '' || /image/.test((item as HTMLInputElement).accept)) as HTMLInputElement | undefined;
      if (!input) return { ok: false, text: 'No file input in the composer.' };
      const bytes = Uint8Array.from(atob(request.base64), char => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], request.name, { type: request.mime }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: (input.files?.length ?? 0) > 0, text: request.name };
    }
    case 'sched-open': {
      const hit = [...composer.querySelectorAll('button, [role=button]')].find(item => shown(item) && nameOf(item).toLowerCase().startsWith('schedule post'));
      return hit ? point(hit, 'Schedule post') : { ok: false, text: 'No "Schedule post" button.' };
    }
    case 'sched-month': {
      const isHeading = (item: Element) => /^[A-Za-z]+ \d{4}$/.test(tidy(item.textContent ?? ''));
      // The deepest element that says it: a heading button also holds a chevron.
      const heading = [...document.querySelectorAll('button, div, span, h2')].find(item => shown(item) && isHeading(item) && ![...item.children].some(isHeading));
      return heading ? { ok: true, text: tidy(heading.textContent ?? '') } : { ok: false, text: 'The calendar is not open.' };
    }
    case 'sched-nav': {
      const hit = [...document.querySelectorAll('button')].find(item => shown(item) && nameOf(item).toLowerCase() === request.direction.toLowerCase());
      return hit ? point(hit, request.direction) : { ok: false, text: `No "${request.direction}" button.` };
    }
    case 'sched-day': {
      const hit = [...document.querySelectorAll('button')].find(item => shown(item) && (item.getAttribute('aria-label') ?? '').toLowerCase() === request.label.toLowerCase());
      return hit ? point(hit, request.label) : { ok: false, text: `No day button "${request.label}".` };
    }
    case 'sched-time': {
      const hit = [...document.querySelectorAll('button')].find(item => tidy(item.textContent ?? '').toLowerCase() === request.label.toLowerCase() && !item.closest('article'));
      if (!hit) return { ok: false, text: `No time "${request.label}" in the list.` };
      // Scroll the list itself, never the page: moving the page closes the scheduler.
      let list: HTMLElement | null = hit.parentElement;
      while (list && !(list.scrollHeight > list.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(list).overflowY))) list = list.parentElement;
      if (list) {
        const inside = hit.getBoundingClientRect().top - list.getBoundingClientRect().top;
        list.scrollTop += inside - list.clientHeight / 2;
      }
      const rect = hit.getBoundingClientRect();
      return { ok: rect.width > 0 && rect.height > 0, text: request.label, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    case 'sched-confirm': {
      // The "Schedule" inside the scheduler is the one whose panel also holds "View Scheduled Posts".
      const buttons = [...document.querySelectorAll('button')].filter(item => shown(item) && nameOf(item).toLowerCase() === 'schedule');
      const inPanel = buttons.find(item => { let up: Element | null = item.parentElement; for (let depth = 0; up && depth < 6; depth += 1, up = up.parentElement) { if ([...up.querySelectorAll('button')].some(other => /view scheduled posts/i.test(nameOf(other)))) return true; } return false; });
      return inPanel ? point(inPanel, 'Schedule') : { ok: false, text: 'No Schedule button in the scheduler.' };
    }
    case 'sched-chip': {
      const chip = [...document.querySelectorAll('button, [role=button]')].find(item => shown(item) && /^will send on /i.test(nameOf(item)));
      return chip ? { ok: true, text: nameOf(chip).replace(/\s*base-ui\S*$/, '') } : { ok: false, text: 'The composer does not say when it will send.' };
    }
    case 'final': {
      if ([...document.querySelectorAll('button')].some(item => shown(item) && /view scheduled posts/i.test(nameOf(item)))) return { ok: false, text: 'The scheduler is still open.' };
      const hit = [...composer.querySelectorAll('button, [role=button]')].find(item => shown(item) && nameOf(item).toLowerCase() === request.name.toLowerCase());
      return hit ? point(hit, request.name) : { ok: false, text: `No "${request.name}" button in the composer.` };
    }
    case 'closed': return { ok: ![...document.querySelectorAll('textarea')].some(item => shown(item) && item.closest('[role=dialog]')), text: '' };
    case 'notice': {
      // What X shows when it keeps the composer open: its toast or alert words, and whether the press button is disabled.
      const said = [...document.querySelectorAll('[data-testid="toast"], [role=alert], [role=status]')].filter(shown)
        .map(item => (item.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const press = [...composer.querySelectorAll('button, [role=button]')].find(item => shown(item) && nameOf(item).toLowerCase() === request.name.toLowerCase());
      const disabled = press ? press.getAttribute('aria-disabled') === 'true' || (press as HTMLButtonElement).disabled === true : null;
      const parts = [said.length ? `X said: "${[...new Set(said)].join(' / ').slice(0, 200)}"` : 'X showed no message', disabled === null ? `no ${request.name} button` : disabled ? `${request.name} is disabled` : `${request.name} is enabled`];
      return { ok: said.length > 0, text: parts.join('; ') };
    }
    case 'describe': {
      const items = [...top.querySelectorAll('button, [role=button], input, [role=option], img')].filter(shown).slice(0, 25)
        .map(item => `${item.tagName.toLowerCase()}${item.getAttribute('role') ? `[${item.getAttribute('role')}]` : ''} "${nameOf(item).slice(0, 40)}"`);
      return { ok: true, text: items.join(', ') };
    }
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export type ComposeOutcome = { ok: boolean; gif_attached: boolean; note: string; scheduled?: boolean; scheduled_for?: string; sent?: boolean };

/**
 * Writes the post into the composer already open in `tabId` and attaches the GIF. It stops there:
 * the user presses Post.
 */
export async function fillComposer(tabId: number, args: ComposeArgs, grant: Grant | null = null): Promise<ComposeOutcome> {
  const page = async (request: ComposeOp): Promise<Located> => {
    const tab = await browser.tabs.get(tabId);
    // A sent or scheduled post sends X back to its timeline, so only "closed" may look from there.
    const url = tab.url ?? '';
    if (!isComposerUrl(url) && !(request.op === 'closed' && /^https:\/\/(www\.)?(x|twitter)\.com\//.test(url))) return { ok: false, text: `The tab is on ${tab.url ?? 'another page'}, not the X composer.` };
    const [result] = await browser.scripting.executeScript({ target: { tabId }, func: pageCompose, args: [SEND_CONTROL.source, SCHEDULE_CONTROL.source, grant?.allows.source ?? '', request] });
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

  /** Schedules the filled post: picks the date and time in X's scheduler, checks the composer says so, then confirms. */
  const schedule = async (at: number, base: ComposeOutcome): Promise<ComposeOutcome> => {
    const fail = (why: string): ComposeOutcome => ({ ...base, ok: false, scheduled: false, note: `Not scheduled: ${why}` });
    const labels = schedulerLabels(at);
    await prepareTrustedInput(tabId);
    const open = await click({ op: 'sched-open' });
    if (!open.ok) return fail(open.text);
    await sleep(500);
    const heading = await until({ op: 'sched-month' }, 5);
    if (!heading.ok) return fail(heading.text);
    for (let step = 0; step < 24; step += 1) {
      const shownMonth = monthIndexOf((await page({ op: 'sched-month' })).text);
      if (shownMonth === null) return fail('the calendar heading could not be read');
      if (shownMonth === labels.monthIndex) break;
      const move = await click({ op: 'sched-nav', direction: shownMonth < labels.monthIndex ? 'Next month' : 'Previous month' });
      if (!move.ok) return fail(move.text);
      await sleep(350);
    }
    const day = await click({ op: 'sched-day', label: labels.day });
    if (!day.ok) return fail(day.text);
    await sleep(350);
    const time = await click({ op: 'sched-time', label: labels.time });
    if (!time.ok) return fail(time.text);
    await sleep(350);
    const confirm = await click({ op: 'sched-confirm' });
    if (!confirm.ok) return fail(confirm.text);
    await sleep(700);
    const chip = await until({ op: 'sched-chip' }, 5);
    if (!chip.ok) return fail(chip.text);
    if (!chipSays(chip.text, at)) return fail(`X says "${chip.text}", not "${labels.chip}"`);
    const press = await click({ op: 'final', name: 'Schedule' });
    if (!press.ok) return fail(press.text);
    const closed = await until({ op: 'closed' }, 10);
    return closed.ok
      ? { ...base, ok: true, scheduled: true, scheduled_for: new Date(at).toISOString(), note: `Scheduled on X: ${chip.text}.` }
      : fail('the composer stayed open after Schedule, so X may have refused it');
  };

  /** Presses Reply for an autopilot reply and waits for X to close the composer. */
  const reply = async (base: ComposeOutcome): Promise<ComposeOutcome> => {
    const fail = (why: string): ComposeOutcome => ({ ...base, ok: false, sent: false, note: `Not sent: ${why}` });
    const press = await click({ op: 'final', name: 'Reply' });
    if (!press.ok) return fail(press.text);
    const closed = await until({ op: 'closed' }, 10);
    return closed.ok ? { ...base, ok: true, sent: true, note: 'Reply sent.' } : fail(`the composer stayed open after Reply (${(await page({ op: 'notice', name: 'Reply' })).text})`);
  };
  /** Presses Post for the posts autopilot and waits for X to close the composer. */
  const post = async (base: ComposeOutcome): Promise<ComposeOutcome> => {
    const fail = (why: string): ComposeOutcome => ({ ...base, ok: false, sent: false, note: `Not posted: ${why}` });
    const press = await click({ op: 'final', name: 'Post' });
    if (!press.ok) return fail(press.text);
    const closed = await until({ op: 'closed' }, 10);
    return closed.ok ? { ...base, ok: true, sent: true, note: 'Posted on X.' } : fail(`the composer stayed open after Post (${(await page({ op: 'notice', name: 'Post' })).text})`);
  };
  /** What is left to do once the text and media are in: nothing for the user's own Post press. */
  const finish = (outcome: ComposeOutcome): Promise<ComposeOutcome> => {
    if (!outcome.ok || !grant) return Promise.resolve(outcome);
    if (grant.kind === 'schedule') return schedule(grant.at, outcome);
    return grant.kind === 'post' ? post(outcome) : reply(outcome);
  };

  const box = await until({ op: 'text' }, 10);
  if (!box.ok) return { ok: false, gif_attached: false, note: `The composer did not open: ${box.text}` };
  if (!composerHolds(box.text, args)) {
    await page({ op: 'fill', text: expectedComposerText(args) });
    await sleep(300);
    const again = await page({ op: 'text' });
    if (!composerHolds(again.text, args)) return { ok: false, gif_attached: false, note: 'X changed the text and it could not be put back; check the composer.' };
  }
  if (args.media) {
    const media = args.media;
    const attach = async (): Promise<string | null> => {
      const put = await page({ op: 'upload', name: media.name, mime: media.mime, base64: media.base64 });
      if (!put.ok) return put.text;
      return (await until({ op: 'attachment' }, 15)).ok ? null : 'the file was given to X but no attachment appeared';
    };
    const failure = await attach().catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    if (failure === null) return finish({ ok: true, gif_attached: false, note: `Text and ${media.name} are in the composer.` });
    // Like a GIF: a post that was meant to carry its picture is not scheduled or sent without it.
    return grant
      ? { ok: false, gif_attached: false, note: `Not sent: ${media.name} was not attached: ${failure}` }
      : { ok: true, gif_attached: false, note: `Text is in the composer, but ${media.name} was not attached: ${failure}` };
  }
  if (!args.gifQuery) return finish({ ok: true, gif_attached: false, note: 'Text is in the composer.' });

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
  if (failure === null) return finish({ ok: true, gif_attached: true, note: `Text and GIF "${args.gifQuery}" are in the composer.` });
  const seen = (await page({ op: 'describe' })).text;
  // A GIF that was meant to go with the post and is missing is not scheduled or sent without it.
  return grant
    ? { ok: false, gif_attached: false, note: `Not sent: the GIF was not attached: ${failure}` }
    : { ok: true, gif_attached: false, note: `Text is in the composer, but the GIF was not attached: ${failure}. Page showed: ${seen}` };
}
