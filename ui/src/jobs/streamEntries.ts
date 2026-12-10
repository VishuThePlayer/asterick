import type { Job, Run } from "./api";
import { isFinished } from "./hooks";

/** Jobs found within this long of each other came from the same search. */
const BATCH_GAP_MS = 30 * 60_000;
const APPLIED: Job["status"][] = ["APPLIED", "INTERVIEW", "OFFER"];

export type Entry =
  | { kind: "batch"; key: string; at: string; jobs: Job[] }
  | { kind: "run"; key: string; at: string; run: Run }
  | { kind: "needs"; key: string; at: string; run: Run }
  | { kind: "applied"; key: string; at: string; run: Run; job: Job };

const time = (iso: string) => new Date(iso).getTime();

/** New jobs, grouped into the searches that found them. Jobs rated a poor fit are left out. */
function batches(jobs: Job[]): Entry[] {
  const fresh = jobs.filter((job) => job.status === "NEW" && job.fit?.verdict !== "skip").sort((a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt));
  const groups: Job[][] = [];
  for (const job of fresh) {
    const last = groups.at(-1);
    const previous = last?.at(-1);
    if (last && previous && time(previous.firstSeenAt) - time(job.firstSeenAt) < BATCH_GAP_MS) last.push(job);
    else groups.push([job]);
  }
  return groups.map((group): Entry => ({ kind: "batch", key: `batch-${group[0]?.id}`, at: group[0]?.firstSeenAt ?? "", jobs: group }));
}

/** What the stream shows, newest first: batches of new jobs, runs, prompts waiting on the user, and applications sent. */
export function streamEntries(jobs: Job[], runs: Run[]): Entry[] {
  const appliedIds = new Map(jobs.filter((job) => APPLIED.includes(job.status)).map((job) => [job.id, job]));
  const entries: Entry[] = batches(jobs);

  for (const run of runs) {
    const job = appliedIds.get(run.meta.jobId ?? "");
    if (run.pending.length > 0 && !isFinished(run)) entries.push({ kind: "needs", key: `needs-${run.id}`, at: run.pending[0]?.createdAt ?? run.createdAt, run });
    else if (run.status === "done" && job) entries.push({ kind: "applied", key: `applied-${run.id}`, at: run.createdAt, run, job });
    else entries.push({ kind: "run", key: `run-${run.id}`, at: run.createdAt, run });
  }
  return entries.sort((a, b) => b.at.localeCompare(a.at));
}
