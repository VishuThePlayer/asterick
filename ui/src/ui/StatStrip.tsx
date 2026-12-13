import { useRef, type ReactNode } from "react";
import { Link } from "react-router";

import { Ticker } from "../kit/arc/Meter";
import { useEdgeFade } from "./useEdgeFade";

export type StatItem = {
  label: string;
  value: ReactNode;
  to?: string;
  /** "attention": a count of things that wait for him. "live": a count of things running. Neither shows at zero. */
  tone?: "attention" | "live";
};

/** The 36 px strip under a workspace header: a few numbers, always in view. A number rolls when it changes (Arc's usage meter digits). */
export function StatStrip({ items, label }: { items: StatItem[]; label: string }) {
  const strip = useRef<HTMLDivElement>(null);
  useEdgeFade(strip);
  return (
    <div ref={strip} className="stat-strip" role="group" aria-label={label}>
      {items.map((item) => {
        const content = (
          <>
            <b>{typeof item.value === "number" ? <Ticker value={item.value} /> : item.value}</b> {item.label}
          </>
        );
        const zero = item.value === 0 || undefined;
        return item.to ? (
          <Link key={item.label} to={item.to} className="stat-item" data-zero={zero} data-tone={item.tone}>
            {content}
          </Link>
        ) : (
          <span key={item.label} className="stat-item" data-zero={zero} data-tone={item.tone}>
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
