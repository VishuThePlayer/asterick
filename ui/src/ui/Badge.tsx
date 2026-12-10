import { cx } from "./cx";

/** A count: attention-coloured when something needs the user, otherwise neutral. */
export function Badge({ count, tone = "neutral", label }: { count: number; tone?: "neutral" | "attention"; label?: string }) {
  return (
    <span className={cx("badge", `badge-${tone}`)} aria-label={label ?? String(count)}>
      {count}
    </span>
  );
}
