import { randomUUID } from 'node:crypto';
import type { LoopEvent } from '@asterick/ai';

export type InteractionKind = 'approval' | 'question' | 'secret' | 'human';
export type Interaction = { id: string; kind: InteractionKind; prompt: string; secretKind?: 'username' | 'password' | 'otp'; createdAt: string };
export type RunEvent = (LoopEvent | { type: 'status'; status: RunStatus } | { type: 'interaction'; interaction: Interaction } | { type: 'interaction_resolved'; id: string } | { type: 'error'; message: string } | { type: 'log'; message: string }) & { at: string; seq: number };
export type RunStatus = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
export type RunKind = 'chat' | 'browser_agent' | 'discovery';

type Resolver = (value: { ok: boolean; value: string }) => void;

export class Run {
  readonly id = randomUUID();
  readonly createdAt = new Date().toISOString();
  readonly events: RunEvent[] = [];
  status: RunStatus = 'running';
  result = '';
  readonly controller = new AbortController();
  private listeners = new Set<(event: RunEvent) => void>();
  private waiting = new Map<string, { interaction: Interaction; resolve: Resolver }>();
  /** Monotonic event counter (events[] is capped, so its length can't be the seq). */
  private nextSeq = 0;

  constructor(readonly kind: RunKind, readonly title: string, readonly meta: Record<string, string> = {}) {}

  emit(event: { type: string; [key: string]: unknown }) {
    // Secrets never enter events: interaction prompts are descriptions only.
    const full = { ...event, at: new Date().toISOString(), seq: this.nextSeq++ } as RunEvent;
    // Live typing arrives as many tiny events. Subscribers get each one, but the stored history
    // keeps ONE entry per reply holding the text so far (`full: true` = "replace, don't append"),
    // so a long answer cannot push real events out of the 2,000-entry history, and a client that
    // reconnects mid-reply still gets everything it missed.
    const last = this.events.at(-1);
    if (full.type === 'text_delta' && last?.type === 'text_delta' && last.messageId === full.messageId) {
      this.events[this.events.length - 1] = { ...full, delta: last.delta + full.delta, full: true };
    } else this.events.push(full.type === 'text_delta' ? { ...full, full: true } : full);
    if (this.events.length > 2000) this.events.splice(0, this.events.length - 2000);
    for (const listener of this.listeners) listener(full);
  }

  subscribe(listener: (event: RunEvent) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  get finished() { return this.status === 'done' || this.status === 'failed' || this.status === 'stopped'; }

  /** Terminal states are final: a late 'done'/'failed' must not overwrite 'stopped'. */
  setStatus(status: RunStatus) {
    if (this.finished || this.status === status) return;
    this.status = status;
    this.emit({ type: 'status', status });
  }

  /** Pause the agent until the user answers in the UI (approve / answer / secret / done). */
  interact(kind: InteractionKind, prompt: string, secretKind?: 'username' | 'password' | 'otp'): Promise<{ ok: boolean; value: string }> {
    if (this.controller.signal.aborted) return Promise.resolve({ ok: false, value: '' });
    const interaction: Interaction = { id: randomUUID(), kind, prompt, createdAt: new Date().toISOString(), ...(secretKind ? { secretKind } : {}) };
    this.setStatus('waiting');
    this.emit({ type: 'interaction', interaction });
    return new Promise(resolve => {
      // Only go back to running once *every* overlapping interaction is answered.
      this.waiting.set(interaction.id, { interaction, resolve: value => { if (this.status === 'waiting' && this.waiting.size === 0 && !this.controller.signal.aborted) this.setStatus('running'); resolve(value); } });
    });
  }

  pendingInteractions(): Interaction[] { return [...this.waiting.values()].map(item => item.interaction); }

  resolve(interactionId: string, ok: boolean, value = ''): boolean {
    const item = this.waiting.get(interactionId);
    if (!item) return false;
    this.waiting.delete(interactionId);
    this.emit({ type: 'interaction_resolved', id: interactionId });
    item.resolve({ ok, value });
    return true;
  }

  stop() {
    this.controller.abort();
    if (this.status === 'running' || this.status === 'waiting' || this.status === 'queued') this.setStatus('stopped');
    for (const id of [...this.waiting.keys()]) this.resolve(id, false);
  }

  summary() {
    return { id: this.id, kind: this.kind, title: this.title, status: this.status, createdAt: this.createdAt, result: this.result, pending: this.pendingInteractions(), meta: this.meta };
  }
}

export class RunManager {
  private runs = new Map<string, Run>();

  create(kind: RunKind, title: string, meta: Record<string, string> = {}): Run {
    const run = new Run(kind, title, meta);
    this.runs.set(run.id, run);
    // Keep memory bounded. Evict the oldest *finished* run: evicting a live run would orphan
    // its pending interactions (nobody could answer them and the agent would hang forever).
    if (this.runs.size > 200) {
      const victim = [...this.runs.values()].find(item => item.finished);
      if (victim) this.runs.delete(victim.id);
    }
    return run;
  }

  get(id: string) { return this.runs.get(id); }
  /** Forget a finished run (the user deleted it from the list). Live runs must be stopped first. */
  remove(id: string) { const run = this.runs.get(id); if (!run || !run.finished) return false; this.runs.delete(id); return true; }
  list() { return [...this.runs.values()].map(run => run.summary()).reverse(); }
  /** All interactions waiting on the user, across runs (the side panel shows these). */
  pending() { return [...this.runs.values()].flatMap(run => run.pendingInteractions().map(item => ({ runId: run.id, runTitle: run.title, ...item }))); }
}
