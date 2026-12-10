import type { ReactNode } from "react";

import { relativeTime } from "../format";
import { cx } from "./cx";

type Props = {
  /** An icon or status dot. */
  leading?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  /** ISO time, shown as an age. */
  time?: string;
  /** Appear on hover and focus. */
  actions?: ReactNode;
  tone?: "attention" | "info";
  /** The first error line; turns the row into a failure. */
  error?: string;
  selected?: boolean;
  /** Makes the whole row one button. */
  onSelect?: () => void;
  children?: ReactNode;
};

/** One line of a stream: icon, title, meta, time, and actions that appear on hover. */
export function FeedRow({ leading, title, meta, time, actions, tone, error, selected, onSelect, children }: Props) {
  return (
    <div className={cx("feed-row", tone && `feed-row-${tone}`)} data-selected={selected || undefined}>
      {leading && <span className="feed-leading">{leading}</span>}
      <div className="feed-main">
        <div className="feed-title">
          {onSelect ? (
            <button type="button" className="feed-hit" aria-pressed={selected} onClick={onSelect}>
              {title}
            </button>
          ) : (
            title
          )}
        </div>
        {meta && <div className="feed-meta mono">{meta}</div>}
        {error && <div className="feed-error">{error}</div>}
        {children}
      </div>
      {time && (
        <time className="mono feed-time" dateTime={time}>
          {relativeTime(time)}
        </time>
      )}
      {actions && <div className="feed-actions">{actions}</div>}
    </div>
  );
}

/** A date separator between feed rows. */
export function DayLabel({ children }: { children: string }) {
  return <h2 className="day-label">{children}</h2>;
}
