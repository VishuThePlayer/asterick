import { animate, motion, useMotionValue, useReducedMotion, useTransform, type PanInfo } from "motion/react";
import type { KeyboardEvent, ReactNode } from "react";

import { cx } from "./cx";

const SWIPE_DISTANCE = 120;
const SWIPE_VELOCITY = 600;
const EXIT_X = 480;

type Props = {
  label: string;
  className?: string;
  /** Names what a swipe or arrow does, shown behind the card as it moves. */
  rightLabel: string;
  leftLabel: string;
  onSwipeRight: () => void;
  onSwipeLeft: () => void;
  /** Keys other than the arrows. */
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  onFocus?: () => void;
  disabled?: boolean;
  /** Passed down so a list can find the card to focus. */
  dataId?: string;
  children: ReactNode;
};

/** A card to decide with: drag or press → for one choice and ← for the other. Springs back unless the choice is clear. */
export function Swipeable({ label, className, rightLabel, leftLabel, onSwipeRight, onSwipeLeft, onKeyDown, onFocus, disabled, dataId, children }: Props) {
  const reduceMotion = useReducedMotion();
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-EXIT_X, EXIT_X], [-5, 5]);
  const rightHint = useTransform(x, [24, SWIPE_DISTANCE], [0, 1]);
  const leftHint = useTransform(x, [-SWIPE_DISTANCE, -24], [1, 0]);

  const decide = async (direction: 1 | -1) => {
    if (!reduceMotion) await animate(x, direction * EXIT_X, { duration: 0.18 }).finished;
    (direction === 1 ? onSwipeRight : onSwipeLeft)();
  };

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const decided = Math.abs(info.offset.x) > SWIPE_DISTANCE || Math.abs(info.velocity.x) > SWIPE_VELOCITY;
    if (decided) return void decide(info.offset.x > 0 ? 1 : -1);
    void animate(x, 0, { type: "spring", stiffness: 400, damping: 36 });
  };

  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || disabled) return;
    if (event.key === "ArrowRight") void decide(1);
    else if (event.key === "ArrowLeft" && !event.shiftKey) void decide(-1);
    else return onKeyDown?.(event);
    event.preventDefault();
  };

  return (
    <div className="swipe-wrap">
      <motion.span className="swipe-hint right" style={{ opacity: rightHint }} aria-hidden="true">{rightLabel}</motion.span>
      <motion.span className="swipe-hint left" style={{ opacity: leftHint }} aria-hidden="true">{leftLabel}</motion.span>
      <motion.article
        className={cx("swipe-card", className)}
        style={{ x, rotate: reduceMotion ? 0 : rotate }}
        drag={disabled ? false : "x"}
        dragSnapToOrigin={false}
        dragElastic={0.6}
        dragConstraints={{ left: 0, right: 0 }}
        onDragEnd={onDragEnd}
        tabIndex={0}
        data-id={dataId}
        aria-label={label}
        aria-disabled={disabled || undefined}
        onFocus={onFocus}
        onKeyDown={keys}
      >
        {children}
      </motion.article>
    </div>
  );
}
