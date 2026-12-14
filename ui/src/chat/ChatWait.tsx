import { Elapsed } from "../jobs/Elapsed";
import { useNow } from "../jobs/hooks";
import { ThinkingLoader } from "../kit/affect/ThinkingLoader";
import { useGate } from "../shell/serverEvents";
import type { StageLine } from "./parts/streaming";

const pad = (value: number) => String(value).padStart(2, "0");

/** Time left until `until`, ticking each second, never below 0:00. */
export function Remaining({ until }: { until: string }) {
  const now = useNow();
  const seconds = Math.max(Math.ceil((new Date(until).getTime() - now) / 1000), 0);
  return <span className="mono">{`${Math.floor(seconds / 60)}:${pad(seconds % 60)}`}</span>;
}

/**
 * Says why the reply has not started: another job holds the model, the GPU is cooling, or the prompt
 * is being read. Mid-reply, `since` is when the run last said anything, and the model is writing.
 */
export function ChatWait({ since, stage = null }: { since?: string; stage?: StageLine | null } = {}) {
  const gate = useGate();
  const now = useNow();
  const waiting = gate?.waiting.find((entry) => entry.lane === "interactive");
  const running = gate?.running ?? null;

  // Gemini web says where it is (waiting for a tab, typing, answering) until its first word.
  if (stage?.until) return <ThinkingLoader label={stage.words} detail={<>trying again in <Remaining until={stage.until} /></>} />;
  if (stage?.slow && stage.since) return <ThinkingLoader label={stage.words} detail={<><Elapsed from={stage.since} /> · Stop, or switch to Sonnet</>} />;
  if (stage) return <ThinkingLoader label={stage.words} detail={stage.since ? <Elapsed from={stage.since} /> : undefined} />;
  // Queued behind another job or a cooling GPU is said as such, mid-reply too.
  if (since && !waiting) return <ThinkingLoader label="Writing…" detail={<Elapsed from={since} />} />;
  if (running?.lane === "interactive") return <ThinkingLoader label="Reading the conversation" detail={<Elapsed from={running.since} />} />;
  if (waiting && running) return <ThinkingLoader label={`Waiting for ${running.label} to finish`} detail={<Elapsed from={waiting.since} />} />;
  if (waiting && gate?.cooling_until) {
    const seconds = Math.max(Math.ceil((new Date(gate.cooling_until).getTime() - now) / 1000), 0);
    return <ThinkingLoader label="The GPU is cooling" detail={`starts in ${seconds} s`} />;
  }
  return <ThinkingLoader label="Waiting for the model" />;
}
