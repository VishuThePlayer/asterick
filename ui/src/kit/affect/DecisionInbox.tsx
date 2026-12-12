/*
 * affectUI Decision Inbox (Clean). MIT, github.com/flohoeller/affectui.
 * Kept: a row per open decision under a hairline; the folded title that opens the row; the body that grows from
 * 0fr to 1fr with room so the fold never cuts a focus ring; an answered row that confirms for a moment (1.1 s),
 * then folds away (460 ms) while the hairline under it fades; the reduced-motion path.
 * Changed: there is no white card around the rows and no built-in pair of answers: the row takes what stands at
 * its end and what is in its body from the caller, and tells the caller when it has gone, because here the answer
 * is a server call that removes the row from the data. Opening is controlled, so a row can open by itself.
 */
import { Check, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import "./decision-inbox.css";

export function DecisionList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="decisions" aria-label={label}>
      {children}
    </ul>
  );
}

type Props = {
  /** The folded line: who and what, in one line. */
  title: ReactNode;
  /** What stands at the end of the row: a time, the main answer. Replaced by the confirmation once answered. */
  end?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Set when he has answered: the word to confirm with, such as "Dismissed". */
  answered?: string;
  /** Called once the confirmed row has folded away: now the caller may drop it. */
  onGone?: () => void;
  className?: string;
  children: ReactNode;
};

const CONFIRM_MS = 1100;
const FOLD_MS = 460;

export function DecisionRow({ title, end, open, onOpenChange, answered, onGone, className, children }: Props) {
  const body = useId();
  const [gone, setGone] = useState(false);
  const left = useRef(onGone);
  left.current = onGone;
  const told = useRef(false);

  // Show the confirmation for a moment, then fold the row away, then let the caller drop it.
  useEffect(() => {
    if (!answered) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tell = () => {
      if (told.current) return;
      told.current = true;
      left.current?.();
    };
    const fold = window.setTimeout(() => setGone(true), CONFIRM_MS);
    const leave = window.setTimeout(tell, CONFIRM_MS + (still ? 0 : FOLD_MS));
    return () => {
      window.clearTimeout(fold);
      window.clearTimeout(leave);
      // Leaving the page mid-confirmation still counts as answered.
      tell();
    };
  }, [answered]);

  return (
    <li className={className ? `decision ${className}` : "decision"} data-open={open || undefined} data-answered={answered ? "" : undefined} data-gone={gone || undefined} inert={gone}>
      <div className="decision-inner">
        <div className="decision-line">
          <button type="button" className="decision-title" aria-expanded={open} aria-controls={body} onClick={() => onOpenChange(!open)}>
            <ChevronRight aria-hidden="true" />
            {title}
          </button>
          <span className="decision-end">
            {answered ? (
              <span className="decision-done" role="status">
                <Check aria-hidden="true" />
                <span>{answered}</span>
              </span>
            ) : (
              end
            )}
          </span>
        </div>
        <div id={body} className="decision-body" data-open={(open && !answered) || undefined} inert={!open || Boolean(answered)}>
          <div className="decision-body-inner">{children}</div>
        </div>
      </div>
    </li>
  );
}
