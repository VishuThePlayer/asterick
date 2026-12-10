import { X } from "lucide-react";
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "./IconButton";

type Active = { onClose: () => void };
type Value = { slot: HTMLElement | null; setSlot: (slot: HTMLElement | null) => void; active: Active | null; setActive: (active: Active | null) => void };

const PanelContext = createContext<Value | null>(null);

function usePanel(): Value {
  const value = use(PanelContext);
  if (!value) throw new Error("ContextPanel needs a ContextPanelProvider");
  return value;
}

export function ContextPanelProvider({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  return <PanelContext value={{ slot, setSlot, active, setActive }}>{children}</PanelContext>;
}

/** The right-hand zone: docked at 440 px on wide screens, a drawer on narrower ones. The shell renders it once. */
export function ContextPanelHost() {
  const { setSlot, active } = usePanel();
  return (
    <>
      {active && <button type="button" className="panel-scrim" aria-label="Close panel" tabIndex={-1} onClick={active.onClose} />}
      <aside ref={setSlot} className="context-panel" data-open={Boolean(active)} aria-label="Details" inert={!active} />
    </>
  );
}

type Props = { open: boolean; title: string; subtitle?: string; onClose: () => void; children: ReactNode };

/** Pages render this with whatever is selected; its content lives in the shell's panel and stays live with the page. */
export function ContextPanel({ open, title, subtitle, onClose, children }: Props) {
  const { slot, setActive } = usePanel();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    setActive({ onClose: () => close.current() });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) close.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      setActive(null);
    };
  }, [open, setActive]);

  if (!open || !slot) return null;
  return createPortal(
    <div className="context-panel-inner">
      <header className="context-panel-header">
        <div className="context-panel-heading">
          <h2 className="section-title truncate">{title}</h2>
          {subtitle && <p className="mono truncate">{subtitle}</p>}
        </div>
        <IconButton icon={X} label="Close panel" shortcut="Esc" onClick={onClose} />
      </header>
      <div className="context-panel-body">{children}</div>
    </div>,
    slot,
  );
}
