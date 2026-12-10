import { Undo2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect } from "react";

import { UNDO_WINDOW_MS } from "./useDeferredDiscard";

export const REJECT_REASONS = ["generic", "wrong fact", "not my voice", "no context", "boring", "stale"];

type Props = { count: number; onUndo: () => void; onReason: (reason: string) => void };

/** Bottom toast after a discard: Undo (also Ctrl/Cmd+Z) and one-tap reasons that commit straight away. */
export function UndoToast({ count, onUndo, onReason }: Props) {
  const visible = count > 0;
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "z" && (event.ctrlKey || event.metaKey) && !event.shiftKey) {
        event.preventDefault();
        onUndo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, onUndo]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          className="toast"
          role="status"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ duration: 0.18, ease: [0.165, 0.84, 0.44, 1] }}
        >
          <div className="toast-row">
            <span>{count > 1 ? `${count} drafts discarded` : "Draft discarded"}</span>
            <button type="button" className="chip-btn strong" onClick={onUndo}>
              <Undo2 aria-hidden="true" /> Undo
            </button>
          </div>
          <div className="toast-row reasons" aria-label="Why was it discarded?">
            {REJECT_REASONS.map((reason) => (
              <button key={reason} type="button" className="chip-btn" onClick={() => onReason(reason)}>
                {reason}
              </button>
            ))}
          </div>
          <span className="toast-timer" style={{ animationDuration: `${UNDO_WINDOW_MS}ms` }} aria-hidden="true" />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
