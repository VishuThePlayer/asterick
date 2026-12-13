/*
 * Kobra (kobra.systems) Morphing Icons, the theme icon only. Free tier, personal use (allowed by the owner for this
 * project), (c) Kobra.
 * Kept: the whole glyph as published: one motion value driven by a spring without bounce (0.6 s), the sun's disc that
 * grows into the moon's while a second circle slides in to cut the crescent, and the eight rays that turn 30 degrees
 * and draw back one after the other. Reduced motion jumps to the end state.
 * Changed: only this icon of the twelve is taken, with the helpers it needs; `cn` is gone (a template string); the
 * stroke defaults to 1.75, the weight of our lucide icons.
 */
import { animate, motion, useMotionValue, useReducedMotion, useTransform, type MotionValue, type Transition } from "motion/react";
import { useEffect, useId } from "react";

const DUSK: Transition = { type: "spring", duration: 0.6, bounce: 0 };

function useMorph(target: number, transition: Transition, delay = 0) {
  const value = useMotionValue(target);
  const still = useReducedMotion();
  useEffect(() => {
    if (value.get() === target && !value.isAnimating()) return;
    const controls = animate(value, target, still ? { duration: 0 } : { ...transition, delay });
    return () => controls.stop();
  }, [value, target, still, transition, delay]);
  return value;
}

type Pt = readonly [number, number];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number) => x * x * (3 - 2 * x);
const stage = (t: number, from: number, to: number) => smooth(clamp01((t - from) / (to - from)));
const n = (v: number) => Math.round(v * 1000) / 1000;
const pt = (p: Pt) => `${n(p[0])} ${n(p[1])}`;
const line = (a: Pt, b: Pt) => `M${pt(a)}L${pt(b)}`;

function Ray({ t, k }: { t: MotionValue<number>; k: number }) {
  const from = k * 0.05;
  const d = useTransform(t, (v) => {
    const a = ((-90 + k * 45 + v * 30) * Math.PI) / 180;
    const reach = lerp(10, 8.5, stage(v, from, from + 0.4));
    return line([12 + 8.5 * Math.cos(a), 12 + 8.5 * Math.sin(a)], [12 + reach * Math.cos(a), 12 + reach * Math.sin(a)]);
  });
  const opacity = useTransform(t, (v) => 1 - stage(v, from, from + 0.25));
  return <motion.path d={d} opacity={opacity} />;
}

const CUTTER = 8.2;

/** A sun that becomes a moon. `dark` draws the moon. */
export function ThemeIcon({ dark = false, size = 16, strokeWidth = 1.75, className }: { dark?: boolean; size?: number; strokeWidth?: number; className?: string }) {
  const t = useMorph(dark ? 1 : 0, DUSK);
  const id = useId();
  const body = useTransform(t, (v) => lerp(4.5, 9, v));
  const bodyClip = useTransform(body, (r) => r + strokeWidth / 2);
  const cutX = useTransform(t, (v) => lerp(26, 17.5, v));
  const cutY = useTransform(t, (v) => lerp(-2, 6.5, v));
  return (
    <svg data-slot="morphing-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <defs>
        <mask id={`${id}-cut`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
          <rect width="24" height="24" fill="#fff" />
          <motion.circle cx={cutX} cy={cutY} r={CUTTER - strokeWidth / 2} fill="#000" stroke="none" />
        </mask>
        <clipPath id={`${id}-body`}>
          <motion.circle cx={12} cy={12} r={bodyClip} />
        </clipPath>
      </defs>
      <motion.circle cx={12} cy={12} r={body} mask={`url(#${id}-cut)`} />
      <motion.circle cx={cutX} cy={cutY} r={CUTTER} clipPath={`url(#${id}-body)`} />
      {Array.from({ length: 8 }, (_, k) => (
        <Ray key={k} t={t} k={k} />
      ))}
    </svg>
  );
}
