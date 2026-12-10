import { Inbox } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { ScrollPage } from "../components/ScrollPage";
import { EmptyState } from "../ui/EmptyState";
import { SegmentedControl } from "../ui/SegmentedControl";
import { SkeletonList } from "../ui/Skeleton";
import { ApprovalCard } from "./ApprovalCard";
import type { Job } from "./api";
import { isApproval, isToDecide, jobOfRun, useJobs, usePending } from "./hooks";
import { JobCard } from "./JobCard";
import { useJobActions } from "./useJobActions";
import { useJobTriage } from "./useJobTriage";

type Choice = "approvals" | "jobs";

/** Approvals first when there are any, then the jobs to decide, best fit first. */
export function QueuePage() {
  const jobs = useJobs();
  const approvals = usePending().filter(isApproval);
  const [chosen, setChosen] = useState<Choice | null>(null);
  const triage = useJobTriage(jobs.data ?? []);
  const toDecide = (jobs.data ?? []).filter(isToDecide).sort((a, b) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0));
  const open = toDecide.filter((job) => !triage.isHeld(job));
  const choice: Choice = chosen ?? (approvals.length > 0 ? "approvals" : "jobs");

  return (
    <ScrollPage>
      <SegmentedControl
        label="Queue"
        value={choice}
        onChange={setChosen}
        options={[
          { value: "approvals", label: "Approvals", count: approvals.length },
          { value: "jobs", label: "Jobs to decide", count: open.length },
        ]}
      />
      {jobs.error && <p className="error">{jobs.error.message}</p>}
      {choice === "approvals" && (
        <>
          {approvals.map((item) => <ApprovalCard key={item.interaction.id} item={item} job={jobOfRun(item.run, jobs.data)} />)}
          {approvals.length === 0 && <EmptyState icon={Inbox} title="No application is waiting for approval." />}
        </>
      )}
      {choice === "jobs" && (
        <>
          {jobs.isLoading && <SkeletonList />}
          {jobs.data && open.length === 0 && <EmptyState icon={Inbox} title="No jobs waiting for a decision.">Use Find on the Jobs tab to bring in new matches.</EmptyState>}
          <JobDeck jobs={open} onDecide={triage.decide} />
        </>
      )}
    </ScrollPage>
  );
}

type DeckProps = { jobs: Job[]; onDecide: (job: Job, decision: "apply" | "skip") => void };

/** The cards in a column: the focused one expands, ↑↓ move between them and the focus follows a decision to the next card. */
function JobDeck({ jobs, onDecide }: DeckProps) {
  const { setStatus } = useJobActions();
  const deck = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const active = jobs.some((job) => job.id === activeId) ? activeId : (jobs[0]?.id ?? null);

  // After a decision the focused card is gone; hand the focus to whichever card is active now.
  useEffect(() => {
    const element = deck.current;
    if (!element || !active) return;
    if (document.activeElement === document.body || element.contains(document.activeElement)) {
      element.querySelector<HTMLElement>(`[data-id="${active}"]`)?.focus();
    }
  }, [active]);

  const decide = (job: Job, decision: "apply" | "skip") => {
    const next = jobs[jobs.indexOf(job) + 1] ?? jobs[jobs.indexOf(job) - 1];
    setActiveId(next?.id ?? null);
    onDecide(job, decision);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const card = event.target;
    if (!(card instanceof HTMLElement) || !card.matches(".swipe-card") || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    const cards = [...event.currentTarget.querySelectorAll<HTMLElement>(".swipe-card")];
    cards[cards.indexOf(card) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    event.preventDefault();
  };

  return (
    <div ref={deck} className="job-deck" onKeyDown={onKeyDown}>
      {jobs.map((job) => (
        <JobCard key={job.id} job={job} expanded={job.id === active} onActivate={() => setActiveId(job.id)} onDecide={decide} onSave={(saved) => setStatus.mutate({ ids: [saved.id], status: "SAVED" })} />
      ))}
      {jobs.length > 0 && (
        <p className="deck-hint">
          <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>→</kbd> apply · <kbd>←</kbd> skip · <kbd>S</kbd> save · <kbd>O</kbd> open posting · <kbd>Ctrl Z</kbd> undo
        </p>
      )}
    </div>
  );
}
