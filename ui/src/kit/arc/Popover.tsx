/*
 * Arc (uiarc.dev) User Menu, the panel without the account. MIT, (c) 2026 Elia Kuratli.
 * Kept: the panel that grows out of its trigger on a critically damped spring while its rows arrive a beat later, and
 * leaves on a short fade; its placement against the trigger (clamped to the window, flipped when there is no room)
 * with the transform origin set on the trigger; outside presses close it; Esc closes it and hands the focus back;
 * focus moves in only when a person opened it; reduced motion is a plain fade.
 * Changed: the portrait, presence, theme switch and sign-out are not taken, the panel holds any children. It is a
 * labelled group, not a menu, because its rows are links and buttons that Tab walks through. It can also open beside
 * the trigger (`side="right"`), for a trigger that sits in a narrow rail. No bottom sheet.
 */
import { AnimatePresence, motion, useReducedMotion, type Variants } from "motion/react";
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { motionTokens } from "./motion-tokens";
import styles from "./popover.module.css";

const enter = [...motionTokens.ease.enter] as [number, number, number, number];
const exitEase = [0.4, 0, 1, 1] as [number, number, number, number];

/** The panel grows out of the trigger on a critically damped spring; rows follow a beat later. Closing is a short fade. */
const panelMotion: Variants = {
  closed: { opacity: 0, scale: 0.94 },
  open: { opacity: 1, scale: 1, transition: { type: "spring", visualDuration: 0.3, bounce: 0, opacity: { duration: motionTokens.duration.fast, ease: enter }, delayChildren: 0.03, staggerChildren: 0.016 } },
  exit: { opacity: 0, scale: 0.97, transition: { duration: motionTokens.duration.instant, ease: exitEase } },
};
const stillMotion: Variants = { closed: { opacity: 0 }, open: { opacity: 1, transition: { duration: motionTokens.duration.instant } }, exit: { opacity: 0, transition: { duration: motionTokens.duration.instant } } };
/** For a row inside the panel: `<motion.li variants={popoverRow}>`. */
export const popoverRow: Variants = { closed: { opacity: 0, y: 3 }, open: { opacity: 1, y: 0, transition: { duration: 0.2, ease: enter } } };

export interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /** The trigger: the panel is placed against it and the focus returns to it. */
  anchor: RefObject<HTMLElement | null>;
  label: string;
  /** "top": above the trigger, starting at its left edge (below when there is no room). "right": beside it, bottoms aligned. */
  side?: "top" | "right";
  className?: string;
  children: ReactNode;
}

export function Popover({ open, onClose, anchor, label, side = "top", className, children }: PopoverProps) {
  const reduced = !!useReducedMotion();
  const surface = useRef<HTMLDivElement>(null);

  // The panel is placed against the trigger and scales from it, flipping when there is no room.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const panel = surface.current, trigger = anchor.current;
      if (!panel || !trigger) return;
      const rect = trigger.getBoundingClientRect();
      // The content's own height (max-height does not shrink scrollHeight), so a capped panel can grow back.
      const width = panel.offsetWidth, natural = panel.scrollHeight;
      const gap = 12, viewH = window.innerHeight;
      let left: number, top: number, height: number;
      if (side === "right") {
        height = Math.min(natural, viewH - gap * 2);
        left = Math.min(rect.right + 8, window.innerWidth - width - gap);
        top = Math.min(Math.max(gap, rect.bottom - height), viewH - height - gap);
      } else {
        left = Math.min(Math.max(gap, rect.left), window.innerWidth - width - gap);
        // Above when it fits, else below when that fits, else on the roomier side with the rest scrolling.
        const roomAbove = rect.top - 8 - gap, roomBelow = viewH - rect.bottom - 8 - gap;
        const goAbove = natural <= roomAbove || (natural > roomBelow && roomAbove >= roomBelow);
        height = Math.min(natural, Math.max(goAbove ? roomAbove : roomBelow, 120));
        top = goAbove ? rect.top - 8 - height : rect.bottom + 8;
        top = Math.min(Math.max(gap, top), viewH - height - gap);
      }
      panel.style.maxHeight = `${height}px`;
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      const originX = side === "right" ? 0 : rect.left + Math.min(rect.width, 40) / 2 - left;
      panel.style.setProperty("--origin-x", `${Math.min(Math.max(0, originX), width)}px`);
      panel.style.setProperty("--origin-y", side === "right" ? `${Math.min(Math.max(0, rect.top + rect.height / 2 - top), height)}px` : top < rect.top ? `${height}px` : "0px");
    };
    place();
    const observer = typeof ResizeObserver === "undefined" || !surface.current ? null : new ResizeObserver(place);
    if (surface.current) observer?.observe(surface.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, side, anchor]);

  // Outside presses close the panel.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (surface.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, onClose, anchor]);

  // Focus moves in when it opens, so Esc and Tab work from the panel.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => surface.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="panel"
          ref={surface}
          role="group"
          aria-label={label}
          tabIndex={-1}
          className={`${styles.panel} ${className ?? ""}`}
          variants={reduced ? stillMotion : panelMotion}
          initial="closed"
          animate="open"
          exit="exit"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            onClose();
            anchor.current?.focus({ preventScroll: true });
          }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
