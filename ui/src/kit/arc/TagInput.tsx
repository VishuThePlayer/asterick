/*
 * Arc (uiarc.dev) Tag Input. MIT, (c) 2026 Elia Kuratli.
 * Kept: tags and the text field in one shell that follows its wrapped rows on a spring; a new tag blurring in where
 * its text was typed while the caret glides aside; a removed tag leaving its slot and the rest gliding in; Enter or
 * a comma to add; Backspace or the arrow keys picking a tag first, a ring gliding to it, and the next Backspace
 * removing it; Escape dropping the pick; a click on a tag picking it without taking the focus from the field; a
 * duplicate pulsing the tag that is already there; the placeholder that rises in when the last tag leaves; the
 * announcements for screen readers; the reduced-motion path.
 * Changed: the label and helper line are the caller's (`label` is the accessible name); the list is always
 * controlled, since each tag here is a row on the server; a draft is not added when the field loses focus, because
 * an add is a call to the server and must be meant; `locked` tags (set in a file) have no remove button and cannot
 * be picked; `invalid` paints a refused add. Tags are quiet rectangles on the hover tint, not outlined pills. Tokens
 * are ours.
 */
import { AnimatePresence, motion, useAnimate, useReducedMotion } from "motion/react";
import { X as Xmark } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./tag-input.module.css";

export interface TagInputProps {
  /** The accessible name of the field. */
  label: string;
  value: string[];
  onValueChange: (value: string[]) => void;
  /** Tags that cannot be removed here, and why. */
  locked?: string[];
  lockedReason?: string;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  maxLength?: number;
  id?: string;
  "aria-describedby"?: string;
  className?: string;
}

export function TagInput({ label, value: tags, onValueChange, locked = [], lockedReason, placeholder = "Add a tag", invalid, disabled, maxLength, id, className, ...aria }: TagInputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const reduced = useReducedMotion();
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const ringRef = useRef<HTMLSpanElement>(null);
  const ringAt = useRef("");
  // The shell follows its wrapped rows on a spring instead of jumping when a tag starts or leaves a line.
  const [height, setHeight] = useState<number | "auto">("auto");
  const free = tags.filter((tag) => !locked.includes(tag));
  const active = picked !== null && free.includes(picked) ? picked : null;
  useEffect(() => {
    const node = contentRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // The ring measures the picked tag's resting box, glides between picks, and fades in place when the pick clears.
  useLayoutEffect(() => {
    const ring = ringRef.current;
    const node = active === null ? null : contentRef.current?.querySelector<HTMLElement>(`[data-tag="${CSS.escape(active)}"]`);
    if (!ring) return;
    // It leaves on the same curve as a removed tag, so a picked tag and its ring fade out as one piece.
    if (!node) {
      if (ringAt.current) void animate(ring, reduced ? { opacity: 0 } : { opacity: 0, scale: 0.9 }, { duration: reduced ? 0 : motionTokens.duration.instant, ease: [...motionTokens.ease.standard] });
      ringAt.current = "";
      return;
    }
    const box = { x: node.offsetLeft, y: node.offsetTop, width: node.offsetWidth, height: node.offsetHeight };
    const at = Object.values(box).join(" ");
    if (at === ringAt.current) return;
    // A ring that is still fading from the last pick glides on to the next one, so quick Backspaces read as one motion.
    if (!reduced && (ringAt.current || Number(getComputedStyle(ring).opacity) > 0.02)) void animate(ring, { ...box, opacity: 1, scale: 1 }, { ...motionTokens.spring.morph, opacity: { duration: motionTokens.duration.fast } });
    else void animate(ring, { ...box, opacity: [0, 1], scale: [reduced ? 1 : 0.9, 1] }, reduced ? { duration: 0, opacity: { duration: motionTokens.duration.instant } } : { duration: 0, opacity: { duration: motionTokens.duration.fast }, scale: motionTokens.spring.snappy });
    ringAt.current = at;
  });
  function say(message: string) {
    setNotice((previous) => (previous === message ? `${message} ` : message));
  }
  function pick(tag: string | null) {
    setPicked(tag);
    if (tag !== null) say(`${tag} selected. Press Backspace to remove it.`);
  }
  function add() {
    const tag = draft.trim();
    if (!tag) return;
    const existing = tags.find((item) => item.toLowerCase() === tag.toLowerCase());
    // A duplicate pulses the tag that already exists, so the ignored Enter still gets an answer.
    if (existing) {
      const node = scope.current?.querySelector(`[data-tag="${CSS.escape(existing)}"]`);
      if (node && !reduced) void animate(node, { scale: [1, 1.06, 1] }, { duration: motionTokens.duration.standard + motionTokens.duration.instant, ease: [...motionTokens.ease.inOut] });
      say(`${existing} is already added`);
      return;
    }
    onValueChange([...tags, tag]);
    setDraft("");
    setPicked(null);
    say(`Added ${tag}`);
  }
  function remove(tag: string) {
    onValueChange(tags.filter((item) => item !== tag));
    setPicked(null);
    say(`Removed ${tag}`);
    inputRef.current?.focus();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const { key, currentTarget: input } = event;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const index = active === null ? free.length : free.indexOf(active);
    let handled = true;
    if (key === "Enter" || key === ",") add();
    else if ((key === "Backspace" || key === "Delete") && active !== null) remove(active);
    else if (key === "Backspace" && atStart && free.length) pick(free[free.length - 1]!);
    else if (key === "ArrowLeft" && (atStart || active !== null) && index > 0) pick(free[index - 1]!);
    else if (key === "ArrowRight" && active !== null) pick(free[index + 1] ?? null);
    else if (key === "Escape" && active !== null) pick(null);
    else handled = false;
    if (handled) event.preventDefault();
  }
  // A click on a tag picks it without taking focus from the field. The remove button keeps its own press.
  function onTagPointer(event: MouseEvent<HTMLElement>, tag?: string) {
    if ((event.target as HTMLElement).closest("button")) return;
    if (!tag) {
      event.preventDefault();
      return;
    }
    if (locked.includes(tag)) return;
    pick(active === tag ? null : tag);
    inputRef.current?.focus();
  }
  const move = reduced ? { duration: 0 } : motionTokens.spring.morph;
  const glide = reduced ? { duration: 0 } : motionTokens.spring.smooth;
  return (
    <div className={[styles.field, className].filter(Boolean).join(" ")}>
      <motion.div ref={scope} className={styles.control} data-invalid={invalid || undefined} data-disabled={disabled || undefined} initial={false} animate={{ height }} transition={glide}>
        <div
          ref={contentRef}
          className={styles.content}
          onClick={(event) => {
            if (event.target === event.currentTarget) inputRef.current?.focus();
          }}
        >
          <span ref={ringRef} className={styles.ring} aria-hidden="true" />
          <AnimatePresence initial={false}>
            {!draft && !tags.length && (
              <motion.span
                key="placeholder"
                className={styles.placeholder}
                aria-hidden="true"
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: "0.3em", filter: `blur(${motionTokens.blur.soft}px)` }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={{ opacity: 0, transition: { duration: 0 } }}
                transition={reduced ? { duration: motionTokens.duration.instant } : { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] }}
              >
                {placeholder}
              </motion.span>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false} mode="popLayout">
            {tags.map((tag) => {
              const fixed = locked.includes(tag);
              return (
                <motion.span
                  layout={reduced ? false : "position"}
                  className={styles.tag}
                  key={tag}
                  data-tag={tag}
                  data-picked={tag === active || undefined}
                  data-locked={fixed || undefined}
                  title={fixed ? lockedReason : undefined}
                  onMouseDown={(event) => onTagPointer(event)}
                  onClick={(event) => onTagPointer(event, tag)}
                  initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.9, filter: `blur(${motionTokens.blur.soft}px)` }}
                  animate={{ opacity: 1, scale: 1, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
                  exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.9, filter: `blur(${motionTokens.blur.subtle}px)`, transition: { duration: motionTokens.duration.instant, ease: [...motionTokens.ease.standard] } }}
                  transition={reduced ? { duration: motionTokens.duration.instant } : { ...motionTokens.spring.morph, layout: move, opacity: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.enter] }, filter: { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] } }}
                >
                  <span className={styles.tagLabel}>{tag}</span>
                  {fixed ? (
                    lockedReason ? <span className={styles.srOnly}>, {lockedReason}</span> : null
                  ) : (
                    <button type="button" disabled={disabled} onClick={() => remove(tag)} aria-label={`Remove ${tag}`}>
                      <Xmark width={14} height={14} aria-hidden="true" />
                    </button>
                  )}
                </motion.span>
              );
            })}
          </AnimatePresence>
          <motion.input
            layout={reduced ? false : "position"}
            transition={{ layout: move }}
            ref={inputRef}
            id={inputId}
            value={draft}
            disabled={disabled}
            maxLength={maxLength}
            autoComplete="off"
            spellCheck={false}
            aria-label={label}
            aria-invalid={invalid || undefined}
            aria-describedby={aria["aria-describedby"]}
            enterKeyHint="done"
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              setPicked(null);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setPicked(null)}
            placeholder={placeholder}
          />
        </div>
      </motion.div>
      <span className={styles.srOnly} aria-live="polite">
        {notice}
      </span>
    </div>
  );
}
