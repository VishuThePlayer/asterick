import { X } from "lucide-react";
import { Children, useEffect, type ReactNode } from "react";

/** Under this width the pane is a sheet over the thread's right edge; from it, the pane docks beside the thread. */
const DOCKS_FROM = "(min-width: 1400px)";

/**
 * The slot to the right of the thread, such as the terminal pane. With nothing in it, it takes no room. As a
 * `sheet` it never narrows the thread under 1400 px: it lies over the right edge, and Esc closes it.
 */
export function SidePane({ children, sheet = false, onClose }: { children?: ReactNode; sheet?: boolean; onClose?: () => void }) {
  const shown = Children.toArray(children).length > 0;
  useEffect(() => {
    if (!shown || !sheet || !onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || window.matchMedia(DOCKS_FROM).matches) return;
      if (document.querySelector(".approval-dock, [role='dialog']")) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, sheet, onClose]);
  if (!shown) return null;
  return (
    <aside className={sheet ? "side-pane side-pane-sheet" : "side-pane"} aria-label="Side pane">
      {sheet && onClose && (
        <button type="button" className="side-pane-close" aria-label="Close the pane" title="Close (Esc)" onClick={onClose}>
          <X aria-hidden size={16} />
        </button>
      )}
      {children}
    </aside>
  );
}
