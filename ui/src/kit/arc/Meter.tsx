/*
 * Arc (uiarc.dev) Usage Meter. MIT, (c) 2026 Elia Kuratli.
 * Kept: the rolling number (digit wheels keyed by place value, turning the way the number moved), the bar whose
 * segments are transforms on springs that push each other along in the same frame, the two-pixel gap between
 * neighbours, the bar that spans the limit or everything used once that is more, and the reduced-motion path.
 * Changed: one line instead of a panel. The title, the status badge, the legend and the hover preview are gone;
 * what is left is "▮▮▯ 3 of 8 today". The limit reached is said in amber and in words, not by a hatch.
 */
import { AnimatePresence, animate, cancelFrame, frame, motion, motionValue, useMotionValue, useReducedMotion, useTransform, type MotionValue } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./meter.module.css";

const { spring, duration, blur } = motionTokens;
/** Motion drops inherited velocity on time-defined springs, so values that retarget mid-flight run the same springs written as stiffness and damping. */
const physical = ({ visualDuration, bounce }: { visualDuration: number; bounce: number }, restDelta = 0.001) => {
  const root = (2 * Math.PI) / (visualDuration * 1.2);
  return { type: "spring" as const, stiffness: root * root, damping: 2 * (1 - bounce) * root, restDelta, restSpeed: restDelta * 2 };
};
const settle = physical(spring.smooth);
const reveal = physical({ visualDuration: duration.considered + 0.1, bounce: 0 });
const turn = physical(spring.smooth);
const fit = physical(spring.morph, 0.01);
/** A segment stops two pixels short of the next, so neighbours read apart without an outline. */
const GAP = 2;

/** Starts animations on the next frame, so the render that caused them never swallows a spring's first frames. Returns a cleanup. */
function soon(start: () => { stop: () => void }) {
  let controls: { stop: () => void } | null = null;
  const run = () => {
    controls = start();
  };
  frame.update(run);
  return () => {
    cancelFrame(run);
    controls?.stop();
  };
}

type Part = { key: string; digit: number } | { key: string; text: string };
const formats = new Map<number, Intl.NumberFormat>();
/** Split a number into columns keyed by place value, so 9.8 → 10.4 keeps the ones column the ones column and a new tens column slides in. */
function partsFor(value: number, decimals: number): Part[] {
  let format = formats.get(decimals);
  if (!format) {
    format = new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    formats.set(decimals, format);
  }
  const parts = format.formatToParts(value);
  let place = parts.reduce((count, part) => count + (part.type === "integer" ? part.value.length : 0), 0);
  let fraction = 0;
  return parts.flatMap((part, index): Part[] => {
    if (part.type === "integer") return [...part.value].map((char) => ({ key: `i${--place}`, digit: Number(char) }));
    if (part.type === "fraction") return [...part.value].map((char) => ({ key: `f${fraction++}`, digit: Number(char) }));
    return [{ key: part.type === "group" ? `g${place}` : part.type === "decimal" ? "d" : `${part.type}${index}`, text: part.value }];
  });
}
/**
 * Arc's animated-counter keys a formatted string the same way: "32.4K" → the ones and tens columns, the decimal, one
 * fraction column and the suffix. Digits are keyed by place around the decimal point, everything else by what it is.
 */
function partsOfText(text: string): Part[] {
  const dot = text.indexOf(".");
  const end = dot < 0 ? text.length : dot;
  let place = [...text.slice(0, end)].filter((char) => char >= "0" && char <= "9").length;
  let fraction = 0;
  return [...text].map((char, index): Part => {
    const digit = char >= "0" && char <= "9";
    if (digit && index < end) return { key: `i${--place}`, digit: Number(char) };
    if (digit) return { key: `f${fraction++}`, digit: Number(char) };
    if (char === ".") return { key: "d", text: char };
    return { key: index < end ? `p${place}${char}` : `s${char}`, text: char };
  });
}
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/** One digit on a wheel; its distance from the wheel position sets where it sits and how clearly it shows. */
function Glyph({ position, digit }: { position: MotionValue<number>; digit: number }) {
  const offset = useTransform(position, (current) => ((((digit - current) % 10) + 15) % 10) - 5);
  const y = useTransform(offset, (current) => `${current}em`);
  const opacity = useTransform(offset, (current) => Math.max(0, 1 - Math.abs(current)));
  const filter = useTransform(offset, (current) => (Math.abs(current) < 0.02 || Math.abs(current) >= 1 ? "none" : `blur(${(Math.abs(current) * blur.subtle).toFixed(2)}px)`));
  return (
    <motion.span className={styles.glyph} style={{ y, opacity, filter }}>
      {digit}
    </motion.span>
  );
}

const column = { initial: { width: 0, opacity: 0 }, animate: { width: "auto", opacity: 1 }, exit: { width: 0, opacity: 0 } };

/** A digit wheel that always turns the way the whole number moved, wrapping 9 → 0 like an odometer. */
function Column({ digit, direction, reduced }: { digit: number; direction: number; reduced: boolean }) {
  const position = useMotionValue(digit);
  const wheel = useRef({ digit, target: digit });
  const running = useRef<(() => void) | null>(null);
  useEffect(() => () => running.current?.(), []);
  useEffect(() => {
    const state = wheel.current;
    if (state.digit === digit) return;
    state.target += direction < 0 ? -((state.digit - digit + 10) % 10) : (digit - state.digit + 10) % 10;
    state.digit = digit;
    running.current?.();
    if (reduced) {
      position.jump(state.target);
      running.current = null;
      return;
    }
    const target = state.target;
    running.current = soon(() => animate(position, target, turn));
  }, [digit, direction, position, reduced]);
  return (
    <motion.span className={styles.column} {...column} transition={reduced ? { duration: 0 } : fit}>
      <span className={styles.sizer}>0</span>
      {DIGITS.map((item) => (
        <Glyph key={item} position={position} digit={item} />
      ))}
    </motion.span>
  );
}

/** A number that rolls to each new value. It is decoration over text that screen readers get elsewhere. */
export function Ticker({ value, decimals = 0, text, className }: { value: number; decimals?: number; /** A formatted value ("32.4K", "0.2%") to roll instead of `value` formatted here; `value` still sets the direction. */ text?: string; className?: string }) {
  const reduced = useReducedMotion() ?? false;
  const [trend, setTrend] = useState({ value, direction: 1 });
  if (trend.value !== value) setTrend({ value, direction: value > trend.value ? 1 : -1 });
  const parts = text === undefined ? partsFor(value, decimals) : partsOfText(text);
  return (
    <span className={className ? `${styles.ticker} ${className}` : styles.ticker} aria-hidden="true">
      <AnimatePresence initial={false}>
        {parts.map((part) =>
          "digit" in part ? (
            <Column key={part.key} digit={part.digit} direction={trend.direction} reduced={reduced} />
          ) : (
            <motion.span key={part.key} className={styles.symbol} {...column} transition={reduced ? { duration: 0 } : fit}>
              {part.text}
            </motion.span>
          ),
        )}
      </AnimatePresence>
    </span>
  );
}

function Segment({ index, amounts, span, width }: { index: number; amounts: MotionValue<number>[]; span: MotionValue<number>; width: MotionValue<number> }) {
  // Each segment starts where the ones before it end, so growth in any of them pushes the rest along in the same frame.
  const x = useTransform(() => {
    let start = 0;
    for (let at = 0; at < index; at++) start += amounts[at]!.get();
    return (start / span.get()) * width.get();
  });
  // Every value is read before any early return: motion subscribes only to what the first compute reads, and the
  // first compute runs before the track has a width. Returning before reading the amounts left the bar empty.
  const scaleX = useTransform(() => {
    const w = width.get();
    const amount = amounts[index]!.get();
    const total = span.get();
    const start = x.get();
    if (!w) return 0;
    const size = (amount / total) * w;
    const rest = w - start - size;
    return Math.max(0, size - Math.min(GAP, size, Math.max(0, rest))) / w;
  });
  return <motion.span className={styles.segment} data-index={index} style={{ x, scaleX, originX: 0 }} />;
}

export type MeterSegment = { id: string; label: string; value: number };

type Props = {
  /** Used amounts in display order: the first is the one counted in words. Two read clearly at this size. */
  segments: MeterSegment[];
  /** The cap. Null when there is none: the bar is then left out and only the count is shown. */
  limit: number | null;
  /** What is counted, after the numbers: "sent today". */
  label: string;
  width?: number;
};

/** "▮▮▯ 3 of 8 today": what went out against the cap, as a bar and a number that rolls when it changes. */
export function Meter({ segments, limit, label, width: trackWidth = 56 }: Props) {
  const reduced = useReducedMotion() ?? false;
  const trackRef = useRef<HTMLSpanElement>(null);
  const first = segments[0];
  const counted = first?.value ?? 0;
  const full = limit !== null && counted >= limit;

  // One motion value per segment id, kept across renders so a changed value springs from where it is.
  const [store] = useState(() => new Map<string, MotionValue<number>>());
  const amounts = segments.map((segment) => {
    let value = store.get(segment.id);
    if (!value) {
      value = motionValue(0);
      store.set(segment.id, value);
    }
    return value;
  });
  const shownLimit = useMotionValue(limit ?? 1);
  const width = useMotionValue(0);
  const used = useTransform(() => amounts.reduce((sum, amount) => sum + amount.get(), 0));
  // The bar spans the limit, or everything used once that is more; both follow their springs.
  const span = useTransform(() => Math.max(shownLimit.get(), used.get(), 1e-6));

  useLayoutEffect(() => {
    const node = trackRef.current;
    if (!node) return;
    width.set(node.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => width.set(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [width, limit]);

  // Segments grow into place left to right; later changes re-flow every segment on one spring each.
  const values = segments.map((segment) => `${segment.id}:${segment.value}`).join("|");
  const revealed = useRef(false);
  useEffect(() => {
    const firstRun = !revealed.current;
    revealed.current = true;
    const stops = segments.map((segment, index) => {
      const amount = store.get(segment.id);
      if (!amount || amount.get() === segment.value) return null;
      if (reduced) {
        amount.jump(segment.value);
        return null;
      }
      return soon(() => animate(amount, segment.value, firstRun ? { ...reveal, delay: index * 0.07 } : settle));
    });
    return () => stops.forEach((stop) => stop?.());
    // `values` carries every segment id and value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, reduced, store]);
  useEffect(() => {
    if (limit === null || shownLimit.get() === limit) return;
    if (reduced) {
      shownLimit.jump(limit);
      return;
    }
    return soon(() => animate(shownLimit, limit, settle));
  }, [limit, reduced, shownLimit]);

  const said = `${counted}${limit === null ? "" : ` of ${limit}`} ${label}${segments
    .slice(1)
    .filter((segment) => segment.value > 0)
    .map((segment) => `, ${segment.value} ${segment.label}`)
    .join("")}`;

  return (
    <span className={styles.meter} data-status={full ? "full" : undefined} role="meter" aria-valuemin={0} aria-valuemax={limit ?? undefined} aria-valuenow={counted} aria-label={said} title={said}>
      {limit !== null && (
        <span ref={trackRef} className={styles.track} style={{ width: trackWidth }} aria-hidden="true">
          {segments.map((segment, index) => (
            <Segment key={segment.id} index={index} amounts={amounts} span={span} width={width} />
          ))}
        </span>
      )}
      <span className={styles.count} aria-hidden="true">
        <Ticker value={counted} className={styles.value} />
        {limit !== null && <span>of {limit}</span>}
        <span>{label}</span>
      </span>
    </span>
  );
}
