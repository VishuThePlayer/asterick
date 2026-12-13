/**
 * More self-contained page functions (injected with chrome.scripting.executeScript).
 * No imports and no outer variables inside these functions.
 */
import type { PageResult } from './page-scripts';

/** Visible animated cursor (like Claude in Chrome) so the user can see where the agent acts. */
export function pageShowCursor(x: number, y: number, label: string, clicking: boolean): PageResult {
  let cursor = document.getElementById('__asterick_cursor') as HTMLDivElement | null;
  if (!cursor) {
    cursor = document.createElement('div');
    cursor.id = '__asterick_cursor';
    cursor.setAttribute('aria-hidden', 'true');
    cursor.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform 380ms cubic-bezier(.2,.8,.2,1);will-change:transform;';
    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('width', '22'); svg.setAttribute('height', '22'); svg.setAttribute('viewBox', '0 0 24 24');
    svg.style.filter = 'drop-shadow(0 2px 4px rgba(0,0,0,.45))';
    const path = document.createElementNS(svgNs, 'path');
    path.setAttribute('d', 'M4 2l16 9.5-7.2 1.6L9.6 21z');
    path.setAttribute('fill', '#7e64fb'); path.setAttribute('stroke', '#fff'); path.setAttribute('stroke-width', '1.6'); path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    const tag = document.createElement('span');
    tag.style.cssText = 'position:absolute;left:20px;top:16px;white-space:nowrap;font:600 11px/1.4 system-ui,sans-serif;color:#fff;background:#6c35f5;border-radius:6px;padding:2px 7px;box-shadow:0 2px 8px rgba(0,0,0,.3);';
    cursor.append(svg, tag);
    cursor.style.transform = `translate(${Math.round(window.innerWidth / 2)}px, ${Math.round(window.innerHeight / 2)}px)`;
    document.documentElement.appendChild(cursor);
  }
  const tag = cursor.querySelector('span');
  if (tag) tag.textContent = label ? `Comma · ${label}` : 'Comma';
  void cursor.offsetWidth; // start the transition from the previous position
  cursor.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  if (clicking) {
    const ring = document.createElement('div');
    ring.style.cssText = `position:fixed;left:${x - 14}px;top:${y - 14}px;width:28px;height:28px;border-radius:50%;border:2px solid #7e64fb;z-index:2147483646;pointer-events:none;opacity:.9;transform:scale(.4);transition:transform 420ms ease-out,opacity 420ms ease-out;`;
    document.documentElement.appendChild(ring);
    requestAnimationFrame(() => { ring.style.transform = 'scale(1.6)'; ring.style.opacity = '0'; });
    setTimeout(() => ring.remove(), 500);
  }
  return { ok: true, text: '' };
}

/** Scroll an element into view and return its centre in CSS viewport pixels. */
export function pageLocate(ref: string | null, selector: string | null): PageResult & { x?: number; y?: number } {
  const el = ref ? document.querySelector(`[data-asterick-ref="${ref}"]`) : selector ? document.querySelector(selector) : null;
  if (!el) return { ok: false, text: `No element for ${ref ?? selector}. Call read_page again.` };
  // React-Select and similar: the clickable part is the control around the input.
  const target = (el.closest('.select__control, [class*="-control"]') as Element | null) ?? el;
  // Scroll only when the element is not already fully on screen. Scrolling something that is
  // visible can drag a fixed layout (a pinned composer or footer) out of place for a moment, and
  // the click would then land where the element briefly was.
  const before = target.getBoundingClientRect();
  const onScreen = before.width > 0 && before.height > 0 && before.top >= 0 && before.left >= 0 && before.bottom <= window.innerHeight && before.right <= window.innerWidth;
  // Instant (not smooth) scroll, so the rect we measure is where the element really ends up.
  if (!onScreen) (target as HTMLElement).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
  const rect = target.getBoundingClientRect();
  const label = ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('name') || el.id || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40);
  return { ok: rect.width > 0 && rect.height > 0, text: label, x: rect.left + Math.min(rect.width / 2, 120), y: rect.top + rect.height / 2 };
}

/** Pick an option in an already-open custom dropdown (React-Select and similar). */
export function pagePickOption(inputId: string, wanted: string): PageResult {
  const input = document.getElementById(inputId);
  // ONLY this dropdown's own list — never "any open list" (that once picked a phone-country
  // option for an "employed by" question).
  const control = input?.closest('.select__control, [class*="-control"]');
  const container = control?.parentElement ?? null;
  const listbox = document.getElementById(`react-select-${inputId}-listbox`)
    ?? document.getElementById(input?.getAttribute('aria-controls') ?? '')
    ?? (container?.querySelector('.select__menu, [role=listbox]') as HTMLElement | null);
  if (!listbox) return { ok: false, text: 'The dropdown did not open (no list owned by this field). Try select_option again.' };
  const options = [...listbox.querySelectorAll('[role=option], .select__option')] as HTMLElement[];
  const want = wanted.trim().toLowerCase();
  const hit = options.find(option => option.textContent?.trim().toLowerCase() === want)
    ?? options.find(option => option.textContent?.trim().toLowerCase().startsWith(want))
    ?? options.find(option => option.textContent?.toLowerCase().includes(want));
  if (!hit) return { ok: false, text: `No option "${wanted}". Options: ${options.map(option => option.textContent?.trim()).slice(0, 12).join(' | ')}` };
  const label = hit.textContent?.trim() ?? wanted;
  hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  hit.click();
  // Verify the chosen value now shows inside THIS field (React updates synchronously on click).
  const shown = (control?.querySelector('.select__single-value, [class*="singleValue"], [class*="single-value"]') as HTMLElement | null)?.textContent?.trim();
  if (shown !== undefined && shown !== '' && !shown.toLowerCase().includes(want) && !label.toLowerCase().includes(shown.toLowerCase())) {
    return { ok: false, text: `Picked "${label}" but the field shows "${shown}". Check it with read_page.` };
  }
  return { ok: true, text: `Selected "${label}"${shown ? ` (field now shows "${shown.slice(0, 40)}")` : ''}.` };
}

/** Batch-fill inputs/textareas/native selects/checkboxes by CSS selector (one round trip). */
export function pageFillMany(fields: Array<{ selector: string; value: string | boolean }>): PageResult {
  const out: string[] = [];
  let ok = true;
  for (const field of fields) {
    const el = document.querySelector(field.selector);
    if (!el) { ok = false; out.push(`✗ ${field.selector}: not found`); continue; }
    if (el instanceof HTMLInputElement && el.type === 'password') { ok = false; out.push(`✗ ${field.selector}: password fields only via fill_credential`); continue; }
    const fire = () => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('blur', { bubbles: true })); };
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      // Same meaning as form_input: naming an option ("No" sent to the option labelled "No") chooses it;
      // a radio can only be chosen; only a boolean or plain false/off unticks a checkbox.
      const ownLabel = ((el.labels?.[0] as HTMLElement | undefined)?.innerText ?? el.getAttribute('aria-label') ?? '').replace(/s+/g, ' ').trim();
      const given = String(field.value).trim();
      const namesThisOption = typeof field.value !== 'boolean' && given !== '' && [ownLabel, el.value].some(text => text.toLowerCase() === given.toLowerCase());
      const meansUntick = !namesThisOption && (field.value === false || /^(false|no|0|off|unchecked|untick)$/i.test(given));
      // "false" for a radio means "not this one": leave it alone (a radio cannot be unticked).
      if (el.type === 'radio' && meansUntick) { out.push(`✓ ${field.selector}: "${ownLabel || el.value}" left ${el.checked ? 'chosen (choose another option to change the answer)' : 'not chosen'}`); continue; }
      const want = el.type === 'radio' ? true
        : typeof field.value === 'boolean' ? field.value
          : namesThisOption ? true : !meansUntick;
      if (el.checked !== want) el.click();
      out.push(`${el.checked === want ? '✓' : '✗'} ${field.selector}: "${ownLabel || el.value}" is ${el.checked ? 'chosen' : 'not chosen'}`);
      continue;
    }
    if (typeof field.value === 'boolean') { ok = false; out.push(`✗ ${field.selector}: needs text, got a boolean`); continue; }
    if (el instanceof HTMLSelectElement) {
      const want = field.value.toLowerCase();
      const option = [...el.options].find(item => item.text.trim().toLowerCase() === want || item.value.toLowerCase() === want)
        ?? [...el.options].find(item => item.text.toLowerCase().includes(want));
      if (!option) { ok = false; out.push(`✗ ${field.selector}: no option "${field.value}"`); continue; }
      el.value = option.value; fire(); out.push(`✓ ${field.selector} = "${option.text.trim()}"`);
      continue;
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, field.value);
      fire();
      // Phone widgets reformat ("+91 82098 63500"): compare digits for tel inputs.
      const digits = (value: string) => value.replace(/\D/g, '');
      const good = el.value === field.value || (el instanceof HTMLInputElement && el.type === 'tel' && digits(el.value).endsWith(digits(String(field.value)).slice(-10)));
      if (!good) ok = false;
      out.push(`${good ? '✓' : '✗'} ${field.selector} = "${el.value.slice(0, 50)}"`);
      continue;
    }
    ok = false; out.push(`✗ ${field.selector}: unsupported element`);
  }
  return { ok, text: out.join('\n') };
}

/** Read the job cards (plus top descriptions & applicant counts) on a LinkedIn job-search page. Read-only. */
export async function pageLinkedInJobs(): Promise<PageResult> {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const visibleText = (el: Element | null | undefined): string => {
    if (!el) return '';
    const clone = el.cloneNode(true) as Element;
    for (const hidden of clone.querySelectorAll('.visually-hidden, .sr-only')) hidden.remove();
    return clean(clone.textContent);
  };
  const jobIdFrom = (card: Element | null, link: HTMLAnchorElement | null): string => {
    const attrId = card?.getAttribute('data-occludable-job-id')
      || card?.getAttribute('data-job-id')
      || card?.querySelector('[data-job-id]')?.getAttribute('data-job-id')
      || link?.closest('[data-job-id]')?.getAttribute('data-job-id')
      || '';
    if (/^\d{6,}$/.test(attrId.trim())) return attrId.trim();
    const href = link?.getAttribute('href') ?? link?.href ?? '';
    const viewMatch = href.match(/\/jobs\/view\/(?:[^/?#]*-)?(\d{6,})/)?.[1];
    if (viewMatch) return viewMatch;
    try {
      const current = new URL(href, location.origin).searchParams.get('currentJobId') ?? '';
      if (/^\d{6,}$/.test(current)) return current;
    } catch { /* ignore malformed href */ }
    return '';
  };
  type CardOut = {
    id: string;
    title: string;
    company: string;
    location: string;
    postedAt: string;
    url: string;
    description?: string;
    applicantCount?: string;
    applicationNumber?: string;
    workMode?: string;
    employmentType?: string;
    experienceLevel?: string;
    easyApply?: boolean;
    applyUrl?: string;
  };
  const outMap = new Map<string, CardOut>();
  const linksById = new Map<string, HTMLAnchorElement>();
  const collect = () => {
    const candidates: Array<{ card: Element; link: HTMLAnchorElement | null }> = [];
    for (const card of document.querySelectorAll('li[data-occludable-job-id], li.jobs-search-results__list-item, [data-job-id], .job-card-container, .base-card')) {
      const link = card.querySelector<HTMLAnchorElement>('a.job-card-container__link, a.job-card-list__title--link, a[href*="/jobs/view/"], a[href*="currentJobId="], a.base-card__full-link');
      candidates.push({ card, link });
    }
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/jobs/view/"], a[href*="currentJobId="]')) {
      const card = link.closest('li, .job-card-container, .base-card') ?? link.parentElement;
      if (card) candidates.push({ card, link });
    }
    for (const { card, link } of candidates) {
      const id = jobIdFrom(card, link);
      if (!id) continue;
      if (link && !linksById.has(id)) linksById.set(id, link);
      if (outMap.has(id)) continue;
      const pick = (selector: string) => visibleText(card.querySelector(selector));
      // The title comes from the card's title element, never from a button's aria-label ("Share negative feedback", "Dismiss … job").
      const buttonLabel = /\b(feedback|dismiss|save|share|hide|report|undo|easy apply|promoted)\b/i;
      const realTitle = (text: string) => (text && !buttonLabel.test(text) ? text : '');
      const titleFromElement = realTitle(visibleText(card.querySelector('.job-card-list__title, .job-card-container__link, .base-search-card__title, a.job-card-list__title--link strong, [class*="job-card"][class*="title"]')));
      const longestJobLinkText = [...card.querySelectorAll('a[href*="/jobs/view/"]')]
        .map(anchor => realTitle(visibleText(anchor)))
        .sort((a, b) => b.length - a.length)[0] ?? '';
      const title = titleFromElement || longestJobLinkText;
      if (!title) continue;
      const company = pick('.artdeco-entity-lockup__subtitle, .job-card-container__primary-description, .base-search-card__subtitle');
      const locationItems = [...card.querySelectorAll('.job-card-container__metadata-wrapper li, .artdeco-entity-lockup__caption li')]
        .map(item => visibleText(item))
        .filter(Boolean);
      const location = locationItems[0]
        || pick('.job-search-card__location, .artdeco-entity-lockup__caption, .job-card-container__metadata-wrapper');
      const footerItems = [...card.querySelectorAll('.job-card-container__footer-item, .job-card-list__insight, .job-card-container__job-insight-text')]
        .map(item => visibleText(item))
        .filter(Boolean);
      const cardBlob = `${location} ${footerItems.join(' ')}`;
      const applicantCount = footerItems.find(text => /applicant|early applicant|clicked apply/i.test(text))
        || cardBlob.match(/\b(Be an early applicant|Be among the first \d+ applicants?|Over \d+\+? applicants?|\d[\d,]*\+?\s+applicants?)\b/i)?.[1]
        || '';
      const timeEl = card.querySelector('time');
      const postedAt = timeEl?.getAttribute('datetime')
        || visibleText(timeEl)
        || footerItems.find(text => /\b(ago|just now|today|yesterday)\b/i.test(text))
        || '';
      const workModeMatch = cardBlob.match(/\b(Remote|Hybrid|On-site)\b/i)?.[1] ?? '';
      const easyApply = /\bEasy Apply\b/i.test(footerItems.join(' '));
      outMap.set(id, {
        id,
        title,
        company,
        location,
        postedAt,
        url: `https://www.linkedin.com/jobs/view/${id}/`,
        applicationNumber: id,
        ...(applicantCount ? { applicantCount } : {}),
        ...(workModeMatch ? { workMode: workModeMatch } : {}),
        ...(easyApply ? { easyApply: true } : {}),
      });
    }
  };
  // LinkedIn virtualizes job cards: scroll incrementally down the list so middle cards mount too.
  collect();
  for (let i = 0; i < 14 && outMap.size < 30; i++) {
    const moreBtn = document.querySelector<HTMLButtonElement>('.infinite-scroller__show-more-button, button[aria-label*="See more"]');
    if (moreBtn && moreBtn.offsetParent !== null) moreBtn.click();
    const list = document.querySelector('.scaffold-layout__list > div, .jobs-search-results-list, .jobs-search__results-list') as HTMLElement | null;
    if (list) {
      const step = Math.max(450, Math.round((list.clientHeight || 600) * 0.75));
      const before = list.scrollTop;
      list.scrollTop = Math.min(list.scrollHeight, before + step);
      if (list.scrollTop === before && i > 0 && !moreBtn) break;
    } else {
      window.scrollBy(0, 600);
    }
    await wait(450);
    collect();
  }

  const jobs = [...outMap.values()];
  // Enrich top cards with full description, applicant count, work mode, employment type & req ID.
  const detailPane = document.querySelector('.jobs-search__job-details--container, .jobs-details__main-content, .scaffold-layout__detail');
  if (detailPane && jobs.length) {
    for (const job of jobs.slice(0, 10)) {
      const link = linksById.get(job.id);
      if (!link) continue;
      link.scrollIntoView({ block: 'nearest' });
      link.click();
      // Wait for LinkedIn's right pane to render this job's description.
      let descText = '';
      for (let probe = 0; probe < 5; probe++) {
        await wait(260);
        const descEl = document.querySelector<HTMLElement>('.jobs-description__content .jobs-box__html-content, .jobs-description-content__text, #job-details');
        const text = (descEl?.innerText || visibleText(descEl)).trim();
        const headingText = visibleText(document.querySelector('.job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title'));
        if (text.length > 60 && (!headingText || headingText.toLowerCase().includes(job.title.slice(0, 16).toLowerCase()))) {
          descText = text.slice(0, 10_000);
          break;
        }
      }
      if (descText) job.description = descText;
      const topMeta = clean((document.querySelector<HTMLElement>('.job-details-jobs-unified-top-card__primary-description-container, .jobs-unified-top-card__primary-description') as HTMLElement | null)?.innerText);
      const appHit = topMeta.match(/\b(Be among the first \d+ applicants?|Be an early applicant|Over \d+\+? applicants?|\d[\d,]*\+?\s+(?:people clicked apply|applicants?))\b/i)?.[1];
      if (appHit) job.applicantCount = appHit;
      if (!job.postedAt) {
        const agoHit = topMeta.match(/\b(\d+\s+(?:second|minute|min|hour|hr|day|week|month)s?\s+ago|just now)\b/i)?.[1];
        if (agoHit) job.postedAt = agoHit;
      }
      const pills = [...document.querySelectorAll('.job-details-jobs-unified-top-card__job-insight, .job-details-preferences-and-skills__pill')].map(el => visibleText(el)).join(' | ');
      const wm = pills.match(/\b(Remote|Hybrid|On-site)\b/i)?.[1];
      if (wm && !job.workMode) job.workMode = wm;
      const emp = pills.match(/\b(Full-time|Part-time|Contract|Internship|Temporary)\b/i)?.[1];
      if (emp) job.employmentType = emp;
      const lvl = pills.match(/\b(Entry level|Associate|Mid-Senior level|Director|Executive)\b/i)?.[1];
      if (lvl) job.experienceLevel = lvl;
      const applyBtn = document.querySelector<HTMLElement>('.jobs-apply-button, a.jobs-apply-button');
      if (applyBtn) {
        if (/Easy Apply/i.test(visibleText(applyBtn))) job.easyApply = true;
        else if (applyBtn instanceof HTMLAnchorElement && applyBtn.href) job.applyUrl = applyBtn.href;
      }
      await wait(180);
    }
  } else if (jobs.length) {
    // Guest layout fallback: fetch public jobPosting fragment sequentially with short pacing, stopping on rate-limit.
    for (const job of jobs.slice(0, 8)) {
      try {
        const res = await fetch(`/jobs-guest/jobs/api/jobPosting/${job.id}`);
        if (!res.ok) break;
        const html = await res.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const desc = clean((doc.querySelector('.show-more-less-html__markup, .description__text') as HTMLElement | null)?.textContent);
        if (desc.length > 40) job.description = desc.slice(0, 10_000);
        const app = visibleText(doc.querySelector('.num-applicants__caption'));
        if (app) job.applicantCount = app;
        const ago = visibleText(doc.querySelector('.posted-time-ago__text'));
        if (!job.postedAt && ago) job.postedAt = ago;
        const criteria = [...doc.querySelectorAll('.description__job-criteria-item')].map(item => ({
          k: visibleText(item.querySelector('.description__job-criteria-subheader')).toLowerCase(),
          v: visibleText(item.querySelector('.description__job-criteria-text')),
        }));
        for (const row of criteria) {
          if (row.k.includes('employment') && row.v) job.employmentType = row.v;
          if (row.k.includes('seniority') && row.v) job.experienceLevel = row.v;
        }
        await wait(280);
      } catch { break; }
    }
  }

  const authBlocked = /authwall|\/login|\/checkpoint|\/uas\//.test(location.href)
    || Boolean(document.querySelector('.authwall-join-form, form[action*="login"]'));
  if (!jobs.length && authBlocked) return { ok: false, text: 'LinkedIn asked to sign in. Open linkedin.com in this browser, sign in, and try again.' };
  return { ok: jobs.length > 0, text: jobs.length ? JSON.stringify(jobs) : 'No job cards found on the LinkedIn page.' };
}

/**
 * For each selector: is it a plain text input (not a React-Select control), and what does it show now?
 * With `blur`, the field loses focus first, which is when autocompletes throw away text that was not picked.
 */
export function pageFieldStates(selectors: string[], blur: boolean): PageResult {
  const textTypes = ['text', 'search', 'url', 'email', 'tel', ''];
  const states = selectors.map(selector => {
    const el = document.querySelector(selector);
    if (!(el instanceof HTMLInputElement)) return { plainText: false, value: '' };
    if (blur) el.blur();
    return { plainText: textTypes.includes(el.type) && !el.closest('.select__control, [class*="-control"]'), value: el.value };
  });
  return { ok: true, text: JSON.stringify(states) };
}

/** Focus a text input and empty it, ready for real (trusted) typing. */
export function pageFocusAndClear(ref: string): PageResult {
  const el = document.querySelector(`[data-asterick-ref="${ref}"]`);
  if (!(el instanceof HTMLInputElement)) return { ok: false, text: `${ref} is not a text input.` };
  el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return { ok: document.activeElement === el, text: '' };
}

/**
 * The suggestions an autocomplete currently shows for this input: visible options of known list
 * widgets below the input, else the nearest floating list positioned just below it. Each gets a ref.
 * text is a JSON array of { ref, text }.
 */
export function pageSuggestions(ref: string): PageResult {
  const input = document.querySelector(`[data-asterick-ref="${ref}"]`);
  if (!input) return { ok: false, text: '[]' };
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  };
  const box = input.getBoundingClientRect();
  const belowInput = (el: Element, slack: number) => {
    const rect = el.getBoundingClientRect();
    return rect.top >= box.bottom - 4 && rect.top <= box.bottom + slack && rect.left < box.right && rect.right > box.left;
  };
  const known = '[role=listbox] [role=option], [role=option], .dropdown-results > *, .dropdown-location, ul.autocomplete li, .pac-item';
  let options = [...document.querySelectorAll(known)].filter(el => visible(el) && belowInput(el, 600));
  // Keep the innermost match when a list item and its wrapper both matched.
  options = options.filter(el => !options.some(other => other !== el && el.contains(other)));
  if (options.length === 0) {
    // Unknown widget: a positioned list that appeared right under the input, not containing it.
    const lists = [...document.querySelectorAll('ul, ol, div')].filter(el => {
      if (el.contains(input) || el.querySelector('input, select, textarea') || !visible(el) || !belowInput(el, 40)) return false;
      const position = getComputedStyle(el).position;
      return position === 'absolute' || position === 'fixed';
    });
    const list = lists.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
    if (list) options = [...list.children].filter(child => visible(child) && (child.textContent ?? '').trim() !== '');
  }
  const w = window as unknown as { __asterickRef?: number; __asterickEpoch?: string };
  w.__asterickRef = w.__asterickRef ?? 0;
  // Same epoch rule as pageReadPage ("k3x-15": refs from another page load never match here).
  w.__asterickEpoch = w.__asterickEpoch ?? (Math.floor(Math.random() * 33_696) + 12_960).toString(36);
  const epoch = `${w.__asterickEpoch}-`;
  const found = options.slice(0, 15).map(el => {
    let optionRef = el.getAttribute('data-asterick-ref');
    if (!optionRef?.startsWith(epoch)) { optionRef = `${epoch}${++w.__asterickRef!}`; el.setAttribute('data-asterick-ref', optionRef); }
    return { ref: optionRef, text: ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100) };
  }).filter(option => !/no (results|location|matches) found|loading|searching/i.test(option.text));
  return { ok: found.length > 0, text: JSON.stringify(found) };
}

/**
 * If the element is (or sits inside) a link that opens in a new tab, return its address.
 * A page in a background tab is not allowed to open tabs, so the extension opens such links itself.
 */
export function pageNewTabLink(ref: string): PageResult {
  const element = document.querySelector(`[data-asterick-ref="${ref}"]`);
  const link = element?.closest('a[href]') as HTMLAnchorElement | null;
  if (!link) return { ok: false, text: '' };
  const target = (link.target || document.querySelector('base')?.target || '').toLowerCase();
  const opensNewTab = target !== '' && !['_self', '_top', '_parent'].includes(target);
  return { ok: opensNewTab && /^https?:/i.test(link.href), text: link.href };
}

/**
 * Read-only design audit: loaded fonts, typography of key elements, CSS variables, palette,
 * stylesheets/scripts and framework hints. Used to study how a site is built (never acts).
 */
export function pageInspectDesign(): PageResult {
  const out: string[] = [`URL: ${location.href}`, `Title: ${document.title}`];
  const metas = Array.from(document.querySelectorAll('meta[name],meta[property]'))
    .map(m => `${m.getAttribute('name') ?? m.getAttribute('property')}=${(m.getAttribute('content') ?? '').slice(0, 140)}`)
    .filter(line => /generator|description|og:|twitter:|theme-color|viewport/i.test(line));
  if (metas.length) out.push('## Meta', ...metas.slice(0, 20));

  const fonts = new Set<string>();
  try { (document as Document & { fonts: FontFaceSet }).fonts.forEach(f => fonts.add(`${f.family.replace(/"/g, '')} ${f.weight} ${f.style} [${f.status}]`)); } catch { /* ignore */ }
  out.push('## Loaded font faces', ...(fonts.size ? Array.from(fonts).slice(0, 40) : ['(none reported)']));

  const faceSrcs = new Set<string>(); const vars = new Map<string, string>(); const sheets: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet.href) sheets.push(sheet.href);
    let rules: CSSRuleList | null = null;
    try { rules = sheet.cssRules; } catch { continue; }
    const walk = (list: CSSRuleList) => {
      for (const rule of Array.from(list)) {
        if (rule instanceof CSSFontFaceRule) {
          const fam = rule.style.getPropertyValue('font-family'); const src = rule.style.getPropertyValue('src').match(/url\(([^)]+)\)/)?.[1] ?? '';
          faceSrcs.add(`${fam} ${rule.style.getPropertyValue('font-weight')} -> ${src.replace(/["']/g, '').slice(0, 120)}`);
        } else if (rule instanceof CSSStyleRule && /^(:root|html|\.dark|\[data-theme|html\.dark|:root\.dark)/.test(rule.selectorText)) {
          for (const prop of Array.from(rule.style)) if (prop.startsWith('--')) vars.set(`${rule.selectorText.slice(0, 20)} ${prop}`, rule.style.getPropertyValue(prop).trim());
        } else if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) walk((rule as CSSGroupingRule).cssRules);
      }
    };
    walk(rules);
  }
  if (faceSrcs.size) out.push('## @font-face', ...Array.from(faceSrcs).slice(0, 30));

  const pick = (selector: string) => document.querySelector(selector);
  const typo = (label: string, el: Element | null) => {
    if (!el) return;
    const s = getComputedStyle(el);
    out.push(`${label}: font=${s.fontFamily.slice(0, 90)} | ${s.fontSize}/${s.lineHeight} w${s.fontWeight} ls=${s.letterSpacing} | color=${s.color} bg=${s.backgroundColor}`);
  };
  out.push('## Typography (computed)');
  typo('body', document.body); typo('h1', pick('h1')); typo('h2', pick('h2')); typo('h3', pick('h3'));
  typo('p', pick('main p, p')); typo('a', pick('main a, a')); typo('button', pick('button')); typo('nav', pick('nav'));
  typo('code/mono', pick('code, pre, kbd, [class*="mono"]')); typo('small', pick('small, [class*="text-xs"], [class*="text-sm"]'));

  const colors = new Map<string, number>(); const families = new Map<string, number>();
  const radii = new Map<string, number>(); const shadows = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => { if (k) m.set(k, (m.get(k) ?? 0) + 1); };
  for (const el of Array.from(document.querySelectorAll('body *')).slice(0, 4000)) {
    const s = getComputedStyle(el);
    bump(colors, s.color); if (s.backgroundColor !== 'rgba(0, 0, 0, 0)') bump(colors, `bg ${s.backgroundColor}`);
    if (s.borderTopWidth !== '0px') bump(colors, `border ${s.borderTopColor}`);
    bump(families, (s.fontFamily.split(',')[0] ?? '').replace(/"/g, '').trim());
    if (s.borderRadius !== '0px') bump(radii, s.borderRadius);
    if (s.boxShadow !== 'none') bump(shadows, s.boxShadow.slice(0, 100));
  }
  const top = (m: Map<string, number>, n: number) => Array.from(m).sort((x, y) => y[1] - x[1]).slice(0, n).map(([k, c]) => `${k} (${c})`);
  out.push('## Font families in use', ...top(families, 10), '## Palette (most used)', ...top(colors, 24), '## Radii', ...top(radii, 8), '## Shadows', ...top(shadows, 6));
  if (vars.size) out.push('## CSS variables', ...Array.from(vars).slice(0, 80).map(([k, v]) => `${k}: ${v}`));

  const scripts = Array.from(document.scripts).map(s => s.src).filter(Boolean);
  const html = document.documentElement;
  const hints = [
    (window as unknown as Record<string, unknown>).__NEXT_DATA__ || scripts.some(s => s.includes('/_next/')) ? 'Next.js' : '',
    scripts.some(s => /framer/.test(s)) ? 'Framer' : '', document.querySelector('[data-astro-cid], astro-island') ? 'Astro' : '',
    document.querySelector('[class*="motion-"], [style*="transform"]') ? 'animated transforms (Motion/GSAP likely)' : '',
    /\b(flex|grid|px-\d|text-(xs|sm|lg))\b/.test(document.body.innerHTML.slice(0, 200000)) ? 'Tailwind-style classes' : '',
    scripts.some(s => /gsap/i.test(s)) ? 'GSAP' : '', scripts.some(s => /lenis/i.test(s)) || html.classList.contains('lenis') ? 'Lenis smooth scroll' : '',
    html.className ? `html class="${html.className.slice(0, 80)}"` : '',
  ].filter(Boolean);
  out.push('## Stack hints', ...(hints.length ? hints : ['(none)']), '## Stylesheets', ...sheets.slice(0, 15), '## Scripts', ...scripts.slice(0, 25));
  return { ok: true, text: out.join('\n').slice(0, 30000) };
}

/**
 * Read X (Twitter) posts from the current timeline/profile/search page as structured JSON.
 * Read-only and synchronous: optionally scrolls one screen, then returns the posts currently rendered. The
 * extension calls it repeatedly and waits in between, because pages in background tabs have their timers
 * throttled to about one a minute, which made in-page waiting time out.
 * Relies only on what X keeps for accessibility (article elements, aria-labels, lang attributes) and on
 * permalinks, not on data-testid markers, which X removed in December 2026. Creation time is decoded from
 * the status ID (a Snowflake: milliseconds since the Twitter epoch in the high bits).
 */
export function pageXTimeline(scrollFirst: boolean): PageResult {
  const TWITTER_EPOCH_MS = 1288834974657n;
  const countFrom = (label: string): number | null => {
    const match = label.replace(/,/g, '').match(/^(\d+(?:\.\d+)?)\s*([KkMm])?/);
    if (!match) return null;
    const n = Number(match[1]);
    const unit = (match[2] ?? '').toLowerCase();
    return Math.round(unit === 'k' ? n * 1e3 : unit === 'm' ? n * 1e6 : n);
  };
  const createdAt = (id: string) => {
    try { return new Date(Number((BigInt(id) >> 22n) + TWITTER_EPOCH_MS)).toISOString(); } catch { return null; }
  };
  type XPost = {
    id: string; url: string; handle: string; author: string; created_at: string | null; text: string;
    replies: number | null; reposts: number | null; likes: number | null; bookmarks: number | null; views: number | null;
    media_type: 'none' | 'image' | 'video' | 'gif' | 'card'; has_link: boolean; is_pinned: boolean; is_repost: boolean;
    reposted_by: string | null; is_reply: boolean; quoted_id: string | null; is_ad: boolean;
    images: string[]; quoted_handle: string | null; quoted_text: string | null; quoted_images: string[];
    avatar: string | null; verified: boolean | null; video_duration: string | null;
    replied_to_handle: string | null; replied_to_id: string | null;
  };
  const out = new Map<string, XPost>();
  /** True when `el` sits inside a quoted post nested within `article` (X may also wrap whole posts in links). */
  const inQuote = (article: Element, el: Element) => {
    const quote = el.closest('div[role="link"]');
    return quote !== null && quote !== article && article.contains(quote);
  };
  const textOf = (block: Element | undefined) => {
    let text = '';
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
      else if (node instanceof HTMLImageElement) text += node.alt ?? '';
      else if (node instanceof HTMLElement && node.tagName === 'BR') text += '\n';
      else node.childNodes.forEach(walk);
    };
    if (block) walk(block);
    return text.trim();
  };
  const collect = () => {
    let previous = null as { id: string; handle: string } | null;
    for (const article of document.querySelectorAll<HTMLElement>('article')) {
      const own = <T extends Element>(selector: string) => [...article.querySelectorAll<T>(selector)].filter(el => !inQuote(article, el));
      const permalink = own<HTMLAnchorElement>('a[href*="/status/"]')
        .map(a => a.getAttribute('href') ?? '')
        .map(href => href.match(/^\/([^/]+)\/status\/(\d+)$/))
        .find(Boolean);
      if (!permalink) continue;
      const handle = permalink[1] ?? '';
      const id = permalink[2] ?? '';
      const head = (article.innerText ?? '').slice(0, 300);
      const counts: Record<string, number | null> = {};
      // X labels the action bar as one string ("5 replies, 10 reposts, 20 likes, 3 bookmarks, 1000 views") and also each button.
      for (const el of own('[aria-label]')) {
        for (const found of (el.getAttribute('aria-label') ?? '').matchAll(/(\d[\d,.]*\s*[KkMm]?)\s+(repl(?:y|ies)|reposts?|likes?|bookmarks?|views?)\b/gi)) {
          const kind = /^repl/i.test(found[2]!) ? 'replies' : /^repost/i.test(found[2]!) ? 'reposts' : /^like/i.test(found[2]!) ? 'likes' : /^bookmark/i.test(found[2]!) ? 'bookmarks' : 'views';
          const value = countFrom(found[1]!);
          if (value !== null && counts[kind] === undefined) counts[kind] = value;
        }
      }
      const textBlock = own('[lang]')[0];
      const author = own<HTMLAnchorElement>(`a[href="/${handle}"]`).map(a => (a.textContent ?? '').trim()).find(t => t && !t.startsWith('@')) ?? '';
      const images = own<HTMLImageElement>('img').map(img => img.getAttribute('src') ?? '');
      const videos = own<HTMLVideoElement>('video');
      // The first frame of a video or GIF, so the writer can be told what it opens on.
      const posters = [...videos.map(v => v.getAttribute('poster') || v.poster || ''), ...images].filter(src => /^https:\/\/pbs\.twimg\.com\/(amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//.test(src));
      // The card's author: the article's own profile picture (not the quoted post's) and the verified mark in
      // the name block. Best effort: null when the markup does not carry them. Selectors not checked live.
      const avatar = images.find(src => /^https:\/\/pbs\.twimg\.com\/profile_images\//.test(src)) ?? null;
      const nameBlock = own('[data-testid="User-Name"]')[0];
      // X dropped its test ids, so the badge is found by its accessible name, next to the author's name.
      const badge = own('[aria-label*="Verified" i], [data-testid="icon-verified"]').some(el => !/verified (followers|only)/i.test(el.getAttribute('aria-label') ?? ''));
      const verified = badge ? true : nameBlock || author ? false : null;
      const duration = videos.map(v => (Number.isFinite(v.duration) && v.duration > 0 ? `${Math.floor(v.duration / 60)}:${String(Math.round(v.duration % 60)).padStart(2, '0')}` : '')).find(Boolean)
        ?? (videos.length ? [...article.querySelectorAll('span, div')].filter(el => el.children.length === 0).map(el => (el.textContent ?? '').trim()).find(t => /^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) : undefined) ?? null;
      const replyingTo = /Replying to\s*@?([A-Za-z0-9_]{1,15})/i.exec((article.innerText ?? article.textContent ?? '').slice(0, 400))?.[1] ?? null;
      const media_type: XPost['media_type'] = videos.some(v => /tweet_video/.test(v.getAttribute('src') ?? v.poster ?? '')) ? 'gif'
        : videos.length ? 'video' : images.some(src => /pbs\.twimg\.com\/media\//.test(src)) ? 'image'
        : images.some(src => /card_img/.test(src)) ? 'card' : 'none';
      // A link to the post itself (its time stamp, its photos) is no quote: only another post's link is.
      const quotesOther = (a: Element) => /\/status\/(\d+)/.exec(a.getAttribute('href') ?? '')?.[1] !== id;
      const quotedHref = [...article.querySelectorAll('div[role="link"] a[href*="/status/"]')].filter(quotesOther).map(a => a.getAttribute('href') ?? '')[0] ?? '';
      const quoteBox = [...article.querySelectorAll<HTMLElement>('div[role="link"]')].find(box => box !== article && [...box.querySelectorAll('a[href*="/status/"]')].some(quotesOther));
      const mediaOf = (srcs: string[]) => [...new Set(srcs.filter(src => /^https:\/\/pbs\.twimg\.com\/media\//.test(src)))];
      const quotedText = textOf(quoteBox?.querySelector<HTMLElement>('[lang]') ?? undefined);
      const repostLine = head.split('\n').find(line => /\breposted$/i.test(line.trim())) ?? null;
      const post: XPost = {
        id, url: `https://x.com/${handle}/status/${id}`, handle, author,
        created_at: createdAt(id),
        text: textOf(textBlock),
        replies: counts.replies ?? null, reposts: counts.reposts ?? null, likes: counts.likes ?? null,
        bookmarks: counts.bookmarks ?? null, views: counts.views ?? null,
        media_type,
        has_link: !!textBlock?.querySelector('a[href^="http"]') || media_type === 'card',
        is_pinned: /(^|\n)Pinned(\n|$)/.test(head),
        is_repost: repostLine !== null,
        reposted_by: repostLine ? repostLine.replace(/\s*reposted$/i, '').trim() : null,
        is_reply: /Replying to/i.test(head),
        quoted_id: quotedHref.match(/\/status\/(\d+)/)?.[1] ?? null,
        images: [...new Set([...mediaOf(images), ...posters])],
        quoted_handle: quotedHref.match(/^\/([^/]+)\/status\//)?.[1] ?? null,
        quoted_text: quotedText || null,
        quoted_images: mediaOf([...(quoteBox?.querySelectorAll('img') ?? [])].map(img => img.getAttribute('src') ?? '')),
        is_ad: /(^|\n)(Ad|Promoted)(\n|$)/.test(head),
        avatar, verified, video_duration: duration,
        replied_to_handle: replyingTo,
        // In a thread the post replied to sits just above, in the previous article.
        replied_to_id: replyingTo && previous?.handle.toLowerCase() === replyingTo.toLowerCase() ? previous.id : null,
      };
      previous = { id, handle };
      const seen = out.get(id);
      if (!seen || (post.views ?? -1) >= (seen.views ?? -1)) out.set(id, post);
    }
  };
  const loginWall = () => /Sign in to X|Log in to X|Something went wrong. Try reloading|Rate limit exceeded/i.test(document.body?.innerText.slice(0, 3000) ?? '');
  if (!/(^|\.)x\.com$|(^|\.)twitter\.com$/.test(location.hostname)) return { ok: false, text: `Not an X page (${location.href}). Navigate to an x.com profile, search or timeline first.` };
  if (loginWall()) return { ok: false, text: 'X shows a login wall, error or rate-limit notice. Stop and back off.' };
  if (scrollFirst) window.scrollBy({ top: window.innerHeight * 1.6, behavior: 'instant' as ScrollBehavior });
  collect();
  const followersText = [...document.querySelectorAll('a[href$="/verified_followers"], a[href$="/followers"]')]
    .map(a => (a.textContent ?? '').trim()).find(t => /Followers/i.test(t)) ?? '';
  const payload = {
    page: location.href,
    captured_at: new Date().toISOString(),
    profile_followers: followersText ? countFrom(followersText) : null,
    stopped_by_wall: loginWall(),
    posts: [...out.values()].filter(p => !p.is_ad),
    // When nothing parses, report what the page contains so markup drift is visible.
    ...(out.size === 0 ? {
      diagnostics: {
        articles: document.querySelectorAll('article').length,
        status_links: document.querySelectorAll('a[href*="/status/"]').length,
      },
    } : {}),
  };
  return { ok: true, text: JSON.stringify(payload) };
}

/**
 * The readable part of an article page: title, byline, date and body text, without menus,
 * ads, sidebars or comments. Finds the block holding the most paragraph text, like a reader view.
 */
export function pageArticle(maxChars: number): PageResult {
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  const meta = (...names: string[]) => names.map(name => document.querySelector<HTMLMetaElement>(`meta[property="${name}"], meta[name="${name}"]`)?.content).find(Boolean) ?? '';
  const noise = 'nav, header, footer, aside, form, dialog, [role=navigation], [role=complementary], [role=banner], [role=contentinfo], [aria-hidden=true], [hidden], .comments, #comments, .related, .newsletter, .share, .social, [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [id*=onetrust i], [class*=onetrust i], [class*=privacy-notice i], [aria-label*=cookie i]';
  const consent = /\b(this (web)?site uses cookies|we use cookies|accept all cookies|cookie (policy|settings|preferences)|manage (your )?(cookie|privacy) (settings|preferences))\b/i;
  // Score each ancestor (up to 3 levels) of a real paragraph by the text below it.
  const scores = new Map<Element, number>();
  for (const p of document.querySelectorAll('p')) {
    const length = clean(p.textContent).length;
    if (length < 40 || p.closest(noise) || consent.test(p.textContent ?? '')) continue;
    let node = p.parentElement;
    for (let depth = 0; node && depth < 3; depth += 1, node = node.parentElement) scores.set(node, (scores.get(node) ?? 0) + length / (depth + 1));
  }
  const root = [...scores].sort((a, b) => b[1] - a[1])[0]?.[0] ?? document.querySelector('article, main, [role=main]') ?? document.body;
  const lines: string[] = [];
  for (const el of root.querySelectorAll('p, h2, h3, h4, li, blockquote, pre')) {
    if (el.closest(noise) || (el.parentElement?.closest('p, li, blockquote, pre') && el.tagName !== 'PRE')) continue;
    const text = el.tagName === 'PRE' ? (el.textContent ?? '').trim() : clean(el.textContent);
    const tag = el.tagName;
    if (text.length < (tag === 'P' ? 25 : 3) || lines[lines.length - 1]?.endsWith(text) || consent.test(text)) continue;
    lines.push(tag.startsWith('H') ? `## ${text}` : tag === 'LI' ? `- ${text}` : tag === 'BLOCKQUOTE' ? `> ${text}` : text);
  }
  // schema.org Article/NewsArticle/BlogPosting JSON-LD is the most reliable source of headline, author and date.
  let ld: Record<string, unknown> | null = null;
  const findLd = (value: unknown): void => {
    if (ld || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(findLd); return; }
    const node = value as Record<string, unknown>;
    const type = ([] as unknown[]).concat(node['@type'] ?? []).join(' ');
    if (/Article|BlogPosting|Report/.test(type) && node.headline) { ld = node; return; }
    findLd(node['@graph']);
  };
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) { try { findLd(JSON.parse(script.textContent ?? '')); } catch { /* malformed block */ } }
  const ldText = (value: unknown): string => Array.isArray(value) ? value.map(ldText).filter(Boolean).join(', ') : value && typeof value === 'object' ? ldText((value as Record<string, unknown>).name) : typeof value === 'string' ? clean(value) : '';
  const title = clean((ld ? ldText((ld as Record<string, unknown>).headline) : '') || meta('og:title', 'twitter:title') || document.querySelector('h1')?.textContent || document.title);
  const byline = [(ld ? ldText((ld as Record<string, unknown>).author) : '') || meta('author', 'article:author'), (ld ? ldText((ld as Record<string, unknown>).datePublished) : '').slice(0, 10) || meta('article:published_time', 'date', 'pubdate').slice(0, 10), meta('og:site_name') || location.hostname].filter(Boolean).join(' · ');
  const header = [`Title: ${title}`, `URL: ${location.href}`, byline ? `By: ${byline}` : ''].filter(Boolean).join('\n');
  let body = lines.join('\n');
  // Mostly links, many short lines: a front page or section index, not one article.
  const linkText = Array.from(root.querySelectorAll('a')).reduce((sum, a) => sum + clean(a.textContent).length, 0);
  const listing = lines.length > 8 && linkText > clean(root.textContent).length * 0.5;
  if (listing) body = `(This looks like a list of stories, not one article. Open one story and read it.)\n${body}`;
  if (!body) return { ok: false, text: `${header}\nNo article text found on this page. Try get_page_text.` };
  if (body.length > maxChars) body = `${body.slice(0, maxChars).replace(/\s+\S*$/, '')}\n…(cut: ${body.length - maxChars} more characters; ask with a larger max_chars)`;
  return { ok: true, text: `${header}\n\n${body}` };
}
/**
 * click_sequence, in one injected call: click the first visible match of step 1, then wait (polling every
 * 100 ms, up to waitMs) for each next step and click it; with `repeat`, start over until step 1 matches
 * nothing, `max` rounds are done or the budget runs out. Matching is case-sensitive on the aria-label or
 * the visible text. Only buttons, links, menu items, options and tabs are ever clicked (never a field,
 * so never a password or card input), and nothing is typed. max 0 only counts step 1's matches.
 * text is JSON: { clicked: labels in order, rounds, remaining, stopped? }.
 */
export async function pageClickSequence(steps: Array<{ label: string; match: 'exact' | 'prefix' | 'contains'; role?: string; scope?: string }>, repeat: boolean, max: number, waitMs: number, budgetMs: number): Promise<PageResult> {
  const deadline = Date.now() + budgetMs;
  const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
  const clean = (value: string | null | undefined, limit = 200) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
  // Opacity is not checked: row actions ("More options") are often transparent until hovered.
  const shown = (el: Element) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const topmost = (selector: string) => [...document.querySelectorAll(selector)].filter(shown).pop() ?? null;
  const rootsFor = (scope?: string): ParentNode[] => {
    if (!scope) return [document];
    if (scope === 'dialog') return [topmost('[role=dialog], dialog[open], .artdeco-modal[role=dialog], [role=alertdialog], mat-dialog-container')].filter((root): root is Element => root !== null);
    if (scope === 'menu') return [topmost('[role=menu], [role=listbox], .mat-mdc-menu-panel, .mat-menu-panel, .cdk-overlay-pane')].filter((root): root is Element => root !== null);
    try { return [...document.querySelectorAll(scope)].filter(shown); } catch { return []; }
  };
  const clickable = 'button, a[href], input[type=button], input[type=submit], [role=button], [role=link], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=tab], mat-option';
  const roleOf = (el: Element) => el.getAttribute('role') ?? (el.matches('button, input[type=button], input[type=submit]') ? 'button' : el.matches('a[href]') ? 'link' : el.matches('mat-option') ? 'option' : '');
  const labelOf = (el: Element) => clean(el.getAttribute('aria-label')) || clean((el as HTMLElement).innerText) || clean((el as HTMLInputElement).value);
  const fits = (el: Element, step: typeof steps[number]) => {
    if (step.role && roleOf(el) !== step.role) return false;
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return false;
    return [clean(el.getAttribute('aria-label')), clean((el as HTMLElement).innerText), clean((el as HTMLInputElement).value)].filter(Boolean)
      .some(text => step.match === 'exact' ? text === step.label : step.match === 'prefix' ? text.startsWith(step.label) : text.includes(step.label));
  };
  const matches = (step: typeof steps[number]) => {
    const found = new Set<Element>();
    for (const root of rootsFor(step.scope)) for (const el of root.querySelectorAll(clickable)) if (shown(el) && fits(el, step)) found.add(el);
    // A match nested in another match (an icon button inside a list item button): keep the innermost.
    return [...found].filter(el => ![...found].some(other => other !== el && el.contains(other)));
  };
  const press = (el: Element) => {
    (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
    const rect = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, composed: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, view: window, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerover', opts)); el.dispatchEvent(new MouseEvent('mouseover', opts));
    el.dispatchEvent(new PointerEvent('pointerdown', opts)); el.dispatchEvent(new MouseEvent('mousedown', opts));
    if (el instanceof HTMLElement) el.focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', opts)); el.dispatchEvent(new MouseEvent('mouseup', opts));
    if (el instanceof HTMLElement) el.click(); else el.dispatchEvent(new MouseEvent('click', opts));
  };
  const waitFor = async (step: typeof steps[number]) => {
    for (const until = Math.min(deadline, Date.now() + waitMs); ;) {
      const found = matches(step)[0];
      if (found) return found;
      if (Date.now() >= until) return null;
      await sleep(100);
    }
  };
  const clicked: string[] = [];
  let rounds = 0;
  let stopped = '';
  const report = (ok: boolean) => ({ ok, text: JSON.stringify({ clicked, rounds, remaining: matches(steps[0]!).length, ...(stopped ? { stopped } : {}) }) });
  if (max <= 0) return report(true);
  outer: while (rounds < max) {
    if (Date.now() >= deadline) { stopped = 'time budget used up'; break; }
    const first = matches(steps[0]!)[0];
    if (!first) { if (rounds === 0) stopped = `nothing matches step 1 "${steps[0]!.label}"`; break; }
    clicked.push(labelOf(first)); press(first);
    for (const [index, step] of steps.slice(1).entries()) {
      const next = await waitFor(step);
      if (!next) { stopped = `step ${index + 2} "${step.label}" did not appear within ${waitMs} ms`; break outer; }
      clicked.push(labelOf(next)); press(next);
    }
    rounds++;
    if (!repeat) break;
    // The item must go away before the next round, or the same one would be clicked again.
    let gone = false;
    for (const until = Math.min(deadline, Date.now() + waitMs); Date.now() < until; await sleep(100)) if (!first.isConnected || !shown(first)) { gone = true; break; }
    if (!gone) { stopped = `"${labelOf(first)}" was still there ${waitMs} ms after the last step; stopped so it is not clicked twice`; break; }
  }
  if (!stopped && repeat && rounds >= max && matches(steps[0]!).length) stopped = `max ${max} rounds reached`;
  return report(rounds > 0);
}

/**
 * Find the video to capture (the one under `ref`, else the largest visible), mute and pause it, and with `time`
 * seek there and wait for the frame. Returns { x, y, width, height } of its box in CSS viewport pixels, plus its duration.
 */
export async function pageVideo(ref: string | null, time: number | null): Promise<PageResult & { rect?: { x: number; y: number; width: number; height: number }; duration?: number }> {
  const area = (el: Element) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
  const given = ref ? document.querySelector(`[data-asterick-ref="${ref}"]`) : null;
  const video = (given instanceof HTMLVideoElement ? given : given?.querySelector('video')) ?? [...document.querySelectorAll('video')].sort((a, b) => area(b) - area(a))[0];
  if (!video || area(video) === 0) return { ok: false, text: 'No visible video on this page.' };
  video.muted = true; video.pause();
  if (time !== null) {
    await new Promise<void>(done => { video.addEventListener('seeked', () => done(), { once: true }); setTimeout(done, 4000); video.currentTime = time; });
    await new Promise(done => setTimeout(done, 150));
  }
  const before = video.getBoundingClientRect();
  if (before.top < 0 || before.bottom > window.innerHeight) video.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
  const r = video.getBoundingClientRect();
  return { ok: true, text: '', rect: { x: r.left, y: r.top, width: r.width, height: r.height }, duration: Number.isFinite(video.duration) ? video.duration : 0 };
}

/** Has the page rendered its first post yet? (X loads its feed after the page.) */
export function pageHasArticle(): PageResult {
  return { ok: document.querySelector('article') !== null, text: '' };
}

/**
 * Read an X Article (long-form post) as plain text: its title, then headings, paragraphs and list items, one per line.
 * X renders the body in a rich-text container, not in the tweet-text block that pageXTimeline reads. The container is
 * found by its (former) test ids or the editor's data attributes; ok is false when none is found so the caller can
 * fall back to the page text. Self-contained: it is injected into the page.
 */
export function pageXArticle(maxChars: number): PageResult {
  const root = document.querySelector<HTMLElement>('[data-testid="twitterArticleRichTextView"], [data-testid="twitterArticleReadView"], [data-testid="longformRichTextComponent"], [data-contents="true"]');
  if (!root) return { ok: false, text: '' };
  const clean = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const title = clean(document.querySelector('[data-testid="twitter-article-title"]') ?? document.querySelector('h1') ?? { textContent: '' } as Element);
  const selector = 'h1, h2, h3, h4, p, li, blockquote, [data-block="true"]';
  const lines: string[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    if (el.querySelector(selector)) continue; // only the innermost block, so nothing is read twice
    const text = clean(el);
    if (!text) continue;
    const tag = el.tagName.toLowerCase();
    const heading = /^h[1-4]$/.test(tag) || /header/i.test(el.className?.toString() ?? '') || el.closest('[class*="header"]') !== null && /^h/.test(tag);
    lines.push(heading ? `## ${text}` : tag === 'li' || el.closest('li') ? `- ${text}` : text);
  }
  if (!lines.length) return { ok: false, text: '' };
  const body = lines.join('\n\n').replace(/\n\n(- )/g, '\n$1');
  const full = (title ? `${title}\n\n` : '') + body;
  return { ok: true, text: full.length > maxChars ? `${full.slice(0, maxChars)}\n[cut at ${maxChars} characters]` : full };
}
