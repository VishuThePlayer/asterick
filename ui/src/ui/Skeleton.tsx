import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import "../kit/transitions/transitions.css";
import { cx } from "./cx";

type Props = { width?: CSSProperties["width"]; height?: CSSProperties["height"]; className?: string };

/**
 * A grey placeholder in the shape of what is loading. The pulse is Arc's Skeleton (MIT): calm, each block a beat
 * after the one before it, and finite, so a page that never answers comes to rest instead of pulsing for ever.
 */
export function Skeleton({ width = "100%", height = 16, className }: Props) {
  return <span className={cx("skeleton", className)} style={{ width, height }} aria-hidden="true" />;
}

type ListProps = {
  rows?: number;
  height?: number;
  /** With `children`: false hands over to them. Without it the list is simply shown while it is mounted. */
  loading?: boolean;
  /** What the rows stand for. Given with `loading`, the rows fade and blur out as this fades in, in the same place. */
  children?: ReactNode;
};

const REVEAL_MS = 400;

export function SkeletonList({ rows = 3, height = 56, loading = true, children }: ListProps) {
  const bars = (
    <div className="skeleton-list" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, row) => (
        <span key={row} className="skeleton" style={{ height, "--index": row } as CSSProperties} aria-hidden="true" />
      ))}
    </div>
  );
  // The skeleton stays for the length of the cross-fade and then leaves the page, so a short answer is not held tall.
  const [gone, setGone] = useState(!loading);
  useEffect(() => {
    if (loading) {
      setGone(false);
      return;
    }
    const timer = window.setTimeout(() => setGone(true), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);
  if (children === undefined) return bars;
  // transitions.dev "Skeleton loader reveal".
  return (
    <div className={cx("t-skel", !loading && "is-revealed")}>
      {!gone && <div className="t-skel-skeleton" inert={!loading}>{bars}</div>}
      <div className="t-skel-content" inert={loading}>{loading ? null : children}</div>
    </div>
  );
}
