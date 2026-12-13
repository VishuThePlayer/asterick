/*
 * Arc (uiarc.dev) Expandable Text. MIT, (c) 2026 Elia Kuratli.
 * Kept: the clamp to a few lines in the text's own line height with a soft fade over the last one, the toggle that
 * exists only when the text really overflows (measured with a probe, so it follows every width and font change),
 * one progress value that drives the height, the fade and the chevron together, a change mid-flight carrying on
 * from the current height, the start of the text brought back into view when it closes from below the fold, a link
 * hidden under the clamp opening the text when it takes the focus, the two labels sharing one cell, reduced motion.
 * Changed: the hydration guard is gone (there is no server render), and the skin reads our tokens.
 */
import { ChevronDown } from "lucide-react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import type { AnimationPlaybackControls } from "motion/react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, FocusEvent, HTMLAttributes, ReactNode } from "react";

import styles from "./expandable-text.module.css";

export interface ExpandableTextProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** The text. The whole of it stays available to screen readers while clamped. */
  children: ReactNode;
  /** How many lines show while collapsed. */
  lines?: number;
  /** Controlled open state. */
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** Toggle label while collapsed. */
  moreLabel?: string;
  /** Toggle label while open. */
  lessLabel?: string;
}

/** A soft ease out: it answers the click at once, then spends most of its time settling, so a long paragraph glides open instead of snapping. */
const ease = [0.32, 0.5, 0.2, 1] as const;
/** Opening takes 500 to 600 ms and closing 400 to 450 ms, growing gently with the distance the text travels. */
const openDuration = (distance: number) => 0.5 + Math.min(distance / 1600, 0.1);
const closeDuration = (distance: number) => 0.4 + Math.min(distance / 2000, 0.05);

export function ExpandableText({ children, lines = 3, expanded: expandedProp, defaultExpanded = false, onExpandedChange, moreLabel = "Read more", lessLabel = "Show less", className, style, ...props }: ExpandableTextProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultExpanded);
  const expanded = expandedProp ?? uncontrolled;
  const [overflowing, setOverflowing] = useState(false);
  const [animating, setAnimating] = useState(false);
  // The state the DOM has settled in. The clamp only changes once a move ends, so the height can be read before anything lifts.
  const [settled, setSettled] = useState(expanded);
  const reduced = useReducedMotion() ?? false;
  const contentId = useId();
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const clampHeight = useRef(0);
  const range = useRef({ from: 0, to: 0 });
  const running = useRef<AnimationPlaybackControls | null>(null);
  const lastExpanded = useRef(expanded);
  /** 0 is clamped, 1 is fully open. Height, the fade, and the chevron all follow this one value, so they always move in step. */
  const progress = useMotionValue(expanded ? 1 : 0);
  const height = useMotionValue<number | "auto">("auto");
  const rotate = useTransform(progress, [0, 1], [0, 180]);
  // The fade eases away as the text opens and only returns as it nears the clamp again. While the height moves, newly
  // revealed lines rise through the soft edge instead of being uncovered by a hard line.
  const maskImage = useTransform(progress, (value) => {
    const fade = Math.pow(1 - Math.min(Math.max(value, 0), 1), 1.35);
    return fade <= 0.002 ? "none" : `linear-gradient(to bottom, #000 calc(100% - 1.6lh), rgb(0 0 0 / ${(1 - fade * 0.96).toFixed(3)}) 100%)`;
  });

  useEffect(
    () =>
      progress.on("change", (value) => {
        if (!running.current) return;
        const { from, to } = range.current;
        height.set(from + (to - from) * value);
      }),
    [progress, height],
  );

  // The probe is exactly `lines` lines tall in the text's own line height, so fonts, sizes, and wrapping never need to be computed by hand.
  useLayoutEffect(() => {
    const probeNode = probe.current;
    const innerNode = inner.current;
    if (!probeNode || !innerNode) return;
    const measure = () => {
      clampHeight.current = probeNode.getBoundingClientRect().height;
      setOverflowing(innerNode.getBoundingClientRect().height > clampHeight.current + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(probeNode);
    observer.observe(innerNode);
    return () => observer.disconnect();
  }, [lines]);

  // Animate whenever the open state changes, from the toggle or a controlled prop. A change mid-flight carries on from the current height.
  useLayoutEffect(() => {
    if (lastExpanded.current === expanded) return;
    lastExpanded.current = expanded;
    const node = content.current;
    const innerNode = inner.current;
    running.current?.stop();
    running.current = null;
    if (!node || !innerNode || reduced) {
      progress.set(expanded ? 1 : 0);
      height.set("auto");
      setAnimating(false);
      setSettled(expanded);
      return;
    }
    const full = innerNode.getBoundingClientRect().height;
    const clamp = Math.min(clampHeight.current, full);
    const current = node.getBoundingClientRect().height;
    // Progress maps the clamp to 0 and the full height to 1; resync it to the real height in case the text reflowed since the last move.
    range.current = { from: clamp, to: full };
    const span = Math.max(full - clamp, 1);
    progress.jump(Math.min(Math.max((current - clamp) / span, 0), 1));
    // Pin the current height before the clamp lifts, so nothing jumps for a frame.
    node.style.height = `${current}px`;
    height.set(current);
    setAnimating(true);
    const target = expanded ? 1 : 0;
    const distance = Math.abs(target - progress.get()) * span;
    running.current = animate(progress, target, {
      duration: expanded ? openDuration(distance) : closeDuration(distance),
      ease: [...ease],
      onComplete: () => {
        running.current = null;
        height.set("auto");
        setAnimating(false);
        setSettled(expanded);
      },
    });
  }, [expanded, reduced, progress, height]);

  useEffect(() => () => running.current?.stop(), []);

  const setExpanded = (next: boolean) => {
    if (next === expanded) return;
    // Closing from far down the page would leave the reader below the text; bring its start back into view as it closes.
    const node = root.current;
    if (!next && node) {
      // Only the nearest scroller moves: scrollIntoView would scroll every ancestor, the app shell included.
      const scroller = node.parentElement?.closest<HTMLElement>(".scroll");
      const edge = scroller ? scroller.getBoundingClientRect().top : 0;
      const gap = node.getBoundingClientRect().top - edge;
      if (gap < 0) (scroller ?? document.scrollingElement)?.scrollBy({ top: gap, behavior: reduced ? "auto" : "smooth" });
    }
    if (expandedProp === undefined) setUncontrolled(next);
    onExpandedChange?.(next);
  };

  // A link or button hidden below the clamp opens the text when it receives keyboard focus.
  const onFocusCapture = (event: FocusEvent<HTMLDivElement>) => {
    props.onFocusCapture?.(event);
    if (expanded || !overflowing || event.target === content.current || !content.current?.contains(event.target)) return;
    const box = content.current.getBoundingClientRect();
    const target = event.target.getBoundingClientRect();
    if (target.bottom > box.bottom + 1) setExpanded(true);
  };

  const clamped = !settled && !animating;
  const masked = overflowing && (!settled || animating);
  return (
    <div {...props} ref={root} onFocusCapture={onFocusCapture} className={[styles.root, className].filter(Boolean).join(" ")} style={{ ...style, "--expandable-text-lines": lines } as CSSProperties}>
      <motion.div ref={content} id={contentId} className={styles.content} data-clamped={clamped ? "" : undefined} style={{ height, WebkitMaskImage: masked ? maskImage : "none", maskImage: masked ? maskImage : "none" }}>
        <span ref={probe} className={styles.probe} aria-hidden="true" />
        <div ref={inner} className={styles.inner}>
          {children}
        </div>
      </motion.div>
      {overflowing && (
        <button type="button" className={styles.toggle} aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(!expanded)}>
          {/* Both labels share one grid cell, so the button keeps the wider width and the chevron never jumps as they crossfade. */}
          <span className={styles.labels}>
            <span className={styles.label} data-active={!expanded || undefined} aria-hidden={expanded || undefined}>
              {moreLabel}
            </span>
            <span className={styles.label} data-active={expanded || undefined} aria-hidden={!expanded || undefined}>
              {lessLabel}
            </span>
          </span>
          <motion.span className={styles.icon} aria-hidden="true" style={{ rotate }}>
            <ChevronDown width={14} height={14} strokeWidth={1.75} />
          </motion.span>
        </button>
      )}
    </div>
  );
}
