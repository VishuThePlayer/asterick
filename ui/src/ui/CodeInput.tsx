import { useRef, type ClipboardEvent, type KeyboardEvent } from "react";

import { cx } from "./cx";

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  length?: number;
  disabled?: boolean;
  invalid?: boolean;
  autoFocus?: boolean;
};

/** One box per character of a one-time code. Typing moves on, Backspace moves back, and a pasted or autofilled code spreads across the boxes. */
export function CodeInput({ label, value, onChange, length = 6, disabled, invalid, autoFocus }: Props) {
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const focus = (index: number) => boxes.current[Math.min(Math.max(index, 0), length - 1)]?.focus();

  /** Puts `typed` into the boxes from `index` on. */
  const fill = (index: number, typed: string) => {
    const clean = typed.replace(/\s/g, "").slice(0, length - index);
    if (!clean) return;
    onChange((value.slice(0, index).padEnd(index, " ") + clean + value.slice(index + clean.length)).slice(0, length));
    focus(index + clean.length);
  };

  const onKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Backspace") {
      event.preventDefault();
      const chars = value.padEnd(length, " ").split("");
      const target = chars[index]?.trim() ? index : index - 1;
      if (target < 0) return;
      chars[target] = " ";
      onChange(chars.join("").trimEnd());
      focus(target);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      focus(index - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      focus(index + 1);
    }
  };

  const onPaste = (index: number, event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    fill(index, event.clipboardData.getData("text"));
  };

  return (
    <div className="code-input" role="group" aria-label={label}>
      {Array.from({ length }, (_, index) => (
        <input
          key={index}
          ref={(element) => {
            boxes.current[index] = element;
          }}
          className={cx("field", "code-box")}
          value={value[index]?.trim() ?? ""}
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          autoFocus={autoFocus && index === 0}
          disabled={disabled}
          aria-label={`${label}, character ${index + 1} of ${length}`}
          aria-invalid={invalid || undefined}
          onChange={(event) => fill(index, event.target.value.slice(-length))}
          onKeyDown={(event) => onKeyDown(index, event)}
          onPaste={(event) => onPaste(index, event)}
          onFocus={(event) => event.target.select()}
        />
      ))}
    </div>
  );
}
