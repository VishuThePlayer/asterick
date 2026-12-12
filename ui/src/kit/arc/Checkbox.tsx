/*
 * Arc (uiarc.dev) Checkbox. MIT, (c) 2026 Elia Kuratli.
 * Kept: a hit area larger than the square, a square that is the only part to answer a press, the fill that grows from
 * 0.6 on the snappy spring while its opacity tweens, the label tied to the control, the description as its
 * aria-describedby, the reduced-motion path.
 * Changed: Radix is out (a button with role="checkbox" and aria-checked does the same here); the tick is drawn by
 * transitions.dev's "Checkbox check" recipe (kit/transitions/transitions.css: the stroke draws after the box fills
 * and leaves fast), so the dash for a mixed state went; the fill is ink, not green, because a tick in a form is a
 * choice and green is kept for what runs; a disabled box can say why (`reason`). Tokens are ours.
 */
import { motion, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import { useId } from "react";

import "../transitions/transitions.css";
import { motionTokens } from "./motion-tokens";
import styles from "./checkbox.module.css";

export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  /** Why it cannot be changed, as the title of the whole field. */
  reason?: string;
  id?: string;
  className?: string;
}

export function Checkbox({ checked, onCheckedChange, label, description, disabled, reason, id, className }: CheckboxProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const reduced = useReducedMotion();
  const fade: Transition = { duration: checked ? motionTokens.duration.instant : motionTokens.duration.fast, ease: [...motionTokens.ease.standard] };
  return (
    <div className={[styles.field, className].filter(Boolean).join(" ")} title={reason} data-disabled={disabled || undefined}>
      <button type="button" role="checkbox" id={controlId} className={`${styles.box} t-check`} aria-checked={checked} aria-describedby={description ? `${controlId}-description` : undefined} disabled={disabled} onClick={() => onCheckedChange(!checked)}>
        <span className={styles.visual} aria-hidden="true">
          <motion.span className={styles.fill} initial={false} animate={{ opacity: checked ? 1 : 0, scale: checked ? 1 : 0.6 }} transition={reduced ? { duration: 0 } : { scale: motionTokens.spring.snappy, opacity: fade }} />
          <svg className={styles.mark} viewBox="0 0 18 18" fill="none" focusable="false">
            <path d="M4.25 9.25 L7.25 12.25 L13.75 5.75" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      <div className={styles.copy}>
        <label htmlFor={controlId}>{label}</label>
        {description ? <span id={`${controlId}-description`}>{description}</span> : null}
      </div>
    </div>
  );
}
