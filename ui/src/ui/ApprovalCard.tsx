import type { KeyboardEvent, ReactNode } from "react";

import "./cards.css";

type Props = {
  /** `ready`: it passed and only waits for a yes. `attention`: something about it needs a look first. */
  tone?: "ready" | "attention" | "plain";
  /** One mono line: what is asked and for whom. */
  eyebrow: ReactNode;
  /** Chips at the end of the eyebrow line. */
  badges?: ReactNode;
  /** What the proposal answers, set back from it. */
  subject?: ReactNode;
  /** The proposal itself: the words that would go out. */
  children: ReactNode;
  /** Why it may be trusted: the checks it passed. */
  evidence?: ReactNode;
  /** The decision: the primary button last. */
  actions: ReactNode;
  /** Folded detail under the decision. */
  footer?: ReactNode;
  label: string;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
};

/**
 * One thing an agent wants to do, waiting for a yes: what it answers, the words, why they passed, then the
 * decision. The structure follows affectui's Approval Card (MIT), drawn with our own tokens and parts.
 */
export function ApprovalCard({ tone = "plain", eyebrow, badges, subject, children, evidence, actions, footer, label, onKeyDown }: Props) {
  return (
    <article className="approval" data-tone={tone} tabIndex={0} aria-label={label} onKeyDown={onKeyDown}>
      <header className="approval-head">
        <span className="approval-eyebrow mono">{eyebrow}</span>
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
