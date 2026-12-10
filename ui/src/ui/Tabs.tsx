import { NavLink } from "react-router";

import { Badge } from "./Badge";

export type TabItem = { to: string; label: string; count?: number; end?: boolean };

/** Route tabs: each one is a link, so the keyboard and middle-click work as usual. */
export function Tabs({ items, label }: { items: TabItem[]; label: string }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className="tab">
          {item.label}
          {item.count !== undefined && item.count > 0 && <Badge count={item.count} label={`${item.count} ${item.label}`} />}
        </NavLink>
      ))}
    </nav>
  );
}
