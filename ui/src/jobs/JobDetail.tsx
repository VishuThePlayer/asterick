import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";

import { relativeTime } from "../format";
import { ActionButton } from "../kit/arc/ActionButton";
import { Button, buttonClass } from "../ui/Button";
import { Score } from "../ui/Score";
import { StatusChip } from "../ui/Status";
import { useToast } from "../ui/Toast";
import { jobsApi, type Job } from "./api";
import { STATUS_LABEL } from "./chips";
import { pay } from "./format";
import { statusOfRun, useRuns } from "./hooks";
import { useJobActions } from "./useJobActions";

/** A description this short is probably cut off by the board's list view. */
const SHORT_DESCRIPTION = 250;

/** A job for the context panel: fit, facts, the posting, past runs and links. */
export function JobDetail({ job }: { job: Job }) {
  const { apply } = useJobActions();
  const runs = (useRuns().data ?? []).filter((run) => run.meta.jobId === job.id);
  const full = useQuery({ queryKey: ["job-engine", "job", job.id], queryFn: () => jobsApi.job(job.id) });
  const description = (full.data ?? job).description;
  const salary = pay(job.salaryMin, job.salaryMax);
  const facts = [
    ["Status", `${STATUS_LABEL[job.status]}${job.easyApply ? " · Easy apply" : ""}`],
    ["Posted", job.postedAt ? relativeTime(job.postedAt) : null],
    ["Source", job.source],
    ["Work mode", job.workMode],
    ["Type", job.employmentType],
    ["Level", job.experienceLevel],
    ["Pay", salary],
    ["Applicants", job.applicantCount],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]));

  return (
    <div className="job-detail">
      <div className="job-detail-actions">
        <Button variant="primary" loading={apply.isPending} disabled={job.status === "APPLYING"} onClick={() => apply.mutate([job.id])}>Apply</Button>
        <a className={buttonClass()} href={job.canonicalUrl} target="_blank" rel="noreferrer noopener">
          <span className="btn-content">
            Open posting <ExternalLink aria-hidden="true" />
          </span>
        </a>
        {job.applyUrl && job.applyUrl !== job.canonicalUrl && (
          <a className={buttonClass({ variant: "ghost" })} href={job.applyUrl} target="_blank" rel="noreferrer noopener">Direct apply</a>
        )}
      </div>

      {job.fit && (
        <section aria-label="Fit">
          <h3 className="panel-heading">Fit</h3>
          <p className="fit-line"><Score value={job.fit.score} scale="job" bar /> <span className="mono">out of 100{job.fit.verdict === "apply" ? "" : job.fit.verdict === "stretch" ? ", a stretch" : ", a poor fit"}, scored by {job.fit.scoredBy === "llm" ? "the model" : "rules"}{job.fit.minYearsRequired === null ? "" : `, asks ${job.fit.minYearsRequired} yrs`}</span></p>
          <ul className="reasons">{job.fit.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        </section>
      )}

      {facts.length > 0 && (
        <dl className="facts">
          {facts.map(([name, value]) => (
            <div key={name}><dt>{name}</dt><dd>{value}</dd></div>
          ))}
        </dl>
      )}

      {job.notes && <section aria-label="Notes"><h3 className="panel-heading">Notes</h3><p className="posting">{job.notes}</p></section>}

      <section aria-label="Past runs">
        <h3 className="panel-heading">Runs</h3>
        {runs.length === 0 ? <p className="quiet">No application has been started for this job.</p> : (
          <ul className="job-runs">
            {runs.map((run) => (
              <li key={run.id}><StatusChip status={statusOfRun(run)} /><time className="mono" dateTime={run.createdAt}>{relativeTime(run.createdAt)}</time></li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Posting">
        <h3 className="panel-heading">Posting</h3>
        {description ? <p className="posting">{description}</p> : <p className="quiet">No description captured for this listing.</p>}
        {description.length < SHORT_DESCRIPTION && job.source !== "linkedin" && <FetchFull job={job} />}
      </section>
    </div>
  );
}

function FetchFull({ job }: { job: Job }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const enrich = useMutation({
    mutationFn: () => jobsApi.enrich(job.id),
    onSuccess: (updated) => queryClient.setQueryData(["job-engine", "job", job.id], updated),
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  return <ActionButton size="sm" className="fetch-full" label="Fetch full details" pendingLabel="Fetching" successLabel="Fetched" onAction={() => enrich.mutateAsync()} onActionError={() => undefined} />;
}
