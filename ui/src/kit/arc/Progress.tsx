/*
 * Arc (uiarc.dev) Progress. MIT, (c) 2026 Elia Kuratli.
 * Kept: one spring that drives the fill, the fill that slides in from the left instead of scaling so its rounded
 * end keeps its shape at every value, the progressbar semantics, and the reduced-motion path.
 * Changed: it is the bar alone, small enough for a table cell (the label and the counted number are the cell's own
 * text). Reaching the end is not a success here (a used-up quota is the bad end), so the tick and the green are
 * gone and the caller picks the tone: quiet ink, full ink, amber or red. No outline on the track.
 */
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { useEffect } from "react";
import type { HTMLAttributes } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./progress.module.css";

export interface ProgressProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  value?: number;
  max?: number;
  label: string;
  tone?: "quiet" | "ink" | "attention" | "danger";
  /** What a screen reader says instead of the percentage. */
  valueText?: string;
}

export function Progress({ value = 0, max = 100, label, tone = "quiet", valueText, className, ...props }: ProgressProps) {
  const reduce = useReducedMotion();
  const safeMax = max > 0 ? max : 100;
  const safeValue = Math.min(Math.max(value, 0), safeMax);
  const percentage = (safeValue / safeMax) * 100;
  const progress = useMotionValue(percentage);
  // The fill slides in from the left instead of scaling, so its rounded end keeps its shape at every value.
  const x = useTransform(progress, (latest) => `${Math.min(Math.max(latest, 0), 100) - 100}%`);
  useEffect(() => {
    if (reduce) {
      progress.jump(percentage);
      return;
    }
    const controls = animate(progress, percentage, motionTokens.spring.smooth);
    return () => controls.stop();
  }, [percentage, progress, reduce]);
  return (
    <div {...props} className={[styles.progress, className].filter(Boolean).join(" ")} data-tone={tone} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={safeMax} aria-valuenow={safeValue} aria-valuetext={valueText ?? `${Math.round(percentage)}%`}>
      <div className={styles.track}>
        <motion.span className={styles.fill} style={{ x }} />
      </div>
    </div>
  );
}
