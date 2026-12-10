import { X } from "lucide-react";
import type { ReactNode } from "react";

import { IconButton } from "./IconButton";
import { Modal } from "./Modal";

type Props = { open: boolean; onClose: () => void; title: string; description?: string; size?: "default" | "wide"; footer?: ReactNode; children?: ReactNode };

/** A centred dialog for a decision; the footer holds its buttons. */
export function Dialog({ open, onClose, title, description, size = "default", footer, children }: Props) {
  return (
    <Modal open={open} onClose={onClose} label={title} className={size === "wide" ? "dialog dialog-wide" : "dialog"}>
      <header className="modal-header">
        <div>
          <h2 className="section-title">{title}</h2>
          {description && <p className="quiet">{description}</p>}
        </div>
        <IconButton icon={X} label="Close" onClick={onClose} />
      </header>
      {children && <div className="modal-body">{children}</div>}
      {footer && <footer className="modal-footer">{footer}</footer>}
    </Modal>
  );
}
