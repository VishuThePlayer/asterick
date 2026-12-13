import { Progress } from "../kit/arc/Progress";
import { cx } from "./cx";

/** Where a score counts as high: drafts are scored out of 10, jobs out of 100. */
const HIGH = { draft: 8, job: 75 };
const LOW = { draft: 5, job: 50 };

type Props = { value: number; scale: keyof typeof HIGH; /** A short bar before the number, for a card or a panel; a table keeps the number alone. */ bar?: boolean; /** Said after the range in the tooltip: "scored by rules". */ note?: string };

/** A mark as a number, in three weights of ink: high and middle in full ink, low quiet. Never coloured. */
export function Score({ value, scale, bar = false, note }: Props) {
  const tone = value >= HIGH[scale] ? "high" : value >= LOW[scale] ? "mid" : "low";
  const range = scale === "draft" ? "0 to 10" : "0 to 100";
  const shown = scale === "draft" ? value.toFixed(1) : String(Math.round(value));
  const title = `${scale === "draft" ? "Reviewer" : "Fit"} score ${shown}, ${range}${note ? `, ${note}` : ""}`;
  if (!bar) {
    return (
      <span className={cx("score", `score-${tone}`)} title={title}>
        {shown}
      </span>
    );
  }
  return (
    <span className={cx("score", "score-bar", `score-${tone}`)} title={title}>
      <Progress value={value} max={scale === "draft" ? 10 : 100} label={title} valueText={shown} tone={tone === "high" ? "ink" : "quiet"} />
      {shown}
    </span>
  );
}
