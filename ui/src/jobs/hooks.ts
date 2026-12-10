import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { jobsApi, type Interaction, type Job, type Run, type RunStatus } from "./api";
import type { Status } from "../ui/Status";

const POLL_MS = 30_000;
/** While a run is going the list is read often, so a prompt shows up quickly. */
const LIVE_POLL_MS = 3_000;
const DAY_MS = 86_400_000;

export const isLive = (run: Run) => run.status === "running" || run.status === "waiting";
export const isFinished = (run: Run) => run.status === "done" || run.status === "failed" || run.status === "stopped";

/** Every tracked job, read again every 30 s. */
export function useJobs() {
  return useQuery({ queryKey: ["job-engine", "jobs"], queryFn: jobsApi.jobs, refetchInterval: POLL_MS });
}

/** The browser-agent runs; chat and discovery runs are not application work. */
export function useRuns() {
  return useQuery({
    queryKey: ["job-engine", "runs"],
    queryFn: async () => (await jobsApi.runs()).filter((run) => run.kind === "browser_agent"),
    refetchInterval: (query) => (query.state.data?.some((run) => !isFinished(run)) ? LIVE_POLL_MS : POLL_MS),
  });
}

/** Whether the job engine answers; the sidebar shows it as a dot. */
export function useEngineHealth() {
  return useQuery({ queryKey: ["job-engine", "health"], queryFn: jobsApi.health, refetchInterval: POLL_MS, retry: false });
}

export const JOB_QUERY_KEYS = [["job-engine", "jobs"], ["job-engine", "runs"]];

/** A prompt together with the run that asked it. */
export type Pending = { run: Run; interaction: Interaction };

export function pendingOf(runs: Run[]): Pending[] {
  return runs.flatMap((run) => (isFinished(run) ? [] : run.pending.map((interaction) => ({ run, interaction }))));
}

export function usePending(): Pending[] {
  return pendingOf(useRuns().data ?? []);
}

/** Approvals are decided in the queue; every other prompt is a handoff. */
export const isApproval = (item: Pending) => item.interaction.kind === "approval";

const STATUS_OF_RUN: Record<RunStatus, Status> = {
  queued: "queued",
  running: "running",
  waiting: "needs-you",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

export const statusOfRun = (run: Run): Status => STATUS_OF_RUN[run.status];

/** Jobs still waiting for a decision: new, and not rated a poor fit. */
export const isToDecide = (job: Job) => job.status === "NEW" && job.fit?.verdict !== "skip";

/** The job a run was started for, if the list has it. */
export const jobOfRun = (run: Run, jobs: Job[] | undefined) => jobs?.find((job) => job.id === run.meta.jobId);

export const startOfDay = (when: number) => new Date(when).setHours(0, 0, 0, 0);
export const isToday = (iso: string) => new Date(iso).getTime() >= startOfDay(Date.now());
export const isThisWeek = (iso: string) => Date.now() - new Date(iso).getTime() < 7 * DAY_MS;

const STAGES_AFTER_APPLYING: Job["status"][] = ["APPLIED", "INTERVIEW", "OFFER"];

/** Jobs applied to in the last week: those at an applied stage whose application run finished then. */
export function appliedThisWeek(jobs: Job[], runs: Run[]): Job[] {
  return jobs.filter((job) => STAGES_AFTER_APPLYING.includes(job.status) && runs.some((run) => run.meta.jobId === job.id && run.status === "done" && isThisWeek(run.createdAt)));
}

/** Re-renders every second, so an elapsed time can tick. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
