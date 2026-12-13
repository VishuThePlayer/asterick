/*
 * Arc (uiarc.dev) Segmented Control. MIT, (c) 2026 Elia Kuratli.
 * Kept: the highlight that glides between options on the morph spring (a shared layout element inside its own
 * LayoutGroup), labels that never change weight or size, the track that scrolls inside itself with edge fades when
 * the options are wider than the room, the chosen option always scrolled into view, Home and End.
 * Changed: it is a radio group (role and aria-checked), an option can be unavailable with its reason, and
 * `commit="enter"` makes the arrows move only the focus, for a choice that may send things: it is then made with
 * Enter or Space. Skin from our tokens.
 */
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./segmented-control.module.css";

export interface Segment<T extends string = string> {
  value: T;
  label: string;
  /** A count after the label. None and zero are not printed. */
  count?: number;
  /** Content after the label. */
  accessory?: ReactNode;
  /** Why it cannot be chosen now. */
  disabled?: string;
  title?: string;
  tone?: "accent";
}
export interface SegmentedControlProps<T extends string> {
  options: Segment<T>[];
  value: T;
  onValueChange: (value: T) => void;
  label: string;
  /** "arrows": an arrow key chooses, like a radio group. "enter": arrows move the focus and Enter or Space chooses. */
  commit?: "arrows" | "enter";
  busy?: boolean;
  size?: "sm" | "md";
  className?: string;
}

export function SegmentedControl<T extends string>({ options, value, onValueChange, label, commit = "arrows", busy = false, size = "md", className }: SegmentedControlProps<T>) {
  const id = useId();
  const reduced = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);

  // When the options are wider than the container, the track scrolls inside itself. Edges fade only on the side with more to see.
  useLayoutEffect(() => {
    const node = track.current;
    if (!node) return;
    const edges = () => {
      const rest = node.scrollWidth - node.clientWidth - node.scrollLeft;
      node.toggleAttribute("data-fade-start", node.scrollLeft > 1);
      node.toggleAttribute("data-fade-end", rest > 1);
    };
    edges();
    node.addEventListener("scroll", edges, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(edges);
    observer?.observe(node);
    return () => {
      node.removeEventListener("scroll", edges);
      observer?.disconnect();
    };
  }, [options.length]);

  // The selected option is always scrolled fully into view, with a little room so it clears the fade.
  const first = useRef(true);
  useEffect(() => {
    const node = track.current;
    const button = node?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!node || !button || node.scrollWidth <= node.clientWidth) {
      first.current = false;
      return;
    }
    const room = 20;
    const start = button.offsetLeft - room;
    const end = button.offsetLeft + button.offsetWidth + room - node.clientWidth;
    const left = node.scrollLeft > start ? start : node.scrollLeft < end ? end : node.scrollLeft;
    if (left !== node.scrollLeft) node.scrollTo({ left: Math.max(0, left), behavior: first.current || reduced ? "auto" : "smooth" });
    first.current = false;
  }, [value, reduced]);

  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const choose = (option: Segment<T>) => {
    if (option.value !== value && !option.disabled && !busy) onValueChange(option.value);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const last = options.length - 1;
    const from = commit === "enter" ? at : selectedIndex;
    const target =
      event.key === "ArrowRight" || event.key === "ArrowDown" ? (from === last ? 0 : from + 1) : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (from === 0 ? last : from - 1) : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
    const option = options[target];
    if (target < 0 || !option) return;
    event.preventDefault();
    event.stopPropagation();
    if (commit === "arrows") choose(option);
    track.current?.querySelectorAll<HTMLElement>("[role=radio]")[target]?.focus({ preventScroll: true });
  };

  return (
    <div className={`${styles.root} ${className ?? ""}`} role="radiogroup" aria-label={label} aria-busy={busy || undefined} data-size={size}>
      <LayoutGroup id={id}>
        <motion.div ref={track} layoutScroll className={styles.track}>
          {options.map((option, index) => {
            const on = value === option.value;
            return (
              <button
                key={option.value}
                className={styles.button}
                type="button"
                role="radio"
                aria-checked={on}
                aria-disabled={option.disabled ? true : undefined}
                title={option.disabled ?? option.title}
                tabIndex={index === selectedIndex ? 0 : -1}
                data-tone={option.tone}
                onClick={() => choose(option)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                {on && <motion.span className={styles.selection} layoutId="selection" layoutDependency={value} transition={reduced ? { duration: 0 } : motionTokens.spring.morph} aria-hidden="true" />}
                <span className={styles.label}>
                  {on && option.tone === "accent" && <i className={styles.dot} aria-hidden="true" />}
                  {option.label}
                  {option.count !== undefined && option.count > 0 && <span className={styles.count}>{option.count}</span>}
                  {option.accessory}
                </span>
              </button>
            );
          })}
        </motion.div>
      </LayoutGroup>
    </div>
  );
}
