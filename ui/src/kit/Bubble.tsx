/*
 * The chat column and its bubbles: a bubble fits its content up to 80% on the sender's side, the content has the large
 * radius with one tighter corner at the tail, the model's reply is the "ghost" variant (no fill, full width), and a new
 * message arrives with a short fade, rise and blur. Reduced motion shows it at rest.
 */
import { motion } from "motion/react";
import { useSyncExternalStore, type ComponentProps } from "react";

import { cx } from "../ui/cx";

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
