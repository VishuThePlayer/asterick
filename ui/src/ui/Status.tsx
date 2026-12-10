import { Check, X } from "lucide-react";

import { cx } from "./cx";

/** The one status vocabulary shared by every workspace. */
export type Status = "queued" | "running" | "needs-you" | "done" | "failed" | "stopped" | "unknown";

export const STATUS_WORD: Record<Status, string> = {
  queued: "Queued",
  running: "Running",
  "needs-you": "Needs you",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  unknown: "Unknown",
};

/** A shape per state, so colour is never the only signal. */
export function StatusDot({ status }: { status: Status }) {
  if (status === "done") return <Check className="status-icon status-done" aria-hidden="true" />;
  if (status === "failed") return <X className="status-icon status-failed" aria-hidden="true" />;
  return <span className={cx("status-dot", `status-${status}`)} aria-hidden="true" />;
}

type Props = { status: Status; label?: string; /** The first error line for a failed run. */ detail?: string };

export function StatusChip({ status, label = STATUS_WORD[status], detail }: Props) {
  return (
    <span className="status-chip" data-status={status}>
      <StatusDot status={status} />
      <span>{label}</span>
      {detail && <span className="status-detail truncate">{detail}</span>}
    </span>
  );
}
