/*
 * Arc (uiarc.dev) Password Field. MIT, (c) 2026 Elia Kuratli.
 * Kept: one eye that a slash draws itself across (cutting the outline beneath it through a mask) instead of two
 * icons swapping, the value that resolves in place when it changes between dots and characters, the shell whose
 * focus is a darker border and never a change of size, the toggle with an even inset and its pressed state.
 * Changed: the label may be for screen readers only (our forms name the field above it) and the helper row is the
 * caller's. The shell is our field: 32 px, hairline, the surface ground, a soft ring in focus, red when invalid.
 * The toggle says "Show" and "Hide".
 */
import { motion, useReducedMotion } from "motion/react";
import { forwardRef, useId, useState } from "react";
import type { InputHTMLAttributes } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./password-field.module.css";

export interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** Names the field for screen readers. */
  label: string;
  invalid?: boolean;
}

/** One eye that a slash draws across, cutting the outline beneath it, instead of swapping two icons. */
function EyeMorph({ slashed }: { slashed: boolean }) {
  const reduced = useReducedMotion();
  const maskId = `eye-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const slash = { pathLength: slashed ? 1 : 0, opacity: slashed ? 1 : 0 };
  const transition = reduced ? { duration: 0 } : { pathLength: { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.standard] }, opacity: { duration: motionTokens.duration.instant } };
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="white" stroke="none" />
        <motion.path d="M2 2l20 20" stroke="black" strokeWidth={5} initial={false} animate={slash} transition={transition} />
      </mask>
      <g mask={`url(#${maskId})`}>
        <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
        <circle cx="12" cy="12" r="3" />
      </g>
      <motion.path d="M2 2l20 20" initial={false} animate={slash} transition={transition} />
    </svg>
  );
}

export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(function PasswordField({ label, invalid, className, disabled, ...props }, ref) {
  const [visible, setVisible] = useState(false);
  const [toggled, setToggled] = useState(false);
  // data-reveal only appears after the first toggle, so the value resolves on each change but never on mount.
  return (
    <div className={[styles.shell, className].filter(Boolean).join(" ")}>
      <input {...props} ref={ref} disabled={disabled} type={visible ? "text" : "password"} aria-label={label} aria-invalid={invalid || undefined} data-reveal={toggled ? (visible ? "shown" : "hidden") : undefined} className={styles.input} />
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setVisible((current) => !current);
          setToggled(true);
        }}
        aria-label={visible ? "Hide" : "Show"}
        title={visible ? "Hide" : "Show"}
        aria-pressed={visible}
      >
        <EyeMorph slashed={visible} />
      </button>
    </div>
  );
});
