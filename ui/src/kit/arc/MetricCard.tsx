/*
 * Arc (uiarc.dev) Metric card. MIT, (c) 2026 Elia Kuratli.
 * Kept: the order of the card (what is counted, the figure that rolls, one line of context under it), the figure
 * as Arc's animated counter (digit wheels keyed by place, here `Ticker` in ./Meter, which already carries that code
 * and now rolls a formatted string such as "32.4K" the way animated-counter does), the text for screen readers
 * beside the decorative wheels.
 * Changed: no card. It is a `<dt>`/`<dd>` pair in a row of figures, so the box, its padding, the shadow and the
 * change pill are gone. The change is a plain caption under the figure in ink, never green or red (direction is said
 * by an arrow and words); `tone="attention"` turns it amber when the caller says so. An optional sparkline sits at
 * the right of the figure. A missing figure prints "–" and no change.
 */
import type { ReactNode } from "react";

import { Ticker } from "./Meter";
import { Sparkline } from "./Sparkline";

type Props = {
  label: string;
  /** The raw number: sets the way the wheels turn. Null prints "–". */
  value: number | null;
  /** The figure as shown ("32.4K", "0.2%"). */
  text: string;
  /** A series for the sparkline, oldest first. */
  series?: number[];
  change?: ReactNode;
  tone?: "attention";
  title?: string;
};

export function Metric({ label, value, text, series, change, tone, title }: Props) {
  return (
    <div className="metric" title={title}>
      <dt>{label}</dt>
      <dd>
        {value === null ? (
          <span>–</span>
        ) : (
          <>
            <span className="metric-sr">{text}</span>
            <Ticker value={value} text={text} />
          </>
        )}
        {series && series.length > 1 && <Sparkline points={series} label={`${label}, ${series.length} weeks`} />}
      </dd>
      {change && (
        <p className="metric-change" data-tone={tone}>
          {change}
        </p>
      )}
    </div>
  );
}
