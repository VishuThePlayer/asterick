import { ArrowRight, Pencil, Trash2 } from "lucide-react";

import type { PublishMode } from "../api";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";

type Props = {
  /** Approved, so the choice of how to send it is already open. */
  choosing: boolean;
  /** The choice was opened just now and can be backed out of. */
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
      <div className="draft-actions choosing">
        {!cancellable && (
          <>
            <IconButton icon={Trash2} label="Discard draft" shortcut="←" size="sm" onClick={on.onDiscard} />
            <IconButton icon={Pencil} label="Edit draft" shortcut="E" size="sm" onClick={on.onEdit} />
          </>
        )}
        {/* Opening the choice from the keyboard lands on Post, so Enter sends it. */}
        <Button size="sm" variant="primary" autoFocus={cancellable} loading={busy} disabled={overLimit} title={overLimit ? "Over 280 characters" : "Post (Enter)"} onClick={() => on.onPublish("post")}>
          Post
        </Button>
        {canQuote && (
          <>
            <Button size="sm" disabled={busy || overLimit} title="Reply (R)" onClick={() => on.onPublish("reply")}>Reply</Button>
            <Button size="sm" disabled={busy || overLimit} title="Quote (Q)" onClick={() => on.onPublish("quote")}>Quote</Button>
          </>
        )}
        {cancellable && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={on.onCancel}>Cancel</Button>
        )}
      </div>
    );
  }
  return (
    <div className="draft-actions idle">
      <IconButton icon={Trash2} label="Discard draft" shortcut="←" size="sm" onClick={on.onDiscard} />
      <IconButton icon={Pencil} label="Edit draft" shortcut="E" size="sm" onClick={on.onEdit} />
      <Button size="sm" variant={prominent ? "primary" : "secondary"} disabled={overLimit} title={overLimit ? "Over 280 characters" : "Approve (→)"} onClick={on.onApprove}>
        Approve <ArrowRight aria-hidden="true" />
      </Button>
    </div>
  );
}
