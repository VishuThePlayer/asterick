import type { CSSProperties } from "react";

import { cx } from "./cx";

type Props = { width?: CSSProperties["width"]; height?: CSSProperties["height"]; className?: string };

/** A grey placeholder in the shape of what is loading. */
export function Skeleton({ width = "100%", height = 16, className }: Props) {
  return <span className={cx("skeleton", className)} style={{ width, height }} aria-hidden="true" />;
}

export function SkeletonList({ rows = 3, height = 56 }: { rows?: number; height?: number }) {
  return (
    <div className="skeleton-list" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, row) => (
        <Skeleton key={row} height={height} />
      ))}
    </div>
  );
}
