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
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { motionTokens } from "../arc/motion-tokens";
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

/** Confirm for a moment, fold away, then tell the caller. `leaving` skips the confirmation. */
function useFoldAway(answered: string | undefined, leaving: boolean, onGone: (() => void) | undefined) {
  const [gone, setGone] = useState(false);
  const left = useRef(onGone);
  left.current = onGone;
  const told = useRef(false);
  const active = Boolean(answered) || leaving;
  useEffect(() => {
    if (!active) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tell = () => {
      if (told.current) return;
      told.current = true;
      left.current?.();
    };
    const wait = leaving ? 0 : CONFIRM_MS;
    const fold = window.setTimeout(() => setGone(true), wait);
    const leave = window.setTimeout(tell, wait + (still ? 0 : FOLD_MS));
    return () => {
      window.clearTimeout(fold);
      window.clearTimeout(leave);
      // Leaving the page mid-confirmation still counts as answered.
      if (answered) tell();
    };
  }, [active, leaving, answered]);
  return gone;
}

export function DecisionRow({ title, end, open, onOpenChange, answered, onGone, className, children }: Props) {
  const body = useId();
  const gone = useFoldAway(answered, false, onGone);
  // The order changes at most once a minute; a row that moves glides to its new place.
  const reduced = useReducedMotion();

  return (
    <motion.li
      layout={reduced ? false : "position"}
      transition={{ layout: motionTokens.spring.smooth }}
      className={className ? `decision ${className}` : "decision"} data-open={open || undefined} data-answered={answered ? "" : undefined} data-gone={gone || undefined} inert={gone}>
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
    </motion.li>
  );
}

type ItemProps = {
  /** The state of the thing, as a shape. */
  mark?: ReactNode;
  /** What it is, in a few words. */
  title: ReactNode;
  /** The thing itself, on the same line, truncated. */
  detail?: ReactNode;
  /** A quiet second line. */
  note?: ReactNode;
  /** The answers, at the end of the row. */
  actions?: ReactNode;
  answered?: string;
  /** Fold away now, without a confirmation: for a row that has simply had its time. */
  leaving?: boolean;
  onGone?: () => void;
  className?: string;
  /** Under the line: a form the answer needs, older versions. */
  children?: ReactNode;
};

/** A decision that is all on its row: nothing to open. Same hairline, same confirmation, same fold away. */
export function DecisionItem({ mark, title, detail, note, actions, answered, leaving = false, onGone, className, children }: ItemProps) {
  const gone = useFoldAway(answered, leaving, onGone);
  return (
    <li className={className ? `decision ${className}` : "decision"} data-answered={answered ? "" : undefined} data-gone={gone || undefined} inert={gone}>
      <div className="decision-inner">
        <div className="decision-item">
          {mark && <span className="decision-mark">{mark}</span>}
          <div className="decision-main">
            <p className="decision-what">
              <b>{title}</b>
              {detail && <span>{detail}</span>}
            </p>
            {note && <p className="decision-note">{note}</p>}
            {children}
          </div>
          <div className="decision-end decision-answers">
            {answered ? (
              <span className="decision-done" role="status">
                <Check aria-hidden="true" />
                <span>{answered}</span>
              </span>
            ) : (
              actions
            )}
          </div>
        </div>
      </div>
    </li>
  );
}
