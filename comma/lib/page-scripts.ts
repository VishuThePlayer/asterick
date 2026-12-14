/**
 * Functions injected into web pages with chrome.scripting.executeScript.
 * They must be fully self-contained (no imports, no outer variables).
 */

export type PageResult = { ok: boolean; text: string };

/**
 * Build a compact element list with stable refs (data-asterick-ref).
 * Filters: interactive (default), all (adds link targets), form (controls only, for long forms),
 * auto (form when the page has 5+ visible form controls, else interactive).
 */
export function pageReadPage(requested: 'interactive' | 'all' | 'form' | 'auto'): PageResult {
  const w = window as unknown as { __asterickRef?: number; __asterickEpoch?: string };
  w.__asterickRef = w.__asterickRef ?? 0;
  // Each page load gets its own random epoch ("k3x"), so refs look like "k3x-15". The counter restarts on
  // every new document; without the epoch an old "r15" would silently hit a different element there.
  w.__asterickEpoch = w.__asterickEpoch ?? (Math.floor(Math.random() * 33_696) + 12_960).toString(36);
  const epoch = `${w.__asterickEpoch}-`;
  const clean = (value: string | null | undefined, max = 60) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  // Text a person can see: skips hidden nodes (hidden helper text like "No location found…" used to leak into labels)
  // and puts a space between text blocks. `until` stops at that element; `skip` leaves out those subtrees (option labels).
  const textOf = (root: Element, max = 200, until: Element | null = null, skip: Set<Element> | null = null): string => {
    const parts: string[] = [];
    let length = 0;
    let reachedUntil = false;
    const walk = (node: Node) => {
      if (reachedUntil || length > max) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (text) { parts.push(text); length += text.length + 1; }
        return;
      }
      if (!(node instanceof Element)) return;
      if (node !== root) {
        if (node.matches('script, style, noscript, template, [hidden], [aria-hidden=true]')) return;
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return;
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0 && style.display !== 'contents') return;
      }
      if (until && node === until) { reachedUntil = true; return; }
      if (skip?.has(node)) { if (until && node.contains(until)) reachedUntil = true; return; }
      for (const child of node.childNodes) walk(child);
    };
    walk(root);
    return clean(parts.join(' '), max);
  };
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  };
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) { const text = labelledby.split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' '); if (clean(text)) return clean(text); }
    if (el.id) { const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); const text = label ? textOf(label) : ''; if (text) return clean(text); }
    const wrapping = el.closest('label');
    const wrappingText = wrapping ? textOf(wrapping) : '';
    if (wrappingText) return clean(wrappingText);
    const placeholder = el.getAttribute('placeholder');
    // "Start typing..." and the like say nothing about the field: fall through to the text next to it.
    if (placeholder && !/^(start typing|type here|type to|search\b|select\b|choose\b)/i.test(placeholder)) return clean(placeholder);
    // Custom controls (a div with role="button", like a pre-selected resume card) are named by their own text too.
    const text = el.matches('button, a, [role=button], [role=link], [role=tab], [role=menuitem], [role=option]') ? textOf(el) : '';
    if (text) return clean(text);
    // Nearest preceding text in the same field container (common in custom forms).
    let node: Element | null = el.parentElement;
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      const candidate = textOf(node, 81);
      if (candidate && candidate.length < 80) return candidate;
    }
    return clean(el.getAttribute('name') ?? el.getAttribute('data-automation-id') ?? el.getAttribute('title'));
  };
  // Radio buttons and checkboxes only make sense with their question: find it (fieldset legend, labelled group,
  // else the text before the options inside the container shared by all inputs with the same name).
  const choiceSelector = 'input[type=radio], input[type=checkbox], [role=radio], [role=checkbox]';
  type ChoiceGroup = { question: string; members: Element[]; multiple: boolean; required: boolean };
  const groupByMember = new Map<Element, ChoiceGroup>();
  const lowestCommonAncestor = (nodes: Element[]): Element | null => {
    let ancestor: Element | null = nodes[0] ?? null;
    while (ancestor && !nodes.every(node => ancestor!.contains(node))) ancestor = ancestor.parentElement;
    return ancestor;
  };
  const questionNear = (members: Element[]): string => {
    const first = members[0]!;
    const optionLabels = new Set<Element>();
    for (const member of members) {
      const wrapping = member.closest('label');
      if (wrapping) optionLabels.add(wrapping);
      if (member.id) for (const label of document.querySelectorAll(`label[for="${CSS.escape(member.id)}"]`)) optionLabels.add(label);
    }
    let container: Element | null = members.length > 1 ? lowestCommonAncestor(members) : first.parentElement;
    for (let depth = 0; container && container !== document.body && depth < 5; depth++, container = container.parentElement) {
      // A container that also holds other fields covers several questions: stop.
      if ([...container.querySelectorAll('input:not([type=hidden]), select, textarea')].some(control => !members.includes(control))) return '';
      const text = textOf(container, 200, first, optionLabels);
      // A lone checkbox under a long block of text (a review summary) is not answering that text.
      if (members.length === 1 && first.matches('[type=checkbox], [role=checkbox]') && text.length > 140) return '';
      if (text) return clean(text, 140);
    }
    return '';
  };
  const groupOf = (el: Element): ChoiceGroup => {
    const known = groupByMember.get(el);
    if (known) return known;
    const radio = el.matches('input[type=radio], [role=radio]');
    const kind = radio ? 'input[type=radio], [role=radio]' : 'input[type=checkbox], [role=checkbox]';
    let members: Element[] = [el];
    let question = '';
    let labelledRoot: Element | null = null;
    for (let root = el.closest('fieldset, [role=radiogroup], [role=group]'); root && !question; root = root.parentElement?.closest('fieldset, [role=radiogroup], [role=group]') ?? null) {
      const legend = root.tagName === 'FIELDSET' ? root.querySelector('legend') : null;
      const labelledby = root.getAttribute('aria-labelledby');
      const fromAria = clean((labelledby ? labelledby.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ') : '') || root.getAttribute('aria-label'), 140);
      const candidate = legend ? textOf(legend, 140) : fromAria;
      const inside = [...root.querySelectorAll(kind)];
      // The container must hold only choices (and at most one radio name), or its title is not this question.
      const onlyChoices = !root.querySelector('input:not([type=radio]):not([type=checkbox]):not([type=hidden]), select, textarea');
      const radioNames = new Set(inside.map(item => item.getAttribute('name') ?? ''));
      if (candidate && onlyChoices && (!radio || radioNames.size <= 1)) { question = candidate; members = inside; labelledRoot = root; }
    }
    if (!question) {
      const name = el.getAttribute('name');
      if (name && el instanceof HTMLInputElement) members = [...(el.form ?? document).querySelectorAll(`input[type=${el.type}][name="${CSS.escape(name)}"]`)];
      question = questionNear(members);
    }
    const required = members.some(member => member.matches(':required, [aria-required=true]')) || labelledRoot?.getAttribute('aria-required') === 'true' || /[✱*]\s*$/.test(question);
    const group: ChoiceGroup = { question, members, multiple: !radio, required };
    for (const member of members) groupByMember.set(member, group);
    return group;
  };
  const groupHeader = (group: ChoiceGroup) => {
    const question = group.question.replace(/\s*[✱*]+\s*$/, '').trim();
    const chosen = group.members.filter(member => (member as HTMLInputElement).checked || member.getAttribute('aria-checked') === 'true').map(member => labelOf(member));
    return `Question: "${question.length > 140 ? `${question.slice(0, 139).trimEnd()}…` : question}" (${group.required ? 'required' : 'optional'}, ${group.multiple ? (group.required ? 'pick one or more' : 'pick any') : 'pick one'}, ${chosen.length ? `answered: ${chosen.join(', ')}` : 'not answered'})`;
  };
  const selector = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=checkbox], [role=radio], [role=combobox], [role=option], [role=tab], [role=menuitem], [contenteditable=true], [data-automation-id]';
  const lines: string[] = [];
  // A modal dialog (LinkedIn Easy Apply, cookie walls, confirm boxes) covers the page: only what
  // is inside it can be used, so only that is listed. The topmost visible dialog wins. Angular Material
  // (Gemini, Google apps) puts dialogs in mat-dialog-container and menus in .cdk-overlay-pane.
  const dialogs = [...document.querySelectorAll('[role=dialog][aria-modal=true], dialog[open], .artdeco-modal[role=dialog], [role=alertdialog], mat-dialog-container, .cdk-overlay-pane')]
    .filter(visible).filter(el => el.querySelector('input, select, textarea, button'));
  const dialog = dialogs.length ? dialogs[dialogs.length - 1]! : null;
  const scope: ParentNode = dialog ?? document;
  const headings = [...scope.querySelectorAll('h1, h2, h3')].filter(visible).slice(0, 8).map(h => `# ${clean(h.textContent, 100)}`);
  lines.push(`URL: ${location.href}`, `Title: ${clean(document.title, 120)}`, ...headings);
  const alerts = [...document.querySelectorAll('[role=alert], .error, .error-message, [aria-invalid=true]')].filter(visible).slice(0, 6);
  for (const alert of alerts) { const text = clean((alert as HTMLElement).innerText || alert.getAttribute('aria-label'), 140); if (text) lines.push(`! ${text}`); }
  const captcha = document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile, #challenge-form');
  // Invisible reCAPTCHA (Greenhouse, Lever) is always on the page; only a real, sizeable challenge counts.
  const captchaBox = captcha?.getBoundingClientRect();
  if (captcha && visible(captcha) && captchaBox && captchaBox.width > 120 && captchaBox.height > 60 && !captcha.closest('.grecaptcha-badge') && !/size=invisible/.test((captcha as HTMLIFrameElement).src ?? '')) lines.push('! CAPTCHA/bot check visible — call wait_for_human.');
  const frames = [...document.querySelectorAll('iframe[src]')].filter(frame => visible(frame) && frame.getBoundingClientRect().height > 200).map(frame => (frame as HTMLIFrameElement).src)
    .filter(src => { try { const url = new URL(src); return url.host !== location.host && /greenhouse|lever|ashby|workday|smartrecruiters|icims|jobvite|apply/i.test(url.host + url.pathname); } catch { return false; } });
  for (const src of frames.slice(0, 3)) lines.push(`! Application form is in an iframe — navigate to: ${src}`);

  const controlSelector = 'input:not([type=hidden]), select, textarea, [role=combobox], [role=checkbox], [role=radio], [role=textbox], [contenteditable=true]';
  let filter: 'interactive' | 'all' | 'form' = requested === 'auto' ? 'interactive' : requested;
  if (requested === 'auto' && [...document.querySelectorAll(controlSelector)].filter(visible).length >= 5) filter = 'form';
  // A button belongs to the form view when it sits in/right after a form or looks like a step button.
  const stepWords = /\b(next|continue|submit|upload|attach|apply|save|review|send|finish|back|previous)\b/i;
  const isFormButton = (el: Element) => {
    if (el.matches('a') && /(attach|upload).{0,12}(resume|cv)/i.test((el as HTMLElement).innerText ?? '')) return true;
    if (!el.matches('button, [role=button], input[type=submit], input[type=button]')) return false;
    const label = (el as HTMLInputElement).value || (el as HTMLElement).innerText || el.getAttribute('aria-label') || '';
    return Boolean(el.closest('form')) || Boolean(el.previousElementSibling?.matches('form') || el.parentElement?.previousElementSibling?.matches('form')) || stepWords.test(label);
  };

  // Remember what each ref stood for, so pageReviveRef can find the element again after a re-render.
  const refWindow = window as unknown as { __asterickRefMeta?: Record<string, { label: string; tag: string; type: string; name?: string; value?: string }> };
  const meta = (refWindow.__asterickRefMeta = refWindow.__asterickRefMeta ?? {});
  let count = 0;
  let openGroup: ChoiceGroup | null = null;
  const isMenu = dialog !== null && dialog.matches('.cdk-overlay-pane') && !dialog.querySelector('mat-dialog-container, [role=dialog], [role=alertdialog]');
  if (dialog) lines.push(isMenu ? '! A menu/overlay is open: only its contents are listed. Press Escape to close it.' : '! A dialog is open: only its contents are listed. Close it to reach the page behind.');
  for (const el of scope.querySelectorAll(selector)) {
    if (count >= 180) { lines.push('… (more elements; scroll and read_page again)'); break; }
    if (!visible(el)) continue;
    if (filter !== 'all' && el.matches('[data-automation-id]') && !el.matches('a, button, input, select, textarea, [role], [contenteditable]')) continue;
    if (filter === 'form' && !el.matches(controlSelector) && !isFormButton(el)) continue;
    let ref = el.getAttribute('data-asterick-ref');
    if (!ref?.startsWith(epoch)) { ref = `${epoch}${++w.__asterickRef}`; el.setAttribute('data-asterick-ref', ref); }
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    const type = el instanceof HTMLInputElement ? el.type : '';
    // Plain text inputs are the common case: no "[text]" suffix. An empty value is shown as nothing.
    let kind = role ? `${tag}[${role}]` : type && type !== 'text' ? `${tag}[${type}]` : tag;
    const auto = el.getAttribute('data-automation-id');
    if (auto) kind += `{${auto}}`;
    let value = '';
    if (el instanceof HTMLInputElement) {
      if (type === 'password') value = el.value ? ' = "••••"' : '';
      else if (type === 'checkbox' || type === 'radio') value = el.checked ? ' [checked]' : ' [ ]';
      else if (type === 'file') value = el.files?.length ? ` = "${el.files[0]?.name}"` : '';
      else {
        // React-Select & co: the typed text is empty; the chosen value lives in a sibling element.
        const control = el.closest('.select__control, [class*="-control"]');
        const chosen = !el.value && control ? [...control.querySelectorAll('.select__single-value, [class*="singleValue"], [class*="single-value"], .select__multi-value__label, [class*="multiValue"] [class*="label"]')].map(node => clean(node.textContent, 40)).filter(Boolean).join(', ') : '';
        value = chosen ? ` = "${chosen}" (selected)` : el.value ? ` = "${clean(el.value, 60)}"` : '';
      }
    } else if (el instanceof HTMLTextAreaElement) value = el.value ? ` = "${clean(el.value, 60)}"` : '';
    else if (el instanceof HTMLSelectElement) value = `${el.selectedOptions[0]?.text ? ` = "${clean(el.selectedOptions[0].text, 40)}"` : ''} options: ${[...el.options].slice(0, 10).map(option => clean(option.text, 25)).join(' | ')}`;
    else if (el.getAttribute('aria-checked')) value = el.getAttribute('aria-checked') === 'true' ? ' [checked]' : ' [ ]';
    // Autocompletes reject text that was not picked from their list: tell the model up front.
    const autocompletes = el instanceof HTMLInputElement && !el.list && !el.closest('.select__control, [class*="-control"]')
      && ['text', 'search', ''].includes(type) && (role === 'combobox' || el.hasAttribute('aria-autocomplete') || ['listbox', 'true'].includes(el.getAttribute('aria-haspopup') ?? '') || Boolean(el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns')));
    const flags = [autocompletes ? '(autocomplete: type, then pick a suggestion)' : '', el.matches(':required, [aria-required=true]') ? 'required' : '', (el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true' ? 'disabled' : '', el === document.activeElement ? 'focused' : ''].filter(Boolean).join(' ');
    const href = el instanceof HTMLAnchorElement && filter === 'all' ? ` -> ${el.href.slice(0, 100)}` : '';
    const label = labelOf(el);
    meta[ref] = { label, tag, type, ...(type === 'radio' || type === 'checkbox' ? { name: el.getAttribute('name') ?? '', value: el.getAttribute('value') ?? '' } : {}) };
    // The options of one question are listed under ONE "Question:" line, indented.
    const group = el.matches(choiceSelector) ? groupOf(el) : null;
    const grouped = group !== null && group.question !== '' && (group.members.length > 1 || !label.toLowerCase().includes(group.question.toLowerCase().slice(0, 30)));
    if (grouped && group !== openGroup) lines.push(groupHeader(group));
    openGroup = grouped ? group : null;
    if (grouped) {
      const optionFlags = flags.replace(/\brequired\b ?/, '').trim();
      lines.push(`  ${ref} ${type === 'radio' || type === 'checkbox' ? type : role} "${label}"${value}${optionFlags ? ` ${optionFlags}` : ''}`);
    } else lines.push(`${ref} ${kind} "${label}"${value}${flags ? ` ${flags}` : ''}${href}`);
    count++;
  }
  if (filter === 'form') lines.push('(form view: links/menus hidden; filter "interactive" shows them. No "=" means empty.)');
  return { ok: true, text: lines.join('\n') };
}

/**
 * Loose search: words in any order, case-insensitive, against label/aria-label/placeholder/name/text.
 * `exact`: the aria-label or visible text must equal the query, case kept. `role`: only that ARIA role
 * (implicit ones too: button, link, textbox…). `scope`: "dialog" / "menu" (the topmost open one) or a CSS selector.
 */
export function pageFind(query: string, exact = false, role = '', scope = ''): PageResult {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results: Array<{ score: number; line: string }> = [];
  const w = window as unknown as { __asterickRef?: number; __asterickEpoch?: string; __asterickRefMeta?: Record<string, { label: string; tag: string; type: string; name?: string; value?: string }> };
  w.__asterickRef = w.__asterickRef ?? 0;
  // Same epoch rule as pageReadPage.
  w.__asterickEpoch = w.__asterickEpoch ?? (Math.floor(Math.random() * 33_696) + 12_960).toString(36);
  const epoch = `${w.__asterickEpoch}-`;
  const meta = (w.__asterickRefMeta = w.__asterickRefMeta ?? {});
  // Same label and question rules as read_page (self-contained copy: injected functions cannot share code).
  const clean = (value: string | null | undefined, max = 60) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  // Text a person can see: skips hidden nodes (hidden helper text like "No location found…" used to leak into labels)
  // and puts a space between text blocks. `until` stops at that element; `skip` leaves out those subtrees (option labels).
  const textOf = (root: Element, max = 200, until: Element | null = null, skip: Set<Element> | null = null): string => {
    const parts: string[] = [];
    let length = 0;
    let reachedUntil = false;
    const walk = (node: Node) => {
      if (reachedUntil || length > max) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (text) { parts.push(text); length += text.length + 1; }
        return;
      }
      if (!(node instanceof Element)) return;
      if (node !== root) {
        if (node.matches('script, style, noscript, template, [hidden], [aria-hidden=true]')) return;
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return;
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0 && style.display !== 'contents') return;
      }
      if (until && node === until) { reachedUntil = true; return; }
      if (skip?.has(node)) { if (until && node.contains(until)) reachedUntil = true; return; }
      for (const child of node.childNodes) walk(child);
    };
    walk(root);
    return clean(parts.join(' '), max);
  };
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) { const text = labelledby.split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' '); if (clean(text)) return clean(text); }
    if (el.id) { const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); const text = label ? textOf(label) : ''; if (text) return clean(text); }
    const wrapping = el.closest('label');
    const wrappingText = wrapping ? textOf(wrapping) : '';
    if (wrappingText) return clean(wrappingText);
    const placeholder = el.getAttribute('placeholder');
    // "Start typing..." and the like say nothing about the field: fall through to the text next to it.
    if (placeholder && !/^(start typing|type here|type to|search\b|select\b|choose\b)/i.test(placeholder)) return clean(placeholder);
    // Custom controls (a div with role="button", like a pre-selected resume card) are named by their own text too.
    const text = el.matches('button, a, [role=button], [role=link], [role=tab], [role=menuitem], [role=option]') ? textOf(el) : '';
    if (text) return clean(text);
    // Nearest preceding text in the same field container (common in custom forms).
    let node: Element | null = el.parentElement;
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      const candidate = textOf(node, 81);
      if (candidate && candidate.length < 80) return candidate;
    }
    return clean(el.getAttribute('name') ?? el.getAttribute('data-automation-id') ?? el.getAttribute('title'));
  };
  // Radio buttons and checkboxes only make sense with their question: find it (fieldset legend, labelled group,
  // else the text before the options inside the container shared by all inputs with the same name).
  const choiceSelector = 'input[type=radio], input[type=checkbox], [role=radio], [role=checkbox]';
  type ChoiceGroup = { question: string; members: Element[]; multiple: boolean; required: boolean };
  const groupByMember = new Map<Element, ChoiceGroup>();
  const lowestCommonAncestor = (nodes: Element[]): Element | null => {
    let ancestor: Element | null = nodes[0] ?? null;
    while (ancestor && !nodes.every(node => ancestor!.contains(node))) ancestor = ancestor.parentElement;
    return ancestor;
  };
  const questionNear = (members: Element[]): string => {
    const first = members[0]!;
    const optionLabels = new Set<Element>();
    for (const member of members) {
      const wrapping = member.closest('label');
      if (wrapping) optionLabels.add(wrapping);
      if (member.id) for (const label of document.querySelectorAll(`label[for="${CSS.escape(member.id)}"]`)) optionLabels.add(label);
    }
    let container: Element | null = members.length > 1 ? lowestCommonAncestor(members) : first.parentElement;
    for (let depth = 0; container && container !== document.body && depth < 5; depth++, container = container.parentElement) {
      // A container that also holds other fields covers several questions: stop.
      if ([...container.querySelectorAll('input:not([type=hidden]), select, textarea')].some(control => !members.includes(control))) return '';
      const text = textOf(container, 200, first, optionLabels);
      // A lone checkbox under a long block of text (a review summary) is not answering that text.
      if (members.length === 1 && first.matches('[type=checkbox], [role=checkbox]') && text.length > 140) return '';
      if (text) return clean(text, 140);
    }
    return '';
  };
  const groupOf = (el: Element): ChoiceGroup => {
    const known = groupByMember.get(el);
    if (known) return known;
    const radio = el.matches('input[type=radio], [role=radio]');
    const kind = radio ? 'input[type=radio], [role=radio]' : 'input[type=checkbox], [role=checkbox]';
    let members: Element[] = [el];
    let question = '';
    let labelledRoot: Element | null = null;
    for (let root = el.closest('fieldset, [role=radiogroup], [role=group]'); root && !question; root = root.parentElement?.closest('fieldset, [role=radiogroup], [role=group]') ?? null) {
      const legend = root.tagName === 'FIELDSET' ? root.querySelector('legend') : null;
      const labelledby = root.getAttribute('aria-labelledby');
      const fromAria = clean((labelledby ? labelledby.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ') : '') || root.getAttribute('aria-label'), 140);
      const candidate = legend ? textOf(legend, 140) : fromAria;
      const inside = [...root.querySelectorAll(kind)];
      // The container must hold only choices (and at most one radio name), or its title is not this question.
      const onlyChoices = !root.querySelector('input:not([type=radio]):not([type=checkbox]):not([type=hidden]), select, textarea');
      const radioNames = new Set(inside.map(item => item.getAttribute('name') ?? ''));
      if (candidate && onlyChoices && (!radio || radioNames.size <= 1)) { question = candidate; members = inside; labelledRoot = root; }
    }
    if (!question) {
      const name = el.getAttribute('name');
      if (name && el instanceof HTMLInputElement) members = [...(el.form ?? document).querySelectorAll(`input[type=${el.type}][name="${CSS.escape(name)}"]`)];
      question = questionNear(members);
    }
    const required = members.some(member => member.matches(':required, [aria-required=true]')) || labelledRoot?.getAttribute('aria-required') === 'true' || /[✱*]\s*$/.test(question);
    const group: ChoiceGroup = { question, members, multiple: !radio, required };
    for (const member of members) groupByMember.set(member, group);
    return group;
  };
  const shown = (el: Element) => { const rect = el.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const topmost = (selector: string) => [...document.querySelectorAll(selector)].filter(shown).pop() ?? null;
  const roots: ParentNode[] = scope === 'dialog' ? [topmost('[role=dialog], dialog[open], .artdeco-modal[role=dialog], [role=alertdialog], mat-dialog-container')].filter((root): root is Element => root !== null)
    : scope === 'menu' ? [topmost('[role=menu], [role=listbox], .mat-mdc-menu-panel, .mat-menu-panel, .cdk-overlay-pane')].filter((root): root is Element => root !== null)
      : scope ? (() => { try { return [...document.querySelectorAll(scope)].filter(shown); } catch { return []; } })()
        : [document];
  if (scope && !roots.length) return { ok: false, text: `No open ${scope === 'dialog' || scope === 'menu' ? scope : `element matching ${scope}`} to search in.` };
  const implicitRole = (el: Element) => el.getAttribute('role') ?? (el.matches('button, input[type=button], input[type=submit]') ? 'button' : el.matches('a[href]') ? 'link'
    : el.matches('select') ? 'combobox' : el.matches('textarea, input:not([type]), input[type=text], input[type=email], input[type=search]') ? 'textbox'
      : el.matches('input[type=checkbox]') ? 'checkbox' : el.matches('input[type=radio]') ? 'radio' : '');
  const candidates = new Set(roots.flatMap(root => [...root.querySelectorAll('a, button, input:not([type=hidden]), select, textarea, label, [role], [contenteditable=true], [data-automation-id]')]));
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (role && implicitRole(el) !== role) continue;
    const text = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('name'), el.getAttribute('data-automation-id'), (el as HTMLElement).innerText?.slice(0, 200), el.id].join(' ').toLowerCase();
    const score = exact ? Number([el.getAttribute('aria-label'), (el as HTMLElement).innerText].some(value => clean(value, 400) === query.trim())) : words.filter(word => text.includes(word)).length;
    if (!score) continue;
    let target: Element = el;
    if (el.tagName === 'LABEL') { const forId = el.getAttribute('for'); const control = forId ? document.getElementById(forId) : el.querySelector('input, select, textarea'); if (control) target = control; }
    let ref = target.getAttribute('data-asterick-ref');
    if (!ref?.startsWith(epoch)) { ref = `${epoch}${++w.__asterickRef}`; target.setAttribute('data-asterick-ref', ref); }
    const tag = target.tagName.toLowerCase();
    const targetType = target instanceof HTMLInputElement ? target.type : '';
    meta[ref] = { label: labelOf(target), tag, type: targetType, ...(targetType === 'radio' || targetType === 'checkbox' ? { name: target.getAttribute('name') ?? '', value: target.getAttribute('value') ?? '' } : {}) };
    const question = target.matches(choiceSelector) ? groupOf(target).question : '';
    // The label as the page writes it (case kept), so a caller can pass it to click_sequence or find exact.
    // The full aria-label when there is one: labels like "More options for <chat title>" are longer than 60 characters.
    const label = (clean(target.getAttribute('aria-label'), 160) || meta[ref]!.label || clean(text, 90)).replace(/"/g, "'");
    const kind = target.getAttribute('role') ? `[${target.getAttribute('role')}]` : target.getAttribute('type') ? `[${target.getAttribute('type')}]` : '';
    results.push({ score, line: `${ref} ${tag}${kind} "${label}"${question ? ` — question: "${question}"` : ''}` });
  }
  // Prefer elements matching every word; show partial matches only when nothing matches fully.
  const best = Math.max(0, ...results.map(item => item.score));
  const pool = results.filter(item => item.score === best).sort((a, b) => a.line.length - b.line.length);
  const unique = [...new Map(pool.map(item => [item.line.split(' ')[0], item])).values()].slice(0, 12);
  return { ok: unique.length > 0, text: unique.length ? unique.map(item => item.line).join('\n') : `Nothing matches "${query}". Try read_page or scroll.` };
}

export function pageText(maxChars = 9000, from = 0): PageResult {
  // An open dialog covers the page, so its text is what matters (same rule as pageReadPage).
  const dialog = [...document.querySelectorAll('[role=dialog][aria-modal=true], dialog[open], .artdeco-modal[role=dialog], [role=alertdialog]')]
    .filter(el => el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden' && el.querySelector('input, select, textarea, button')).pop();
  const root = dialog ?? document.querySelector('main, [role=main], article, #content, .content') ?? document.body;
  const all = ((root as HTMLElement).innerText ?? '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const end = Math.min(all.length, from + maxChars);
  // Cut at a line or word end, never mid-word, and say where to continue.
  const lineEnd = all.lastIndexOf('\n', end); const wordEnd = all.lastIndexOf(' ', end);
  const cut = end >= all.length ? end : lineEnd > from + maxChars * 0.5 ? lineEnd : wordEnd > from ? wordEnd : end;
  const text = all.slice(from, cut).trim();
  return { ok: true, text: cut < all.length ? `${text}\n…(cut: ${all.length - cut} more characters; call get_page_text again with from: ${cut})` : text };
}

/**
 * Read a whole ChatGPT conversation as Markdown (read-only: it only scrolls). Long chats load as you
 * scroll, so this works in slices: call again while the reply is "MORE ...".
 */
export async function pageChat(): Promise<PageResult> {
  type State = { url: string; phase: 'up' | 'down'; still: number; seen: string; messages: Map<string, string> };
  const w = window as unknown as { __asterickChat?: State };
  if (!w.__asterickChat || w.__asterickChat.url !== location.pathname) w.__asterickChat = { url: location.pathname, phase: 'up', still: 0, seen: '', messages: new Map() };
  const state = w.__asterickChat;
  const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
  // Each message follows a screen-reader heading: "You said:" or "ChatGPT said:".
  const said = () => [...document.querySelectorAll<HTMLElement>('main h4')].filter(h => /said:/.test(h.textContent ?? ''));
  const nodes = () => said().map(h => {
    const parent = h.parentElement!;
    const turn = h.closest('[data-turn-key]');
    const inTurn = turn ? [...turn.querySelectorAll<HTMLElement>('h4')].indexOf(h) : 0;
    return { key: turn ? `${turn.getAttribute('data-turn-key')}:${inTurn}` : parent.textContent!.slice(0, 200), role: /^\s*You said/.test(h.textContent ?? '') ? 'You' : 'ChatGPT', body: parent.querySelectorAll(':scope > h4').length > 1 ? (h.nextElementSibling as HTMLElement) : parent };
  }).filter(item => item.body);
  const markdown = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof HTMLElement) || node.matches('button, svg, style, script, [aria-hidden=true], .sr-only, [data-markdown-copy=exclude]')) return '';
    if (node.tagName === 'PRE') return `\n\n\`\`\`\n${(node.querySelector('code, .cm-content') as HTMLElement | null)?.innerText ?? node.innerText}\n\`\`\`\n\n`;
    if (node.tagName === 'TABLE') return `\n\n${[...node.querySelectorAll('tr')].map((row, i) => { const cells = [...row.children].map(cell => (cell.textContent ?? '').trim()); return `| ${cells.join(' | ')} |${i === 0 ? `\n|${cells.map(() => '---').join('|')}|` : ''}`; }).join('\n')}\n\n`;
    const inner = [...node.childNodes].map(markdown).join('');
    const heading = /^H([1-6])$/.exec(node.tagName)?.[1];
    if (heading) return `\n\n${'#'.repeat(Math.min(6, Number(heading) + 2))} ${inner.trim()}\n\n`;
    if (node.tagName === 'LI') return `\n- ${inner.trim()}`;
    if (node.tagName === 'BR') return '\n';
    if (node.tagName === 'CODE') return `\`${inner}\``;
    if (node.tagName === 'STRONG' || node.tagName === 'B') return `**${inner}**`;
    return ['P', 'DIV', 'UL', 'OL', 'BLOCKQUOTE'].includes(node.tagName) ? `\n${inner}\n` : inner;
  };
  const scroller = () => {
    for (let el: HTMLElement | null = nodes()[0]?.body ?? null; el; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    return document.scrollingElement as HTMLElement;
  };
  const collect = () => {
    for (const { key, role, body } of nodes()) {
      const text = markdown(body).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      // A long reply can be only partly rendered when first seen: keep the most complete version.
      if (text && text.length + role.length + 5 >= (state.messages.get(key)?.length ?? 0)) state.messages.set(key, `## ${role}\n\n${text}`);
    }
  };
  for (let i = 0; i < 20 && !nodes().length; i++) await sleep(500);
  if (!nodes().length) return { ok: false, text: 'No chat messages found on this page.' };
  const end = Date.now() + 18_000;
  while (Date.now() < end) {
    const box = scroller();
    if (state.phase === 'up') {
      box.scrollTop = 0;
      await sleep(900);
      const top = `${nodes()[0]?.body.textContent?.slice(0, 80)}:${box.scrollHeight}`;
      state.still = top === state.seen && !/Loading older messages/.test(document.body.innerText) ? state.still + 1 : 0;
      state.seen = top;
      if (state.still >= 7) state.phase = 'down';
    } else {
      await sleep(450);
      collect();
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 5) {
        const text = [...state.messages.values()].join('\n\n');
        const count = state.messages.size;
        delete w.__asterickChat;
        return { ok: true, text: `DONE ${count}\n${text}` };
      }
      box.scrollTop += Math.max(200, box.clientHeight * 0.7);
    }
  }
  return { ok: true, text: `MORE ${state.phase} ${state.messages.size}` };
}

/** List the chats in ChatGPT's sidebar as "url<tab>title" lines (read-only: it only scrolls). Call again while "MORE". */
export async function pageChatList(): Promise<PageResult> {
  const w = window as unknown as { __asterickList?: { chats: Map<string, string>; still: number } };
  const state = (w.__asterickList = w.__asterickList ?? { chats: new Map(), still: 0 });
  const links = () => [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/c/"]')];
  for (let i = 0; i < 20 && !links().length; i++) await new Promise(done => setTimeout(done, 500));
  const end = Date.now() + 18_000;
  while (Date.now() < end) {
    const before = state.chats.size;
    for (const link of links()) state.chats.set(link.href.split('?')[0]!, (link.textContent ?? '').trim());
    for (let el: HTMLElement | null = links().at(-1) ?? null; el; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(el).overflowY)) { el.scrollTop = el.scrollHeight; break; }
    await new Promise(done => setTimeout(done, 1200));
    state.still = state.chats.size === before ? state.still + 1 : 0;
    if (state.still >= 6) {
      const lines = [...state.chats].map(([url, title]) => `${url}\t${title}`);
      delete w.__asterickList;
      return { ok: true, text: [`DONE ${lines.length}`, ...lines].join('\n') };
    }
  }
  return { ok: true, text: `MORE ${state.chats.size}` };
}

/** Click via a full pointer/mouse sequence (React apps listen to pointerdown/mousedown). */
export function pageClick(ref: string | null, x: number | null, y: number | null): PageResult {
  const el = ref ? document.querySelector(`[data-asterick-ref="${ref}"]`) : x !== null && y !== null ? document.elementFromPoint(x, y) : null;
  if (!el) return { ok: false, text: `No element for ${ref ?? `${x},${y}`}. Call read_page again (refs change after navigation).` };
  (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center' });
  const rect = el.getBoundingClientRect();
  const cx = rect.left + rect.width / 2; const cy = rect.top + rect.height / 2;
  const opts = { bubbles: true, cancelable: true, composed: true, clientX: cx, clientY: cy, view: window, button: 0 };
  el.dispatchEvent(new PointerEvent('pointerover', opts)); el.dispatchEvent(new PointerEvent('pointerdown', opts));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent('pointerup', opts)); el.dispatchEvent(new MouseEvent('mouseup', opts));
  if (el instanceof HTMLElement) el.click(); else el.dispatchEvent(new MouseEvent('click', opts));
  const label = ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 60);
  return { ok: true, text: `Clicked ${ref ?? `(${x},${y})`} "${label}".` };
}

/** Set a value React/Vue will notice (native setter + input/change events). */
export function pageSetValue(ref: string, value: string | boolean, mode: 'type' | 'form', secret: boolean, clear: boolean, expectHost = '', secretKind = ''): PageResult {
  const el = document.querySelector(`[data-asterick-ref="${ref}"]`);
  if (!el) return { ok: false, text: `No element ${ref}. Call read_page again.` };
  if (el instanceof HTMLInputElement && el.type === 'password' && !secret) return { ok: false, text: 'Refused: password fields can only be filled with fill_credential.' };
  if (secret) {
    // Checked inside the page, at fill time: no gap between "which site is this" and the fill.
    const host = location.hostname.toLowerCase();
    const want = expectHost.toLowerCase();
    if (!want || (host !== want && !host.endsWith(`.${want}`))) return { ok: false, text: 'Refused: this page is not the site the saved login belongs to.' };
    if (!(el instanceof HTMLInputElement) || ['checkbox', 'radio', 'file', 'hidden'].includes(el.type)) return { ok: false, text: 'Refused: secrets can only go into a text/email/password input.' };
    if (secretKind === 'password' && el.type !== 'password') return { ok: false, text: 'Refused: a password can only be filled into a password field.' };
  }
  (el as HTMLElement).scrollIntoView({ block: 'center' });
  if (el instanceof HTMLElement) el.focus();
  if (mode === 'type' && document.activeElement !== el && !(el as HTMLElement).contains(document.activeElement)) return { ok: false, text: `Focus check failed: ${ref} did not take focus. Click it first.` };
  const fire = (target: Element) => { target.dispatchEvent(new Event('input', { bubbles: true })); target.dispatchEvent(new Event('change', { bubbles: true })); target.dispatchEvent(new Event('blur', { bubbles: true })); };
  const shown = secret ? '(hidden)' : `"${String(value).slice(0, 60)}"`;
  if (el instanceof HTMLSelectElement) {
    const wanted = String(value).toLowerCase();
    const option = [...el.options].find(item => item.text.trim().toLowerCase() === wanted || item.value.toLowerCase() === wanted) ?? [...el.options].find(item => item.text.toLowerCase().includes(wanted));
    if (!option) return { ok: false, text: `No option matching ${shown}. This is a dropdown: it can only take one of its options (${[...el.options].map(item => item.text.trim()).filter(Boolean).slice(0, 15).join(' | ')}). Pick the closest option, or ask_user if none fits. Typing other text will not work.` };
    el.value = option.value; fire(el);
    return { ok: true, text: `Selected "${option.text.trim()}" in ${ref}.` };
  }
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    // What does the caller mean? Naming an option means "choose it": to answer a Yes/No question
    // with No, a model sends value "No" to the option labelled "No". Reading that as "untick"
    // (the old behaviour) unticked the very option it wanted. So:
    //  - a radio can only be chosen, never unticked, whatever the value;
    //  - a value equal to this option's own label or value attribute means "choose it";
    //  - only a boolean, or plain false/off/unchecked/0 on a checkbox, unticks.
    const ownLabel = ((el.labels?.[0] as HTMLElement | undefined)?.innerText ?? el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
    const given = String(value).trim();
    const namesThisOption = typeof value !== 'boolean' && given !== '' && [ownLabel, el.value].some(text => text.toLowerCase() === given.toLowerCase());
    const optionName = ownLabel || el.value || ref;
    const meansUntick = !namesThisOption && (value === false || /^(false|no|0|off|unchecked|untick)$/i.test(given));
    if (el.type === 'radio' && meansUntick) {
      // "false" sent to a radio means "not this one". A radio cannot be unticked, and choosing it
      // (as an earlier version did) silently reversed the model's answer. Do nothing and explain.
      const others = el.name ? [...document.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${CSS.escape(el.name)}"]`)].filter(option => option !== el)
        .map(option => `${option.getAttribute('data-asterick-ref') ?? '?'} "${((option.labels?.[0] as HTMLElement | undefined)?.innerText ?? option.value).replace(/\s+/g, ' ').trim()}"${option.checked ? ' (chosen now)' : ''}`) : [];
      return { ok: true, text: `Nothing changed: "${optionName}" (${ref}) is ${el.checked ? 'still chosen; to change the answer choose another option' : 'not chosen'}. A radio option cannot be unticked.${others.length ? ` Other options: ${others.join(', ')}.` : ''}` };
    }
    const want = el.type === 'radio' ? true
      : typeof value === 'boolean' ? value
        : namesThisOption ? true : !meansUntick;
    if (el.checked !== want) el.click();
    if (el.type === 'radio') return { ok: el.checked, text: el.checked ? `Chose "${optionName}" (${ref}).` : `Could not choose "${optionName}" (${ref}); click it instead.` };
    return { ok: true, text: `"${optionName}" (${ref}) is now ${el.checked ? 'ticked' : 'not ticked'}.` };
  }
  // A boolean into a text field is a model mistake (it wrote "true" into First Name once).
  if (typeof value === 'boolean' && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) {
    return { ok: false, text: `Refused: ${ref} is a text field; pass the actual text, not ${String(value)}.` };
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    const next = clear || mode === 'form' ? String(value) : el.value + String(value);
    setter ? setter.call(el, next) : (el.value = next);
    fire(el);
    // Read back: catches the "stray character" bug some ATS autofills cause.
    const ok = el.value === next;
    return { ok, text: ok ? `Set ${ref} to ${shown}.` : `Value mismatch on ${ref}: field shows "${secret ? '(hidden)' : el.value.slice(0, 60)}". Fix it.` };
  }
  if ((el as HTMLElement).isContentEditable) {
    if (clear) document.execCommand('selectAll', false);
    document.execCommand('insertText', false, String(value));
    return { ok: true, text: `Typed ${shown} into ${ref}.` };
  }
  // Say what the element IS. The old text ("not a text field… click it") once sent a model that had
  // aimed at the wrong ref straight into clicking the Submit button.
  const what = (el as HTMLElement).innerText?.replace(/\s+/g, ' ').trim().slice(0, 50) || el.getAttribute('aria-label') || el.tagName.toLowerCase();
  const isButton = el.matches('button, [role=button], input[type=submit], input[type=button], a');
  return { ok: false, text: isButton
    ? `${ref} is the ${el.tagName === 'A' ? 'link' : 'button'} "${what}", not a field: nothing was typed. Put the text into the field you meant (check the refs in the last read_page).`
    : `${ref} ("${what}") cannot take typed text. If it is a custom dropdown, use select_option; otherwise check the refs in the last read_page.` };
}

/**
 * The page-script fallback for `key` (when real keys failed). "ctrl+z", "Shift+Tab" and the like are pressed as the bare
 * key with its modifier flags set: a page that checks `ctrlKey` (Asterick's Ctrl+Z undo) sees a real Ctrl+Z.
 */
export function pageKey(keys: string): PageResult {
  const target = (document.activeElement ?? document.body) as HTMLElement;
  const FLAGS: Record<string, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'> = { ctrl: 'ctrlKey', control: 'ctrlKey', shift: 'shiftKey', alt: 'altKey', option: 'altKey', meta: 'metaKey', cmd: 'metaKey', command: 'metaKey', win: 'metaKey' };
  for (const stroke of keys.split(/\s+/).filter(Boolean)) {
    const parts = stroke.split('+');
    // "ctrl++" is Ctrl and the plus key.
    const named = parts.length > 1 && parts.at(-1) === '' ? [...parts.slice(0, -2), '+'] : parts;
    const flags = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    for (const part of named.slice(0, -1)) { const flag = FLAGS[part.toLowerCase()]; if (flag) flags[flag] = true; }
    const raw = named.at(-1) ?? '';
    // A letter under Ctrl, Alt or Meta is its lower-case key ("ctrl+Z" is key "z"), as a browser reports it.
    const key = /^space$/i.test(raw) ? ' ' : raw.length === 1 && !flags.shiftKey && (flags.ctrlKey || flags.altKey || flags.metaKey) ? raw.toLowerCase() : raw;
    const code = key === ' ' ? 'Space' : /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key;
    const init = { key, code, ...flags, bubbles: true, cancelable: true, composed: true };
    const notCancelled = target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
    // Synthetic events don't trigger default actions; emulate the important ones.
    if (notCancelled && key === 'Enter' && !flags.ctrlKey && !flags.altKey && !flags.metaKey && target instanceof HTMLInputElement && target.form) target.form.requestSubmit();
    if (key === 'Tab' && !flags.ctrlKey && !flags.altKey && !flags.metaKey) {
      const focusable = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(item => !item.hasAttribute('disabled'));
      const index = focusable.indexOf(target);
      focusable[index + (flags.shiftKey ? -1 : 1)]?.focus();
    }
  }
  return { ok: true, text: `Pressed ${keys} on ${target.tagName.toLowerCase()}.` };
}

export function pageScroll(direction: 'up' | 'down', amount: number): PageResult {
  window.scrollBy({ top: (direction === 'down' ? 1 : -1) * amount * window.innerHeight * 0.8, behavior: 'instant' as ScrollBehavior });
  return { ok: true, text: `Scrolled ${direction}. Now at ${Math.round(window.scrollY)}/${document.documentElement.scrollHeight}px.` };
}

/** Attach a file to <input type=file> via DataTransfer (works on Greenhouse/Lever/Ashby/Workday). */
export function pageUpload(ref: string, base64: string, fileName: string, mime: string): PageResult {
  let el = document.querySelector(`[data-asterick-ref="${ref}"]`);
  if (el && !(el instanceof HTMLInputElement && el.type === 'file')) el = el.querySelector('input[type=file]') ?? el.closest('form, div')?.querySelector('input[type=file]') ?? null;
  if (!(el instanceof HTMLInputElement) || el.type !== 'file') {
    const any = document.querySelector('input[type=file]');
    if (!(any instanceof HTMLInputElement)) return { ok: false, text: 'No file input found near that ref.' };
    el = any;
  }
  const input = el as HTMLInputElement;
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], fileName, { type: mime }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  // Some dropzones only listen for drop events.
  const zone = input.closest('[class*="drop"], [data-automation-id*="file"]') ?? input.parentElement;
  zone?.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  const attached = input.files?.[0]?.name;
  return { ok: (input.files?.length ?? 0) > 0, text: attached ? `Attached ${fileName} (${Math.round(bytes.length / 1024)} KB); the field now holds "${attached}".` : '✗ The file input did not keep the file.' };
}

/** Parse DuckDuckGo HTML results (html.duckduckgo.com) in the user's own browser. */
/** DuckDuckGo's HTML results for a query, in English: region us-en unless the caller names one (in-en, wt-wt ...). */
export function webSearchUrl(query: string, freshness = '', region = ''): string {
  const params = new URLSearchParams({ q: query, kl: /^[a-z]{2}-[a-z]{2}$/.test(region) ? region : 'us-en' });
  if (freshness === 'day' || freshness === 'week' || freshness === 'month') params.set('df', freshness[0]!);
  return `https://html.duckduckgo.com/html/?${params}`;
}

export type SearchEngine = 'duckduckgo' | 'bing' | 'brave';
export const SEARCH_ENGINES: SearchEngine[] = ['duckduckgo', 'bing', 'brave'];

/** The results page of one engine for a query; DuckDuckGo keeps its region and freshness, the others use US English. */
export function engineSearchUrl(engine: SearchEngine, query: string, freshness = '', region = ''): string {
  if (engine === 'duckduckgo') return webSearchUrl(query, freshness, region);
  if (engine === 'bing') {
    const params = new URLSearchParams({ q: query, setlang: 'en', cc: 'US' });
    if (freshness === 'day') params.set('filters', 'ex1:"ez1"');
    else if (freshness === 'week') params.set('filters', 'ex1:"ez2"');
    else if (freshness === 'month') params.set('filters', 'ex1:"ez3"');
    return `https://www.bing.com/search?${params}`;
  }
  const params = new URLSearchParams({ q: query, source: 'web' });
  if (freshness === 'day' || freshness === 'week' || freshness === 'month') params.set('tf', `p${freshness[0]}`);
  return `https://search.brave.com/search?${params}`;
}

/**
 * Parse one engine's results page in the user's own browser (injected into the tab, so self-contained).
 * `blocked` is set for a CAPTCHA or "unusual traffic" page: it is only reported, never solved.
 */
export function pageSearchResults(engine: SearchEngine = 'duckduckgo'): PageResult {
  const doc = document;
  const clean = (value: string | null | undefined, max: number) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const bodyText = clean((doc.body ?? doc.documentElement)?.textContent, 4000).toLowerCase();
  const html = doc.documentElement?.innerHTML.slice(0, 200_000).toLowerCase() ?? '';
  const blocked = engine === 'duckduckgo'
    ? Boolean(doc.querySelector('.anomaly-modal, form[action*="anomaly"]')) || /bots use duckduckgo too|anomaly-modal|select all squares|\/anomaly\.js/.test(`${bodyText} ${html}`)
    : engine === 'bing'
      ? Boolean(doc.querySelector('#b_captcha, .captcha, iframe[src*="captcha"]')) || /unusual traffic|verify you are (a )?human|solve the challenge|one last step/.test(bodyText)
      : Boolean(doc.querySelector('#captcha, .captcha, [class*="captcha"]')) || /verify you are (a )?human|are you a robot|captcha|too many requests|rate limit/.test(bodyText.slice(0, 1500));
  const resolve = (href: string): string => {
    let url = href;
    try {
      const parsed = new URL(href, 'https://x.invalid/');
      if (parsed.hostname.endsWith('duckduckgo.com')) url = parsed.searchParams.get('uddg') ?? href;
      else if (parsed.hostname.endsWith('bing.com') && parsed.pathname.startsWith('/ck/')) {
        const u = parsed.searchParams.get('u') ?? '';
        if (u.startsWith('a1')) {
          const b64 = u.slice(2).replace(/-/g, '+').replace(/_/g, '/');
          url = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
        }
      }
    } catch { /* keep */ }
    return url;
  };
  const rows: string[] = [];
  const add = (title: string, href: string, snippet: string) => {
    const url = resolve(href);
    if (!title || !/^https?:\/\//.test(url) || url.includes('duckduckgo.com/y.js') || /^https?:\/\/(www\.)?(bing|search\.brave)\.com\/(aclick|search)/.test(url)) return;
    if (rows.length < 12) rows.push(JSON.stringify({ title: clean(title, 200), url, snippet: clean(snippet, 240) }));
  };
  const attr = (el: Element | null) => el?.getAttribute('href') ?? '';
  if (engine === 'duckduckgo') {
    for (const result of doc.querySelectorAll('.result')) add(clean(result.querySelector('a.result__a')?.textContent, 200), attr(result.querySelector('a.result__a')), result.querySelector('.result__snippet')?.textContent ?? '');
  } else if (engine === 'bing') {
    for (const result of doc.querySelectorAll('li.b_algo')) add(clean(result.querySelector('h2 a')?.textContent, 200), attr(result.querySelector('h2 a')), result.querySelector('.b_caption p, p.b_lineclamp2, p')?.textContent ?? '');
  } else {
    for (const result of doc.querySelectorAll('#results .snippet[data-type="web"], .snippet[data-pos]')) {
      const link = result.querySelector('a[href^="http"]');
      const title = result.querySelector('.title, .search-snippet-title, [class*="title"]')?.textContent ?? link?.textContent ?? '';
      add(clean(title, 200), attr(link), result.querySelector('.generic-snippet, .snippet-description, .content, [class*="description"]')?.textContent ?? '');
    }
  }
  return { ok: rows.length > 0 && !blocked, text: JSON.stringify({ blocked, results: rows.map(row => JSON.parse(row) as unknown) }) };
}

const STOP_WORDS = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'is', 'it', 'of', 'on', 'or', 'style', 'that', 'the', 'to', 'what', 'with', 'vs']);

/** Does a result share enough of the query's words to be about it? (Same rule Asterick applies, so an engine's junk is never taken as an answer.) */
export function searchResultRelevant(query: string, result: { title: string; url: string; snippet: string }): boolean {
  const terms = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => [...word].length >= 2 && !STOP_WORDS.has(word)))];
  if (terms.length === 0) return true;
  const shown = `${result.title} ${result.snippet}`;
  const letters = [...shown].filter(c => /\p{L}/u.test(c));
  const foreign = letters.filter(c => !/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/.test(c)).length;
  const latinQuery = [...query].every(c => !/\p{L}/u.test(c) || /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/.test(c));
  if (latinQuery && letters.length > 0 && foreign / letters.length > 0.3) return false;
  const text = `${shown} ${result.url}`.toLowerCase();
  const words = text.split(/[^\p{L}\p{N}]+/u);
  const found = terms.filter(term => ([...term].length <= 3 ? words.includes(term) : text.includes(term))).length;
  const need = terms.length <= 2 ? 1 : Math.max(2, Math.ceil(terms.length / 4));
  return found >= Math.min(need, terms.length);
}

/** id of the element behind a ref (for dropdown listbox lookup). */
export function pageIdOf(ref: string): PageResult {
  const el = document.querySelector(`[data-asterick-ref="${ref}"]`);
  return { ok: Boolean(el), text: el?.id ?? '' };
}

/** Give an element found by CSS selector a ref (so ref-based tools can target it). */
export function pageRefFor(selector: string): PageResult {
  const el = document.querySelector(selector);
  if (!el) return { ok: false, text: '' };
  const w = window as unknown as { __asterickRef?: number; __asterickEpoch?: string };
  w.__asterickRef = w.__asterickRef ?? 0;
  // Same epoch rule as pageReadPage.
  w.__asterickEpoch = w.__asterickEpoch ?? (Math.floor(Math.random() * 33_696) + 12_960).toString(36);
  const epoch = `${w.__asterickEpoch}-`;
  let ref = el.getAttribute('data-asterick-ref');
  if (!ref?.startsWith(epoch)) { ref = `${epoch}${++w.__asterickRef}`; el.setAttribute('data-asterick-ref', ref); }
  return { ok: true, text: ref };
}

export function pageRoleOf(ref: string): PageResult {
  const el = document.querySelector(`[data-asterick-ref="${ref}"]`);
  return { ok: Boolean(el), text: el?.getAttribute('role') ?? '' };
}

/** May an outside caller type here? ok=false for password and card fields, frames, and refs that no longer exist. */
export function pageSensitiveField(ref: string | null): PageResult {
  const el = ref ? document.querySelector(`[data-asterick-ref="${ref}"]`) : document.activeElement;
  if (!el || el instanceof HTMLIFrameElement) return { ok: false, text: '' };
  const hints = ['type', 'autocomplete', 'name', 'id', 'aria-label', 'placeholder'].map(name => el.getAttribute(name) ?? '').join(' ');
  return { ok: !/password|\bcc-|card.?(number|holder)|cvv|cvc|one-time-code|\botp\b/i.test(hints), text: '' };
}

/** Is the click target a control that submits/sends/pays (or, with `destructive`, deletes/removes)? (ok=true means yes; text = its label) */
export function pageSubmitLike(ref: string | null, x: number | null, y: number | null, destructive = false): PageResult {
  const hit = ref ? document.querySelector(`[data-asterick-ref="${ref}"]`) : x !== null && y !== null ? document.elementFromPoint(x, y) : null;
  const el = hit?.closest('button, input[type=submit], input[type=button], a, [role=button]') ?? hit;
  if (!el) return { ok: false, text: '' };
  const label = ((el as HTMLElement).innerText || (el as HTMLInputElement).value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const isSubmitType = (el instanceof HTMLButtonElement && el.type === 'submit' && Boolean(el.form)) || (el instanceof HTMLInputElement && el.type === 'submit');
  const words = /\b(submit|send( application)?|confirm|finish|complete (my )?application|place order|pay|purchase|apply now|submit application)\b/i.test(label);
  // Outside callers also need the user's approval for destructive controls (Asterick's own loop keeps its old rule).
  const destroys = destructive && /\b(delete|remove|discard|clear|unsubscribe)\b/i.test(label);
  return { ok: isSubmitType || words || destroys, text: label };
}

/** Would pressing Enter on the focused element submit a form? */
export function pageEnterSubmits(): PageResult {
  const el = document.activeElement;
  const submits = el instanceof HTMLInputElement && Boolean(el.form) && !['button', 'checkbox', 'radio', 'file'].includes(el.type) && el.getAttribute('role') !== 'combobox';
  return { ok: submits, text: '' };
}

/**
 * What is loading right now? text is "idle", "dialog" or "overlay". Only strong evidence counts
 * (same rules as loadingEvidence in @asterick/shared, copied because injected code is self-contained):
 * a loading indicator inside an open dialog, one covering a large part of the viewport, or an open
 * dialog that has no usable controls yet. A small spinner elsewhere (a field's own "searching" icon) is ignored.
 */
export function pageBusy(): PageResult {
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  };
  const dialogs = [...document.querySelectorAll('[role=dialog][aria-modal=true], dialog[open], .artdeco-modal[role=dialog], [role=alertdialog]')].filter(visible);
  const dialog = dialogs.length ? dialogs[dialogs.length - 1]! : null;
  const shown = (selector: string) => dialog ? [...dialog.querySelectorAll(selector)].filter(visible) : [];
  // A dialog with no fields and at most one button (just "Dismiss") is still being filled in.
  const dialogStillLoading = dialog !== null && shown('input:not([type=hidden]), select, textarea').length === 0 && shown('button, [role=button]').length <= 1;
  if (dialogStillLoading) return { ok: true, text: 'dialog' };
  const sized = (el: Element) => { const rect = el.getBoundingClientRect(); return { width: rect.width, height: rect.height, insideDialog: dialog !== null && dialog.contains(el) }; };
  const indicators = [...document.querySelectorAll('[aria-busy=true], [role=progressbar], .artdeco-loader')].filter(visible).map(sized);
  // Class-name guesses: ignore wrappers that hold form fields (a "loading-container" around a real form).
  const guesses = [...document.querySelectorAll('[class*="spinner" i], [class*="loader" i], [class*="loading" i], [class*="skeleton" i]')]
    .filter(el => visible(el) && !el.querySelector('input, select, textarea')).map(sized);
  const viewportArea = window.innerWidth * window.innerHeight;
  let overlay = false;
  for (const candidate of [...indicators, ...guesses]) {
    if (candidate.insideDialog) return { ok: true, text: 'dialog' };
    const bigEnough = candidate.width >= 80 && candidate.height >= 80;
    const coversLargePart = candidate.width * candidate.height >= viewportArea * 0.25;
    const fullWidth = candidate.width >= window.innerWidth * 0.95;
    if (bigEnough && (coversLargePart || fullWidth)) overlay = true;
  }
  return { ok: true, text: overlay ? 'overlay' : 'idle' };
}

/** What a click can change: the page URL and whether/what dialog is open (JSON in text). */
export function pageSnapshot(): PageResult {
  const visible = (el: Element) => { const rect = el.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const dialogs = [...document.querySelectorAll('[role=dialog][aria-modal=true], dialog[open], .artdeco-modal[role=dialog], [role=alertdialog]')].filter(visible);
  const dialog = dialogs.length ? dialogs[dialogs.length - 1]! : null;
  const heading = dialog ? (dialog.querySelector('h1, h2, h3')?.textContent ?? dialog.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  return { ok: true, text: JSON.stringify({ url: location.href, dialog: dialog !== null, heading }) };
}

/**
 * If the element stands for a file input (the input itself, a label for it, or an upload/attach button
 * next to exactly one), return that input's ref so the caller can attach the file directly instead of
 * opening the OS file picker. selectedName is a file already shown as selected near it, if any.
 */
export function pageFileInputFor(ref: string): PageResult & { selectedName?: string } {
  const el = document.querySelector(`[data-asterick-ref="${ref}"]`);
  if (!el) return { ok: false, text: '' };
  let input: HTMLInputElement | null = null;
  let container: Element | null = null;
  if (el instanceof HTMLInputElement && el.type === 'file') input = el;
  const label = el.closest('label');
  if (!input && label) {
    const forId = label.getAttribute('for');
    const target = forId ? document.getElementById(forId) : label.querySelector('input[type=file]');
    if (target instanceof HTMLInputElement && target.type === 'file') input = target;
  }
  // Lever's upload control is a link ("ATTACH RESUME/CV"). Ordinary links that merely mention a CV do not count.
  const uploadLink = el.matches('a') && /(attach|upload).{0,12}(resume|cv)/i.test((el as HTMLElement).innerText ?? '');
  if (!input && (uploadLink || el.matches('button, [role=button], label'))) {
    const text = `${(el as HTMLElement).innerText ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
    if (/upload|attach|resume|cv|browse|choose file|add file/i.test(text)) {
      // The nearest ancestor that holds any file input must hold exactly one, or the button is ambiguous.
      let node: Element | null = el.parentElement;
      for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
        const inputs = node.querySelectorAll('input[type=file]');
        if (inputs.length === 0) continue;
        if (inputs.length === 1) { input = inputs[0] as HTMLInputElement; container = node; }
        break;
      }
    }
  }
  if (!input) return { ok: false, text: '' };
  const w = window as unknown as { __asterickRef?: number; __asterickEpoch?: string };
  w.__asterickRef = w.__asterickRef ?? 0;
  // Same epoch rule as pageReadPage.
  w.__asterickEpoch = w.__asterickEpoch ?? (Math.floor(Math.random() * 33_696) + 12_960).toString(36);
  const epoch = `${w.__asterickEpoch}-`;
  let inputRef = input.getAttribute('data-asterick-ref');
  if (!inputRef?.startsWith(epoch)) { inputRef = `${epoch}${++w.__asterickRef}`; input.setAttribute('data-asterick-ref', inputRef); }
  // A file already chosen: the input holds it, or a nearby row shows its name (e.g. "PDF resume.pdf 11/30/2026").
  let selectedName = input.files?.[0]?.name ?? '';
  let node: Element | null = container ?? input.parentElement;
  for (let depth = 0; !selectedName && node && depth < 4; depth++, node = node.parentElement) {
    const match = ((node as HTMLElement).innerText ?? '').match(/([\w][\w .()\-]*?\.(?:pdf|docx?))\b/i);
    if (match?.[1]) selectedName = match[1].replace(/^(pdf|docx?)\s+/i, '').trim();
  }
  return { ok: true, text: inputRef, ...(selectedName ? { selectedName } : {}) };
}

/**
 * If [data-asterick-ref=ref] vanished in a re-render, find the one visible element with the same
 * tag, type and label (inside the open dialog first) and give it the ref again.
 * ok=true means the ref is usable; text "stale" means it could not be recovered.
 */
export function pageReviveRef(ref: string): PageResult {
  if (document.querySelector(`[data-asterick-ref="${ref}"]`)) return { ok: true, text: 'present' };
  // A ref from another page load (another epoch, or an old "r15") can never be this page's element.
  const epoch = (window as unknown as { __asterickEpoch?: string }).__asterickEpoch;
  if (!epoch || !ref.startsWith(`${epoch}-`)) return { ok: false, text: 'old-page' };
  const wanted = (window as unknown as { __asterickRefMeta?: Record<string, { label: string; tag: string; type: string; name?: string; value?: string }> }).__asterickRefMeta?.[ref];
  if (!wanted) return { ok: false, text: 'stale' };
  const clean = (value: string | null | undefined, max = 60) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  // Text a person can see: skips hidden nodes (hidden helper text like "No location found…" used to leak into labels)
  // and puts a space between text blocks. `until` stops at that element; `skip` leaves out those subtrees (option labels).
  const textOf = (root: Element, max = 200, until: Element | null = null, skip: Set<Element> | null = null): string => {
    const parts: string[] = [];
    let length = 0;
    let reachedUntil = false;
    const walk = (node: Node) => {
      if (reachedUntil || length > max) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (text) { parts.push(text); length += text.length + 1; }
        return;
      }
      if (!(node instanceof Element)) return;
      if (node !== root) {
        if (node.matches('script, style, noscript, template, [hidden], [aria-hidden=true]')) return;
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return;
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0 && style.display !== 'contents') return;
      }
      if (until && node === until) { reachedUntil = true; return; }
      if (skip?.has(node)) { if (until && node.contains(until)) reachedUntil = true; return; }
      for (const child of node.childNodes) walk(child);
    };
    walk(root);
    return clean(parts.join(' '), max);
  };
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  };
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) { const text = labelledby.split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' '); if (clean(text)) return clean(text); }
    if (el.id) { const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); const text = label ? textOf(label) : ''; if (text) return clean(text); }
    const wrapping = el.closest('label');
    const wrappingText = wrapping ? textOf(wrapping) : '';
    if (wrappingText) return clean(wrappingText);
    const placeholder = el.getAttribute('placeholder');
    // "Start typing..." and the like say nothing about the field: fall through to the text next to it.
    if (placeholder && !/^(start typing|type here|type to|search\b|select\b|choose\b)/i.test(placeholder)) return clean(placeholder);
    // Custom controls (a div with role="button", like a pre-selected resume card) are named by their own text too.
    const text = el.matches('button, a, [role=button], [role=link], [role=tab], [role=menuitem], [role=option]') ? textOf(el) : '';
    if (text) return clean(text);
    // Nearest preceding text in the same field container (common in custom forms).
    let node: Element | null = el.parentElement;
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      const candidate = textOf(node, 81);
      if (candidate && candidate.length < 80) return candidate;
    }
    return clean(el.getAttribute('name') ?? el.getAttribute('data-automation-id') ?? el.getAttribute('title'));
  };
  const dialogs = [...document.querySelectorAll('[role=dialog][aria-modal=true], dialog[open], .artdeco-modal[role=dialog], [role=alertdialog], mat-dialog-container, .cdk-overlay-pane')].filter(visible);
  const scopes: ParentNode[] = dialogs.length ? [dialogs[dialogs.length - 1]!, document] : [document];
  for (const scope of scopes) {
    const matches = [...scope.querySelectorAll(wanted.tag)].filter(el => visible(el) && (el instanceof HTMLInputElement ? el.type : '') === wanted.type && labelOf(el) === wanted.label && (wanted.name === undefined || el.getAttribute('name') === wanted.name) && (wanted.value === undefined || el.getAttribute('value') === wanted.value));
    if (matches.length === 1) { matches[0]!.setAttribute('data-asterick-ref', ref); return { ok: true, text: 'revived' }; }
    if (matches.length > 1) break; // ambiguous: do not guess
  }
  return { ok: false, text: 'stale' };
}

/**
 * The pane that scrolls under a point (CSS viewport pixels; null = the middle of the viewport): the nearest
 * ancestor with its own scroll, else the page. text is JSON { x, y, label, top, max, page }.
 */
export function pageScrollerAt(x: number | null, y: number | null): PageResult {
  const px = x ?? window.innerWidth / 2; const py = y ?? window.innerHeight / 2;
  let el: Element | null = document.elementFromPoint(px, py);
  const scrolls = (item: Element) => {
    const overflow = getComputedStyle(item).overflowY;
    return /auto|scroll|overlay/.test(overflow) && item.scrollHeight > item.clientHeight + 1;
  };
  while (el && el !== document.body && el !== document.documentElement && !scrolls(el)) el = el.parentElement;
  const page = !el || el === document.body || el === document.documentElement;
  const target = (page ? document.scrollingElement ?? document.documentElement : el) as HTMLElement;
  const label = page ? 'the page' : (target.getAttribute('aria-label') || target.id || target.getAttribute('role') || target.tagName.toLowerCase()).slice(0, 40);
  return { ok: true, text: JSON.stringify({ x: px, y: py, label, top: Math.round(target.scrollTop), max: Math.max(0, Math.round(target.scrollHeight - target.clientHeight)), view: window.innerHeight, page }) };
}

/** Is this (or the focused) element a message box: a chat composer or a reply, comment or post box? Search boxes are not. ok=true means it is. */
export function pageMessageBox(ref: string | null): PageResult {
  const start = ref ? document.querySelector(`[data-asterick-ref="${ref}"]`) : document.activeElement;
  const el = start?.closest('[contenteditable=""], [contenteditable=true], [contenteditable=plaintext-only], textarea, [role=textbox]') ?? null;
  if (!el) return { ok: false, text: '' };
  const byId = (ids: string | null) => (ids ?? '').split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
  const forLabel = el.id ? document.querySelector(`label[for="${el.id}"]`)?.textContent ?? '' : '';
  const name = ['aria-label', 'aria-placeholder', 'placeholder', 'data-placeholder', 'title', 'name'].map(attribute => el.getAttribute(attribute) ?? '').join(' ') + ` ${byId(el.getAttribute('aria-labelledby'))} ${forLabel}`;
  if (/search|find|filter/i.test(name) || el.getAttribute('role') === 'searchbox') return { ok: false, text: '' };
  const box = /\b(message|reply|comment|post|tweet|chat|compose)\b/i.test(name) && !/(post|zip)\W?code|postal/i.test(name);
  return { ok: box, text: name.replace(/\s+/g, ' ').trim().slice(0, 60) };
}

/** Focus a ref for typing. ok=false (text says why) when it is not something that takes text. */
export function pageFocusRef(ref: string): PageResult {
  const el = document.querySelector(`[data-asterick-ref="${ref}"]`) as HTMLElement | null;
  if (!el) return { ok: false, text: `No element for ${ref}. Call read_page again.` };
  const editable = el instanceof HTMLInputElement ? !['button', 'checkbox', 'radio', 'file', 'submit', 'image', 'range', 'color'].includes(el.type)
    : el instanceof HTMLTextAreaElement || el.isContentEditable || el.getAttribute('role') === 'textbox' || el.getAttribute('contenteditable') !== null;
  if (!editable) return { ok: false, text: 'not-editable' };
  if (document.activeElement !== el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  return { ok: true, text: '' };
}
