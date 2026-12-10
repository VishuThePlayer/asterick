import type { ReactNode } from "react";
import { Link } from "react-router";

export type StatItem = { label: string; value: ReactNode; to?: string };

/** The 44 px strip under a workspace header: a few numbers, always in view. */
export function StatStrip({ items, label }: { items: StatItem[]; label: string }) {
  return (
    <div className="stat-strip" role="group" aria-label={label}>
      {items.map((item) => {
        const content = (
          <>
            <b className="mono">{item.value}</b> {item.label}
          </>
        );
        return item.to ? (
          <Link key={item.label} to={item.to} className="stat-item">
            {content}
          </Link>
        ) : (
          <span key={item.label} className="stat-item">
            {content}
          </span>
        );
      })}
    </div>
  );
}

/** One big number with its label, for a summary above a table. */
export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="mono">{label}</span>
      <span className="stat-number">{value}</span>
    </div>
  );
}
