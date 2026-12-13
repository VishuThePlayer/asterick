import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { warmth } from "../kit/arc/tooltip-warmth";
import "../kit/transitions/transitions.css";

/** transitions.dev "Tooltip": it waits 80 ms, comes in over 150 ms and is gone in 50 ms. */
const SHOW_DELAY_MS = 80;
const HIDE_MS = 50;
/** Too close to the top edge for a tooltip above the element. */
const FLIP_BELOW_PX = 40;

type Props = { label: string; children: ReactNode; /** Where it opens. "right" is for a control in a narrow rail. */ side?: "top" | "right"; /** No tooltip, the children as they are. */ disabled?: boolean };

/** A short label on hover or keyboard focus; it never holds anything the user must click. */
export function Tooltip({ label, children, side = "top", disabled = false }: Props) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [open, setOpen] = useState(false);

  const show = () => {
    window.clearTimeout(timer.current);
    if (disabled || !label) return;
    const place = () => {
      setRect(anchor.current?.getBoundingClientRect() ?? null);
      setOpen(true);
    };
    // Arc's skip window: right after another tooltip, this one does not wait.
    if (warmth.get()) place();
    else timer.current = window.setTimeout(place, SHOW_DELAY_MS);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
    timer.current = window.setTimeout(() => setRect(null), HIDE_MS);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    warmth.opened();
    return warmth.closed;
  }, [open]);

  const shown = rect !== null && !disabled;
  const below = rect !== null && rect.top < FLIP_BELOW_PX;
  return (
    <span ref={anchor} className="tooltip-anchor" aria-describedby={shown ? id : undefined} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onKeyDown={(event) => event.key === "Escape" && hide()} onPointerDown={hide}>
      {children}
      {shown &&
        createPortal(
          <span
            id={id}
            role="tooltip"
            className={open ? "tooltip t-tt is-open" : "tooltip t-tt"}
            data-side={side === "right" ? "right" : below ? "bottom" : "top"}
            style={side === "right" ? { left: rect.right + 8, top: rect.top + rect.height / 2, translate: "0 -50%" } : { left: Math.min(Math.max(rect.left + rect.width / 2, 136), window.innerWidth - 136), top: below ? rect.bottom + 6 : rect.top - 6, translate: below ? "-50% 0" : "-50% -100%" }}
          >
            {label}
          </span>,
          // Inside an open dialog the page is inert and under the top layer, so the tooltip joins the dialog.
          anchor.current?.closest("dialog") ?? document.body,
        )}
    </span>
  );
}
