import { motion } from "motion/react";
import { useId, useRef, type KeyboardEvent } from "react";

import { resize } from "./motion";
import "./cards.css";

type Option<T extends string> = { value: T; label: string; /** Why it cannot be chosen now. */ disabled?: string; title?: string; tone?: "accent" | "attention" };

type Props<T extends string> = { label: string; value: T; options: Option<T>[]; busy?: boolean; onChange: (value: T) => void };

/**
 * A few modes, one in force. Unlike SegmentedControl the arrows only move the focus: a mode is chosen with
 * Enter or Space, because one of them may send things. The pill slides to the mode in force.
 */
export function ModeSwitch<T extends string>({ label, value, options, busy = false, onChange }: Props<T>) {
  const pill = useId();
  const group = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const buttons = [...(group.current?.querySelectorAll<HTMLElement>("[role=radio]") ?? [])];
    const at = buttons.findIndex((button) => button === document.activeElement);
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  };
  return (
    <div ref={group} className="mode-switch" role="radiogroup" aria-label={label} aria-busy={busy || undefined} onKeyDown={onKeyDown}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled={option.disabled ? true : undefined}
            title={option.disabled ?? option.title}
            tabIndex={on ? 0 : -1}
            data-tone={option.tone}
            onClick={() => !on && !option.disabled && !busy && onChange(option.value)}
          >
            {on && <motion.span layoutId={pill} className="mode-pill" transition={resize} />}
            <span className="mode-label">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
