import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Link } from "react-router";

import { ScrollPage } from "../components/ScrollPage";
import { Alert } from "../kit/arc/Alert";
import { motionTokens } from "../kit/arc/motion-tokens";
import { Button, buttonClass } from "../ui/Button";
import { ContextPanel } from "../ui/ContextPanel";
import { EmptyState } from "../ui/EmptyState";
import { FeedRow } from "../ui/FeedRow";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Skeleton } from "../ui/Skeleton";
import { StatStrip } from "../ui/StatStrip";
import { listItem } from "../ui/motion";
import { StatusDot } from "../ui/Status";
import { ApprovalCard } from "./ApprovalCard";
import type { Job, Run } from "./api";
import { firstLine } from "./format";
import { HandoffAction } from "./HandoffAction";
import { isApproval, isToDecide, jobOfRun, useJobs, usePending } from "./hooks";
import { JobCard } from "./JobCard";
import { useJobsFigures } from "./JobsLayout";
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
  const figures = useJobsFigures();
  const reduced = useReducedMotion();
  const choice: Choice = chosen ?? (needs.length > 0 ? "needs" : approvals.length > 0 ? "approvals" : "jobs");

  return (
    <ScrollPage>
      <div className="page-split queue-split">
        <div className="queue-main">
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
          {jobs.error && (
            <Alert
              tone="danger"
              title={jobs.error.message}
              action={
                <Button size="sm" variant="ghost" onClick={() => void jobs.refetch()}>
                  Try again
                </Button>
              }
            />
          )}
          {choice === "needs" && <NeedsYou items={needs} />}
          {choice === "approvals" && (
            <>
              <AnimatePresence initial={false}>
                {approvals.map((item) => (
                  <motion.div
                    key={item.interaction.id}
                    layout={reduced ? false : "position"}
                    variants={listItem}
                    initial={reduced ? false : "hidden"}
                    animate="shown"
                    exit="gone"
                    transition={{ layout: motionTokens.spring.smooth }}
                  >
                    <ApprovalCard item={item} job={jobOfRun(item.run, jobs.data)} />
                  </motion.div>
                ))}
              </AnimatePresence>
              {approvals.length === 0 && <EmptyState title="No application is waiting for approval." />}
            </>
          )}
          {choice === "jobs" && (
            <>
              {jobs.isLoading && (
                <div className="job-deck" aria-busy="true" aria-label="Loading">
                  {[0, 1, 2].map((card) => (
                    <div key={card} className="swipe-card job-card-wait" aria-hidden="true">
                      <Skeleton width="45%" height={18} />
                      <Skeleton width="60%" height={12} />
                      <Skeleton width="70%" height={12} />
                    </div>
                  ))}
                </div>
              )}
              {jobs.data && open.length === 0 && (
                <EmptyState
                  title="No jobs are waiting for a decision."
                  action={
                    <Link to="/jobs/jobs" className={buttonClass({ size: "sm" })}>
                      Find jobs
                    </Link>
                  }
                >
                  A search on the Jobs tab brings in new matches, best fit first.
                </EmptyState>
              )}
              <JobDeck jobs={open} onDecide={triage.decide} />
            </>
          )}
        </div>
        <aside className="page-aside" aria-label="Also in the queue">
          <div className="queue-figures wide-only">
            <StatStrip label="Job Manager today" items={figures} />
          </div>
          {choice !== "needs" && needs.length > 0 && (
            <section className="queue-aside-needs" aria-label="Needs you">
              <h2 className="x-sub-title">Needs you</h2>
              <NeedsYou items={needs} />
            </section>
          )}
        </aside>
      </div>
    </ScrollPage>
  );
}

/** Prompts from runs and runs that failed in the last day; a failed run opens beside the list. */
function NeedsYou({ items }: { items: NeedsYouItem[] }) {
  const [shown, setShown] = useState<Run | null>(null);
  if (items.length === 0) return <EmptyState title="Nothing needs you right now." />;
  return (
    <div className="inbox-list">
      {items.map((item) =>
        item.kind === "prompt" ? (
          <FeedRow
            key={item.item.interaction.id}
            tone="attention"
            leading={<StatusDot status="needs-you" />}
            title={item.item.run.title}
            meta={<span>{needsPhrase(item.item)}</span>}
            time={item.at}
            actions={<HandoffAction item={item.item} />}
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
          <kbd>↑</kbd>
          <kbd>↓</kbd> move between jobs · <kbd>→</kbd> applies · <kbd>Ctrl Z</kbd> takes the last decision back
        </p>
      )}
    </div>
  );
}
