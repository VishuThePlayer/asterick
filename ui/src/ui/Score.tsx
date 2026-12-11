import { cx } from "./cx";

/** Where a score counts as high: drafts are scored out of 10, jobs out of 100. */
const HIGH = { draft: 8, job: 75 };
const LOW = { draft: 5, job: 50 };

/** Mono, in three tones: high in accent, middle in text, low quiet. Never red. */
export function Score({ value, scale }: { value: number; scale: keyof typeof HIGH }) {
  const tone = value >= HIGH[scale] ? "high" : value >= LOW[scale] ? "mid" : "low";
  const range = scale === "draft" ? "0 to 10" : "0 to 100";
  return (
    <span className={cx("score", `score-${tone}`)} title={`${scale === "draft" ? "Reviewer" : "Fit"} score, ${range}`}>
      {scale === "draft" ? value.toFixed(1) : Math.round(value)}
    </span>
  );
}
