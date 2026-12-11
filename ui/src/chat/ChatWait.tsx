import { Elapsed } from "../jobs/Elapsed";
import { useNow } from "../jobs/hooks";
import { useGate } from "../shell/serverEvents";

/** Says why the reply has not started: another job holds the model, the GPU is cooling, or the prompt is being read. */
export function ChatWait() {
  const gate = useGate();
  const now = useNow();
  const waiting = gate?.waiting.find((entry) => entry.lane === "interactive");
  const running = gate?.running ?? null;

  let kind = "waiting";
  let line = <>Waiting for the model…</>;
  if (running?.lane === "interactive") {
    kind = "reading";
    line = <>Reading the conversation…</>;
  } else if (waiting && running) {
    kind = `behind-${running.label}`;
    line = (
      <>
        Waiting for {running.label} to finish · <Elapsed from={waiting.since} />
      </>
    );
  } else if (waiting && gate?.cooling_until) {
    const seconds = Math.max(Math.ceil((new Date(gate.cooling_until).getTime() - now) / 1000), 0);
    kind = "cooling";
    line = <>Starting in {seconds} s · the GPU is cooling</>;
  }

  return (
    <span key={kind} className="chat-wait" role="status">
      {line}
    </span>
  );
}
