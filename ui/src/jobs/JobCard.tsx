import { ArrowRight, ExternalLink } from "lucide-react";
import type { KeyboardEvent } from "react";

import { relativeTime } from "../format";
import { Button, buttonClass } from "../ui/Button";
import { Fold } from "../ui/Fold";
import { Score } from "../ui/Score";
import { Swipeable } from "../ui/Swipeable";
import type { Job } from "./api";
import { jobMeta } from "./chips";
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
  const more = reasons.length - COMPACT_REASONS;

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
            {/* "Apply" is the expected verdict and is the button's word; only a stretch is said. */}
            {job.fit.verdict === "stretch" && <span className="fit-word">Stretch</span>}
            <Score value={job.fit.score} scale="job" bar note={job.fit.scoredBy === "llm" ? "scored by the model" : "scored by rules"} />
          </span>
        )}
      </header>
      <p className="job-card-meta">{[jobMeta(job), job.postedAt ? `posted ${relativeTime(job.postedAt)}` : "", job.source, salary].filter(Boolean).join(" · ")}</p>
      {reasons.length > 0 && (
        <ul className="reasons">
          {reasons.slice(0, COMPACT_REASONS).map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
          {!expanded && more > 0 && <li className="reasons-more">and {more} more</li>}
        </ul>
      )}
      <Fold open={expanded}>
        <div className="job-card-more">
          {more > 0 && (
            <ul className="reasons">
              {reasons.slice(COMPACT_REASONS).map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
          {excerpt && <p className="job-card-excerpt">{excerpt}</p>}
          <footer className="job-card-actions">
            <a className={buttonClass({ variant: "ghost", size: "sm" })} href={job.canonicalUrl} target="_blank" rel="noreferrer noopener">
              <span className="btn-content">
                Open posting <ExternalLink aria-hidden="true" /> <kbd>O</kbd>
              </span>
            </a>
            <span className="job-card-spacer" />
            <Button size="sm" variant="ghost" onClick={() => onSave(job)}>
              Save <kbd>S</kbd>
            </Button>
            <Button size="sm" onClick={() => onDecide(job, "skip")}>
              Skip <kbd>←</kbd>
            </Button>
            <Button size="sm" variant="primary" onClick={() => onDecide(job, "apply")}>
              Apply <ArrowRight aria-hidden="true" />
            </Button>
          </footer>
        </div>
      </Fold>
    </Swipeable>
  );
}
