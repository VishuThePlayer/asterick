import { ArrowRight, Pencil, Trash2 } from "lucide-react";

import type { PublishMode } from "../api";

type Props = {
  choosing: boolean;
  cancellable: boolean;
  busy: boolean;
  overLimit: boolean;
  canQuote: boolean;
  /** Only the focused card gets the accent-coloured Approve. */
  prominent: boolean;
  onEdit: () => void;
  onApprove: () => void;
  onDiscard: () => void;
  onCancel: () => void;
  onPublish: (mode: PublishMode) => void;
};

/** Discard, edit and approve, or the Post / Reply / Quote choice once approve has been started. */
export function DraftActions({ choosing, cancellable, busy, overLimit, canQuote, prominent, ...on }: Props) {
  if (choosing) {
    return (
      <div className="draft-actions">
        <button type="button" className="chip-btn strong" disabled={busy} onClick={() => on.onPublish("post")}>
          {busy ? "Opening…" : "Post"}
        </button>
        {canQuote && (
          <>
            <button type="button" className="chip-btn" disabled={busy} onClick={() => on.onPublish("reply")}>Reply</button>
            <button type="button" className="chip-btn" disabled={busy} onClick={() => on.onPublish("quote")}>Quote</button>
          </>
        )}
        {cancellable && (
          <button type="button" className="chip-btn" disabled={busy} onClick={on.onCancel}>Cancel</button>
        )}
      </div>
    );
  }
  return (
    <div className="draft-actions idle">
      <button type="button" className="icon-btn" aria-label="Discard draft" title="Discard (←)" onClick={on.onDiscard}>
        <Trash2 aria-hidden="true" />
      </button>
      <button type="button" className="icon-btn" aria-label="Edit draft" title="Edit (E)" onClick={on.onEdit}>
        <Pencil aria-hidden="true" />
      </button>
      <button
        type="button"
        className={prominent ? "chip-btn strong" : "chip-btn"}
        disabled={overLimit}
        title={overLimit ? "Over 280 characters" : "Approve (→)"}
        onClick={on.onApprove}
      >
        Approve <ArrowRight aria-hidden="true" />
      </button>
    </div>
  );
}
