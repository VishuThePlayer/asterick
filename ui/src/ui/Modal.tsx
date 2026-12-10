import { useEffect, useRef, type ReactNode } from "react";

import { cx } from "./cx";

type Props = { open: boolean; onClose: () => void; label: string; className?: string; children: ReactNode };

/** A native modal `<dialog>`: it traps focus, closes on Esc and puts the page behind a scrim. An element marked `data-autofocus` takes the focus. */
export function Modal({ open, onClose, label, className, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      element.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    else if (!open && element.open) element.close();
  }, [open]);

  return (
    // The dialog has no padding, so a click on the dialog itself is a click on the scrim.
    <dialog ref={dialog} className={cx("modal", className)} aria-label={label} onClose={onClose} onClick={(event) => event.target === event.currentTarget && onClose()}>
      {open && children}
    </dialog>
  );
}
