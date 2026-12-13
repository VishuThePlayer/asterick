/*
 * Arc (uiarc.dev) Switch. MIT, (c) 2026 Elia Kuratli.
 * Kept: a fixed track with the thumb moving inside it by transforms, so nothing around the switch shifts; the thumb
 * that widens toward the other side while it is held (pointer or Space) and keeps its far edge anchored; the glide
 * to the other end on a critically damped spring; the brief stretch along the travel when the state changes without
 * a press; no second stretch after a press; the two fills crossfading; the reduced-motion path.
 * Changed: Radix is out (a button with role="switch" and aria-checked does the same); it is always controlled; the
 * size is ours (32 by 18 in a 24 px hit area) because it stands in table rows; off is an outlined track with a grey
 * thumb and on is the filled green one, so the two states differ by shape as well as by colour and both clear 3:1;
 * `busy` holds it while its change is being stored; focus shows our ring. Tokens are ours.
 */
import { animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import { useEffect, useRef, useState, type ButtonHTMLAttributes } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./switch.module.css";

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange" | "role" | "type" | "children"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Shown beside the switch. Without it, give an aria-label. */
  label?: string;
  /** Its change is on the way to the server: it keeps the focus and takes no second press. */
  busy?: boolean;
}

/** Track inner width (32 - 6 padding) minus the 12px thumb; keep in sync with switch.module.css. */
const size = 12;
const travel = 14;
/** How far the thumb widens toward the other side while pressed. */
const stretch = 4;
/** Critically damped: the thumb lands on its end without overshooting the state it reports. */
const glide: Transition = { type: "spring", visualDuration: 0.3, bounce: 0 };

export function Switch({ checked: on, onCheckedChange, label, busy = false, className, disabled, onPointerDown, onPointerUp, onPointerLeave, onPointerCancel, onKeyDown, onKeyUp, onBlur, onClick, ...props }: SwitchProps) {
  const reduceMotion = useReducedMotion();
  const [pressed, setPressed] = useState(false);
  // A brief stretch along the travel, so the thumb reads as moving mass rather than a sliding dot.
  const scaleX = useMotionValue(1);
  const shown = useRef(on);
  // A pointer or Space press already stretched the thumb, so its release should not add a second stretch on top.
  const releasedAt = useRef(-Infinity);
  useEffect(() => {
    if (shown.current === on) return;
    shown.current = on;
    const fromPress = performance.now() - releasedAt.current < 250;
    if (reduceMotion || fromPress) return;
    const controls = animate(scaleX, [1, 1.16, 1], { duration: 0.34, times: [0, 0.4, 1], ease: ["easeOut", "easeInOut"] });
    return () => controls.stop();
  }, [on, reduceMotion, scaleX]);
  const extra = pressed && !reduceMotion && !disabled && !busy ? stretch : 0;
  const release = () => {
    if (pressed && !disabled) releasedAt.current = performance.now();
    setPressed(false);
  };

  return (
    <button
      {...props}
      type="button"
      role="switch"
      aria-checked={on}
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      disabled={disabled}
      data-state={on ? "checked" : "unchecked"}
      className={[styles.switch, className].filter(Boolean).join(" ")}
      onClick={(event) => {
        onClick?.(event);
        if (!busy && !event.defaultPrevented) onCheckedChange(!on);
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        if (event.button === 0) setPressed(true);
      }}
      onPointerUp={(event) => {
        onPointerUp?.(event);
        release();
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        setPressed(false);
      }}
      onPointerCancel={(event) => {
        onPointerCancel?.(event);
        setPressed(false);
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key === " ") setPressed(true);
      }}
      onKeyUp={(event) => {
        onKeyUp?.(event);
        release();
      }}
      onBlur={(event) => {
        onBlur?.(event);
        setPressed(false);
      }}
    >
      <span className={styles.track}>
        {/* The thumb stretches like a held finger and keeps its far edge anchored, then travels on a spring. */}
        <motion.span className={styles.thumb} style={{ scaleX }} initial={false} animate={{ x: on ? travel - extra : 0, width: size + extra }} transition={reduceMotion ? { duration: 0 } : { x: glide, width: motionTokens.spring.snappy }} />
      </span>
      {label ? <span className={styles.label}>{label}</span> : null}
    </button>
  );
}
