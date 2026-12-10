import { ArrowRight, ExternalLink } from "lucide-react";
import type { KeyboardEvent } from "react";

import { relativeTime } from "../format";
import { Button, buttonClass } from "../ui/Button";
import { Chip } from "../ui/Chip";
import { Score } from "../ui/Score";
import { Swipeable } from "../ui/Swipeable";
import type { Job } from "./api";
import { VerdictChip, jobMeta } from "./chips";
import { pay } from "./format";
import type { Decision } from "./useJobTriage";

const EXCERPT_CHARS = 420;
const COMPACT_REASONS = 2;

type Props = {
  job: Job;
  /** The focused card shows everything; the others stay compact. */
  expanded: boolean;
  /** Dimmed while its decision is in flight. */
  busy?: boolean;
  onActivate: () => void;
  onDecide: (job: Job, decision: Decision) => void;
  onSave: (job: Job) => void;
};

/** A job to decide on: → or a swipe right applies, ← or a swipe left skips, S saves, O opens the posting. */
export function JobCard({ job, expanded, busy, onActivate, onDecide, onSave }: Props) {
  const reasons = job.fit?.reasons ?? [];
  const salary = pay(job.salaryMin, job.salaryMax);
  const excerpt = job.description.length > EXCERPT_CHARS ? `${job.description.slice(0, EXCERPT_CHARS).trimEnd()}…` : job.description;

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.toLowerCase() === "s") onSave(job);
    else if (event.key.toLowerCase() === "o") window.open(job.canonicalUrl, "_blank", "noopener,noreferrer");
    else return;
    event.preventDefault();
  };

  return (
    <Swipeable
      label={`${job.title}, ${jobMeta(job)}`}
      className={expanded ? "job-card expanded" : "job-card"}
      dataId={job.id}
      rightLabel="Apply"
      leftLabel="Skip"
      disabled={busy}
      onSwipeRight={() => onDecide(job, "apply")}
      onSwipeLeft={() => onDecide(job, "skip")}
      onFocus={onActivate}
      onKeyDown={onKeyDown}
    >
      <header className="job-card-head">
        <h3 className="job-card-title">{job.title}</h3>
        {job.fit && (
          <span className="fit-cell">
            <Score value={job.fit.score} scale="job" />
            <VerdictChip verdict={job.fit.verdict} />
          </span>
        )}
      </header>
      <p className="job-card-meta mono">{[jobMeta(job), job.postedAt ? `posted ${relativeTime(job.postedAt)}` : ""].filter(Boolean).join(" · ")}</p>
      {reasons.length > 0 && (
        <ul className="reasons">
          {(expanded ? reasons : reasons.slice(0, COMPACT_REASONS)).map((reason) => <li key={reason}>{reason}</li>)}
        </ul>
      )}
      {expanded && excerpt && <p className="job-card-excerpt">{excerpt}</p>}
      <footer className="job-card-foot">
        <span className="job-card-tags">
          <Chip tone="outline">{job.source}</Chip>
          {expanded && salary && <span className="mono">{salary}</span>}
        </span>
        {expanded && (
          <span className="job-card-actions">
            <a className={buttonClass({ variant: "ghost", size: "sm" })} href={job.canonicalUrl} target="_blank" rel="noreferrer noopener">
              Open posting <ExternalLink aria-hidden="true" />
            </a>
            <Button size="sm" onClick={() => onSave(job)}>Save</Button>
            <Button size="sm" onClick={() => onDecide(job, "skip")}>Skip</Button>
            <Button size="sm" variant="primary" onClick={() => onDecide(job, "apply")}>Apply <ArrowRight aria-hidden="true" /></Button>
          </span>
        )}
      </footer>
    </Swipeable>
  );
}
