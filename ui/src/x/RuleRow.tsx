import { useState } from "react";

import type { Rule, RuleStatus } from "../api";

type Props = {
  rule: Rule;
  candidate?: boolean;
  onChange: (change: { text?: string; status?: RuleStatus }) => void;
};

const ORIGIN: Record<Rule["origin"], string> = { user: "you", review: "from review", stats: "from stats" };

/** One rule: click the text to edit it, flip the switch to turn it on or off. */
export function RuleRow({ rule, candidate = false, onChange }: Props) {
  const [draft, setDraft] = useState<string | null>(null);

  const save = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text && text !== rule.text) onChange({ text });
  };

  return (
    <li className={`rule ${rule.status === "retired" ? "off" : ""}`}>
      <div className="rule-main">
        {draft === null ? (
          <button type="button" className="rule-text" title="Edit" onClick={() => setDraft(rule.text)}>
            {rule.text}
          </button>
        ) : (
          <textarea
            className="rule-edit"
            value={draft}
            autoFocus
            rows={2}
            aria-label="Rule text"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                save();
              } else if (event.key === "Escape") {
                setDraft(null);
              }
            }}
          />
        )}
        <span className="mono">
          {ORIGIN[rule.origin]} · seen {rule.evidence} {rule.evidence === 1 ? "time" : "times"}
        </span>
      </div>
      {candidate ? (
        <div className="rule-actions">
          <button type="button" className="chip-btn strong" onClick={() => onChange({ status: "active" })}>Keep</button>
          <button type="button" className="chip-btn" onClick={() => onChange({ status: "retired" })}>Dismiss</button>
        </div>
      ) : (
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={rule.status === "active"}
          aria-label={`${rule.status === "active" ? "Turn off" : "Turn on"}: ${rule.text}`}
          onClick={() => onChange({ status: rule.status === "active" ? "retired" : "active" })}
        />
      )}
    </li>
  );
}
