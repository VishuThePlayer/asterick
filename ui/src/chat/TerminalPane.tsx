import { ChevronRight, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { request } from "../api";
import { CodeBlock } from "../kit/affect/CodeBlock";
import { StepLog, type StepLogStep } from "../kit/arc/StepLog";
import { type CommandEntry, commandEntries } from "./parts/commands";
import type { RunView, Turn } from "./turns";

/** Ends one running command; the turn goes on with what it printed. */
function stopCommand(session: number, call: string) {
  return request<null>(`/api/sessions/${session}/commands/${encodeURIComponent(call)}/stop`, { method: "POST" });
}

function figure(entry: CommandEntry): string | undefined {
  if (entry.state === "running") return "running";
  if (entry.exit !== null && entry.seconds !== null) return `exit ${entry.exit} · ${entry.seconds.toFixed(1)} s`;
  return entry.ended ?? undefined;
}

/**
 * True when this chat has a command to show: one that printed or ended. A command still waiting on his answer
 * has nothing to show yet, so the pane does not open on a question.
 */
export function hasCommands(turns: Turn[], run: RunView | null): boolean {
  return commandEntries(turns, run?.parts).some((entry) => entry.state !== "running" || entry.output !== "");
}

/** The newest command's id, so a pane he closed opens again for the next one. */
export function newestCommandId(turns: Turn[], run: RunView | null): string | null {
  return commandEntries(turns, run?.parts).at(-1)?.id ?? null;
}

/**
 * The terminal pane: the newest command with its live output, its exit code and time, Stop while
 * it runs, and this chat's earlier commands. About 420 px wide; it folds to a strip.
 */
export function TerminalPane({ session, turns, run }: { session: number | null; turns: Turn[]; run: RunView | null }) {
  const entries = useMemo(() => commandEntries(turns, run?.parts), [turns, run?.parts]);
  const [open, setOpen] = useState(true);
  const [stopping, setStopping] = useState<string | null>(null);
  const tail = useRef<HTMLDivElement>(null);
  const current = entries.at(-1);
  const earlier = entries.slice(0, -1);

  // Follow the output as it comes.
  useEffect(() => {
    const box = tail.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [current?.output]);

  if (!current) return null;
  const stop = () => {
    if (session === null) return;
    setStopping(current.id);
    stopCommand(session, current.id)
      .catch(() => undefined)
      .finally(() => setStopping(null));
  };
  const steps: StepLogStep[] = earlier.map((entry) => ({
    id: entry.id,
    label: entry.command,
    state: entry.state === "running" ? "busy" : entry.state === "failed" ? "fail" : "ok",
    meta: figure(entry),
    detail: entry.output || entry.ended || undefined,
  }));

  return (
    <section aria-label="Terminal" style={{ width: open ? 420 : "auto", maxWidth: "100%", display: "flex", flexDirection: "column", gap: 8, padding: 8 }}>
      <header style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button type="button" className="ghost" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? "Fold the terminal" : "Open the terminal"}>
          <ChevronRight size={14} aria-hidden="true" style={{ transform: open ? "rotate(90deg)" : undefined }} />
          Terminal
        </button>
        {current.state === "running" && (
          <button type="button" onClick={stop} disabled={session === null || stopping === current.id} title="Stop this command; the reply goes on">
            <Square size={12} aria-hidden="true" /> Stop
          </button>
        )}
      </header>
      {open && (
        <>
          <div>
            <p className="mono" style={{ margin: 0, overflowWrap: "anywhere" }}>
              $ {current.command}
            </p>
            <div ref={tail} style={{ maxHeight: "50vh", overflow: "auto" }}>
              {current.output ? <CodeBlock code={current.output} /> : <p className="quiet">{current.state === "running" ? "Waiting for output…" : "No output."}</p>}
            </div>
            <p className="quiet" role="status" style={{ margin: 0 }}>
              {figure(current)}
            </p>
          </div>
          {steps.length > 0 && <StepLog steps={steps} label="Earlier commands" />}
        </>
      )}
    </section>
  );
}
