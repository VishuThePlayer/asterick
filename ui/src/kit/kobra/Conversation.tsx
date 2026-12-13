/*
 * Kobra (kobra.dev) Conversation, a free component. Used here for personal use, as its licence allows.
 * Kept: the column, the bubble as a fitted box of at most 80% on the sender's side, its content with the large
 * radius and one tighter corner at the tail, the tighter corner where two bubbles from the same side follow each
 * other, the "ghost" variant (no fill, no padding, full width) for the model's reply, plaintext bidi, and the
 * arrival of a new message (opacity, 8 px, 4 px of blur, 320 ms on the shared curve) with its reduced-motion store.
 * Changed: Base UI's useRender and class-variance-authority are replaced by plain elements and a record of class
 * strings; the palette is ours (`surface`, `ink`) and only the two variants the chat uses are left; radii are our
 * 14 and 6 instead of 18 and 8; the arrival is on the bubble, not a layout animation on its content, so a reply
 * that grows while it streams is never scaled; the time revealed by a click, the reactions, the thinking dots,
 * the word-by-word reply and the tool pill are not taken (the time is in the message's hover bar, a reply
 * arrives on transitions.dev's streaming text, calls are affectUI's lines, and the app has one thinking mark).
 * The column's width, padding and rhythm are the caller's.
 */
import { motion } from "motion/react";
import { useSyncExternalStore, type ComponentProps } from "react";

import { cx } from "../../ui/cx";

const EASE = [0.22, 1, 0.36, 1] as const;
const ENTER = {
  initial: { opacity: 0, y: 8, filter: "blur(4px)" },
  animate: { opacity: 1, y: 0, filter: "blur(0px)" },
  transition: { duration: 0.32, ease: EASE },
};

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeToMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const prefersReducedMotion = () => window.matchMedia(REDUCED_MOTION).matches;
const noMotionPreference = () => false;

const useReducedMotion = () => useSyncExternalStore(subscribeToMotion, prefersReducedMotion, noMotionPreference);

export function Conversation({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="conversation" className={cx("flex min-w-0 flex-col", className)} {...props} />;
}

type BubbleVariant = "muted" | "ghost";

const bubbleVariants: Record<BubbleVariant, string> = {
  muted: "w-fit max-w-[80%] *:data-[slot=conversation-content]:bg-surface *:data-[slot=conversation-content]:text-ink",
  ghost: "w-full max-w-full *:data-[slot=conversation-content]:w-full *:data-[slot=conversation-content]:rounded-none *:data-[slot=conversation-content]:bg-transparent *:data-[slot=conversation-content]:p-0",
};

type BubbleProps = Omit<ComponentProps<"div">, "onDrag" | "onDragStart" | "onDragEnd" | "onAnimationStart"> & {
  variant?: BubbleVariant;
  align?: "start" | "end";
  /** A message that has just arrived comes in; one read from the log is simply there. */
  animated?: boolean;
};

export function ConversationBubble({ variant = "muted", align = "start", animated = false, className, children, ...props }: BubbleProps) {
  const still = useReducedMotion();
  const classes = cx("group/bubble relative flex min-w-0 flex-col data-[align=end]:self-end", bubbleVariants[variant], className);
  if (animated && !still) {
    return (
      <motion.div data-slot="conversation-bubble" data-variant={variant} data-align={align} className={classes} initial={ENTER.initial} animate={ENTER.animate} transition={ENTER.transition} {...props}>
        {children}
      </motion.div>
    );
  }
  return (
    <div data-slot="conversation-bubble" data-variant={variant} data-align={align} className={classes} {...props}>
      {children}
    </div>
  );
}

export function ConversationContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="conversation-content"
      className={cx(
        "relative w-fit max-w-full min-w-0 rounded-lg px-3.5 py-2 text-lg wrap-anywhere whitespace-pre-wrap group-data-[align=end]/bubble:self-end",
        "[unicode-bidi:plaintext]",
        // The tail: one tighter corner on the sender's side.
        "group-data-[align=end]/bubble:rounded-ee-sm group-data-[align=start]/bubble:rounded-es-sm",
        // Two in a row from the same side close up.
        "[[data-slot=conversation-bubble][data-align=start]+[data-slot=conversation-bubble][data-align=start]>&]:rounded-ss-sm",
        "[[data-slot=conversation-bubble][data-align=end]+[data-slot=conversation-bubble][data-align=end]>&]:rounded-se-sm",
        className,
      )}
      {...props}
    />
  );
}
