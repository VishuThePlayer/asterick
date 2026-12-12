/*
 * Arc (uiarc.dev) OTP Input. MIT, (c) 2026 Elia Kuratli.
 * Kept: one slot per character with the first offering the one-time-code autofill, typing that moves on, Backspace
 * that moves back, the arrows, Delete, a paste or autofill that spreads across the slots and lands as a short left to
 * right wave, the digit that rises into its slot and unblurs (the native text is transparent, the caret stays), the
 * one ring that glides between slots while the focus stays inside, the row that nudges side to side once when a code
 * is refused, the group and per-slot labels, forced-colours and reduced-motion handling.
 * Changed: the visible label and the helper rows are left to the caller (our forms say them once, above); an error
 * is a flag, not a text. An empty slot in the middle is kept as a space in the value, so later characters keep their
 * place (the contract ui/CodeInput already had). Any character is taken unless `inputMode` is "numeric" and `strict`.
 * A filled slot is not tinted: only the ring and a failure are coloured. `readOnly` shows a code to be read, not
 * typed: no inputs, no ring, the same slots.
 */
import { AnimatePresence, motion, useAnimate, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import type { ChangeEvent, ClipboardEvent, FocusEvent, KeyboardEvent } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./otp-input.module.css";

export interface OtpInputProps {
  length?: number;
  value?: string;
  onChange?: (value: string) => void;
  label: string;
  invalid?: boolean;
  autoFocus?: boolean;
  disabled?: boolean;
  inputMode?: "numeric" | "text";
  /** Digits only. */
  strict?: boolean;
  /** Shows the code in the same slots, to be read. */
  readOnly?: boolean;
  size?: "md" | "sm";
  className?: string;
}

export function OtpInput({ length = 6, value = "", onChange, label, invalid = false, autoFocus = false, disabled = false, inputMode = "numeric", strict = false, readOnly = false, size = "md", className }: OtpInputProps) {
  const generatedId = useId();
  const reduced = useReducedMotion();
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const values = Array.from({ length }, (_, index) => value[index]?.trim() ?? "");
  const focusAt = (index: number) => inputRefs.current[Math.max(0, Math.min(index, length - 1))]?.focus();
  const sanitize = (next: string) => (strict && inputMode === "numeric" ? next.replace(/\D/g, "") : next.replace(/\s/g, ""));
  /** An empty slot before a filled one is a space, so every character keeps its place. */
  const emit = (next: string[]) => onChange?.(next.map((character) => character || " ").join("").trimEnd());
  // One ring for the whole row. It glides between slots while focus stays inside, and fades in where focus lands when it arrives from outside.
  const [ring, setRing] = useState({ x: 0, width: 0, shown: false, glide: false });
  // A paste fills several slots in one update; those digits land as a short left to right wave.
  const [fill, setFill] = useState({ value, wave: false });
  if (fill.value !== value) setFill({ value, wave: Array.from({ length }, (_, index) => (fill.value[index] ?? "") !== (value[index] ?? "")).filter(Boolean).length > 1 });
  const lastInvalid = useRef(invalid);

  useEffect(() => {
    if (autoFocus) inputRefs.current[0]?.focus();
  }, [autoFocus]);

  // Slots shrink at narrow widths; keep the ring on the focused slot when the row resizes.
  useEffect(() => {
    const row = scope.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const slot = (row.contains(document.activeElement) ? document.activeElement?.parentElement : null) as HTMLElement | null;
      if (slot) setRing((current) => (current.x === slot.offsetLeft && current.width === slot.offsetWidth ? current : { ...current, x: slot.offsetLeft, width: slot.offsetWidth, glide: false }));
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [scope]);

  // A new refusal nudges the row side to side once, so a rejected code reads as a response to the attempt.
  useEffect(() => {
    if (invalid && !lastInvalid.current && !reduced && scope.current) void animate(scope.current, { x: [0, -6, 5, -3, 2, 0] }, { duration: 0.36, ease: [...motionTokens.ease.standard] });
    lastInvalid.current = invalid;
  }, [invalid, reduced, animate, scope]);

  const spread = (index: number, raw: string) => {
    const next = values.slice();
    raw
      .slice(0, length - index)
      .split("")
      .forEach((character, offset) => {
        next[index + offset] = character;
      });
    emit(next);
    focusAt(Math.min(index + raw.length, length - 1));
  };
  const handleChange = (index: number, event: ChangeEvent<HTMLInputElement>) => {
    const raw = sanitize(event.target.value);
    if (raw.length > 1) return spread(index, raw);
    const next = values.slice();
    next[index] = raw;
    emit(next);
    if (raw && index < length - 1) focusAt(index + 1);
  };
  const handlePaste = (index: number, event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    const pasted = sanitize(event.clipboardData.getData("text"));
    if (pasted) spread(index, pasted);
  };
  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusAt(index - 1);
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      focusAt(index + 1);
    }
    if (event.key === "Backspace" && !values[index] && index > 0) {
      event.preventDefault();
      const next = values.slice();
      next[index - 1] = "";
      emit(next);
      focusAt(index - 1);
    }
    if (event.key === "Delete" && values[index]) {
      const next = values.slice();
      next[index] = "";
      emit(next);
    }
  };
  const handleFocus = (event: FocusEvent<HTMLInputElement>) => {
    const slot = event.currentTarget.parentElement as HTMLElement;
    event.currentTarget.select();
    setRing((current) => ({ x: slot.offsetLeft, width: slot.offsetWidth, shown: true, glide: current.shown }));
  };
  const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
    if (!scope.current?.contains(event.relatedTarget as Node | null)) setRing((current) => ({ ...current, shown: false, glide: false }));
  };
  const glyphTransition = (index: number): Transition => (reduced ? { duration: motionTokens.duration.instant } : { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter], delay: fill.wave ? index * motionTokens.stagger.item : 0 });

  return (
    <div ref={scope} className={[styles.inputs, className].filter(Boolean).join(" ")} role="group" aria-label={readOnly ? `${label}: ${values.join(" ")}` : label} data-invalid={invalid ? "true" : undefined} data-size={size} data-readonly={readOnly || undefined}>
      {values.map((character, index) => (
        <div key={`${generatedId}-${index}`} className={styles.slot}>
          {readOnly ? (
            <span className={styles.input} aria-hidden="true" />
          ) : (
            <input
              ref={(node) => {
                inputRefs.current[index] = node;
              }}
              className={styles.input}
              aria-label={`${label}, character ${index + 1} of ${length}`}
              aria-invalid={invalid ? true : undefined}
              value={character}
              data-filled={character ? "true" : undefined}
              inputMode={inputMode}
              autoComplete={index === 0 ? "one-time-code" : "off"}
              disabled={disabled}
              onChange={(event) => handleChange(index, event)}
              onPaste={(event) => handlePaste(index, event)}
              onKeyDown={(event) => handleKeyDown(index, event)}
              onFocus={handleFocus}
              onBlur={handleBlur}
            />
          )}
          {/* The input text is transparent; this copy of the character rises into the slot and unblurs. */}
          <AnimatePresence initial={false}>
            {character ? (
              <motion.span
                key={character}
                className={styles.glyph}
                aria-hidden="true"
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: "0.35em", filter: `blur(${motionTokens.blur.soft}px)` }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.9, filter: `blur(${motionTokens.blur.subtle}px)`, transition: { duration: motionTokens.duration.instant, ease: [...motionTokens.ease.standard] } }}
                transition={glyphTransition(index)}
              >
                {character}
              </motion.span>
            ) : null}
          </AnimatePresence>
        </div>
      ))}
      {!readOnly && (
        <motion.span
          className={styles.ring}
          aria-hidden="true"
          initial={false}
          animate={{ x: ring.x, width: ring.width, opacity: ring.shown ? 1 : 0, scale: ring.shown ? 1 : 0.94 }}
          transition={reduced ? { duration: 0 } : { x: ring.glide ? motionTokens.spring.snappy : { duration: 0 }, width: { duration: 0 }, scale: motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.fast } }}
        />
      )}
    </div>
  );
}
