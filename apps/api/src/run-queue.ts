/**
 * Starts queued browser-agent runs while fewer than `limit` are active (each run works in its own tab).
 * Two runs for the same job id are never active together: the later one waits for the earlier one.
 * No browser or server code in here, so it can be tested on its own.
 */
export type QueueEntry<Run extends { finished: boolean }, Options = unknown> = {
  run: Run;
  goal: string;
  options: Options;
  /** Runs for the same job must not overlap. */
  jobId?: string | undefined;
  /** Runs in the same lane run one after another (e.g. "linkedin": one application at a time on that site). */
  lane?: string | undefined;
  start: () => Promise<void>;
};

export class RunQueue<Run extends { finished: boolean }, Options = unknown> {
  private waiting: Array<QueueEntry<Run, Options>> = [];
  private running: Array<QueueEntry<Run, Options>> = [];

  /** `limit` is read on every pump, so a changed setting applies to the next start. */
  constructor(private readonly limit: () => number) {}

  add(entry: QueueEntry<Run, Options>) { this.waiting.push(entry); }

  /** Active runs that have not finished. */
  active(): Run[] { return this.running.filter(entry => !entry.run.finished).map(entry => entry.run); }

  /** Waiting entries, oldest first (runs stopped while waiting are dropped). */
  queued(): Array<QueueEntry<Run, Options>> {
    this.waiting = this.waiting.filter(entry => !entry.run.finished);
    return [...this.waiting];
  }

  /** Start everything that may start now. Call after adding an entry and whenever a run ends. */
  pump() {
    this.running = this.running.filter(entry => !entry.run.finished);
    this.waiting = this.waiting.filter(entry => !entry.run.finished);
    for (const entry of [...this.waiting]) {
      if (this.running.length >= Math.max(1, this.limit())) break;
      // Same job already active: leave this one waiting and look at the next.
      if (entry.jobId && this.running.some(other => other.jobId === entry.jobId)) continue;
      // Same lane already active: wait for it, so a site never sees two of our runs at once.
      if (entry.lane && this.running.some(other => other.lane === entry.lane)) continue;
      this.waiting.splice(this.waiting.indexOf(entry), 1);
      this.running.push(entry);
      void entry.start().catch(() => undefined).finally(() => {
        this.running = this.running.filter(other => other !== entry);
        this.pump();
      });
    }
  }
}
