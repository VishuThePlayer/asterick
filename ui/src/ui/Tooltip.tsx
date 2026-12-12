import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const SHOW_DELAY_MS = 300;
/** Too close to the top edge for a tooltip above the element. */
const FLIP_BELOW_PX = 40;

type Props = { label: string; children: ReactNode };

/** A short label on hover or keyboard focus; it never holds anything the user must click. */
export function Tooltip({ label, children }: Props) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [rect, setRect] = useState<DOMRect | null>(null);

  const show = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setRect(anchor.current?.getBoundingClientRect() ?? null), SHOW_DELAY_MS);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setRect(null);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const below = rect !== null && rect.top < FLIP_BELOW_PX;
  return (
    <span ref={anchor} className="tooltip-anchor" aria-describedby={rect ? id : undefined} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onKeyDown={(event) => event.key === "Escape" && hide()}>
      {children}
      {rect &&
        createPortal(
          <span
            id={id}
            role="tooltip"
            className="tooltip"
            style={{ left: Math.min(Math.max(rect.left + rect.width / 2, 136), window.innerWidth - 136), top: below ? rect.bottom + 6 : rect.top - 6, translate: below ? "-50% 0" : "-50% -100%" }}
          >
            {label}
          </span>,
          document.body,
        )}
    </span>
  );
}
