import type { AgentEvent } from "../api";
import { foldRun, type FoldAt, type Live } from "./runFold.ts";

type Runs = Record<number, Live>;

/**
 * The runs in flight, outside React state: a component reads only what it selects (`useLiveRun`, `useIsRunning`), so
 * a streamed word re-renders the chat it belongs to and nothing else. Events are folded once per frame.
 */
export class LiveStore {
  private runs: Runs = {};
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<number, { token: number; events: { event: AgentEvent; at: FoldAt }[] }>();
  private scheduled: (() => void) | null = null;

  private readonly schedule: (flush: () => void) => () => void;

  constructor(schedule: (flush: () => void) => () => void = defaultSchedule) {
    this.schedule = schedule;
  }

  get = (): Runs => this.runs;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Changes the runs now (a run starting, attached, ended), after folding what was waiting. */
  set(change: (runs: Runs) => Runs) {
    this.flush();
    this.commit(change(this.runs));
  }

  /** Changes one run while it is still the run `token` names. */
  update(session: number, token: number, change: (run: Live) => Live) {
    this.set((runs) => (runs[session]?.token === token ? { ...runs, [session]: change(runs[session]) } : runs));
  }

  /**
   * Queues an event for the run `token` names; the queue is folded at the next frame, in one commit. `urgent` events (an
   * error, the end, a question to him) fold at once.
   */
  push(session: number, token: number, event: AgentEvent, at: FoldAt, urgent = false) {
    const waiting = this.pending.get(session);
    if (waiting && waiting.token !== token) this.flush();
    const queue = this.pending.get(session) ?? { token, events: [] };
    queue.events.push({ event, at });
    this.pending.set(session, queue);
    if (urgent) this.flush();
    else this.scheduled ??= this.schedule(() => {
      this.scheduled = null;
      this.flush();
    });
  }

  /** Folds every queued event into its run, and commits once. */
  flush() {
    if (this.scheduled) {
      this.scheduled();
      this.scheduled = null;
    }
    if (!this.pending.size) return;
    let runs = this.runs;
    for (const [session, { token, events }] of this.pending) {
      const run = runs[session];
      if (run?.token !== token) continue;
      runs = { ...runs, [session]: events.reduce((folded, { event, at }) => foldRun(folded, event, at), run) };
    }
    this.pending.clear();
    this.commit(runs);
  }

  private commit(runs: Runs) {
    if (runs === this.runs) return;
    this.runs = runs;
    for (const listener of this.listeners) listener();
  }
}

/** The next animation frame; a hidden tab has none, so a 100 ms timer there. Returns the way to cancel it. */
function defaultSchedule(flush: () => void): () => void {
  if (typeof document !== "undefined" && document.visibilityState === "visible" && typeof requestAnimationFrame === "function") {
    const frame = requestAnimationFrame(flush);
    return () => cancelAnimationFrame(frame);
  }
  const timer = setTimeout(flush, 100);
  return () => clearTimeout(timer);
}
