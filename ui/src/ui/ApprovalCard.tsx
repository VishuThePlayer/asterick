import type { KeyboardEvent, ReactNode } from "react";

import "./cards.css";

type Props = {
  /** One quiet line: for whom, and when. */
  eyebrow: ReactNode;
  /** At the end of that line: the one fact that changes with time. */
  badges?: ReactNode;
  /** What the proposal answers, set back from it. */
  subject?: ReactNode;
  /** The proposal itself: the words that would go out. */
  children: ReactNode;
  /** A quiet line under the words, only when there is something to say: a choice of draft, a count near the limit. */
  evidence?: ReactNode;
  /** The decision: the primary button last. */
  actions: ReactNode;
  /** Folded detail under the decision. */
  footer?: ReactNode;
  label: string;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
};

/**
 * One thing an agent wants to do, waiting for a yes: what it answers, the words that would go out, then the
 * decision. Our own markup and CSS; affectui sells an Approval Card (Pro), and nothing here is taken from it.
 */
export function ApprovalCard({ eyebrow, badges, subject, children, evidence, actions, footer, label, onKeyDown }: Props) {
  return (
    <article className="approval" tabIndex={0} aria-label={label} onKeyDown={onKeyDown}>
      <header className="approval-head">
        <span className="approval-eyebrow">{eyebrow}</span>
        {badges}
      </header>
      {subject && <div className="approval-subject">{subject}</div>}
      <div className="approval-proposal">{children}</div>
      {evidence && <div className="approval-evidence">{evidence}</div>}
      <div className="approval-actions">{actions}</div>
      {footer && <div className="approval-footer">{footer}</div>}
    </article>
  );
}
