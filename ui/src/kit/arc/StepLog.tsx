/*
 * Arc (uiarc.dev) Stepper, its vertical form. MIT, (c) 2026 Elia Kuratli.
 * Kept: the marker whose glyph changes in one spot (the outgoing one shrinks away, the tick or the alert pops in and
 * draws its stroke), the ring that grows out from behind the marker of the step in progress, the connector between
 * markers whose fill scales down on a spring from the step that was just finished, the status said to screen
 * readers, and the reduced-motion path.
 * Changed: it is a log of what was done, not a path to walk: steps are not numbered or clickable, the list may grow,
 * and a step's state is given per step (done, failed, in progress, a note the agent wrote). Markers are 18 px so a
 * row is 28 px. A step can carry a figure at its right end (how long it took) and output that opens under it; a
 * failed step's output is open from the start. Done is ink, in progress is the green of "working", failed is red.
 */
import { ChevronRight } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, useState } from "react";

import { Fold } from "../../ui/Fold";
import { motionTokens } from "./motion-tokens";
import styles from "./step-log.module.css";

export type StepLogState = "ok" | "fail" | "busy" | "note" | "error";
export interface StepLogStep {
  /** Stable key, so each step keeps its own motion when the list grows. */
  id: string;
  label: string;
  state: StepLogState;
  /** A quiet figure at the right end. */
  meta?: string;
  /** Output, behind a click; open at once for a failure. */
  detail?: string;
}

type GlyphKind = "dot" | "check" | "error";
const blur = (radius: number) => `blur(${radius}px)`;
const still = { duration: 0 } as const;
const leave = { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] } as const;
const glyphFrom = { opacity: 0, scale: 0.5, filter: blur(motionTokens.blur.subtle) };
const glyphRest = { opacity: 1, scale: 1, filter: blur(0) };
const said: Record<StepLogState, string> = { ok: "Done", fail: "Failed", busy: "In progress", note: "Note", error: "Error" };

/** The dot, the tick and the alert share one spot: the outgoing glyph shrinks away while the next one pops in and draws its stroke. */
function Glyph({ kind, reduced }: { kind: GlyphKind; reduced: boolean }) {
  const pop = reduced ? still : { scale: motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.fast }, filter: { duration: motionTokens.duration.fast } };
  const exit = { ...glyphFrom, transition: reduced ? still : leave };
  const draw = reduced ? still : { duration: motionTokens.duration.standard, ease: motionTokens.ease.enter, delay: 0.04 };
  if (kind === "dot") return <motion.span className={`${styles.glyph} ${styles.dot}`} initial={glyphFrom} animate={glyphRest} exit={exit} transition={pop} />;
  return (
    <motion.svg className={`${styles.glyph} ${styles.icon}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" initial={glyphFrom} animate={glyphRest} exit={exit} transition={pop}>
      {kind === "check" ? (
        <motion.path d="M5.5 12.5l4.25 4.25L18.5 8" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={draw} />
      ) : (
        <>
          <motion.path d="M12 6.75v6.5" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={draw} />
          <motion.circle cx={12} cy={17.4} r={1.4} fill="currentColor" stroke="none" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={reduced ? still : { ...motionTokens.spring.snappy, delay: 0.16 }} />
        </>
      )}
    </motion.svg>
  );
}

/** The ring grows out from behind the disc of the step in progress. */
function Marker({ kind, current, reduced }: { kind: GlyphKind; current: boolean; reduced: boolean }) {
  return (
    <span className={styles.marker} aria-hidden="true">
      <AnimatePresence initial={false}>
        {current ? (
          <motion.span key="ring" className={styles.ring} initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6, transition: reduced ? still : leave }} transition={reduced ? still : { scale: motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.fast } }} />
        ) : null}
      </AnimatePresence>
      <span className={styles.disc}>
        <AnimatePresence initial={false}>
          <Glyph key={kind} kind={kind} reduced={reduced} />
        </AnimatePresence>
      </span>
    </span>
  );
}

function Row({ step, last, reduced }: { step: StepLogStep; last: boolean; reduced: boolean }) {
  const failed = step.state === "fail" || step.state === "error";
  const [open, setOpen] = useState(failed);
  const panel = useId();
  const kind: GlyphKind = failed ? "error" : step.state === "ok" ? "check" : "dot";
  const content = (
    <>
      <Marker kind={kind} current={step.state === "busy"} reduced={reduced} />
      <span className={styles.label}>
        {step.label}
        <span className={styles.srOnly}>, {said[step.state]}</span>
      </span>
      {step.meta && <span className={styles.meta}>{step.meta}</span>}
      {step.detail && (
        <motion.span className={styles.chevron} aria-hidden="true" initial={false} animate={{ rotate: open ? 90 : 0 }} transition={reduced ? still : motionTokens.spring.snappy}>
          <ChevronRight size={14} />
        </motion.span>
      )}
    </>
  );
  return (
    <li className={styles.item} data-state={step.state}>
      {!last && (
        <span className={styles.connector} aria-hidden="true">
          <motion.span className={styles.fill} initial={false} animate={{ scaleY: step.state === "busy" ? 0 : 1 }} transition={reduced ? still : motionTokens.spring.smooth} />
        </span>
      )}
      {step.detail ? (
        <button type="button" className={styles.head} aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          {content}
        </button>
      ) : (
        <span className={styles.head}>{content}</span>
      )}
      {step.detail && (
        <Fold open={open} id={panel}>
          <p className={styles.detail}>{step.detail}</p>
        </Fold>
      )}
    </li>
  );
}

export function StepLog({ steps, label = "Steps" }: { steps: StepLogStep[]; label?: string }) {
  const reduced = useReducedMotion() ?? false;
  return (
    <ol className={styles.list} aria-label={label}>
      {steps.map((step, index) => (
        <Row key={step.id} step={step} last={index === steps.length - 1} reduced={reduced} />
      ))}
    </ol>
  );
}
