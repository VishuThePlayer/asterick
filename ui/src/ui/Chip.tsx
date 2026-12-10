import type { ReactNode } from "react";

import { cx } from "./cx";

export type ChipTone = "neutral" | "outline" | "muted" | "accent-soft" | "accent" | "info" | "attention" | "danger";

/** A small static label: a format, a source, a job status. */
export function Chip({ tone = "neutral", children }: { tone?: ChipTone; children: ReactNode }) {
  return <span className={cx("chip", `chip-${tone}`)}>{children}</span>;
}
