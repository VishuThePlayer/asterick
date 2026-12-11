import { useState } from "react";

import type { Rule, RuleStatus } from "../api";
import { Button } from "../ui/Button";
import { Textarea } from "../ui/Field";
import { Switch } from "../ui/Switch";

type Props = {
  rule: Rule;
  candidate?: boolean;
  /** Just added or changed by a learning run. */
  fresh?: boolean;
  onChange: (change: { text?: string; status?: RuleStatus }) => void;
};

const ORIGIN: Record<Rule["origin"], string> = { user: "you", review: "from review", stats: "from stats" };

/** One rule: click the text to edit it, flip the switch to turn it on or off. */
export function RuleRow({ rule, candidate = false, fresh = false, onChange }: Props) {
  const [draft, setDraft] = useState<string | null>(null);

  const save = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text && text !== rule.text) onChange({ text });
  };

  return (
    <li className={`rule ${rule.status === "retired" ? "off" : ""} ${fresh ? "fresh" : ""}`}>
      <div className="rule-main">
        {draft === null ? (
          <button type="button" className="rule-text" title="Edit" onClick={() => setDraft(rule.text)}>
            {rule.text}
          </button>
        ) : (
          <Textarea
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
          <Button size="sm" variant="primary" onClick={() => onChange({ status: "active" })}>Keep</Button>
          <Button size="sm" onClick={() => onChange({ status: "retired" })}>Dismiss</Button>
        </div>
      ) : (
        <Switch
          checked={rule.status === "active"}
          label={`${rule.status === "active" ? "Turn off" : "Turn on"}: ${rule.text}`}
          onChange={(on) => onChange({ status: on ? "active" : "retired" })}
        />
      )}
    </li>
  );
}
