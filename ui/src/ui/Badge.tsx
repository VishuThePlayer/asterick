import { TextSwap } from "../kit/transitions/TextSwap";
import { cx } from "./cx";

/**
 * A count: attention-coloured when something needs the user, otherwise neutral. It pops in when it appears
 * (transitions.dev's notification badge) and the number changes with the text swap.
 */
export function Badge({ count, tone = "neutral", label }: { count: number; tone?: "neutral" | "attention"; label?: string }) {
  return (
    <span className={cx("badge", `badge-${tone}`, "t-badge-pop")} aria-label={label ?? String(count)}>
      <TextSwap text={String(count)} />
    </span>
  );
}
