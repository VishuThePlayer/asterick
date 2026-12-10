import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import type { Job } from "./api";

type Props = { jobs: Job[] | null; busy: boolean; onCancel: () => void; onConfirm: () => void };

/** Removing a job deletes it from the local list for good, so it asks first, with the safe choice focused. */
export function RemoveJobsDialog({ jobs, busy, onCancel, onConfirm }: Props) {
  const count = jobs?.length ?? 0;
  return (
    <Dialog
      open={jobs !== null}
      onClose={onCancel}
      title={count === 1 ? `Remove ${jobs?.[0]?.title ?? "this job"}?` : `Remove ${count} jobs?`}
      description="They are deleted from your list and cannot be brought back."
      footer={
        <>
          <Button data-autofocus onClick={onCancel}>Cancel</Button>
          <Button variant="danger" loading={busy} onClick={onConfirm}>Remove</Button>
        </>
      }
    />
  );
}
