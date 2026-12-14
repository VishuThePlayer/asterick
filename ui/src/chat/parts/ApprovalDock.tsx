import { useEffect, useRef } from "react";

import { Elapsed } from "../../jobs/Elapsed";
import type { Part } from "../turns";
import { EDITS, NAMES } from "./PermissionCard";
import type { Asked } from "./permissionReducer.ts";
import { usePermissionAnswer } from "./usePermissionAnswer";
import "./permission.css";

/** The question waiting for him in a run, if any: the first card not yet settled. */
export function waitingPermission(parts: Part[] | undefined): Asked | null {
  const found = parts?.find((part) => part.kind === "permission" && part.settled === null);
  return found?.kind === "permission" ? (found as Asked) : null;
}

/** The composer's box, empty and focused: then Enter is his answer, not an empty send. */
function composerIdle(): boolean {
  const active = document.activeElement;
  return active instanceof HTMLTextAreaElement && active.closest(".composer") !== null && active.value.trim() === "";
}

/**
 * The same question as the card in the thread, docked above the composer, so it can never be below the fold.
 * Answered from either place. Enter allows once while the composer is empty and has focus; Esc denies.
 */
export function ApprovalDock({ session, card, onShow }: { session: number | null; card: Asked; onShow: () => void }) {
  const { answer, sent, error } = usePermissionAnswer(session, card.id);
  const once = card.choices.includes("once");
  const batch = card.files && card.files.length > 0 ? card.files : null;
  const allow = batch ? `Save ${batch.length === 1 ? "the file" : `all ${batch.length}`}` : EDITS.has(card.tool) ? "Apply" : NAMES.once;
  const keys = useRef({ answer, sent, once });
  keys.current = { answer, sent, once };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { answer, sent, once } = keys.current;
      if (sent || event.defaultPrevented || event.isComposing) return;
      const idle = composerIdle() || document.activeElement === document.body;
      if (!idle) return;
      if (event.key === "Enter" && !event.shiftKey && once) {
        event.preventDefault();
        event.stopPropagation();
        void answer("once");
      } else if (event.key === "Escape" && !document.querySelector("[role='dialog']")) {
        event.preventDefault();
        void answer("deny");
      }
    };
    // Capture: the composer's own Enter must not see it first.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div className="approval-dock" role="alertdialog" aria-label="Asterick asks first" aria-describedby={`dock-${card.id}`}>
      <span className="approval-dock-question" id={`dock-${card.id}`} title={card.summary}>
        {card.summary}
      </span>
      {card.askedAt && (
        <span className="approval-dock-clock" aria-label="Waiting for">
          <Elapsed from={card.askedAt} />
        </span>
      )}
      <span className="approval-dock-actions">
        {once && (
          <button type="button" className="primary" disabled={sent} onClick={() => void answer("once")} title="Enter">
            {allow}
            <kbd>Enter</kbd>
          </button>
        )}
        <button type="button" disabled={sent} onClick={() => void answer("deny")} title="Esc">
          {EDITS.has(card.tool) || batch ? "Reject" : NAMES.deny}
          <kbd>Esc</kbd>
        </button>
        <button type="button" className="ghost" onClick={onShow}>
          Show
        </button>
      </span>
      {error && (
        <span className="approval-dock-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
