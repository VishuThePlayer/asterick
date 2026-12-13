import { Elapsed } from "../jobs/Elapsed";
import { useNow } from "../jobs/hooks";
import { ThinkingLoader } from "../kit/affect/ThinkingLoader";
import { useGate } from "../shell/serverEvents";

/** Says why the reply has not started: another job holds the model, the GPU is cooling, or the prompt is being read. */
export function ChatWait() {
  const gate = useGate();
  const now = useNow();
  const waiting = gate?.waiting.find((entry) => entry.lane === "interactive");
  const running = gate?.running ?? null;

  if (running?.lane === "interactive") return <ThinkingLoader label="Reading the conversation" detail={<Elapsed from={running.since} />} />;
  if (waiting && running) return <ThinkingLoader label={`Waiting for ${running.label} to finish`} detail={<Elapsed from={waiting.since} />} />;
  if (waiting && gate?.cooling_until) {
    const seconds = Math.max(Math.ceil((new Date(gate.cooling_until).getTime() - now) / 1000), 0);
    return <ThinkingLoader label="The GPU is cooling" detail={`starts in ${seconds} s`} />;
  }
  return <ThinkingLoader label="Waiting for the model" />;
}
