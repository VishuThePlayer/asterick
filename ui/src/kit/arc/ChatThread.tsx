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
 * marked busy, so a screen reader reads the reply once it is whole; following is his intent (follow.ts): only his
 * own input turns it off, never a scroll the layout caused, and a part that needs him is brought into view or
 * turns the pill amber.
 */
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { FOLLOW_START, follow, springsFor, type FollowEvent } from "./follow";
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
/** Keys that scroll the thread when the focus is not in a field. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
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
  /**
   * The id of the part that needs him now (a waiting permission), drawn with `data-attention="<id>"`. While
   * following it is brought into view; while he reads elsewhere the pill turns amber instead.
   */
  attention?: string | null;
  children: ReactNode;
}

/** The scrolling log, pinned to its newest line, with a pill back to it. */
export function ThreadScroller({ thread, count, mine, following, label = "Conversation", newLabel = "New reply", latestLabel = "Jump to latest", attention = null, children }: ThreadScrollerProps) {
  const reduced = !!useReducedMotion();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const y = useMotionValue(0);
  // Following is his intent: only his own input turns it off (follow.ts).
  const intent = useRef(FOLLOW_START);
  const [needsYou, setNeedsYou] = useState(false);
  const dispatch = useCallback((event: FollowEvent) => {
    const next = follow(intent.current, event);
    intent.current = next.state;
    return next.effect;
  }, []);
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
    dispatch({ type: "scroll", at: performance.now(), distance });
    const end = distance < STICK_DISTANCE;
    setAtBottom(end);
    setFar(distance > FAR_DISTANCE);
    if (end) setSeen(live.current.count);
  }, [dispatch]);

  // His own input: the wheel, a touch, a scrolling key, a drag of the scrollbar.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const input = () => dispatch({ type: "input", at: performance.now() });
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (SCROLL_KEYS.has(event.key)) input();
    };
    // A press on the scroller itself, not on its content, is on the scrollbar.
    const down = (event: PointerEvent) => event.target === scroller && dispatch({ type: "drag", down: true, at: performance.now() });
    const up = () => intent.current.dragging && dispatch({ type: "drag", down: false, at: performance.now() });
    scroller.addEventListener("wheel", input, { passive: true });
    scroller.addEventListener("touchmove", input, { passive: true });
    scroller.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key);
    return () => {
      scroller.removeEventListener("wheel", input);
      scroller.removeEventListener("touchmove", input);
      scroller.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key);
    };
  }, [dispatch]);

  // A thread opens at its end, and so does its log when it arrives.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    intent.current = FOLLOW_START;
    contentRef.current?.style.removeProperty("--reserve");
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
      if (!intent.current.following) return;
      // Growth he caused himself (opening a call's detail) is not followed: the line he clicked stays put.
      if (!live.current.following && performance.now() > settleUntil.current) return read();
      scroller.scrollTop = scroller.scrollHeight;
      if (springsFor(delta, scroller.clientHeight) && !live.current.reduced && live.current.following) {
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
    if (mine > known.current.mine) {
      dispatch({ type: "send" });
      reserve();
    }
    if (count !== known.current.count) settleUntil.current = performance.now() + SETTLE_MS;
    known.current = { count, mine };
    if (scroller && intent.current.following) {
      scroller.scrollTop = scroller.scrollHeight;
      setAtBottom(true);
      setFar(false);
      setSeen(count);
    }
  }, [count, mine, dispatch]);

  // A part that needs him: in view while he follows, else the pill says so. Read after layout, so it has its place.
  useEffect(() => {
    if (attention === null) {
      setNeedsYou(false);
      return;
    }
    const effect = dispatch({ type: "attention" });
    if (effect === "needs-you") {
      setNeedsYou(true);
      return;
    }
    const frame = requestAnimationFrame(() => reveal(attention));
    return () => cancelAnimationFrame(frame);
    // `reveal` reads only refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attention, dispatch]);

  // On send the answer gets the screen under his message: the reply in flight is given the viewport's height less
  // his bubble, so pinning the end puts his message at the top and the first screenful streams in without a scroll.
  function reserve() {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    const said = content?.querySelectorAll('[data-slot="conversation-bubble"][data-align="end"]');
    const bubble = said?.[said.length - 1] as HTMLElement | undefined;
    if (!scroller || !content || !bubble) return;
    content.style.setProperty("--reserve", `${Math.max(0, scroller.clientHeight - bubble.offsetHeight - 48)}px`);
  }

  function reveal(id: string) {
    const target = scrollRef.current?.querySelector(`[data-attention="${CSS.escape(id)}"]`);
    target?.scrollIntoView({ block: "center", behavior: live.current.reduced ? "auto" : "smooth" });
  }

  const scrollToBottom = useCallback((smooth = true) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    dispatch({ type: "pill" });
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth && !live.current.reduced ? "smooth" : "auto" });
  }, [dispatch]);

  const unread = atBottom ? 0 : Math.max(count - seen, 0);
  const pill = needsYou || (!atBottom && (unread > 0 || far));
  const pillWord = needsYou ? "needs" : unread > 0 ? "new" : "latest";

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
            className={needsYou ? `${styles.pill} ${styles.pillAttention}` : styles.pill}
            onClick={() => {
              if (needsYou && attention !== null) {
                setNeedsYou(false);
                reveal(attention);
              } else scrollToBottom();
            }}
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
                key={pillWord}
                layout={reduced ? false : "position"}
                initial={{ opacity: 0, filter: `blur(${blur.subtle}px)` }}
                animate={{ opacity: 1, filter: "blur(0px)" }}
                exit={{ opacity: 0, filter: `blur(${blur.subtle}px)` }}
                transition={{ duration: duration.fast }}
              >
                {pillWord === "needs" ? "Needs you" : pillWord === "new" ? newLabel : latestLabel}
              </motion.span>
            </AnimatePresence>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
