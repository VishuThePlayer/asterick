import type { PageResult } from './page-scripts';

/**
 * read_job: a job posting as a short structured text, in one injected call.
 * Must be fully self-contained (injected with chrome.scripting.executeScript, no imports at run time).
 *
 * Reads schema.org JobPosting JSON-LD first (Lever, Ashby, SmartRecruiters, Workable, many career sites),
 * and falls back to the visible page (Greenhouse, LinkedIn, Workday, anything with an h1 and a description).
 * Replaces the read_page + get_page_text pair (and a screenshot when the text was cut or unclear) with one
 * result of the title, company, location, pay, the description by section and a ref for the Apply button.
 *
 * Output:
 *   Title: <title> at <company>
 *   URL: <href>
 *   Company / Location / Type / Salary / Posted: only the ones the page shows
 *   Apply: <ref> a "Apply"      (the ref works with click, like one from read_page)
 *   Form: <n> fields on this page ...  (when the form is already on the page)
 *   Source: json-ld | page
 *   <blank line>, then the description as "## Heading" and text, "- " bullets.
 */
export function pageJob(maxChars: number): PageResult {
  const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const meta = (...names: string[]) => names.map(name => document.querySelector<HTMLMetaElement>(`meta[property="${name}"], meta[name="${name}"]`)?.content).find(Boolean) ?? '';
  const shown = (el: Element) => {
    if (el.closest('[hidden], [aria-hidden=true]')) return false;
    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    if (rect && rect.width === 0 && rect.height === 0) return false;
    try { const style = getComputedStyle(el); if (style.display === 'none' || style.visibility === 'hidden') return false; } catch { /* no layout: treat as shown */ }
    return true;
  };

  // --- schema.org JobPosting ---
  type Json = Record<string, unknown>;
  const find = (value: unknown): Json | null => {
    if (Array.isArray(value)) { for (const item of value) { const hit = find(item); if (hit) return hit; } return null; }
    if (!value || typeof value !== 'object') return null;
    const node = value as Json;
    const type = node['@type'];
    if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) return node;
    return find(node['@graph']);
  };
  let posting: Json | null = null;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { posting = find(JSON.parse(script.textContent ?? '')); } catch { /* malformed block */ }
    if (posting) break;
  }
  const str = (value: unknown): string => typeof value === 'string' ? clean(value) : typeof value === 'number' ? String(value) : '';
  const named = (value: unknown): string => Array.isArray(value) ? value.map(named).filter(Boolean).join(', ') : value && typeof value === 'object' ? str((value as Json).name) : str(value);
  const money = (amount: number) => amount.toLocaleString('en-US');

  // --- turn description HTML into "## heading" / "- bullet" / paragraph lines ---
  const blocks = (root: Element): string[] => {
    const lines: string[] = [];
    const push = (text: string) => { if (text && lines[lines.length - 1] !== text) lines.push(text); };
    const walk = (node: Element) => {
      for (const child of Array.from(node.children)) {
        const tag = child.tagName.toLowerCase();
        if (/^(script|style|noscript|svg|template|button|form|nav|footer|aside)$/.test(tag)) continue;
        if (/^h[1-6]$/.test(tag)) { const text = clean(child.textContent); if (text) push(`## ${text}`); continue; }
        if (tag === 'li') { const text = clean(child.textContent); if (text) push(`- ${text}`); continue; }
        // A paragraph that is only bold text is a heading ("<p><strong>What you'll do</strong></p>").
        if (tag === 'p') {
          const text = clean(child.textContent);
          const bold = clean(child.querySelector('strong, b')?.textContent);
          if (text && text.length < 80 && bold === text && !/[.!?]$/.test(text)) push(`## ${text.replace(/:$/, '')}`);
          else if (text) push(text);
          continue;
        }
        if (child.querySelector('p, li, h1, h2, h3, h4, h5, h6, div, ul, ol')) { walk(child); continue; }
        const text = clean(child.textContent);
        if (text) push(text);
      }
    };
    walk(root);
    return lines;
  };
  const htmlToLines = (html: string): string[] => {
    let source = html;
    // Some sites double-escape the HTML ("&lt;p&gt;…"): decode once when no real tags are present.
    if (!/<[a-z][^>]*>/i.test(source) && /&lt;[a-z]/i.test(source)) source = new DOMParser().parseFromString(`<!doctype html><html><body>${source}</body></html>`, 'text/html').body.textContent ?? '';
    const body = new DOMParser().parseFromString(`<!doctype html><html><body>${source}</body></html>`, 'text/html').body;
    return blocks(body);
  };

  const noise = 'nav, header, footer, aside, form, dialog, [role=navigation], [role=banner], [role=contentinfo], [role=dialog], [aria-hidden=true], [hidden], [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [id*=onetrust i], [class*=onetrust i], [class*=privacy-notice i], [aria-label*=cookie i]';
  let title = '';
  let company = '';
  let location_ = '';
  let type = '';
  let salary = '';
  let posted = '';
  let lines: string[] = [];
  let source = 'page';

  if (posting) {
    source = 'json-ld';
    title = str(posting.title);
    company = named(posting.hiringOrganization);
    const places = (Array.isArray(posting.jobLocation) ? posting.jobLocation : [posting.jobLocation]).filter(Boolean) as Json[];
    location_ = [...new Set(places.map(place => {
      const address = (place.address ?? {}) as Json;
      return [str(address.addressLocality), str(address.addressRegion), str(address.addressCountry)].filter(Boolean).join(', ') || str(place.name);
    }).filter(Boolean))].join(' | ');
    if (str(posting.jobLocationType).toUpperCase() === 'TELECOMMUTE') location_ = [location_, 'Remote'].filter(Boolean).join(' | ');
    const types = Array.isArray(posting.employmentType) ? posting.employmentType : [posting.employmentType];
    type = types.map(item => str(item).replace(/_/g, '-').toLowerCase()).filter(Boolean).join(', ');
    const pay = posting.baseSalary as Json | undefined;
    if (pay && typeof pay === 'object') {
      const value = (pay.value ?? {}) as Json;
      const low = Number(value.minValue ?? value.value); const high = Number(value.maxValue ?? value.value);
      if (Number.isFinite(low) && low > 0) salary = `${str(pay.currency)} ${money(low)}${Number.isFinite(high) && high > low ? `–${money(high)}` : ''}${str(value.unitText) ? ` per ${str(value.unitText).toLowerCase()}` : ''}`.trim();
    }
    posted = str(posting.datePosted).slice(0, 10);
    lines = htmlToLines(typeof posting.description === 'string' ? posting.description : '');
  }

  // --- the visible page: fills what the JSON-LD lacks, and everything when there is none ---
  const main = document.querySelector('main, [role=main]') ?? document.body;
  const h1 = Array.from(main.querySelectorAll('h1')).find(el => !el.closest(noise) && clean(el.textContent)) ?? Array.from(document.querySelectorAll('h1')).find(el => clean(el.textContent));
  title = title || clean(h1?.textContent) || clean(meta('og:title')) || clean(document.title);
  const pageTitle = clean(document.title);
  if (!company) {
    company = clean(meta('og:site_name'))
      || /(?:\sat\s|\s@\s)(.+?)(?:\s[|–—-]\s.*)?$/.exec(pageTitle)?.[1]
      || clean(document.querySelector('[class*=company-name i], [data-company], .job-details-jobs-unified-top-card__company-name')?.textContent)
      || '';
    company = clean(company);
  }
  if (!lines.length) {
    const candidates = ['#job-details', '.jobs-description__content', '.jobs-box__html-content', '[class*=job-post i]', '[class*=job-description i]', '[class*=jobdescription i]', '[id*=job-description i]', '[data-automation-id=jobPostingDescription]', 'article', '#content', '.content']
      .flatMap(selector => Array.from(document.querySelectorAll(selector)))
      .filter(el => !el.closest(noise) && clean(el.textContent).length > 300);
    // The smallest block that still holds most of the page's text is the description; fall back to main.
    const pageLength = clean(main.textContent).length;
    const root = candidates.sort((a, b) => clean(a.textContent).length - clean(b.textContent).length).find(el => clean(el.textContent).length >= pageLength * 0.5) ?? candidates[0] ?? main;
    lines = blocks(root).filter(line => !/^(apply( now| for this job| to this job)?|share|save|back to jobs|create alert)$/i.test(line.replace(/^## /, '')) && !/^## (about the job|job description)$/i.test(line));
    const consent = /\b(this (web)?site uses cookies|cookie (policy|settings|preferences)|accept all cookies|we use cookies)\b/i;
    lines = lines.filter(line => !consent.test(line));
    // The title is already in the header.
    if (lines[0] && clean(lines[0].replace(/^## /, '')) === title) lines.shift();
  }
  if (!location_) {
    const place = document.querySelector('[class*=location i]:not(input):not(select), [data-qa*=location i], [data-automation-id=locations], [data-testid*=location i], .job-details-jobs-unified-top-card__bullet');
    location_ = place && !place.closest(noise) ? clean(place.textContent).replace(/^locations?:?\s*/i, '').slice(0, 120) : '';
  }
  if (location_ && clean(lines[0]) === location_) lines.shift();
  const bodyText = lines.join('\n');
  if (!salary) {
    const range = /(?:[$€£₹]|\b(?:USD|EUR|GBP|INR|CAD|AUD)\s?)\s?\d[\d,.]*\s?[kKlL]?(?:\s?(?:-|–|—|to)\s?(?:[$€£₹]|\b(?:USD|EUR|GBP|INR|CAD|AUD)\s?)?\s?\d[\d,.]*\s?(?:[kKlL](?:PA|pa)?\b)?)?(?:\s?(?:per|\/)\s?(?:year|yr|annum|month|hour|hr))?/i;
    salary = range.exec(bodyText.slice(0, 20_000))?.[0]?.trim() ?? '';
    // A lone "$5" in the text is not a salary: keep it only when it has a range, a k/L suffix, or a period.
    if (salary && !/(?:-|–|—|\bto\b|[kKlL]\b|per|\/)/.test(salary) && !/\d{5,}|\d{1,3},\d{3}/.test(salary)) salary = '';
  }

  // --- the Apply control, with a ref like read_page's ---
  const w = window as unknown as { __asterickRef?: number; __asterickEpoch?: string; __asterickRefMeta?: Record<string, { label: string; tag: string; type: string }> };
  w.__asterickRef = w.__asterickRef ?? 0;
  w.__asterickEpoch = w.__asterickEpoch ?? (Math.floor(Math.random() * 33_696) + 12_960).toString(36);
  const epoch = `${w.__asterickEpoch}-`;
  const applyWords = /^(easy apply|apply( now| for this job| to this job| for this position| on company website| externally| here)?|apply$)/i;
  const apply = Array.from(document.querySelectorAll<HTMLElement>('a[href], button, [role=button]'))
    .filter(el => applyWords.test(clean(el.getAttribute('aria-label') || el.textContent)) && clean(el.textContent || el.getAttribute('aria-label')).length < 40 && !el.closest('nav, footer, [role=dialog]') && shown(el))
    .sort((a, b) => Number(b.tagName === 'BUTTON' || b.tagName === 'A') - Number(a.tagName === 'BUTTON' || a.tagName === 'A'))[0];
  let applyLine = 'Apply: none found (the form may already be open: use read_page filter "form")';
  if (apply) {
    let ref = apply.getAttribute('data-asterick-ref');
    if (!ref?.startsWith(epoch)) { ref = `${epoch}${++w.__asterickRef}`; apply.setAttribute('data-asterick-ref', ref); }
    const label = clean(apply.getAttribute('aria-label') || apply.textContent).slice(0, 40);
    (w.__asterickRefMeta = w.__asterickRefMeta ?? {})[ref] = { label, tag: apply.tagName.toLowerCase(), type: '' };
    applyLine = `Apply: ${ref} ${apply.tagName.toLowerCase()} "${label}"`;
  }
  const fields = Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=search]), select, textarea')).filter(el => !el.closest('nav, header, footer') && shown(el)).length;

  if (!title || (bodyText.length < 200 && !posting)) {
    return { ok: false, text: `URL: ${location.href}\nTitle: ${title}\nNo job description found on this page (it may still be loading, or this is a list of jobs). Use read_page or get_page_text.` };
  }
  let body = bodyText;
  if (body.length > maxChars) body = `${body.slice(0, maxChars).replace(/\s+\S*$/, '')}\n…(cut: ${body.length - maxChars} more characters; call read_job with a larger max_chars)`;
  const head = [
    `Title: ${title}${company ? ` at ${company}` : ''}`,
    `URL: ${location.href}`,
    company ? `Company: ${company}` : '',
    location_ ? `Location: ${location_}` : '',
    type ? `Type: ${type}` : '',
    salary ? `Salary: ${salary}` : '',
    posted ? `Posted: ${posted}` : '',
    applyLine,
    fields >= 3 ? `Form: ${fields} fields on this page (read_page filter "form" lists them)` : '',
    `Source: ${source}`,
  ].filter(Boolean).join('\n');
  return { ok: true, text: `${head}\n\n${body}` };
}
