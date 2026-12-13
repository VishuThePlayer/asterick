import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";

import { TextSwap } from "../kit/transitions/TextSwap";
import { enter, exit } from "./motion";
import "./cards.css";

type Props = {
  /** The section this worker runs, as its heading. */
  title: string;
  titleId: string;
  /** The worker's own name, for assistive tech: "Posts". */
  name: string;
  /** One sentence: what it does in this mode. */
  state: string | { error: string };
  /** A live note beside the heading, such as "Claude is writing". */
  status?: ReactNode;
  /** The control that changes what it may do. */
  control?: ReactNode;
  /** Counted work against a cap, beside the control. */
  meter?: ReactNode;
  /** Quiet facts after the sentence. The first is always shown; the rest wait for the pointer or the keyboard. */
  children?: ReactNode;
  /** Why it stopped itself, with the way to start it again. */
  alert?: ReactNode;
  /** A question the control asks before a risky change. */
  confirm?: ReactNode;
};

/**
 * The head of a section that a worker runs: the heading with the day's count and the mode on its rule, then one
 * line that says what the mode does. No box.
 */
export function AgentCard({ title, titleId, name, state, status, control, meter, children, alert, confirm }: Props) {
  return (
    <div className="agent" role="group" aria-label={name}>
      <div className="agent-head">
        <h2 id={titleId} className="section-title">
          {title}
        </h2>
        {status}
        <span className="agent-control">
          {meter}
          {control}
        </span>
      </div>
      <div className="agent-body">
        {typeof state === "string" ? <TextSwap className="agent-state" text={state} /> : <span className="error">{state.error}</span>}
        {children && <span className="agent-facts">{children}</span>}
      </div>
      <AnimatePresence initial={false}>
        {confirm && (
          <motion.div className="agent-confirm-wrap" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1, transition: enter }} exit={{ height: 0, opacity: 0, transition: exit }}>
            {confirm}
          </motion.div>
        )}
      </AnimatePresence>
      {alert && (
        <div className="agent-alert" role="status">
          {alert}
        </div>
      )}
    </div>
  );
}
