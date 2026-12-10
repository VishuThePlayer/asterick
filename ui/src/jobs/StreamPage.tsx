import { Briefcase } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { ScrollPage } from "../components/ScrollPage";
import { ContextPanel } from "../ui/ContextPanel";
import { EmptyState } from "../ui/EmptyState";
import { DayLabel, FeedRow } from "../ui/FeedRow";
import { Score } from "../ui/Score";
import { SkeletonList } from "../ui/Skeleton";
import { StatusDot } from "../ui/Status";
import type { Job } from "./api";
import { jobMeta } from "./chips";
import { byDay } from "./format";
import { HandoffAction } from "./HandoffAction";
import { useJobs, useRuns } from "./hooks";
import { JobDetail } from "./JobDetail";
import { needsPhrase } from "./pending";
import { RunRow } from "./RunRow";
import { RunView } from "./RunView";
import { streamEntries, type Entry } from "./streamEntries";

type Selection = { kind: "run" | "job"; id: string };

const BATCH_PREVIEW = 8;

/** Batches of new matches, runs, prompts waiting on you and applications sent, by day. */
export function StreamPage() {
  const jobs = useJobs();
  const runs = useRuns();
  const [selection, setSelection] = useState<Selection | null>(null);
  const entries = streamEntries(jobs.data ?? [], runs.data ?? []);
  const run = selection?.kind === "run" ? runs.data?.find((item) => item.id === selection.id) : undefined;
  const job = selection?.kind === "job" ? jobs.data?.find((item) => item.id === selection.id) : undefined;

  const toggle = (kind: Selection["kind"], id: string) => setSelection(selection?.kind === kind && selection.id === id ? null : { kind, id });
  const isSelected = (kind: Selection["kind"], id: string) => selection?.kind === kind && selection.id === id;

  const render = (entry: Entry) => {
    switch (entry.kind) {
      case "batch":
        return <Batch key={entry.key} entry={entry} selectedJobId={selection?.kind === "job" ? selection.id : null} onSelectJob={(item) => toggle("job", item.id)} />;
      case "run":
        return <RunRow key={entry.key} run={entry.run} selected={isSelected("run", entry.run.id)} onSelect={() => toggle("run", entry.run.id)} />;
      case "needs": {
        const interaction = entry.run.pending[0];
        if (!interaction) return null;
        const item = { run: entry.run, interaction };
        return (
          <FeedRow
            key={entry.key}
            tone="attention"
            leading={<StatusDot status="needs-you" />}
            title={entry.run.title}
            meta={<span>{needsPhrase(item)}</span>}
            time={entry.at}
            selected={isSelected("run", entry.run.id)}
            onSelect={() => toggle("run", entry.run.id)}
            actions={<HandoffAction item={item} variant="primary" />}
          />
        );
      }
      case "applied":
        return (
          <FeedRow
            key={entry.key}
            leading={<StatusDot status="done" />}
            title={`Applied: ${entry.job.title}`}
            meta={<span>{entry.job.companyName}</span>}
            time={entry.at}
            selected={isSelected("job", entry.job.id)}
            onSelect={() => toggle("job", entry.job.id)}
          />
        );
    }
  };

  return (
    <ScrollPage>
      {(jobs.error || runs.error) && <p className="error">{(jobs.error ?? runs.error)?.message}</p>}
      {(jobs.isLoading || runs.isLoading) && <SkeletonList />}
      {jobs.data && runs.data && entries.length === 0 && (
        <EmptyState icon={Briefcase} title="Nothing in the stream yet.">New matches, runs and applications will show up here.</EmptyState>
      )}
      {byDay(entries, (entry) => entry.at).map((group) => (
        <section key={group.label} className="stream-day" aria-label={group.label}>
          <DayLabel>{group.label}</DayLabel>
          {group.items.map(render)}
        </section>
      ))}
      <ContextPanel
        open={Boolean(run ?? job)}
        title={run?.title ?? job?.title ?? "Details"}
        subtitle={job ? jobMeta(job) : run?.status}
        onClose={() => setSelection(null)}
      >
        {run && <RunView key={run.id} run={run} />}
        {job && <JobDetail key={job.id} job={job} />}
      </ContextPanel>
    </ScrollPage>
  );
}

type BatchProps = { entry: Extract<Entry, { kind: "batch" }>; selectedJobId: string | null; onSelectJob: (job: Job) => void };

/** "6 new matches · best 82", opening to the best of them. */
function Batch({ entry, selectedJobId, onSelectJob }: BatchProps) {
  const [open, setOpen] = useState(false);
  const ranked = [...entry.jobs].sort((a, b) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0));
  const best = ranked[0]?.fit?.score;
  const count = entry.jobs.length;

  return (
    <div className="batch">
      <FeedRow
        leading={<Briefcase aria-hidden="true" />}
        title={`${count} new ${count === 1 ? "match" : "matches"}${best === undefined ? "" : ` · best ${Math.round(best)}`}`}
        time={entry.at}
        selected={open}
        onSelect={() => setOpen(!open)}
      />
      {open && (
        <div className="batch-jobs">
          {ranked.slice(0, BATCH_PREVIEW).map((job) => (
            <FeedRow
              key={job.id}
              title={job.title}
              meta={<>{job.fit && <Score value={job.fit.score} scale="job" />}<span>{jobMeta(job)}</span></>}
              selected={job.id === selectedJobId}
              onSelect={() => onSelectJob(job)}
            />
          ))}
          {count > BATCH_PREVIEW && <Link to="/jobs/jobs" className="batch-more mono">See all {count} in Jobs</Link>}
        </div>
      )}
    </div>
  );
}
