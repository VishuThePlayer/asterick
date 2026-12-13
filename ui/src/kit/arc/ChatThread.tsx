/*
 * Arc (uiarc.dev) Chat Thread: the scrolling half. MIT, (c) 2026 Elia Kuratli.
 * Kept: the pinning (while the reader is at the bottom, growth of the content keeps the newest line in view: the
 * scroll jumps to the end before paint and the content springs up from where it was, so nothing snaps), the 48 px
 * stick distance and the 180 px "far" distance, "your own message brings the thread back", the pill that rises
 * when new lines land out of view or the end is far, with its two labels crossfading and its width morphing, the
 * log role, and the day separators with their Intl words (Today, Yesterday, a weekday, then a date).
 * Changed: avatars, bubbles, reactions, receipts, typing dots and the composer are not taken (this thread is one
 * person and one model, and the app has its own composer); the content is whatever the caller renders; growth is
 * followed only while a reply is arriving or the log has just loaded, so opening a detail at the bottom does not
 * push the line he clicked away; the pill is a floating surface with a shadow and no border; the unread count is
 * a word ("New reply"), since at most one reply arrives at a time; a thread that is still being written is
 * marked busy, so a screen reader reads the reply once it is whole.
 */
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./chat-thread.module.css";

const { spring, duration, ease, blur } = motionTokens;
const standard = [...ease.standard] as [number, number, number, number];
const physical = (visualDuration: number, bounce: number): Transition => {
  const root = (2 * Math.PI) / (visualDuration * 1.2);
  return { type: "spring", stiffness: root * root, damping: 2 * (1 - bounce) * root, mass: 1 };
};
const SETTLE = physical(0.44, 0);
const STICK_DISTANCE = 48;
const FAR_DISTANCE = 180;
/** After the log loads, late growth (fonts, a table laying out) is still followed for this long. */
const SETTLE_MS = 1200;

/** "Today" and "Yesterday" in the thread's language, from Intl, with a capital first letter. */
function relativeDay(locale: string | undefined, offset: 0 | -1) {
  const word = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(offset, "day");
  return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
}

export const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

export function dayLabel(date: Date, locale?: string) {
  const today = new Date();
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((start(today) - start(date)) / 86_400_000);
  if (days === 0) return relativeDay(locale, 0);
  if (days === 1) return relativeDay(locale, -1);
  if (days > 1 && days < 7) return date.toLocaleDateString(locale, { weekday: "long" });
  return date.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/** The line that says a new day began. */
export function ThreadDay({ date }: { date: Date }) {
  return (
    <div className={styles.day}>
      <time dateTime={date.toISOString().slice(0, 10)}>{dayLabel(date)}</time>
    </div>
  );
}

export interface ThreadScrollerProps {
  /** Which thread this is. A new one starts at its end. */
  thread: string | number | null;
  /** How many messages are shown; a rise while the reader is away is "new". */
  count: number;
  /** How many of them are the reader's own. Sending one brings the thread back to the end. */
  mine: number;
  /** A reply is arriving: growth of the content keeps the newest line in view. */
  following: boolean;
  /** Accessible name of the log. */
  label?: string;
  newLabel?: string;
  latestLabel?: string;
  children: ReactNode;
}

/** The scrolling log, pinned to its newest line, with a pill back to it. */
export function ThreadScroller({ thread, count, mine, following, label = "Conversation", newLabel = "New reply", latestLabel = "Jump to latest", children }: ThreadScrollerProps) {
  const reduced = !!useReducedMotion();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const y = useMotionValue(0);
  const stick = useRef(true);
  const lastHeight = useRef(0);
  const settleUntil = useRef(0);
  const live = useRef({ reduced, following, count });
  useEffect(() => {
    live.current = { reduced, following, count };
  }, [reduced, following, count]);
  const [atBottom, setAtBottom] = useState(true);
  const [far, setFar] = useState(false);
  const [seen, setSeen] = useState(count);

  const read = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    stick.current = distance < STICK_DISTANCE;
    setAtBottom(stick.current);
    setFar(distance > FAR_DISTANCE);
    if (stick.current) setSeen(live.current.count);
  }, []);

  // A thread opens at its end, and so does its log when it arrives.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    stick.current = true;
    settleUntil.current = performance.now() + SETTLE_MS;
    scroller.scrollTop = scroller.scrollHeight;
    setAtBottom(true);
    setFar(false);
    setSeen(live.current.count);
  }, [thread]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    lastHeight.current = content.offsetHeight;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const height = content.offsetHeight;
      const delta = height - lastHeight.current;
      lastHeight.current = height;
      if (!stick.current) return;
      // Growth he caused himself (opening a call's detail) is not followed: the line he clicked stays put.
      if (!live.current.following && performance.now() > settleUntil.current) return read();
      scroller.scrollTop = scroller.scrollHeight;
      if (delta > 0 && delta < scroller.clientHeight && !live.current.reduced && live.current.following) {
        y.jump(y.get() + delta);
        animate(y, 0, SETTLE);
      }
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [read, y]);

  // Your own message always brings the thread back to the bottom; a log that just grew is followed while it settles.
  const known = useRef({ count, mine });
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (mine > known.current.mine) stick.current = true;
    if (count !== known.current.count) settleUntil.current = performance.now() + SETTLE_MS;
    known.current = { count, mine };
    if (scroller && stick.current) {
      scroller.scrollTop = scroller.scrollHeight;
      setAtBottom(true);
      setFar(false);
      setSeen(count);
    }
  }, [count, mine]);

  const scrollToBottom = useCallback((smooth = true) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    stick.current = true;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth && !live.current.reduced ? "smooth" : "auto" });
  }, []);

  const unread = atBottom ? 0 : Math.max(count - seen, 0);
  const pill = !atBottom && (unread > 0 || far);

  return (
    <div className={styles.viewport}>
      <div ref={scrollRef} className={`scroll ${styles.scroller}`} onScroll={read} data-chat-scroller="">
        <div className={styles.track}>
          <motion.div ref={contentRef} className={styles.content} style={{ y }} role="log" aria-label={label} aria-live="polite" aria-relevant="additions" aria-busy={following}>
            {children}
          </motion.div>
        </div>
      </div>
      <AnimatePresence>
        {pill && (
          <motion.button
            key="pill"
            type="button"
            className={styles.pill}
            onClick={() => scrollToBottom()}
            layout={!reduced}
            style={{ borderRadius: 16 }}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.94, transition: { duration: duration.exit, ease: standard } }}
            transition={reduced ? { duration: duration.fast } : { ...spring.morph, opacity: { duration: duration.fast } }}
          >
            {/* Icon and label hold their own size while the pill's width morphs, so the text never stretches. */}
            <motion.span className={styles.pillIcon} layout={reduced ? false : "position"} transition={spring.morph}>
              <ArrowDown size={14} strokeWidth={2} aria-hidden="true" />
            </motion.span>
            <AnimatePresence initial={false} mode="popLayout">
              <motion.span
                key={unread > 0 ? "new" : "latest"}
                layout={reduced ? false : "position"}
                initial={{ opacity: 0, filter: `blur(${blur.subtle}px)` }}
                animate={{ opacity: 1, filter: "blur(0px)" }}
                exit={{ opacity: 0, filter: `blur(${blur.subtle}px)` }}
                transition={{ duration: duration.fast }}
              >
                {unread > 0 ? newLabel : latestLabel}
              </motion.span>
            </AnimatePresence>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
