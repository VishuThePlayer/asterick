import { Chip, type ChipTone } from "../ui/Chip";
import type { Job, JobStatus, Verdict } from "./api";

export const STATUS_LABEL: Record<JobStatus, string> = {
  NEW: "New",
  SAVED: "Saved",
  APPLYING: "Applying",
  APPLIED: "Applied",
  INTERVIEW: "Interview",
  OFFER: "Offer",
  REJECTED: "Rejected",
  SKIPPED: "Skipped",
};

const STATUS_TONE: Record<JobStatus, ChipTone> = {
  NEW: "outline",
  SAVED: "neutral",
  APPLYING: "info",
  APPLIED: "accent-soft",
  INTERVIEW: "accent",
  OFFER: "accent",
  REJECTED: "muted",
  SKIPPED: "muted",
};

const VERDICT_TONE: Record<Verdict, ChipTone> = { apply: "accent-soft", stretch: "neutral", skip: "muted" };
const VERDICT_LABEL: Record<Verdict, string> = { apply: "Apply", stretch: "Stretch", skip: "Skip" };

export const JobStatusChip = ({ status }: { status: JobStatus }) => <Chip tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Chip>;

export const VerdictChip = ({ verdict }: { verdict: Verdict }) => <Chip tone={VERDICT_TONE[verdict]}>{VERDICT_LABEL[verdict]}</Chip>;

/** "Acme · Bengaluru · Hybrid", whatever of it the posting has. */
export const jobMeta = (job: Job) => [job.companyName, job.location, job.workMode].filter(Boolean).join(" · ");
