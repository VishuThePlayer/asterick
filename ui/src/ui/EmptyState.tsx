import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

type Props = { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode };

/** One sentence and, if there is one, the one thing to do about it. */
export function EmptyState({ icon: Icon, title, children, action }: Props) {
  return (
    <div className="empty-state">
      {Icon && <Icon aria-hidden="true" />}
      <p className="empty-title">{title}</p>
      {children && <p className="quiet">{children}</p>}
      {action}
    </div>
  );
}
