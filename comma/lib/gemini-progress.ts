import type { ProgressStage } from './gemini-web-rules';

/**
 * Stages of a running gemini_web request, sent to the bridge as `{ kind: "progress", request_id, stage, at, ahead? }`
 * so Asterick can show what the Gemini tab is really doing. The bridge client sets the sink while it is connected; with
 * none (offline, or in tests that do not listen) a stage is simply not reported. Reporting never fails a request.
 */
export type ProgressMessage = { kind: 'progress'; request_id: string; stage: ProgressStage; at: string; ahead?: number; running?: number };
/** The answer so far of a streaming text request (its stable prefix, cumulative), as `{ kind: "partial", request_id, seq, text }`. */
export type PartialMessage = { kind: 'partial'; request_id: string; seq: number; text: string };
type Sink = (message: ProgressMessage | PartialMessage) => void;
let sink: Sink | null = null;

export function setProgressSink(next: Sink | null) { sink = next; }
/** Whether anything listens (no bridge: partials are not even read from the page). */
export const hasProgressSink = () => sink !== null;

/** Sends the answer so far. Never fails a request: with no sink, or a send that throws, it is dropped. */
export function reportPartial(requestId: string, seq: number, text: string) {
  if (!requestId || !sink) return;
  try { sink({ kind: 'partial', request_id: requestId, seq, text }); } catch { /* a partial that cannot be sent is not a failure */ }
}

export function reportProgress(requestId: string, stage: ProgressStage, queue?: { ahead: number; running: number }) {
  if (!requestId || !sink) return;
  try { sink({ kind: 'progress', request_id: requestId, stage, at: new Date().toISOString(), ...(queue ? { ahead: queue.ahead, running: queue.running } : {}) }); } catch { /* a stage that cannot be sent is not a failure */ }
}
