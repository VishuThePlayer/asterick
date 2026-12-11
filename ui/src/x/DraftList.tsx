import { useState, type KeyboardEvent } from "react";

import type { Draft } from "../api";
import { DraftCard } from "./DraftCard";
import { QueueHints } from "./QueueHints";
import { isXStatus } from "./DraftExtras";

type Props = {
  drafts: Draft[];
  /** Dim every version but the first until it is focused. */
  dimRest?: boolean;
  autoFocus?: boolean;
  /** The story is named above the cards, so they leave out the source line. */
  storyAbove?: boolean;
  /** Shows the keys that work on the focused card, right under the cards. */
  hints?: boolean;
  onDiscard: (...drafts: Draft[]) => void;
};

/** One story's versions: the focused one is expanded, ↑↓ move between them, Shift+← discards them all. */
export function DraftList({ drafts, dimRest, autoFocus, storyAbove, hints, onDiscard }: Props) {
  const [activeId, setActiveId] = useState<number | null>(autoFocus ? (drafts[0]?.id ?? null) : null);
  const [pickingId, setPickingId] = useState<number | null>(null);
  const active = drafts.some((draft) => draft.id === activeId) ? activeId : null;
  const focused = drafts.find((draft) => draft.id === active);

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
    <>
      <div className="draft-list" onKeyDown={onKeyDown}>
        {drafts.map((draft, index) => (
          <DraftCard
            key={draft.id}
            draft={draft}
            expanded={draft.id === active}
            dimmed={dimRest && index > 0 && draft.id !== active}
            autoFocus={autoFocus && index === 0}
            showSource={!storyAbove}
            onActivate={() => setActiveId(draft.id)}
            onDiscard={onDiscard}
            onPicking={(picking) => setPickingId(picking ? draft.id : null)}
          />
        ))}
      </div>
      {hints && focused && <QueueHints approved={focused.stage === "approved"} picking={pickingId === focused.id} canQuote={isXStatus(focused.story_url)} />}
    </>
  );
}
