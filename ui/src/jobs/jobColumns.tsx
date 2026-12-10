import { ExternalLink, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { relativeTime } from "../format";
import type { Column } from "../ui/DataTable";
import { Button } from "../ui/Button";
import { Select } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { Score } from "../ui/Score";
import { Tooltip } from "../ui/Tooltip";
import type { Job, JobStatus } from "./api";
import { VerdictChip, STATUS_LABEL } from "./chips";

const STATUSES = Object.keys(STATUS_LABEL) as JobStatus[];

/** A control inside a clickable row must not also open the row. */
const Inert = ({ children }: { children: ReactNode }) => <span className="row-controls" onClick={(event) => event.stopPropagation()}>{children}</span>;

type Handlers = {
  selected: Set<string>;
  allSelected: boolean;
  onToggle: (id: string) => void;
  onToggleAll: () => void;
  onStatus: (job: Job, status: JobStatus) => void;
  onApply: (job: Job) => void;
  onRemove: (job: Job) => void;
};

/** Checkbox, role, posted, fit, status menu, actions. */
export function jobColumns({ selected, allSelected, onToggle, onToggleAll, onStatus, onApply, onRemove }: Handlers): Column<Job>[] {
  return [
    {
      key: "select",
      header: <input type="checkbox" className="row-check" aria-label="Select every job shown" checked={allSelected} onChange={onToggleAll} />,
      cell: (job) => (
        <Inert>
          <input type="checkbox" className="row-check" aria-label={`Select ${job.title}`} checked={selected.has(job.id)} onChange={() => onToggle(job.id)} />
        </Inert>
      ),
    },
    {
      key: "role",
      header: "Role",
      grow: true,
      cell: (job) => (
        <>
          <span className="row-title">{job.title}</span>
          <span className="row-sub">{[job.companyName, job.location].filter(Boolean).join(" · ")}</span>
        </>
      ),
    },
    { key: "posted", header: "Posted", numeric: true, cell: (job) => (job.postedAt ? relativeTime(job.postedAt) : "–") },
    {
      key: "fit",
      header: "Fit",
      cell: (job) => (job.fit ? <span className="fit-cell"><Score value={job.fit.score} scale="job" /><VerdictChip verdict={job.fit.verdict} /></span> : <span className="mono">–</span>),
    },
    {
      key: "status",
      header: "Status",
      cell: (job) => (
        <Inert>
          <Select aria-label={`Status of ${job.title}`} value={job.status} onChange={(event) => onStatus(job, event.target.value as JobStatus)}>
            {STATUSES.map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
          </Select>
        </Inert>
      ),
    },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      cell: (job) => (
        <Inert>
          <Button size="sm" disabled={job.status === "APPLYING"} onClick={() => onApply(job)}>Apply</Button>
          <Tooltip label="Open posting">
            <a className="icon-btn icon-btn-sm" href={job.canonicalUrl} target="_blank" rel="noreferrer noopener" aria-label={`Open posting for ${job.title}`}>
              <ExternalLink aria-hidden="true" />
            </a>
          </Tooltip>
          <IconButton icon={Trash2} label={`Remove ${job.title}`} size="sm" onClick={() => onRemove(job)} />
        </Inert>
      ),
    },
  ];
}

