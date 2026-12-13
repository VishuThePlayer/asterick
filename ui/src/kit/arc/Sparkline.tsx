/*
 * Arc (uiarc.dev) Sparkline. MIT, (c) 2026 Elia Kuratli.
 * Kept: the monotone cubic curve sampled in unit space (it never swings past the data), the inset that keeps the
 * stroke inside the box, the first draw as one stroke on `pathLength` once the line is seen, the end dot drawn as a
 * zero-length round-capped stroke so it takes the line's colour, and the reduced-motion path (the line is just there).
 * Changed: a mark beside a figure, not a figure. The caption, the rolling headline, the area fill, the baseline,
 * scrubbing by pointer and keys and the morph between data sets are gone: the figure beside it says the number, and
 * the weekly totals are in the table under it. 1.5 px stroke in `currentColor` (ink), a 3 px dot on the last point.
 */
import { animate, motion, useInView, useMotionValue, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { motionTokens } from "./motion-tokens";

type Point = [number, number];
/** Space kept above the highest and below the lowest point, so the stroke and the dot stay inside the box. */
const INSET = 3;

/** A smooth line through every point, sampled densely in unit space (x and y both 0 to 1, y up). Monotone cubic tangents keep it from swinging past the data. */
function curveFor(data: number[]): Point[] {
  const min = Math.min(...data),
    span = Math.max(...data) - min;
  const ys = data.map((value) => (span ? (value - min) / span : 0.5));
  const last = ys.length - 1,
    step = 1 / last;
  const slopes = ys.slice(1).map((y, index) => (y - ys[index]!) / step);
  const tangents = ys.map((_, index) =>
    index === 0 || index === last
      ? slopes[0]!
      : (Math.sign(slopes[index - 1]!) + Math.sign(slopes[index]!)) * Math.min(Math.abs(slopes[index - 1]!), Math.abs(slopes[index]!), Math.abs(slopes[index - 1]! + slopes[index]!) / 4) || 0,
  );
  if (last > 1) {
    tangents[0] = (3 * slopes[0]! - tangents[1]!) / 2;
    tangents[last] = (3 * slopes[last - 1]! - tangents[last - 1]!) / 2;
  }
  const samples = Math.max(1, Math.min(16, Math.round(128 / last)));
  const points: Point[] = [];
  for (let index = 0; index < last; index++)
    for (let sample = 0; sample < samples; sample++) {
      const t = sample / samples,
        t2 = t * t,
        t3 = t2 * t;
      const y = (2 * t3 - 3 * t2 + 1) * ys[index]! + (t3 - 2 * t2 + t) * step * tangents[index]! + (3 * t2 - 2 * t3) * ys[index + 1]! + (t3 - t2) * step * tangents[index + 1]!;
      points.push([(index + t) * step, Math.min(1, Math.max(0, y))]);
    }
  points.push([1, ys[last]!]);
  return points;
}

/** The first draw: one smooth stroke, slow at both ends like a pen. */
const draw = { duration: motionTokens.duration.considered * 1.75, ease: [...motionTokens.ease.inOut] } as const;

/** A small line of a series beside its figure. Decoration: the label says what it is for screen readers. */
export function Sparkline({ points: data, label, width = 72, height = 28 }: { points: number[]; label: string; width?: number; height?: number }) {
  const safe = data.length > 1 ? data : [data[0] ?? 0, data[0] ?? 0];
  const key = safe.join(",");
  const shape = useMemo(() => curveFor(key.split(",").map(Number)), [key]);
  const toY = (y: number) => INSET + (1 - y) * (height - INSET * 2);
  const toX = (x: number) => INSET + x * (width - INSET * 2);
  const line = shape.map(([x, y]) => `${toX(x).toFixed(2)},${toY(y).toFixed(2)}`).join(" ");
  const end = shape[shape.length - 1]!;
  const dot = `${toX(end[0]).toFixed(2)},${toY(end[1]).toFixed(2)}`;

  const ref = useRef<SVGSVGElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.5 });
  const reduced = useReducedMotion() ?? false;
  const drawn = useMotionValue(reduced ? 1 : 0);
  const [landed, setLanded] = useState(reduced);
  useEffect(() => {
    if (reduced) {
      drawn.jump(1);
      setLanded(true);
      return;
    }
    if (!inView) return;
    const controls = animate(drawn, 1, { ...draw, onComplete: () => setLanded(true) });
    return () => controls.stop();
  }, [drawn, inView, reduced]);

  return (
    <svg ref={ref} className="sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} focusable="false">
      <motion.polyline points={line} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" style={{ pathLength: drawn }} />
      <polyline points={`${dot} ${dot}`} fill="none" stroke="currentColor" strokeWidth={landed ? 3 : 0} strokeLinecap="round" style={{ transition: reduced ? undefined : "stroke-width var(--dur-enter) var(--ease-out)" }} />
    </svg>
  );
}
