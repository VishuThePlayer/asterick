import type { ReactNode } from "react";

import "./cards.css";

/**
 * Detail that stays out of the way until asked for. It opens by growing its grid row, so the height is never
 * measured: 250 ms on the shared curve, the text fading in. The pattern is affectui's Tool Call Card and
 * transitions.dev's accordion, written here in our own CSS. Closed, its content cannot be tabbed into.
 */
export function Fold({ open, id, children }: { open: boolean; id?: string; children: ReactNode }) {
  return (
    <div id={id} className="fold" data-open={open || undefined} inert={!open}>
      <div className="fold-inner">{children}</div>
    </div>
  );
}
