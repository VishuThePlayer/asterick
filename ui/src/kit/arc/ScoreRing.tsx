/*
 * Arc (uiarc.dev) Gauge. MIT, (c) 2026 Elia Kuratli.
 * Kept: the 270 degree ring open at the bottom, redrawn from its sweep every frame so the round cap stays exact;
 * the cap that fades in over the first sliver; the first fill, slower and without overshoot, once the ring is seen;
 * later values on the morph spring; reduced motion landing on the value at once; the meter semantics.
 * Changed: it is a mark of 36 px beside a draft, not a figure: no caption, no percent sign, no bands. The number is
 * the mark itself (one decimal), and the stretch a version has to reach (from the bar to the top) is a stronger part of the track. Clearing it turns the
 * ring from the tertiary ink to full ink: a weight, not a hue.
 */
import { animate, motion, useInView, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./score-ring.module.css";

/** The first fill is slower and never overshoots, like a ring closing when the view opens. */
const reveal = { ...motionTokens.spring.smooth, visualDuration: motionTokens.duration.considered * 1.6 };

/** A 270 degree ring open at the bottom, drawn clockwise from its lower left end. */
const radius = 42;
const start = -135;
const span = 270;
const at = (angle: number, r = radius) => `${(50 + r * Math.sin((angle * Math.PI) / 180)).toFixed(3)} ${(50 - r * Math.cos((angle * Math.PI) / 180)).toFixed(3)}`;
function arcFor(sweep: number, from = 0) {
  const begin = start + span * Math.min(1, Math.max(0, from));
  const end = start + span * Math.min(1, Math.max(0, sweep));
  return `M ${at(begin)} A ${radius} ${radius} 0 ${end - begin > 180 ? 1 : 0} 1 ${at(end)}`;
}
const track = arcFor(1);

type Props = { value: number; max?: number; /** The mark a version has to reach. */ bar?: number; label: string; title?: string; size?: number };

export function ScoreRing({ value, max = 10, bar, label, title, size = 36 }: Props) {
  const percentage = Math.min(1, Math.max(0, value / max));
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.5 });
  const reduceMotion = !!useReducedMotion();
  const sweep = useMotionValue(0);
  const [filled, setFilled] = useState(false);
  const path = useTransform(sweep, (current) => arcFor(current));
  // The cap fades in over the first sliver instead of popping in as a dot.
  const arcOpacity = useTransform(sweep, (current) => Math.min(1, Math.max(0, current / 0.02)));

  useEffect(() => {
    if (reduceMotion) {
      sweep.jump(percentage);
      return;
    }
    if (!inView) return;
    const arc = animate(sweep, percentage, { ...(filled ? motionTokens.spring.morph : reveal), onComplete: () => setFilled(true) });
    return () => arc.stop();
  }, [filled, inView, percentage, reduceMotion, sweep]);

  const cleared = bar !== undefined && value >= bar;

  return (
    <figure ref={ref} className={styles.figure} style={{ width: size, height: size * 0.9 }} data-cleared={cleared || undefined} title={title}>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={`${value.toFixed(1)} of ${max}${bar === undefined ? "" : cleared ? `, clears ${bar}` : `, under ${bar}`}`}>
        <svg viewBox="0 0 100 90" aria-hidden="true" focusable="false">
          <path className={styles.track} d={track} />
          {bar !== undefined && <path className={styles.zone} d={arcFor(1, bar / max)} />}
          <motion.path className={styles.arc} d={path} style={{ opacity: arcOpacity }} />
        </svg>
      </div>
      <span className={styles.readout} aria-hidden="true">
        {value.toFixed(1)}
      </span>
    </figure>
  );
}
