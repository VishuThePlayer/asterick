import type { ProgressStage } from './gemini-web-rules';

/**
 * Stages of a running gemini_web request, sent to the bridge as `{ kind: "progress", request_id, stage, at, ahead? }`
 * so Asterick can show what the Gemini tab is really doing. The bridge client sets the sink while it is connected; with
 * none (offline, or in tests that do not listen) a stage is simply not reported. Reporting never fails a request.
 */
export type ProgressMessage = { kind: 'progress'; request_id: string; stage: ProgressStage; at: string; ahead?: number; running?: number };
type Sink = (message: ProgressMessage) => void;
let sink: Sink | null = null;

export function setProgressSink(next: Sink | null) { sink = next; }

export function reportProgress(requestId: string, stage: ProgressStage, queue?: { ahead: number; running: number }) {
  if (!requestId || !sink) return;
  try { sink({ kind: 'progress', request_id: requestId, stage, at: new Date().toISOString(), ...(queue ? { ahead: queue.ahead, running: queue.running } : {}) }); } catch { /* a stage that cannot be sent is not a failure */ }
}
