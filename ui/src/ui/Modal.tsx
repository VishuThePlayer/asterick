import { useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cx } from "./cx";

type Props = { open: boolean; onClose: () => void; label: string; className?: string; children: ReactNode };

/**
 * A native modal `<dialog>`: it traps focus, closes on Esc and puts the page behind a scrim. An element marked
 * `data-autofocus` takes the focus. It opens and closes with transitions.dev "Modal" (`.t-modal` in
 * kit/transitions): the dialog stays open for the 150 ms of `.is-closing`, then closes, and the focus goes back to
 * what opened it.
 */
export function Modal({ open, onClose, label, className, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const reduced = useReducedMotion() ?? false;
  const [closing, setClosing] = useState(false);
  const wanted = useRef(open);
  wanted.current = open;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      element.classList.remove("is-closing");
      element.showModal();
      element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
      const frame = requestAnimationFrame(() => element.classList.add("is-open"));
      return () => cancelAnimationFrame(frame);
    }
    if (!open && element.open) {
      setClosing(true);
      element.classList.remove("is-open");
      element.classList.add("is-closing");
      const done = window.setTimeout(
        () => {
          element.classList.remove("is-closing");
          element.close();
          setClosing(false);
          if (opener.current?.isConnected) opener.current.focus();
          opener.current = null;
        },
        reduced ? 0 : 150,
      );
      return () => window.clearTimeout(done);
    }
  }, [open, reduced]);

  return (
    // The dialog has no padding, so a click on the dialog itself is a click on the scrim.
    <dialog
      ref={dialog}
      className={cx("modal t-modal", className)}
      aria-label={label}
      // Esc asks the owner to close, so the exit can play; the native close comes after it.
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => wanted.current && onClose()}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      {(open || closing) && children}
    </dialog>
  );
}
