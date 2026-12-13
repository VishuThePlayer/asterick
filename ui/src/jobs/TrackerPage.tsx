import { useState, type KeyboardEvent } from "react";

import { ScrollPage } from "../components/ScrollPage";
import { Accordion } from "../kit/arc/Accordion";
import { Alert } from "../kit/arc/Alert";
import { Button } from "../ui/Button";
import { ContextPanel } from "../ui/ContextPanel";
import { EmptyState } from "../ui/EmptyState";
import { Select } from "../ui/Field";
import { FeedRow } from "../ui/FeedRow";
import { Skeleton } from "../ui/Skeleton";
import type { Job, JobStatus } from "./api";
import { jobMeta } from "./chips";
import { useJobs, useRuns } from "./hooks";
import { JobDetail } from "./JobDetail";
import { useJobActions } from "./useJobActions";

/** The stages in order; keys 1 to 6 move the focused row to one. Closed is where rejections go. */
const STAGES: { status: JobStatus; label: string }[] = [
  { status: "SAVED", label: "Saved" },
  { status: "APPLYING", label: "Applying" },
  { status: "APPLIED", label: "Applied" },
  { status: "INTERVIEW", label: "Interview" },
  { status: "OFFER", label: "Offer" },
  { status: "REJECTED", label: "Closed" },
];

/** Saved to Closed as a list grouped by stage. Stages change through the menu on a row or the number keys. */
export function TrackerPage() {
  const jobs = useJobs();
  const runs = useRuns().data ?? [];
  const { setStatus } = useJobActions();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const all = jobs.data ?? [];
  const selected = all.find((job) => job.id === selectedId);
  const tracked = all.filter((job) => STAGES.some((stage) => stage.status === job.status));

  /** The newest run for a job is its last activity; a job never run has only been seen. */
  const lastActivity = (job: Job) => runs.filter((run) => run.meta.jobId === job.id).map((run) => run.createdAt).sort().at(-1) ?? job.firstSeenAt;

  const onKeyDown = (job: Job, event: KeyboardEvent) => {
    const stage = STAGES[Number(event.key) - 1];
    if (!stage || event.target instanceof HTMLSelectElement || event.ctrlKey || event.metaKey || event.altKey) return;
    setStatus.mutate({ ids: [job.id], status: stage.status });
  };

  const row = (job: Job) => (
    <div key={job.id} onKeyDown={(event) => onKeyDown(job, event)}>
      <FeedRow
        title={job.title}
        meta={<><span>{jobMeta(job)}</span>{job.notes && <span>{job.notes.slice(0, 90)}</span>}</>}
        time={lastActivity(job)}
        selected={job.id === selectedId}
        onSelect={() => setSelectedId(job.id === selectedId ? null : job.id)}
        actions={
          <Select aria-label={`Stage of ${job.title}`} value={job.status} onChange={(event) => setStatus.mutate({ ids: [job.id], status: event.target.value as JobStatus })}>
            {STAGES.map((stage) => <option key={stage.status} value={stage.status}>{stage.label}</option>)}
          </Select>
        }
      />
    </div>
  );

  return (
    <ScrollPage>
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
      {jobs.isLoading && (
        <div className="stage" aria-busy="true" aria-label="Loading">
          {[0, 1, 2, 3].map((line) => (
            <div key={line} className="stage-wait">
              <Skeleton width="45%" height={14} />
              <Skeleton width="30%" height={12} />
            </div>
          ))}
        </div>
      )}
      {jobs.data && tracked.length === 0 && (
        <EmptyState title="Nothing in your pipeline yet.">Save or apply to a job and it shows up here, by stage.</EmptyState>
      )}
      {STAGES.map((stage) => {
        const inStage = tracked.filter((job) => job.status === stage.status);
        if (inStage.length === 0) return null;
        // Closed is history: folded, with its count on the fold.
        return stage.status === "REJECTED" ? (
          <Accordion key={stage.status} className="stage-closed" label={stage.label} items={[{ id: "closed", title: stage.label, meta: inStage.length, content: (open) => open && <div className="stage">{inStage.map(row)}</div> }]} />
        ) : (
          <section key={stage.status} className="stage" aria-label={stage.label}>
            <h2 className="stage-heading">
              {stage.label} <span>{inStage.length}</span>
            </h2>
            {inStage.map(row)}
          </section>
        );
      })}
      <ContextPanel open={Boolean(selected)} title={selected?.title ?? "Job"} subtitle={selected ? jobMeta(selected) : undefined} onClose={() => setSelectedId(null)}>
        {selected && <JobDetail key={selected.id} job={selected} />}
      </ContextPanel>
    </ScrollPage>
  );
}
