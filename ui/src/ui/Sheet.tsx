import { X } from "lucide-react";
import type { ReactNode } from "react";

import { IconButton } from "./IconButton";
import { Modal } from "./Modal";

type Props = { open: boolean; onClose: () => void; title: string; side?: "right" | "bottom"; children: ReactNode };

/** A panel that slides in from an edge: the side on desktop, the bottom on a phone. */
export function Sheet({ open, onClose, title, side = "right", children }: Props) {
  return (
    <Modal open={open} onClose={onClose} label={title} className={`sheet sheet-${side}`}>
      <header className="modal-header">
        <h2 className="section-title">{title}</h2>
        <IconButton icon={X} label="Close" onClick={onClose} />
      </header>
      <div className="modal-body">{children}</div>
    </Modal>
  );
}
