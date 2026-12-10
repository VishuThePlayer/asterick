import { useMemo, useState } from "react";

import { ScrollPage } from "../components/ScrollPage";
import { Button } from "../ui/Button";
import { ContextPanel } from "../ui/ContextPanel";
import { DataTable } from "../ui/DataTable";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import type { Job, JobStatus } from "./api";
import { STATUS_LABEL, jobMeta } from "./chips";
import { DiscoverBar } from "./DiscoverBar";
import { useJobs } from "./hooks";
import { JobDetail } from "./JobDetail";
import { jobColumns } from "./jobColumns";
import { RemoveJobsDialog } from "./RemoveJobsDialog";
import { useJobActions } from "./useJobActions";

type Filter = "ALL" | JobStatus;

const FILTERS = Object.keys(STATUS_LABEL) as JobStatus[];
const MAX_ROWS = 300;

const byFit = (a: Job, b: Job) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0) || (b.postedAt ?? "").localeCompare(a.postedAt ?? "");

/** Search, status tabs with counts, the table, and a job's detail in the panel. */
export function JobsPage() {
  const jobs = useJobs();
  const { setStatus, apply, remove } = useJobActions();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [hidePoor, setHidePoor] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<Job[] | null>(null);

  const all = jobs.data ?? [];
  const visible = useMemo(() => all.filter((job) => !hidePoor || job.fit?.verdict !== "skip"), [all, hidePoor]);
  const shown = useMemo(() => visible.filter((job) => filter === "ALL" || job.status === filter).sort(byFit).slice(0, MAX_ROWS), [visible, filter]);
  const selected = all.find((job) => job.id === selectedId);
  const checkedJobs = all.filter((job) => checked.has(job.id));
  const allSelected = shown.length > 0 && shown.every((job) => checked.has(job.id));

  const toggle = (id: string) =>
    setChecked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const columns = jobColumns({
    selected: checked,
    allSelected,
    onToggle: toggle,
    onToggleAll: () => setChecked(allSelected ? new Set() : new Set(shown.map((job) => job.id))),
    onStatus: (job, status) => setStatus.mutate({ ids: [job.id], status }),
    onApply: (job) => apply.mutate([job.id]),
    onRemove: (job) => setRemoving([job]),
  });

  const confirmRemove = () =>
    remove.mutate(removing?.map((job) => job.id) ?? [], {
      onSuccess: () => {
        setChecked(new Set());
        setSelectedId((id) => (removing?.some((job) => job.id === id) ? null : id));
        setRemoving(null);
      },
    });

  return (
    <ScrollPage wide>
      <DiscoverBar />
      <div className="filter-row">
        <SegmentedControl
          label="Filter by status"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "ALL", label: "All", count: visible.length },
            ...FILTERS.map((status) => ({ value: status, label: STATUS_LABEL[status], count: visible.filter((job) => job.status === status).length })),
          ]}
        />
        <label className="switch-label">
          <Switch checked={hidePoor} label="Hide poor fits" onChange={setHidePoor} /> Hide poor fits
        </label>
      </div>
      <DataTable
        label="Jobs"
        columns={columns}
        rows={jobs.data ? shown : undefined}
        rowKey={(job) => job.id}
        loading={jobs.isLoading}
        error={jobs.error?.message}
        onRetry={() => void jobs.refetch()}
        empty={all.length === 0 ? "No jobs yet. Use Find above to scan the job boards." : "No jobs match these filters."}
        selectedKey={selectedId}
        onRowClick={(job) => setSelectedId(job.id === selectedId ? null : job.id)}
      />
      {checkedJobs.length > 0 && (
        <div className="bulk-bar" role="region" aria-label="Bulk actions">
          <span className="mono">{checkedJobs.length} selected</span>
          <Button variant="primary" size="sm" loading={apply.isPending} onClick={() => apply.mutate(checkedJobs.map((job) => job.id), { onSuccess: () => setChecked(new Set()) })}>Apply</Button>
          <Button size="sm" onClick={() => setStatus.mutate({ ids: checkedJobs.map((job) => job.id), status: "SKIPPED" }, { onSuccess: () => setChecked(new Set()) })}>Skip</Button>
          <Button size="sm" variant="danger" onClick={() => setRemoving(checkedJobs)}>Remove</Button>
          <Button size="sm" variant="ghost" onClick={() => setChecked(new Set())}>Clear</Button>
        </div>
      )}
      <RemoveJobsDialog jobs={removing} busy={remove.isPending} onCancel={() => setRemoving(null)} onConfirm={confirmRemove} />
      <ContextPanel open={Boolean(selected)} title={selected?.title ?? "Job"} subtitle={selected ? jobMeta(selected) : undefined} onClose={() => setSelectedId(null)}>
        {selected && <JobDetail key={selected.id} job={selected} />}
      </ContextPanel>
    </ScrollPage>
  );
}
