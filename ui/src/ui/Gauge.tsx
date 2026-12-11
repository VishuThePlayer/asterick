import type { ReactNode } from "react";

import "./gauge.css";

type Props = {
  label: string;
  /** Null when the reading is unavailable. */
  value: string | null;
  unit?: string;
  /** Where the fill ends, from 0 to 1. */
  fraction: number | null;
  /** Marks on the track, as fractions, such as a warning level. */
  ticks?: number[];
  tone?: "normal" | "attention" | "danger";
  /** A word that goes with the tone, so colour is never the only signal. */
  word?: string;
  caption: ReactNode;
};

/** One reading: a big mono number, a thin track and a caption. */
export function Gauge({ label, value, unit, fraction, ticks = [], tone = "normal", word, caption }: Props) {
  const percent = fraction === null ? 0 : Math.round(Math.min(Math.max(fraction, 0), 1) * 100);
  return (
    <div className="gauge" data-tone={tone}>
      <span className="gauge-label">{label}</span>
      <div className="gauge-reading">
        <span className="gauge-number">{value ?? "–"}</span>
        {value !== null && unit && <span className="gauge-unit">{unit}</span>}
        {value !== null && word && <span className="gauge-word">{word}</span>}
      </div>
      <div className="gauge-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : percent}>
        <span className="gauge-fill" style={{ width: `${percent}%` }} />
        {ticks.map((tick) => (
          <span key={tick} className="gauge-tick" style={{ left: `${tick * 100}%` }} />
        ))}
      </div>
      <p className="gauge-caption">{caption}</p>
    </div>
  );
}
