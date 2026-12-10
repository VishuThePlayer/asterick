import { browser } from 'wxt/browser';
import { serial } from './serial';

/** What the extension needs from the user. Only the side panel answers these, so no caller can approve itself. */
export type CommaRequest = {
  id: string;
  kind: 'site' | 'submit' | 'protected' | 'new-caller';
  owner: string;
  host: string;
  /** Submit: the button's text. */
  label?: string;
  at: number;
  count: number;
  snoozedUntil?: number;
  /** Submit: the user pressed "Allow once". */
  decidedAt?: number;
};

export const REQUESTS_KEY = 'commaRequests';
const LIFETIME_MS = 30 * 60_000;
/** An approval that came after the caller gave up is kept this long for its retry. */
const LATE_APPROVAL_MS = 2 * 60_000;
/** The engine's own bridge timeout is 45 s. */
export const SUBMIT_WAIT_MS = 40_000;
const SNOOZE_MS = 60 * 60_000;

const exclusive = serial();

export async function readRequests(): Promise<CommaRequest[]> {
  return ((await browser.storage.local.get(REQUESTS_KEY))[REQUESTS_KEY] ?? []) as CommaRequest[];
}

const stillOpen = (request: CommaRequest, now: number) =>
  request.snoozedUntil ? request.snoozedUntil > now
    : request.decidedAt ? now - request.decidedAt < LATE_APPROVAL_MS
      : now - request.at < LIFETIME_MS;

/** The requests the user should see now. */
export const waitingOnUser = (requests: CommaRequest[], now: number) =>
  requests.filter(request => stillOpen(request, now) && !request.decidedAt && !(request.snoozedUntil && request.snoozedUntil > now));

/** Change the stored list in one step, dropping what has expired. */
const update = (change: (list: CommaRequest[], now: number) => CommaRequest[] | void) => exclusive(async () => {
  const now = Date.now();
  const list = (await readRequests()).filter(request => stillOpen(request, now));
  const next = change(list, now) ?? list;
  await browser.storage.local.set({ [REQUESTS_KEY]: next });
});

/** Ask the user once per kind, caller and site; a repeat only raises the count. */
export const raise = (kind: CommaRequest['kind'], owner: string, host: string, label?: string) => update((list, now) => {
  const found = list.find(request => request.kind === kind && request.owner === owner && request.host === host);
  if (found) { found.count += 1; found.at = now; if (label) found.label = label; return; }
  list.push({ id: crypto.randomUUID(), kind, owner, host, ...(label ? { label } : {}), at: now, count: 1 });
});

export const closeRequest = (id: string) => update(list => list.filter(request => request.id !== id));
export const closeSiteRequests = (host: string) => update(list => list.filter(request => !(request.kind === 'site' && request.host === host)));
export const snoozeRequest = (id: string) => update((list, now) => { const found = list.find(request => request.id === id); if (found) found.snoozedUntil = now + SNOOZE_MS; });
export const allowOnce = (id: string) => update((list, now) => { const found = list.find(request => request.id === id); if (found) found.decidedAt = now; });

/**
 * Hold a submit until the user answers in the panel. True once they allow it (their approval is spent),
 * false when they deny or 40 s pass; an approval that comes late is kept for the caller's retry.
 */
export async function approveSubmit(owner: string, host: string, label: string): Promise<boolean> {
  let id = '';
  let spent = false;
  await update((list, now) => {
    const found = list.find(request => request.kind === 'submit' && request.owner === owner && request.host === host);
    if (found?.decidedAt && found.label === label) { spent = true; return list.filter(request => request !== found); }
    if (found) { found.count += 1; found.at = now; found.label = label; delete found.decidedAt; id = found.id; return; }
    id = crypto.randomUUID();
    list.push({ id, kind: 'submit', owner, host, label, at: now, count: 1 });
  });
  if (spent) return true;
  const allowed = await new Promise<boolean>(resolve => {
    const finish = (answer: boolean) => { clearTimeout(timer); browser.storage.onChanged.removeListener(onChange); resolve(answer); };
    const onChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'local' || !changes[REQUESTS_KEY]) return;
      const request = ((changes[REQUESTS_KEY].newValue ?? []) as CommaRequest[]).find(item => item.id === id);
      if (!request) finish(false);
      else if (request.decidedAt) finish(true);
    };
    const timer = setTimeout(() => finish(false), SUBMIT_WAIT_MS);
    browser.storage.onChanged.addListener(onChange);
  });
  if (allowed) await closeRequest(id);
  return allowed;
}

/** What a request says to the user. Shared by the panel and the OS notification. */
export function describeRequest(request: CommaRequest, name: string): { prompt: string; context: string } {
  const { host, label, count } = request;
  switch (request.kind) {
    case 'site': return { prompt: `${name} wants to click and type on ${host}`, context: `It can already read this page. Asked ${count} ${count === 1 ? 'time' : 'times'}.` };
    case 'submit': return { prompt: `${name} wants to press "${label ?? 'submit'}" on ${host}`, context: "This sends something and can't be undone." };
    case 'protected': return { prompt: `${name} reached a password or card field on ${host}`, context: 'Agents never fill these. Fill it yourself.' };
    case 'new-caller': return { prompt: `New caller: ${name}`, context: "It can read pages. It can't click or type until you allow a site." };
  }
}
