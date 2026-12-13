/*
 * Arc (uiarc.dev) Gauge, at full size. MIT, (c) 2026 Elia Kuratli.
 * Kept: the 270 degree ring open at the bottom, redrawn from its sweep every frame so the round cap stays exact; the
 * cap that fades in over the first sliver; the first fill, slower and without overshoot, once the ring is seen; later
 * values on the morph spring with the number counting beside it; the bands (the highest band the value reaches sets
 * the tone and names the state, and both change exactly as the count crosses the threshold); digits right aligned in
 * a box sized to the target number; copy that rises from the side the value moved toward; the meter semantics; and
 * the reduced-motion path.
 * Changed: the readout is the reading in its own unit (71 °C, 9.4 GB), not always a percentage. A reading can be
 * missing: the ring stays empty and the number is a dash. The ring is ink, and only a band colours it (amber, red).
 * Each band's start is a tick across the track, so the limit is seen before it is reached. The figure is set left,
 * like everything else on the page, and is 112 px wide.
 */
import { AnimatePresence, animate, motion, useInView, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform, type Variants } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./gauge.module.css";

type GaugeTone = "warning" | "danger";
/** A band that starts at `from`: the highest band the value reaches sets the tone and names the state, so it never rests on colour alone. */
export interface GaugeThreshold {
  from: number;
  tone: GaugeTone;
  label: string;
}
export interface GaugeProps {
  /** Null when the reading is unavailable. */
  value: number | null;
  min?: number;
  max?: number;
  unit?: string;
  decimals?: number;
  label: string;
  detail?: string;
  thresholds?: GaugeThreshold[];
}

/** Copy enters from the side the value moved toward: a rise comes up from below, a fall drops from above. */
const rise: Variants = {
  hidden: (direction: number) => ({ opacity: 0, y: `${0.3 * direction}em`, filter: `blur(${motionTokens.blur.soft}px)` }),
  shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] } },
  gone: (direction: number) => ({ opacity: 0, y: `${-0.3 * direction}em`, filter: `blur(${motionTokens.blur.subtle}px)`, transition: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] } }),
};
const fade: Variants = { hidden: { opacity: 0, y: 0, filter: "blur(0px)" }, shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.instant } }, gone: { opacity: 0, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.instant } } };
/** The first fill is slower and never overshoots, like a ring closing when the view opens. */
const reveal = { ...motionTokens.spring.smooth, visualDuration: motionTokens.duration.considered * 1.6 };

/** New copy rises in while the old copy leaves, popped out of flow so the line never holds both. */
function Swap({ text, direction = 1 }: { text: string; direction?: number }) {
  const reduceMotion = !!useReducedMotion();
  return (
    <span className={styles.swap}>
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.span key={text} className={styles.text} custom={direction} variants={reduceMotion ? fade : rise} initial="hidden" animate="shown" exit="gone">
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** A 270 degree ring open at the bottom, drawn clockwise from its lower left end. Redrawn from the sweep every frame so the round cap stays exact. */
const radius = 42;
const start = -135;
const span = 270;
const at = (angle: number, r = radius) => `${(50 + r * Math.sin((angle * Math.PI) / 180)).toFixed(3)} ${(50 - r * Math.cos((angle * Math.PI) / 180)).toFixed(3)}`;
function arcFor(sweep: number) {
  const end = start + span * Math.min(1, Math.max(0, sweep));
  return `M ${at(start)} A ${radius} ${radius} 0 ${end - start > 180 ? 1 : 0} 1 ${at(end)}`;
}
/** A short stroke across the track where a band starts. */
const tickFor = (sweep: number) => `M ${at(start + span * sweep, radius - 6.5)} L ${at(start + span * sweep, radius + 6.5)}`;
const track = arcFor(1);

export function Gauge({ value, min = 0, max = 100, unit, decimals = 0, label, detail, thresholds }: GaugeProps) {
  const safeMax = max > min ? max : min + 1;
  const known = value !== null;
  const reading = value ?? min;
  const percentage = Math.min(1, Math.max(0, (reading - min) / (safeMax - min)));
  const shownValue = reading.toFixed(decimals);
  const bands = [...(thresholds ?? [])].sort((a, b) => a.from - b.from);
  const bandAt = (point: number) => (known ? bands.filter((threshold) => point >= threshold.from - 1e-6).pop() : undefined);
  const band = bandAt(reading);
  const ref = useRef<HTMLElement>(null);
  const sizer = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.5 });
  const reduceMotion = !!useReducedMotion();
  const sweep = useMotionValue(0);
  const count = useMotionValue(min);
  const digitsWidth = useMotionValue<number | "auto">("auto");
  const [filled, setFilled] = useState(false);
  const [live, setLive] = useState(band);
  const path = useTransform(sweep, arcFor);
  // The cap fades in over the first sliver instead of popping in as a dot.
  const arcOpacity = useTransform(sweep, (current) => Math.min(1, Math.max(0, current / 0.02)));
  const digits = useTransform(count, (current) => Math.min(safeMax, Math.max(min, current)).toFixed(decimals));
  const [moved, setMoved] = useState({ value: reading, direction: 1 });
  if (moved.value !== reading) setMoved({ value: reading, direction: reading < moved.value ? -1 : 1 });

  // The ring fills once it is seen, then springs to each new value; the count follows without overshooting.
  useEffect(() => {
    if (reduceMotion) {
      sweep.jump(percentage);
      count.jump(reading);
      const frame = requestAnimationFrame(() => setFilled(true));
      return () => cancelAnimationFrame(frame);
    }
    if (!inView) return;
    const arc = animate(sweep, percentage, filled ? motionTokens.spring.morph : reveal);
    const number = animate(count, reading, { ...(filled ? motionTokens.spring.smooth : reveal), onComplete: () => setFilled(true) });
    return () => {
      arc.stop();
      number.stop();
    };
  }, [count, filled, inView, percentage, reading, reduceMotion, sweep]);

  // The state arrives as the first fill lands. After that it follows the number on screen, so the colour and the word change exactly as the count crosses a threshold.
  useMotionValueEvent(count, "change", (current) => {
    const next = bandAt(current);
    const changed = next?.from !== live?.from || next?.label !== live?.label;
    if (filled) {
      if (changed) setLive(next);
    } else if (inView && Math.abs(current - reading) < (safeMax - min) / 100) {
      if (changed) setLive(next);
      setFilled(true);
    }
  });
  const shown = reduceMotion || !filled ? band : live;

  // Digits are right aligned in a box sized to the target number, so the ones column never jumps while counting and the group recentres on a spring.
  useEffect(() => {
    const node = sizer.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    let measured: string | null = null;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = entry.borderBoxSize?.[0]?.inlineSize ?? node.offsetWidth;
      if (measured !== null && measured !== node.textContent && !reduceMotion) animate(digitsWidth, next, motionTokens.spring.smooth);
      else digitsWidth.jump(next);
      measured = node.textContent;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [digitsWidth, reduceMotion]);

  const said = known ? `${shownValue}${unit ? ` ${unit}` : ""}${band ? `, ${band.label}` : ""}` : "not available";
  return (
    <figure ref={ref} className={styles.figure} data-tone={shown?.tone} data-unknown={known ? undefined : ""} aria-label={`${label}: ${said}`}>
      <div className={styles.visual} role="meter" aria-label={label} aria-valuemin={min} aria-valuemax={safeMax} aria-valuenow={known ? Math.min(safeMax, Math.max(min, reading)) : undefined} aria-valuetext={said}>
        <svg viewBox="0 0 100 90" aria-hidden="true" focusable="false">
          <path className={styles.track} d={track} />
          <motion.path className={styles.arc} d={path} style={{ opacity: arcOpacity }} />
          {/* A notch through the track and the fill where each band starts. */}
          {bands.map((threshold) => (
            <path key={threshold.from} className={styles.tick} d={tickFor((threshold.from - min) / (safeMax - min))} />
          ))}
        </svg>
        <div className={styles.readout} aria-hidden="true">
          {known ? (
            <span className={styles.number}>
              <motion.span className={styles.digits} style={{ width: digitsWidth }}>
                {digits}
              </motion.span>
              {unit && <span className={styles.unit}>{unit}</span>}
              <span ref={sizer} className={styles.sizer}>
                {shownValue}
              </span>
            </span>
          ) : (
            <span className={styles.number}>–</span>
          )}
          {thresholds && (
            <span className={styles.status}>
              <Swap text={filled ? (shown?.label ?? "") : ""} direction={moved.direction} />
            </span>
          )}
        </div>
      </div>
      <figcaption>
        <strong>{label}</strong>
        {detail && (
          <span className={styles.detail}>
            <Swap text={detail} direction={moved.direction} />
          </span>
        )}
      </figcaption>
    </figure>
  );
}
