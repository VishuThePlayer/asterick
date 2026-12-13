/*
 * affectUI Thinking Loader, the "clean" variant, in its "plain" form (components/thinking-loader-clean.tsx).
 * MIT, (c) 2026 Florian Höller (adfects).
 * Kept: one mark and one quiet label; the label walks through phases, the old one rolling up and blurring out
 * while the new one rolls in (both swapped in the same render); the polite live status; the reduced-motion guard.
 * Changed: the phase is always given by the caller, from what the server says is happening, so the timer that
 * walked through invented phases is gone; the blue eight-ray spinner is the app's one thinking beam and the band
 * that swept over the label is not taken (one looping mark, not two); no chip, since it sits in the reply's own
 * place; the box that glided to the label's width is not needed without the chip; a detail (a count of seconds)
 * may follow the label and does not roll with it; "Thought for 6s" is left out, the reply's own line says how
 * long it took.
 */
import { useEffect, useState, type ReactNode } from "react";

import "./thinking-loader.css";

export type ThinkingLoaderProps = {
  /** What is happening now. A new label rolls in. */
  label: string;
  /** Follows the label and changes in place: a clock, a count. */
  detail?: ReactNode;
  className?: string;
};

export function ThinkingLoader({ label, detail, className }: ThinkingLoaderProps) {
  // The label on screen and the one rolling out, swapped during render so both animate in the same frame.
  const [shown, setShown] = useState({ key: 0, text: label });
  const [leaving, setLeaving] = useState<{ key: number; text: string } | null>(null);
  if (label !== shown.text) {
    setLeaving(shown);
    setShown({ key: shown.key + 1, text: label });
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(null), 320);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  return (
    <span className={["ui-tlc", className].filter(Boolean).join(" ")} role="status" aria-live="polite">
      {/* The app's one thinking mark (x.css). */}
      <span className="thinking-beam" aria-hidden="true" />
      <span className="ui-tlc__text">
        {leaving && (
          <span key={leaving.key} className="ui-tlc__label ui-tlc__label--out" aria-hidden="true">
            {leaving.text}
          </span>
        )}
        <span key={shown.key} className={shown.key === 0 ? "ui-tlc__label" : "ui-tlc__label ui-tlc__label--in"} dir="auto">
          {shown.text}
        </span>
      </span>
      {detail != null && <span className="ui-tlc__detail">{detail}</span>}
    </span>
  );
}
