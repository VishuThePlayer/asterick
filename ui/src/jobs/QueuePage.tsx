import { Briefcase, Inbox } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { ScrollPage } from "../components/ScrollPage";
import { Button } from "../ui/Button";
import { ContextPanel } from "../ui/ContextPanel";
import { EmptyState } from "../ui/EmptyState";
import { FeedRow } from "../ui/FeedRow";
import { SegmentedControl } from "../ui/SegmentedControl";
import { SkeletonList } from "../ui/Skeleton";
import { StatusDot } from "../ui/Status";
import { ApprovalCard } from "./ApprovalCard";
import type { Job, Run } from "./api";
import { firstLine } from "./format";
import { HandoffAction } from "./HandoffAction";
import { isApproval, isToDecide, jobOfRun, useJobs, usePending } from "./hooks";
import { JobCard } from "./JobCard";
import { acknowledge, useNeedsYou, type NeedsYouItem } from "./needsYou";
import { needsPhrase } from "./pending";
import { RunView } from "./RunView";
import { useJobActions } from "./useJobActions";
import { useJobTriage } from "./useJobTriage";

type Choice = "needs" | "approvals" | "jobs";

/** What needs you first (questions, logins, failed runs), then approvals, then the jobs to decide, best fit first. */
export function QueuePage() {
  const jobs = useJobs();
  const approvals = usePending().filter(isApproval);
  // Approvals have their own segment.
  const needs = useNeedsYou().filter((item) => item.kind === "failed" || !isApproval(item.item));
  const [chosen, setChosen] = useState<Choice | null>(null);
  const triage = useJobTriage(jobs.data ?? []);
  const toDecide = (jobs.data ?? []).filter(isToDecide).sort((a, b) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0));
  const open = toDecide.filter((job) => !triage.isHeld(job));
  const choice: Choice = chosen ?? (needs.length > 0 ? "needs" : approvals.length > 0 ? "approvals" : "jobs");

  return (
    <ScrollPage>
      <SegmentedControl
        label="Queue"
        value={choice}
        onChange={setChosen}
        options={[
          { value: "needs", label: "Needs you", count: needs.length },
          { value: "approvals", label: "Approvals", count: approvals.length },
          { value: "jobs", label: "Jobs to decide", count: open.length },
        ]}
      />
      {jobs.error && <p className="error">{jobs.error.message}</p>}
      {choice === "needs" && <NeedsYou items={needs} />}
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

/** Prompts from runs and runs that failed in the last day; a failed run opens beside the list. */
function NeedsYou({ items }: { items: NeedsYouItem[] }) {
  const [shown, setShown] = useState<Run | null>(null);
  if (items.length === 0) return <EmptyState icon={Inbox} title="Nothing needs you right now." />;
  return (
    <div className="inbox-list">
      {items.map((item) =>
        item.kind === "prompt" ? (
          <FeedRow
            key={item.item.interaction.id}
            tone="attention"
            leading={<Briefcase aria-hidden="true" />}
            title={item.item.run.title}
            meta={<span>{needsPhrase(item.item)}</span>}
            time={item.at}
            actions={<HandoffAction item={item.item} variant="primary" />}
          />
        ) : (
          <FeedRow
            key={item.run.id}
            leading={<StatusDot status="failed" />}
            title={item.run.title}
            meta={<span>The run failed</span>}
            error={firstLine(item.run.result) || undefined}
            time={item.at}
            selected={shown?.id === item.run.id}
            onSelect={() => setShown(shown?.id === item.run.id ? null : item.run)}
            actions={<Button size="sm" variant="ghost" onClick={() => acknowledge(item.run.id)}>Dismiss</Button>}
          />
        ),
      )}
      <ContextPanel open={shown !== null} title={shown?.title ?? "Run"} subtitle={shown?.status} onClose={() => setShown(null)}>
        {shown && <RunView key={shown.id} run={shown} />}
      </ContextPanel>
    </div>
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
