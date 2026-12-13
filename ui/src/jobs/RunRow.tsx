import { useMemo } from "react";

import { FeedRow } from "../ui/FeedRow";
import { StatusDot } from "../ui/Status";
import type { Run } from "./api";
import { Elapsed } from "./Elapsed";
import { firstLine } from "./format";
import { HandoffAction } from "./HandoffAction";
import { isLive, statusOfRun } from "./hooks";
import { needsPhrase } from "./pending";
import { buildSteps } from "./steps";
import { useRunEvents } from "./useRunEvents";

type Props = { run: Run; selected?: boolean; onSelect: () => void };

/** A run in a list: its state, and for a live one the step it is on and how long it has been going. */
export function RunRow({ run, selected, onSelect }: Props) {
  const live = isLive(run);
  const events = useRunEvents(live ? run.id : null, live);
  const step = useMemo(() => buildSteps(events).at(-1)?.label, [events]);
  const waiting = run.pending[0];
  const failed = run.status === "failed";

  return (
    <FeedRow
      leading={<StatusDot status={statusOfRun(run)} />}
      title={run.title}
      tone={waiting ? "attention" : undefined}
      meta={
        <>
          {waiting ? <span>{needsPhrase({ run, interaction: waiting })}</span> : step && <span>{step}</span>}
          {live && <Elapsed from={run.createdAt} />}
          {/* Done is the normal end and is said by the tick alone. */}
          {!live && run.status !== "done" && run.status !== "failed" && <span>{run.status === "queued" ? "Waits for the run before it" : "Stopped by you"}</span>}
        </>
      }
      error={failed ? firstLine(run.result) || "The run failed." : undefined}
      time={run.createdAt}
      selected={selected}
      onSelect={onSelect}
      actions={waiting && <HandoffAction item={{ run, interaction: waiting }} />}
    />
  );
}
