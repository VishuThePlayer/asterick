/**
 * The Gemini lanes and the one queue in front of them (docs/design/gemini-tab-manager.md 2.1, 2.2). Pure: the clock is
 * injected and nothing here touches a tab.
 *
 * Lane A (0) is the resident tab; lane B (1) opens only on demand. A request holds a lane through a lease. A lease is
 * ALWAYS given back: by its holder (release), by a cancel (the holder is asked to stop, and the lane is taken back by
 * force when it does not within FORCE_AFTER_MS), by its expiry (every lease has a hard end), or by a reset. A late
 * release from a holder whose lease was taken back is a no-op (the token no longer matches), so a hung request can
 * never free, or keep, a lane another request now holds.
 */

/** Priority classes: the user (0), the autopilot (1), background work (2). Lower runs first. */
export type JobClass = 0 | 1 | 2;
export const CLASS_NAMES = ['user', 'auto', 'background'] as const;
export type JobKind = 'request' | 'health' | 'models' | 'snapshot' | 'forget' | 'cleanup';
export type LaneId = 0 | 1;
export const LANE_NAMES = ['A', 'B'] as const;

/** A request that waited this long moves up one class, so background work cannot starve. */
export const AGING_MS = 60_000;
/** Lane B opens for a waiting user request at once, for any other after it waited this long. */
export const LANE_B_AFTER_MS = 15_000;
/**
 * A job does not open lane B for this long while lane A is only finishing up (the cleanup after an answer): lane A is
 * the resident tab and is free in a moment, and its cleanup stops for a waiting job. Live 2026-12-14: a second
 * one-shot 1 s after the first opened lane B (a page load) while lane A was deleting the first one's chat.
 */
export const LANE_B_GRACE_MS = 5_000;
/** Stages in which a lane's holder gives the lane up as soon as a job waits (see LANE_B_GRACE_MS). */
export const YIELDING_STAGES: ReadonlySet<string> = new Set(['cleanup', 'prewarm']);
/** At most this many wait in all, and at most QUEUE_LOW_MAX of them below `user`. */
export const QUEUE_MAX = 6;
export const QUEUE_LOW_MAX = 3;
/** A queued request whose deadline leaves less than this is failed at once (nothing was typed). */
export const MIN_LEFT_MS = 30_000;
/**
 * A cancelled or expired lease whose holder does not let go within this long is taken back by force. Longer than one
 * answer-watch round plus its lateness bound (15 s + 15 s in gemini-web.ts), so a holder that is merely between two
 * looks is never forced; one stuck on a page that does not answer is.
 */
export const FORCE_AFTER_MS = 35_000;
/** What a background job (health, models, snapshot, forget, cleanup) may hold a lane for at most. */
export const BACKGROUND_HOLD_MS = 120_000;
/** The default answer time used for `retry_after_ms` until real ones are measured. */
const DEFAULT_RUN_MS = 30_000;

/**
 * The class a caller's request runs in: the user's own chat first, the autopilot after it; `priority` may only lower
 * it. Relay's one-shots (other projects) are background work: Relay may ask for `auto`, never for `user`.
 */
export function classOf(runId: string, priority?: unknown): JobClass {
  if (runId === 'caller:relay') return priority === 'auto' ? 1 : 2;
  const base: JobClass = runId === 'caller:asterick-auto' ? 1 : 0;
  const asked = priority === 'background' ? 2 : priority === 'auto' ? 1 : priority === 'user' ? 0 : base;
  return Math.max(base, asked) as JobClass;
}

/** The class a job counts as after waiting `waitedMs`: one up per AGING_MS. */
export const agedClass = (cls: JobClass, waitedMs: number): JobClass => Math.max(0, cls - Math.floor(Math.max(0, waitedMs) / AGING_MS)) as JobClass;

export type JobSpec = {
  /** The request id, or an internal job id. */
  id: string; kind: JobKind; cls: JobClass; label: string;
  /** When the caller stops waiting (0: none). */
  deadlineAt: number;
  /** The longest the lane may be held once given (its hard end). */
  holdMs: number;
  /** Lane A only (`pool: 1`, and background jobs). */
  laneAOnly?: boolean;
};
export type LeaseState = 'held' | 'cancelling' | 'released' | 'revoked';
export type Lease = { token: number; lane: LaneId; id: string; kind: JobKind; cls: JobClass; label: string; since: number; expiresAt: number; state: LeaseState; why: string; stage: string };

export class QueueError extends Error {
  constructor(readonly code: 'busy' | 'timeout' | 'cancelled' | 'reset', message: string, readonly retryAfterMs = 0) { super(message); }
}

type Waiter = { spec: JobSpec; arrived: number; resolve: (lease: Lease) => void; reject: (error: QueueError) => void };
type Hooks = {
  /** May lane B be used now (its tab is open, or the general tab budget gave it a place)? */
  laneBReady?: () => boolean;
  /** Lane B is wanted and not ready: ask the tab budget (then call pump). */
  wantLaneB?: () => void;
  /** A lease was taken back (force, expiry, reset): its holder may still be running and must not touch the lane. */
  onRevoke?: (lease: Lease) => void;
  /** A holder was asked to stop (cancel, expiry): it has FORCE_AFTER_MS to let go. */
  onCancel?: (lease: Lease) => void;
  /** Pump again in `ms` (a waiter is in its lane B grace). */
  wake?: (ms: number) => void;
  /** Something worth a line in the log. */
  log?: (line: string) => void;
};
type Clock = { now: () => number };

export class GeminiQueue {
  private readonly lanes: [Lease | null, Lease | null] = [null, null];
  private waiting: Waiter[] = [];
  private token = 0;
  private limit = 2;
  /** The answer time per kind, a moving average, for `retry_after_ms`. */
  private runMs = DEFAULT_RUN_MS;
  constructor(private readonly clock: Clock = { now: () => Date.now() }, private readonly hooks: Hooks = {}) {}

  /** 1: lane A only; 2: both lanes. */
  setLimit(limit: number) { this.limit = limit >= 2 ? 2 : 1; this.pump(); }
  get queued() { return this.waiting.length; }
  get running() { return this.lanes.filter(Boolean).length; }
  holder(lane: LaneId): Lease | null { return this.lanes[lane]; }
  /** The lease running this id (held or being cancelled), or null. */
  leaseOf(id: string): Lease | null { return this.lanes.find(lease => !!lease && !!id && lease.id === id) ?? null; }
  /** How many are ahead of this id in the queue (0 when it is first, -1 when it is not queued). */
  aheadOf(id: string): number { return this.ordered().findIndex(waiter => waiter.spec.id === id); }

  /** Waits for a lane. Refused at once (`busy`) when the queue is full; fails `timeout` when its deadline can no longer be met. */
  enqueue(spec: JobSpec): Promise<Lease> {
    this.expire();
    const now = this.clock.now();
    if (spec.deadlineAt && spec.deadlineAt - now < MIN_LEFT_MS) return Promise.reject(new QueueError('timeout', 'Gemini web had no free tab in time for this request; nothing was typed.'));
    const low = this.waiting.filter(waiter => waiter.spec.cls > 0).length;
    if (this.waiting.length >= QUEUE_MAX || (spec.cls > 0 && low >= QUEUE_LOW_MAX)) {
      const retry = this.retryAfter(this.waiting.length);
      return Promise.reject(new QueueError('busy', `Gemini web is busy: ${this.running} running and ${this.waiting.length} waiting. Try again in about ${Math.ceil(retry / 1000)} s.`, retry));
    }
    return new Promise<Lease>((resolve, reject) => {
      this.waiting.push({ spec, arrived: now, resolve, reject });
      this.pump();
    });
  }

  /** A lane now, or null: never waits, and never goes ahead of a waiting request. Background jobs use lane A only. */
  tryTake(spec: JobSpec): Lease | null {
    this.expire();
    if (this.waiting.length) return null;
    const lane = this.laneFor(spec, 0, false);
    return lane === null ? null : this.give(lane, spec);
  }

  /**
   * Gives a lease back. Idempotent; a lease that was taken back (its token no longer holds the lane) frees nothing.
   * True when it freed the lane.
   */
  release(lease: Lease): boolean {
    const current = this.lanes[lease.lane];
    if (!current || current.token !== lease.token) return false;
    this.lanes[lease.lane] = null;
    if (lease.state === 'held' || lease.state === 'cancelling') lease.state = 'released';
    if (lease.kind === 'request') this.runMs = Math.round(this.runMs * 0.7 + (this.clock.now() - lease.since) * 0.3);
    this.pump();
    return true;
  }

  /** A queued id leaves the queue at once (`cancelled`); a running one is asked to stop. False when the id is unknown here. */
  cancel(id: string, why = 'cancelled'): boolean {
    const index = this.waiting.findIndex(waiter => waiter.spec.id === id);
    if (index >= 0) {
      const [waiter] = this.waiting.splice(index, 1);
      waiter?.reject(new QueueError('cancelled', 'The caller cancelled this request.'));
      this.pump();
      return true;
    }
    const lease = this.leaseOf(id);
    if (!lease) return false;
    this.askToStop(lease, why);
    return true;
  }

  /** Takes a lane back now, whatever its holder is doing. */
  revoke(lease: Lease, why: string): boolean {
    const current = this.lanes[lease.lane];
    if (!current || current.token !== lease.token) return false;
    this.lanes[lease.lane] = null;
    lease.state = 'revoked';
    lease.why = why;
    this.hooks.log?.(`lane ${LANE_NAMES[lease.lane]} taken back from ${lease.kind} ${lease.id || '(no id)'} (${why}) after ${Math.round((this.clock.now() - lease.since) / 1000)} s`);
    this.hooks.onRevoke?.(lease);
    this.pump();
    return true;
  }

  /**
   * Stale leases and hopeless waiters: a lease past its hard end is asked to stop, and one asked FORCE_AFTER_MS ago
   * (cancel or expiry) is taken back; a waiter whose deadline can no longer be met fails `timeout`. Runs on every
   * enqueue, take and status read, and from the caller's watchdog timer.
   */
  expire(): Lease[] {
    const now = this.clock.now();
    const taken: Lease[] = [];
    for (const lease of [...this.lanes]) {
      if (!lease) continue;
      if (lease.state === 'held' && now >= lease.expiresAt) this.askToStop(lease, 'expired');
      else if (lease.state === 'cancelling' && now >= lease.expiresAt) { if (this.revoke(lease, `${lease.why}, not let go`)) taken.push(lease); }
    }
    const hopeless = this.waiting.filter(waiter => waiter.spec.deadlineAt && waiter.spec.deadlineAt - now < MIN_LEFT_MS);
    if (hopeless.length) {
      this.waiting = this.waiting.filter(waiter => !hopeless.includes(waiter));
      for (const waiter of hopeless) waiter.reject(new QueueError('timeout', 'Gemini web had no free tab in time for this request; nothing was typed.'));
    }
    return taken;
  }

  /** Frees every lane and empties the queue (the admin reset). Says what it freed. */
  reset(why: string): { freed: Lease[]; dropped: string[] } {
    const dropped = this.waiting.map(waiter => waiter.spec.id);
    const waiters = this.waiting;
    this.waiting = [];
    for (const waiter of waiters) waiter.reject(new QueueError('reset', `Gemini web was reset (${why}); nothing was typed. Try again.`));
    const freed: Lease[] = [];
    for (const lease of [...this.lanes]) if (lease && this.revoke(lease, why)) freed.push(lease);
    return { freed, dropped };
  }

  /** Assigns waiting jobs to free lanes: lowest (aged) class first, first come first served inside a class. */
  pump() {
    for (const waiter of this.ordered()) {
      const lane = this.laneFor(waiter.spec, this.clock.now() - waiter.arrived, true);
      if (lane === null) continue;
      this.waiting = this.waiting.filter(item => item !== waiter);
      waiter.resolve(this.give(lane, waiter.spec));
    }
  }

  /** For gemini_status: who holds each lane and since when, and who waits. */
  snapshot() {
    const now = this.clock.now();
    return {
      limit: this.limit,
      lanes: this.lanes.map((lease, lane) => ({ lane: LANE_NAMES[lane], busy: !!lease, ...(lease ? { id: lease.id, kind: lease.kind, class: CLASS_NAMES[lease.cls], label: lease.label, state: lease.state, stage: lease.stage, held_ms: now - lease.since, ends_in_ms: Math.max(0, lease.expiresAt - now) } : {}) })),
      waiting: this.ordered().map(waiter => ({ id: waiter.spec.id, kind: waiter.spec.kind, class: CLASS_NAMES[waiter.spec.cls], waited_ms: now - waiter.arrived })),
    };
  }

  private askToStop(lease: Lease, why: string) {
    if (lease.state !== 'held') return;
    lease.state = 'cancelling';
    lease.why = why;
    lease.expiresAt = this.clock.now() + FORCE_AFTER_MS;
    this.hooks.onCancel?.(lease);
  }

  private ordered(): Waiter[] {
    const now = this.clock.now();
    return [...this.waiting].sort((a, b) => agedClass(a.spec.cls, now - a.arrived) - agedClass(b.spec.cls, now - b.arrived) || a.arrived - b.arrived);
  }

  /** The lane this job may take now, or null. Low-priority work never holds both lanes. */
  private laneFor(spec: JobSpec, waitedMs: number, mayAskB: boolean): LaneId | null {
    const otherLow = (lane: LaneId) => { const other = this.lanes[lane === 0 ? 1 : 0]; return !!other && other.cls > 0; };
    if (!this.lanes[0] && !(spec.cls > 0 && otherLow(0))) return 0;
    if (this.lanes[1] || spec.laneAOnly || this.limit < 2) return null;
    // Lane A is only finishing up: wait a moment for it rather than open a second tab.
    const resident = this.lanes[0];
    if (resident && YIELDING_STAGES.has(resident.stage) && waitedMs < LANE_B_GRACE_MS) { if (mayAskB) this.hooks.wake?.(LANE_B_GRACE_MS - waitedMs); return null; }
    if (spec.cls > 0 && otherLow(1)) return null;
    if (spec.cls > 0 && waitedMs < LANE_B_AFTER_MS) return null;
    if (this.hooks.laneBReady && !this.hooks.laneBReady()) { if (mayAskB) this.hooks.wantLaneB?.(); return null; }
    return 1;
  }

  private give(lane: LaneId, spec: JobSpec): Lease {
    const now = this.clock.now();
    this.token += 1;
    const lease: Lease = { token: this.token, lane, id: spec.id, kind: spec.kind, cls: spec.cls, label: spec.label, since: now, expiresAt: now + Math.max(1_000, spec.holdMs), state: 'held', why: '', stage: 'given' };
    this.lanes[lane] = lease;
    return lease;
  }

  private retryAfter(ahead: number) { return Math.max(5_000, Math.round((ahead + this.running) * this.runMs / Math.max(1, this.limit))); }
}
