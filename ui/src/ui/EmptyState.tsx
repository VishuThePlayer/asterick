import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { TextSwap } from "../kit/transitions/TextSwap";

type Props = { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode };

/**
 * One sentence and, if there is one, the one thing to do about it. It arrives the way content does where a skeleton
 * stood (transitions.dev's reveal), and when the sentence changes in place the words swap, as in Arc's Empty State.
 * The icon is accepted and not drawn: an empty place has no illustration.
 */
export function EmptyState({ icon: Icon, title, children, action }: Props) {
  return (
    <div className="empty-state t-reveal-in">
      {Icon && <Icon aria-hidden="true" />}
      <p className="empty-title"><TextSwap text={title} /></p>
      {children && <p className="quiet">{children}</p>}
      {action}
    </div>
  );
}
