import { useState, type KeyboardEvent } from "react";

import type { Draft } from "../api";
import { DraftCard } from "./DraftCard";

type Props = {
  drafts: Draft[];
  /** Dim every version but the first until it is focused. */
  dimRest?: boolean;
  autoFocus?: boolean;
  onDiscard: (...drafts: Draft[]) => void;
};

/** One story's versions: the focused one is expanded, ↑↓ move between them, Shift+← discards them all. */
export function DraftList({ drafts, dimRest, autoFocus, onDiscard }: Props) {
  const [activeId, setActiveId] = useState<number | null>(autoFocus ? (drafts[0]?.id ?? null) : null);
  const active = drafts.some((draft) => draft.id === activeId) ? activeId : null;

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const card = event.target;
    if (!(card instanceof HTMLElement) || !card.matches(".draft-card")) return;
    if (event.key === "ArrowLeft" && event.shiftKey) {
      onDiscard(...drafts);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const cards = [...event.currentTarget.querySelectorAll<HTMLElement>(".draft-card")];
      const next = cards[cards.indexOf(card) + (event.key === "ArrowDown" ? 1 : -1)];
      next?.focus();
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <div className="draft-list" onKeyDown={onKeyDown}>
      {drafts.map((draft, index) => (
        <DraftCard
          key={draft.id}
          draft={draft}
          expanded={draft.id === active}
          dimmed={dimRest && index > 0 && draft.id !== active}
          autoFocus={autoFocus && index === 0}
          onActivate={() => setActiveId(draft.id)}
          onDiscard={onDiscard}
        />
      ))}
    </div>
  );
}
