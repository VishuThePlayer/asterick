import { useRef, type KeyboardEvent } from "react";

type Segment<T extends string> = { value: T; label: string; count?: number };

type Props<T extends string> = { label: string; value: T; options: Segment<T>[]; onChange: (value: T) => void };

/** One choice out of a few. Arrow keys move between them, like a radio group. */
export function SegmentedControl<T extends string>({ label, value, options, onChange }: Props<T>) {
  const group = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const index = options.findIndex((option) => option.value === value);
    const next = options[(index + step + options.length) % options.length];
    if (!next) return;
    onChange(next.value);
    group.current?.querySelectorAll<HTMLElement>("[role=radio]")[options.indexOf(next)]?.focus();
  };

  return (
    <div ref={group} className="segmented" role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1} onClick={() => onChange(option.value)}>
          {option.label}
          {/* A count of none is not printed. */}
          {option.count !== undefined && option.count > 0 && <span className="mono">{option.count}</span>}
        </button>
      ))}
    </div>
  );
}
