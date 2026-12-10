// On the laptop the web app talks to the API directly. From anywhere else (phone via the tunnel)
// it uses same-origin /v1/* which Next proxies to the local API (see next.config.ts).
const onLaptop = typeof window === 'undefined' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
export const API = process.env.NEXT_PUBLIC_APPLYER_API ?? (onLaptop ? 'http://127.0.0.1:8787' : '');

/** `quiet` calls are background polls: a 401 must not pop the pairing screen. */
export async function api<T>(path: string, init: RequestInit = {}, opts: { quiet?: true } = {}): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'x-applyer': '1', ...(init.body && !isForm ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({})) as T & { message?: string };
  if (response.status === 401 && typeof window !== 'undefined' && path !== '/v1/remote/login' && !opts.quiet) window.dispatchEvent(new Event('applyer:locked'));
  if (!response.ok) throw new Error(body.message ?? `HTTP ${response.status}`);
  return body;
}

export type Fit = { score: number; verdict: 'apply' | 'stretch' | 'skip'; reasons: string[]; minYearsRequired: number | null; scoredBy: string };
export type Job = {
  id: string;
  title: string;
  companyName: string;
  location: string;
  postedAt: string | null;
  canonicalUrl: string;
  source: string;
  status: string;
  fit: Fit | null;
  notes: string;
  description: string;
  employmentType?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  applicationNumber?: string | null;
  applicantCount?: string | null;
  workMode?: string | null;
  experienceLevel?: string | null;
  applyUrl?: string | null;
  easyApply?: boolean;
};
export type Interaction = { id: string; kind: string; prompt: string; secretKind?: string };

/** Every event the server streams for a run. `seq` and `at` come on all of them. */
export type RunEvent = { seq: number; at: string } & (
  | { type: 'text_delta'; messageId: string; delta: string; full?: boolean }   // `full`: delta is the whole text so far (replay)
  | { type: 'text_reset'; messageId: string }
  | { type: 'text'; text: string; messageId?: string }
  | { type: 'tool_call_start'; id: string; name: string }
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; text: string; hasImage?: boolean }
  | { type: 'status'; status: string }
  | { type: 'usage'; promptTokens: number; completionTokens: number }
  | { type: 'error'; message: string }
  | { type: 'log'; message: string }
  | { type: 'interaction'; interaction: Interaction }
  | { type: 'interaction_resolved'; id: string }
  | { type: 'approval_request'; id: string; action: string; detail: string }
);

const TERMINAL = ['done', 'failed', 'stopped'];
const RETRY_MS = [2000, 4000, 8000];

/**
 * Follow a run's events over SSE until it finishes, without losing or repeating any event.
 * When the stream drops it asks the server what happened: a missing run emits a failure, a
 * 401 waits for the phone to be paired again, a network error retries with backoff, and
 * otherwise the stored history is replayed from the last seen event before reconnecting.
 */
/** True when the page is served through the phone link (same-origin API) rather than on the laptop. */
const VIA_TUNNEL = API === '';

export function followRun(runId: string, onEvent: (event: RunEvent) => void): () => void {
  let source: EventSource | null = null;
  let closed = false;
  let locked = false;          // waiting for the pairing code; resumes on applyer:unlocked
  let recovering = false;
  let nextSeq = 0;
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const stopSource = () => { source?.close(); source = null; };
  const finish = () => {
    closed = true;
    stopSource();
    if (retryTimer) clearTimeout(retryTimer);
    if (typeof window !== 'undefined') {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('applyer:unlocked', unlock);
    }
  };
  const synthetic = (partial: object) => onEvent({ seq: nextSeq, at: new Date().toISOString(), ...partial } as RunEvent);

  /** The one place events enter: skips anything already delivered, then tracks the next expected seq. */
  const deliver = (event: RunEvent) => {
    if (closed) return;
    if (typeof event.seq === 'number') {
      if (event.seq < nextSeq) return;
      nextSeq = event.seq + 1;
    }
    onEvent(event);
    if (event.type === 'status' && TERMINAL.includes(event.status)) finish();
  };

  const retryLater = () => {
    const delay = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]!;
    failures += 1;
    retryTimer = setTimeout(recover, delay);
  };

  const open = () => {
    if (closed) return;
    stopSource();
    // Phone link: Cloudflare's free quick tunnel holds a live stream back until a lot of data has
    // built up, so nothing would show for many seconds. Ask once a second for new events instead.
    if (VIA_TUNNEL) { retryTimer = setTimeout(recover, 1000); return; }
    source = new EventSource(`${API}/v1/runs/${runId}/events?from=${nextSeq}`);
    source.onopen = () => { failures = 0; };
    source.onmessage = message => {
      try { deliver(JSON.parse(message.data) as RunEvent); } catch { /* ignore a malformed line */ }
    };
    source.onerror = () => { stopSource(); void recover(); };
  };

  /** Check the run on the server, replay what we missed, then reconnect (or finish). */
  const recover = async () => {
    if (closed || recovering) return;
    recovering = true;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    try {
      const response = await fetch(`${API}/v1/runs/${runId}?from=${nextSeq}`, { headers: { 'x-applyer': '1' }, credentials: 'same-origin' });
      if (closed) return;
      if (response.status === 401) {
        locked = true;
        window.dispatchEvent(new Event('applyer:locked'));
        return;
      }
      if (response.status === 404) {
        synthetic({ type: 'error', message: 'This turn was interrupted — the server restarted. Send it again to retry.' });
        synthetic({ type: 'status', status: 'failed' });
        finish();
        return;
      }
      const body = await response.json() as { run?: { status?: string }; events?: RunEvent[] };
      if (!response.ok || !body || typeof body !== 'object') throw new Error('bad response');
      failures = 0;
      for (const event of body.events ?? []) if (event.seq >= nextSeq) deliver(event);
      if (closed) return;
      const status = body.run?.status ?? '';
      if (TERMINAL.includes(status)) { synthetic({ type: 'status', status }); finish(); return; }
      open();
    } catch {
      if (!closed) retryLater();   // network error or non-JSON reply
    } finally {
      recovering = false;
    }
  };

  const unlock = () => { if (!locked || closed) return; locked = false; failures = 0; void recover(); };
  /** Phones suspend background tabs: when the page is back or the network returns, catch up now. */
  const resume = () => {
    if (closed || locked || recovering) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (source?.readyState === EventSource.OPEN) return;
    if (VIA_TUNNEL && retryTimer) return; // a poll is already scheduled
    void recover();
  };

  if (typeof window !== 'undefined') {
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('applyer:unlocked', unlock);
  }
  open();
  return finish;
}

export const ago = (iso: string | null) => {
  if (!iso) return '?';
  const minutes = (Date.now() - Date.parse(iso)) / 60_000;
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${Math.round(minutes)}m ago`;
  const hours = minutes / 60;
  return hours < 24 ? `${Math.round(hours)}h ago` : `${Math.round(hours / 24)}d ago`;
};
