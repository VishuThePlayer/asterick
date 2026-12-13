import { useState } from "react";

import { ScrollPage } from "../components/ScrollPage";
import { Alert } from "../kit/arc/Alert";
import { Button } from "../ui/Button";
import { ContextPanel } from "../ui/ContextPanel";
import { DayLabel } from "../ui/FeedRow";
import { EmptyState } from "../ui/EmptyState";
import { Skeleton } from "../ui/Skeleton";
import { byDay } from "./format";
import { isFinished, isLive, useRuns } from "./hooks";
import { RunRow } from "./RunRow";
import { RunView } from "./RunView";

/** Live runs, then queued, then history by day. A run opens in the panel with its tab and step log. */
export function RunsPage() {
  const runs = useRuns();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const all = runs.data ?? [];
  const selected = all.find((run) => run.id === selectedId);
  const live = all.filter(isLive);
  const queued = all.filter((run) => run.status === "queued");
  const history = all.filter(isFinished).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const rows = (list: typeof all) =>
    list.map((run) => <RunRow key={run.id} run={run} selected={run.id === selectedId} onSelect={() => setSelectedId(run.id === selectedId ? null : run.id)} />);

  return (
    <ScrollPage>
      {runs.error && (
        <Alert
          tone="danger"
          title={runs.error.message}
          action={
            <Button size="sm" variant="ghost" onClick={() => void runs.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {runs.isLoading && (
        <div className="run-section" aria-busy="true" aria-label="Loading">
          {[0, 1, 2, 3].map((line) => (
            <div key={line} className="stage-wait">
              <Skeleton width="50%" height={14} />
              <Skeleton width="25%" height={12} />
            </div>
          ))}
        </div>
      )}
      {runs.data && all.length === 0 && <EmptyState title="No runs yet.">Applications you start from the queue or the jobs list run here.</EmptyState>}
      {live.length > 0 && (
        <section className="run-section" aria-label="Live">
          <DayLabel>Now</DayLabel>
          {rows(live)}
        </section>
      )}
      {queued.length > 0 && (
        <section className="run-section" aria-label="Queued">
          <DayLabel>Queued</DayLabel>
          {rows(queued)}
        </section>
      )}
      {byDay(history, (run) => run.createdAt).map((group) => (
        <section key={group.label} className="run-section" aria-label={group.label}>
          <DayLabel>{group.label}</DayLabel>
          {rows(group.items)}
        </section>
      ))}
      <ContextPanel open={Boolean(selected)} title={selected?.title ?? "Run"} subtitle={selected?.status} onClose={() => setSelectedId(null)}>
        {selected && <RunView key={selected.id} run={selected} />}
      </ContextPanel>
    </ScrollPage>
  );
}
